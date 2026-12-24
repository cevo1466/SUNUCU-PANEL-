import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import pgModule from "pg";
import { env } from "../env.js";
import { psqlBinary } from "./backup-pg.js";
import { mysqlConnection, postgresConnection } from "./databases.js";

/**
 * SQL dosyasini istemciye veren TEK yer: ice aktarma, yedek dogrulama ve geri
 * yukleme buradan gecer.
 *
 * Istemcilerin SQL disi komutlari (`\!`, `system`, `source`, `\c`, `\copy`)
 * HER ZAMAN kapalidir. Bu komutlar sunucuda degil PANEL KULLANICISIYLA burada
 * calisir; acik kalirsa bir SQL dosyasi sunucuda komut calistirir (Aralik
 * 2026 incelemesinde denendi). Kapatan ozellik istemcide yoksa istemci hata
 * verir ve yukleme yapilmaz; sessizce korumasiz devam edilmez.
 */
export interface SqlRun {
  user: string;
  password: string;
  database: string;
  sourcePath: string;
  timeoutMs: number;
}

export class SqlClientError extends Error {}

/** Buyuk dosyayi bellege almadan satir satir donusturur. */
async function* rewriteLines(
  sourcePath: string,
  rewrite: (line: string) => string,
  head = "",
): AsyncGenerator<Buffer> {
  if (head) yield Buffer.from(head, "latin1");
  // latin1: her bayt tek karaktere birebir eslenir; ikili veri bozulmaz.
  let pending: string[] = [];
  for await (const chunk of fsSync.createReadStream(sourcePath, { highWaterMark: 1 << 20 })) {
    const lines = (chunk as Buffer).toString("latin1").split("\n");
    if (lines.length === 1) {
      pending.push(lines[0]);
      continue;
    }
    lines[0] = pending.join("") + lines[0];
    pending = [lines.pop()!];
    yield Buffer.from(lines.map((line) => `${rewrite(line)}\n`).join(""), "latin1");
  }
  const last = pending.join("");
  if (last) yield Buffer.from(rewrite(last), "latin1");
}

