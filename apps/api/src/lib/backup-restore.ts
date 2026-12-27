import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import { assertValidDomainName, domainRootPath, VHOSTS_ROOT } from "./domain.js";
import { quoteIdent, quoteLiteral, withMysql } from "./databases.js";
import { adminCredentials, runMysqlFile, runPostgresFile, withPostgresAdmin } from "./db-client.js";
import { isIsolated, siteUserCtl } from "./site-user.js";
import { BACKUP_ROOT, localTarget } from "./backup-storage.js";
import type { BackupManifest } from "./backup-snapshot.js";
import { BackupError, dumpDatabase } from "./backup-snapshot.js";

const execFileAsync = promisify(execFile);

/**
 * Yedekten geri yukleme.
 *
 * NEDEN KARANTINA: geri yukleme, calisan bir dizinin UZERINE yazar. Yarida
 * kalirsa (disk dolar, arsiv bozuk cikar, surec olur) elde ne eski ne yeni
 * durum kalir — en kotu sonuc. Bu yuzden mevcut durum once yana alinir,
 * sonra yeni icerik konur; bir sey ters giderse eski hal GERI ALINIR.
 * Ayni desen domain silmede zaten kullaniliyor (routes/domains.ts
 * .studio-panel-trash karantinasi).
 *
 * VARSAYILAN KURU CALISTIRMA: `restoreBackup` cagirani acikca `confirm`
 * demedikce hicbir seye dokunmaz, yalnizca ne yapacagini anlatir. Geri
 * yukleme geri alinamaz bir islemdir; varsayilanin guvenli olmasi gerekir.
 */

export interface RestorePlan {
  domain_name: string;
  archive: string;
  created_at: string;
  /** Uzerine yazilacak dizin. */
  target_dir: string;
  /** Arsivdeki dosya sayisi. */
  file_count: number;
  /** Geri yuklenecek veritabanlari. */
  databases: Array<{ engine: string; name: string }>;
  /** Arsivde bulunan ek parcalar (nginx, DKIM, DNS...). */
  parts: Array<{ path: string; note: string }>;
  /** Yedegin kendi uyarilari (eksik parca vs). */
  warnings: string[];
  /** Su an diskte olan ve karantinaya alinacak dosya sayisi. */
  current_file_count: number | null;
}

export interface RestoreResult extends RestorePlan {
  restored: true;
  /** Eski icerigin tasindigi yer — geri donmek gerekirse. */
  quarantine_dir: string;
  databases_restored: string[];
  databases_failed: Array<{ name: string; error: string }>;
}

async function countFiles(dir: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("sh", ["-c", `find ${JSON.stringify(dir)} -type f | wc -l`], {
      maxBuffer: 1024 * 64,
    });
    return Number.parseInt(stdout.trim(), 10) || 0;
  } catch {
    return null;
  }
}

/** Arsivi acmadan manifest'i okur (yaninda duruyor). */
async function readManifest(manifestPath: string): Promise<BackupManifest> {
  try {
    return JSON.parse(await fs.readFile(manifestPath, "utf8")) as BackupManifest;
  } catch {
    throw new BackupError("Yedeğin manifest dosyası okunamadı; bu yedek geri yüklenemez.", 422);
  }
}

/** Ne yapilacagini anlatir, HICBIR SEYE DOKUNMAZ. */
export async function planRestore(domainName: string, archiveName: string): Promise<RestorePlan> {
  assertValidDomainName(domainName);
  const stored = await localTarget.resolve(domainName, archiveName);
  if (!stored) throw new BackupError("Yedek bulunamadı.", 404);
  const manifest = await readManifest(stored.manifestPath);
  const targetDir = domainRootPath(domainName);

  return {
    domain_name: domainName,
    archive: stored.name,
    created_at: manifest.created_at,
    target_dir: targetDir,
    file_count: manifest.file_count,
    databases: manifest.databases.map((d) => ({ engine: d.engine, name: d.name })),
    parts: manifest.parts.map((p) => ({ path: p.path, note: p.note })),
    warnings: manifest.warnings ?? [],
    current_file_count: fsSync.existsSync(targetDir) ? await countFiles(targetDir) : null,
  };
}

/** Buyuk veritabanlari icin genis tutuldu; istemci asilirsa surec durdurulur. */
const RESTORE_TIMEOUT_MS = Number(process.env.DB_RESTORE_TIMEOUT_MS ?? 900_000);

/**
 * PostgreSQL: dokum YENI bir veritabanina yuklenir, ancak tamamen basariliysa
 * canlinin yerine gecer. Hata olursa canli veritabanina hic dokunulmamistir.
 */
