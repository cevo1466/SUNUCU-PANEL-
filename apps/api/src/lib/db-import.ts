import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGunzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import {
  DatabaseError,
  generateDbPassword,
  quoteIdent,
  quoteLiteral,
  withMysql,
  type DbEngine,
  type PanelDatabaseRow,
} from "./databases.js";
import { runMysqlFile, runPostgresFile, withPostgresAdmin } from "./db-client.js";

/**
 * Disaridan alinmis bir SQL dokumunu MEVCUT bir veritabanina yukler.
 *
 * KAPSAM KARARI — veritabani OLUSTURULMAZ, var olan doldurulur. Dokumun
 * icindeki `CREATE DATABASE` / `USE` satirlari panelin hesap ve yetki
 * kayitlarini atlatarak sunucuda panelin bilmedigi veritabanlari
 * yaratabilirdi; yukleme her zaman panelin actigi ve sahipligini bildigi bir
 * veritabanina yapilir.
 */

/** Tek bir yuklemede kabul edilen en buyuk dosya. */
export const MAX_IMPORT_BYTES = Number(process.env.MAX_DB_IMPORT_BYTES ?? 512 * 1024 * 1024);

/** Yukleme suresi tavani. Buyuk dokumlar dakikalar surebilir. */
const IMPORT_TIMEOUT_MS = Number(process.env.DB_IMPORT_TIMEOUT_MS ?? 900_000);

export interface ImportResult {
  engine: DbEngine;
  database: string;
  /** Diskteki (gerekiyorsa acilmis) dokum boyutu. */
  bytes: number;
  /** Dosya gzip'li geldiyse true. */
  gzipped: boolean;
  /** Istemcinin yazdigi uyarilar — bos degilse kullaniciya gosterilir. */
  warnings: string[];
}

/**
 * Dosya adindan gzip olup olmadigini ANLAMAYIZ — icerige bakariz.
 *
 * Uzantiya guvenmek iki yonlu yaniltir: `.sql` adiyla gelen gzip dosyasi
 * psql'e ham verilir ve "syntax error" ile duser; `.gz` adiyla gelen duz SQL
 * ise gunzip'te patlar. Ikisi de kullaniciya sebebi anlasilmaz bir hata
 * gosterirdi. Gzip'in sihirli sayisi iki bayt: 1f 8b.
 */
async function isGzip(filePath: string): Promise<boolean> {
  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(2);
    const { bytesRead } = await handle.read(buffer, 0, 2, 0);
    return bytesRead === 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
  } finally {
    await handle.close();
  }
}

/** Gzip'li dokumu ayni gecici dizine acar ve yeni yolu doner. */
async function gunzipTo(sourcePath: string, targetPath: string): Promise<void> {
  await pipeline(
    fsSync.createReadStream(sourcePath),
    createGunzip(),
    fsSync.createWriteStream(targetPath),
  );
}

/**
 * Dokumun ILK satirlarinda tehlikeli komut var mi.
 *
 * Tam bir SQL ayristiricisi degil ve oyle olmadigini soyluyor: amaci
 * YANLISLIKLA alinmis bir dokum icin anlasilir bir sebep soylemek. Kotu
 * niyetli dokumu durduran sey bu tarama DEGIL, yuklemenin musterinin kendi
 * veritabani hesabiyla ve kisitli istemciyle calismasidir (db-client.ts).
 */
async function scanForDangerousStatements(filePath: string): Promise<string[]> {
  const found: string[] = [];
  const handle = await fs.open(filePath, "r");
  try {
    // Ilk 256 KB yeterli: bu ifadeler dokumun basinda bulunur.
    const buffer = Buffer.alloc(Math.min(256 * 1024, (await handle.stat()).size));
    await handle.read(buffer, 0, buffer.length, 0);
    const head = buffer.toString("utf8");
    if (/^\s*DROP\s+DATABASE\b/im.test(head)) found.push("DROP DATABASE");
    if (/^\s*CREATE\s+DATABASE\b/im.test(head)) found.push("CREATE DATABASE");
    if (/^\s*(CREATE|ALTER|DROP)\s+(USER|ROLE)\b/im.test(head)) found.push("CREATE/ALTER/DROP USER");
    if (/^\s*GRANT\b/im.test(head)) found.push("GRANT");
  } finally {
    await handle.close();
  }
  return found;
}