async function runClient(
  command: string,
  args: string[],
  secretEnv: Record<string, string>,
  input: AsyncGenerator<Buffer>,
  timeoutMs: number,
): Promise<string> {
  // Panelin sirlari (DATABASE_URL, SESSION_SECRET...) alt surece GECMEZ.
  const child = spawn(command, args, {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, ...secretEnv },
    stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-64 * 1024);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  try {
    // Istemci ilk hatada kapanir; kalan veriyi yazarken gelen EPIPE beklenen
    // sonuctur, gercek sebep cikis kodu ve stderr'dedir. Dosya OKUMA hatasi
    // ise yutulamaz: yarim veri "basarili" gorunurdu.
    const [code, written] = await Promise.all([
      exited,
      pipeline(Readable.from(input), child.stdin).then(
        () => null,
        (err: NodeJS.ErrnoException) => err,
      ),
    ]);
    if (timedOut) {
      throw new SqlClientError(`${Math.round(timeoutMs / 1000)} saniyede tamamlanmadı ve durduruldu.`);
    }
    if (code !== 0 || written) {
      const detail = stderr.trim().split("\n").slice(-5).join(" ");
      throw new SqlClientError(detail || written?.message || `istemci ${code} koduyla çıktı`);
    }
    return stderr;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

/**
 * MariaDB dokumlerindeki `DEFINER=eski_kullanici@sunucu` ibaresi.
 *
 * Yalnizca mysqldump/phpMyAdmin'in urettigi satir BASI kaliplari eslenir.
 * Kalibi atlatan bir satir yetki
 * kazandirmaz: hesabin baska bir DEFINER atama yetkisi yoktur, MariaDB reddeder.
 */
const DEFINER =
  /^(CREATE (?:OR REPLACE )?(?:ALGORITHM=\w+ )?|\/\*![0-9]+ (?:CREATE\*\/ \/\*![0-9]+ )?)DEFINER\s*=\s*(?:`[^`]*`|'[^']*'|\w+)@(?:`[^`]*`|'[^']*'|[\w.%-]+) ?/i;

/**
 * DEFINER ibaresini yalnizca SQL TANIMINDAN siler.
 *
 * Ayni metin cok satirli bir metin degerinin icinde de gecebilir; orada
 * musterinin VERISIDIR ve degismemelidir. Bu yuzden satirin bir metin ya da
 * yorum icinde baslayip baslamadigi izlenir. (`/*!` MariaDB'de yorum degil,
 * calistirilan SQL'dir.)
 */
function definerStripper(): (line: string) => string {
  let open: "'" | '"' | "`" | "*/" | null = null;
  return (line) => {
    const result = open === null ? line.replace(DEFINER, "$1") : line;
    let at = 0;
    while (at < line.length) {
      if (open === null) {
        const token = /['"`#]|--(?=\s|$)|\/\*(?!M?!)/g;
        token.lastIndex = at;
        const found = token.exec(line);
        if (!found || found[0] === "#" || found[0] === "--") break;
        open = found[0] === "/*" ? "*/" : (found[0] as "'" | '"' | "`");
        at = token.lastIndex;
      } else {
        const close: RegExp = open === "*/" ? /\*\//g : open === "`" ? /`/g : open === "'" ? /\\.|'/g : /\\.|"/g;
        close.lastIndex = at;
        const found = close.exec(line);
        if (!found) break;
        at = close.lastIndex;
        if (found[0] === open) open = null;
      }
    }
    return result;
  };
}

export function runMysqlFile(run: SqlRun, options: { dropDefiners?: boolean } = {}): Promise<string> {
  const { host, port } = mysqlConnection();
  const rewrite = options.dropDefiners ? definerStripper() : (line: string) => line;
  // stdin ile toplu kip: ilk SQL hatasinda durur ve sifirdan farkli kodla cikar.
  return runClient(
    "mysql",
    ["-h", host, "-P", String(port), "-u", run.user, "--sandbox", "--local-infile=0", run.database],
    { MYSQL_PWD: run.password },
    rewriteLines(run.sourcePath, rewrite),
    run.timeoutMs,
  );
}

export function runPostgresFile(run: SqlRun): Promise<string> {
  const { host, port } = postgresConnection();
  const psql = psqlBinary();
  if (!fsSync.existsSync(psql)) throw new SqlClientError("psql bulunamadı (PostgreSQL istemcisi).");
  // pg_dump kendi `\restrict` satirini yazar. Bizimki zaten acik oldugundan
  // o cift ayiklanir; bizim rastgele anahtarimizi dosya bilemez. Acilis satiri
  // yalnizca dokumun basinda, ilk SQL'den ONCE aranir: ayni metin bir
  // fonksiyon govdesinde de gecebilir ve orada icerik sayilir.
  let dumpKey: string | null = null;
  let inHeader = true;
  const rewrite = (line: string): string => {
    if (inHeader) {
      const opening = /^\\restrict ([A-Za-z0-9]+)\s*$/.exec(line);
      if (opening) {
        dumpKey = opening[1];
        inHeader = false;
        return "";
      }
      if (line.trim() !== "" && !line.startsWith("--")) inHeader = false;
      return line;
    }
    return dumpKey !== null && line.trimEnd() === `\\unrestrict ${dumpKey}` ? "" : line;
  };
  return runClient(
    psql,
    ["-X", "-q", "-h", host, "-p", String(port), "-U", run.user, "-d", run.database, "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { PGPASSWORD: run.password },
    rewriteLines(run.sourcePath, rewrite, `\\restrict ${crypto.randomBytes(24).toString("hex")}\n`),
    run.timeoutMs,
  );
}

/** Panelin yonetici hesabi. Musteriden gelen SQL ASLA bununla calistirilmaz. */
export function adminCredentials(engine: "postgres" | "mysql"): { user: string; password: string } {
  if (engine === "postgres") {
    const url = new URL(env.DATABASE_URL);
    return { user: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
  }
  const password = process.env.MYSQL_ADMIN_PASSWORD ?? "";
  if (!password) throw new SqlClientError("MYSQL_ADMIN_PASSWORD tanımlı değil.");
  return { user: process.env.MYSQL_ADMIN_USER ?? "root", password };
}

/** Verilen veritabanina yonetici olarak baglanir, isi yapar, kapatir. */
export async function withPostgresAdmin<T>(
  database: string,
  fn: (client: pgModule.Client) => Promise<T>,
): Promise<T> {
  const { host, port } = postgresConnection();
  const client = new pgModule.Client({ host, port, database, ...adminCredentials("postgres") });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}