async function restorePostgresDump(dumpPath: string, dbName: string, dbUser: string): Promise<void> {
  const ident = (value: string) => quoteIdent(value, "postgres");
  const suffix = crypto.randomBytes(6).toString("hex");
  const fresh = `sp_restore_${suffix}`;
  const previous = `sp_previous_${suffix}`;
  await withPostgresAdmin("postgres", async (client) => {
    // Sahip musterinin hesabi: panelin hesabi olsaydi site geri yuklenen
    // veritabaninda yeni tablo acamazdi.
    await client.query(`CREATE DATABASE ${fresh} OWNER ${ident(dbUser)}`);
    try {
      await runPostgresFile({
        ...adminCredentials("postgres"), database: fresh, sourcePath: dumpPath, timeoutMs: RESTORE_TIMEOUT_MS,
      });
      const live = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
      if (live.rowCount) {
        // Site surekli yeniden baglanir; once yeni baglanti kapatilir.
        await client.query(`ALTER DATABASE ${ident(dbName)} ALLOW_CONNECTIONS false`);
        try {
          await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1", [dbName]);
          await client.query(`ALTER DATABASE ${ident(dbName)} RENAME TO ${previous}`);
        } catch (err) {
          await client.query(`ALTER DATABASE ${ident(dbName)} ALLOW_CONNECTIONS true`);
          throw err;
        }
      }
      try {
        await client.query(`ALTER DATABASE ${fresh} RENAME TO ${ident(dbName)}`);
      } catch (err) {
        if (live.rowCount) {
          await client.query(`ALTER DATABASE ${previous} RENAME TO ${ident(dbName)}`);
          await client.query(`ALTER DATABASE ${ident(dbName)} ALLOW_CONNECTIONS true`);
        }
        throw err;
      }
    } catch (err) {
      await client.query(`DROP DATABASE IF EXISTS ${fresh}`).catch(() => {});
      throw err;
    }
    // Buradan sonrasi temizlik; basarisizligi geri yuklemeyi basarisiz yapmaz.
    await client.query(`DROP DATABASE IF EXISTS ${previous}`).catch((err: Error) => {
      console.error(`[restore] eski veritabani silinemedi (${previous}): ${err.message}`);
    });
  });
}

/**
 * MySQL'de veritabani yeniden adlandirilamaz. Bu yuzden dokum once gecici bir
 * veritabaninda denenir; canli, ancak dokumun yuklendigi goruldukten ve son
 * hali yedeklendikten sonra degistirilir.
 */
async function restoreMysqlDump(dumpPath: string, dbName: string): Promise<void> {
  const admin = adminCredentials("mysql");
  const live = quoteIdent(dbName, "mysql");
  const trial = `sp_restore_${crypto.randomBytes(6).toString("hex")}`;
  const create = (name: string) => `CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`;
  const load = (database: string, sourcePath: string) =>
    runMysqlFile({ ...admin, database, sourcePath, timeoutMs: RESTORE_TIMEOUT_MS });
  const run = (sql: string) => withMysql((conn) => conn.query(sql));

  await run(create(trial));
  try {
    await load(trial, dumpPath);
  } finally {
    await run(`DROP DATABASE IF EXISTS ${trial}`);
  }

  // Veritabani panel disinda silinmis olabilir; o durumda korunacak eski hal yok.
  const [found] = (await run(`SHOW DATABASES WHERE \`Database\` = ${quoteLiteral(dbName)}`)) as [unknown[], unknown];
  const current = found.length > 0 ? `${dumpPath}.canli.sql` : null;
  if (current) await dumpDatabase("mysql", dbName, current);
  const replaceLive = async (sourcePath: string) => {
    await run(`DROP DATABASE IF EXISTS ${live}`);
    await run(create(live));
    await load(dbName, sourcePath);
  };
  try {
    await replaceLive(dumpPath);
  } catch (err) {
    if (!current) throw err;
    try {
      await replaceLive(current);
    } catch (rollbackError) {
      throw new Error(
        `${(err as Error).message} — eski hal de geri alınamadı: ${(rollbackError as Error).message}`,
      );
    }
    throw new Error(`${(err as Error).message} — veritabanının eski hali geri alındı`);
  }
}

/**
 * Geri yukler.
 *
 * @param options.restoreDatabases Veritabanlarini da geri yukle. VARSAYILAN
 *   FALSE: "dosyalari geri al ama veritabanina dokunma" mesru ve sik bir
 *   senaryo (ornegin yanlislikla silinen bir dosyayi kurtarmak). Veritabanini
 *   geri yuklemek CANLI VERIYI GERI SARAR ve ayrica istenmeli.
 */