/**
 * Yuklemeyi MUSTERININ veritabani hesabinin yetkisiyle yapar.
 *
 * Panel bu hesabin parolasini saklamaz, bu yuzden yukleme suresince gecici bir
 * rol acilir. `SET role` varsayilani sayesinde nesneler dogrudan musterinin
 * hesabina ait olur; site onlari kullanabilir ve degistirebilir.
 */
async function importPostgres(row: PanelDatabaseRow, sourcePath: string): Promise<string[]> {
  const role = `sp_import_${crypto.randomBytes(8).toString("hex")}`;
  const password = generateDbPassword();
  const ident = (value: string) => quoteIdent(value, "postgres");
  const owner = ident(row.db_user);
  return withPostgresAdmin(row.db_name, async (admin) => {
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD ${quoteLiteral(password)} IN ROLE ${owner}`);
    try {
      await admin.query(`ALTER ROLE ${role} SET role TO ${owner}`);
      const stderr = await runPostgresFile({
        user: role, password, database: row.db_name, sourcePath, timeoutMs: IMPORT_TIMEOUT_MS,
      });
      return clientNotices(stderr);
    } finally {
      // `RESET ROLE` iceren bir dokum nesneleri gecici role birakmis olabilir.
      await admin.query(`REASSIGN OWNED BY ${role} TO ${owner}`);
      await admin.query(`DROP OWNED BY ${role}`);
      await admin.query(`DROP ROLE ${role}`);
    }
  });
}

/** Ayni hesaba es zamanli iki yukleme birbirinin gecici parolasini bozmasin. */
const mysqlAccountLocks = new Map<string, Promise<unknown>>();

async function withAccountLock<T>(account: string, fn: () => Promise<T>): Promise<T> {
  const previous = mysqlAccountLocks.get(account) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(fn);
  mysqlAccountLocks.set(account, current);
  try {
    return await current;
  } finally {
    if (mysqlAccountLocks.get(account) === current) mysqlAccountLocks.delete(account);
  }
}

/**
 * MariaDB tarafinda gecici HESAP acilamaz: gorunum, tetikleyici ve yordamlar
 * onlari olusturan hesaba bagli kalir ve hesap silinince calismaz. Bunun
 * yerine musterinin kendi hesabina, yukleme suresince IKINCI bir parola
 * eklenir (MariaDB 10.4+ coklu dogrulama). Sitenin parolasi calismaya devam eder.
 */
async function importMysql(row: PanelDatabaseRow, sourcePath: string): Promise<string[]> {
  const account = `${quoteIdent(row.db_user, "mysql")}@'localhost'`;
  return withAccountLock(row.db_user, async () => {
    const password = generateDbPassword();
    const readAccount = () => withMysql(async (conn) => {
      const [rows] = (await conn.query(`SHOW CREATE USER ${account}`)) as [Array<Record<string, string>>];
      return Object.values(rows[0])[0];
    });
    // Ilk parola ozeti sitenin parolasidir. Onceki bir yukleme yarida
    // kesildiyse ikinci ozet artiktir; asagidaki geri alma onu da temizler.
    const siteHash = /'(\*[0-9A-F]{40})'/.exec(await readAccount())?.[1];
    if (!siteHash) {
      throw new DatabaseError("Veritabanı hesabının parola türü içe aktarmayı desteklemiyor.", 409);
    }
    await withMysql((conn) =>
      conn.query(
        `ALTER USER ${account} IDENTIFIED VIA mysql_native_password USING '${siteHash}' ` +
          `OR mysql_native_password USING PASSWORD(${quoteLiteral(password)})`,
      ),
    );
    const during = await readAccount();
    try {
      const stderr = await runMysqlFile(
        { user: row.db_user, password, database: row.db_name, sourcePath, timeoutMs: IMPORT_TIMEOUT_MS },
        { dropDefiners: true },
      );
      return clientNotices(stderr);
    } finally {
      // Yukleme surerken parola sifirlandiysa yeni parolanin uzerine yazma.
      if ((await readAccount()) === during) {
        await withMysql((conn) => conn.query(`ALTER USER ${account} IDENTIFIED BY PASSWORD '${siteHash}'`));
      }
    }
  });
}

/**
 * Istemcinin kendi TLS/parola uyarilari kullaniciya GOSTERILMEZ.
 *
 * MariaDB istemcisi her calismada
 *   "WARNING: option --ssl-verify-server-cert is disabled..."
 * yaziyor. Bunu "yukleme uyarisi" diye gostermek her basarili islemi
 * supheli gosterirdi; kullanici gercek bir uyariyi bu gurultunun icinde
 * kacirirdi.
 */
function clientNotices(stderr: string): string[] {
  return stderr
    .trim()
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .filter((line) => !/ssl-verify-server-cert|Using a password on the command line/i.test(line))
    .slice(-10);
}

/**
 * Yuklemeyi yapar. `sourcePath` gecici bir dosyadir; cagiran silmekle
 * yukumludur (bu fonksiyon yalnizca KENDI actigi gecici dizini temizler).
 */
export async function importSqlDump(
  row: PanelDatabaseRow,
  sourcePath: string,
): Promise<ImportResult> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "studio-db-import-"));
  try {
    const gzipped = await isGzip(sourcePath);
    let dumpPath = sourcePath;
    if (gzipped) {
      dumpPath = path.join(work, "dump.sql");
      try {
        await gunzipTo(sourcePath, dumpPath);
      } catch (err) {
        throw new DatabaseError(
          `Dosya gzip olarak açılamadı: ${(err as Error).message}`,
          400,
        );
      }
    }

    const stat = await fs.stat(dumpPath);
    if (stat.size === 0) {
      throw new DatabaseError("Dosya boş.", 400);
    }

    const dangerous = await scanForDangerousStatements(dumpPath);
    if (dangerous.some((item) => item === "DROP DATABASE" || item === "CREATE DATABASE")) {
      throw new DatabaseError(
        `Dosya ${dangerous.join(", ")} ifadesi içeriyor. İçe aktarma yalnızca mevcut bir veritabanının içine yapılır; ` +
          "dökümü alırken veritabanı oluşturma satırlarını hariç tutun " +
          "(mysqldump için --no-create-db, pg_dump için varsayılan davranış).",
        400,
      );
    }

    const warnings: string[] = [];
    if (dangerous.length > 0) {
      warnings.push(
        `Dosyada ${dangerous.join(", ")} ifadeleri var; bunlar panelin yetki kayıtlarını değiştirmez ve sunucuda hataya yol açabilir.`,
      );
    }

    let clientOutput: string[];
    try {
      clientOutput =
        row.engine === "postgres" ? await importPostgres(row, dumpPath) : await importMysql(row, dumpPath);
    } catch (err) {
      if (err instanceof DatabaseError) throw err;
      // Istemcinin KENDI hata metni gosterilir: "line 4213: syntax error"
      // gibi bir mesaj, genel bir "içe aktarma başarısız"dan cok daha
      // kullanislidir.
      throw new DatabaseError(`İçe aktarma tamamlanamadı: ${(err as Error).message}`, 409);
    }

    warnings.push(...clientOutput.filter((line) => /warning/i.test(line)));

    return {
      engine: row.engine,
      database: row.db_name,
      bytes: stat.size,
      gzipped,
      warnings,
    };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