export async function restoreBackup(
  pg: Pool,
  domainName: string,
  archiveName: string,
  options: { restoreDatabases?: boolean } = {},
): Promise<RestoreResult> {
  const plan = await planRestore(domainName, archiveName);
  const stored = (await localTarget.resolve(domainName, archiveName))!;
  const targetDir = plan.target_dir;

  await fs.mkdir(path.join(BACKUP_ROOT, ".restore"), { recursive: true, mode: 0o750 });
  const work = await fs.mkdtemp(path.join(BACKUP_ROOT, ".restore", "run-"));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const quarantine = path.join(VHOSTS_ROOT.resolved, `.studio-panel-trash`, `${domainName}-restore-${stamp}`);

  try {
    // 1) Arsivi calisma alanina ac. Hedefe DOGRUDAN acmiyoruz: arsiv bozuksa
    //    canli dizini yarim icerikle karistirmis olurduk.
    await execFileAsync("tar", ["-xzf", stored.absolutePath, "-C", work], { maxBuffer: 1024 * 1024 });
    const extracted = path.join(work, domainName);
    if (!fsSync.existsSync(extracted)) {
      throw new BackupError("Arşivde domain dizini yok; yedek bozuk görünüyor.", 422);
    }

    // 2) Mevcut durumu karantinaya al (tasima, kopyalama degil — anlik).
    await fs.mkdir(path.dirname(quarantine), { recursive: true, mode: 0o750 });
    if (fsSync.existsSync(targetDir)) {
      await fs.rename(targetDir, quarantine);
    }

    // 3) Yeni icerigi yerine koy. Buradan sonra hata olursa karantinadan
    //    GERI ALIYORUZ — kullanici hicbir zaman iki durumdan da yoksun kalmaz.
    try {
      await fs.rename(extracted, targetDir);
      if (isIsolated(domainName)) await siteUserCtl("adopt", domainName);
    } catch (err) {
      if (fsSync.existsSync(targetDir)) await fs.rename(targetDir, `${quarantine}-yarim`).catch(() => {});
      if (fsSync.existsSync(quarantine)) await fs.rename(quarantine, targetDir).catch(() => {});
      throw new BackupError(`Geri yükleme başarısız, eski hal geri alındı: ${(err as Error).message}`, 500);
    }

    // 4) Veritabanlari — istenmisse.
    const databases_restored: string[] = [];
    const databases_failed: Array<{ name: string; error: string }> = [];
    if (options.restoreDatabases) {
      const manifest = await readManifest(stored.manifestPath);
      for (const db of manifest.databases) {
        const dumpPath = path.join(work, db.dump);
        try {
          // Yalnizca panelde BU alan adina kayitli veritabani degistirilir.
          const { rows } = await pg.query<{ db_user: string }>(
            `SELECT pd.db_user FROM panel_databases pd JOIN domains d ON d.id = pd.domain_id
              WHERE d.domain_name = $1 AND pd.engine = $2 AND pd.db_name = $3`,
            [domainName, db.engine, db.name],
          );
          if (!rows[0]) {
            throw new Error("Bu veritabanı panelde artık kayıtlı değil; önce aynı adla yeniden oluşturun.");
          }
          if (db.engine === "postgres") await restorePostgresDump(dumpPath, db.name, rows[0].db_user);
          else if (db.engine === "mysql") await restoreMysqlDump(dumpPath, db.name);
          else throw new Error(`bilinmeyen motor: ${db.engine}`);
          databases_restored.push(`${db.engine}:${db.name}`);
        } catch (err) {
          // Dosyalar zaten geri yuklendi; veritabani hatasi tum islemi geri
          // sarmaz ama SESSIZ de gecmez — cagiran sonucu gorur.
          databases_failed.push({ name: `${db.engine}:${db.name}`, error: (err as Error).message });
        }
      }
    }

    await pg.query(
      `INSERT INTO backup_runs (domain_name, kind, archive_name, started_at, finished_at, manifest, status, error)
       VALUES ($1, 'domain', $2, NOW(), NOW(), $3, $4, $5)`,
      [
        domainName,
        `RESTORE:${stored.name}`,
        JSON.stringify({ action: "restore", databases_restored, databases_failed, quarantine }),
        databases_failed.length > 0 ? "failed" : "ok",
        databases_failed.map((db) => `${db.name}: ${db.error}`).join("; ") || null,
      ],
    ).catch(() => {});

    return {
      ...plan,
      restored: true,
      quarantine_dir: quarantine,
      databases_restored,
      databases_failed,
    };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
