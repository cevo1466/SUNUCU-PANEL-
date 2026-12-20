import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "pg";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { env } from "../env.js";
import { assertValidIdentifier } from "./databases.js";
import { psqlBinary } from "./backup-pg.js";

const exec = promisify(execFile);

export interface DatabaseStage {
  original: string;
  recovery: string;
  activate(): Promise<void>;
  undo(): Promise<void>;
  close(): Promise<void>;
}

// Only the newly generated staging database may be discarded. Old data stays
// available after a successful switch, even across a panel restart.
export async function stageDatabase(engine: string, dump: string, target?: { name: string; owner: string }): Promise<DatabaseStage> {
  const token = randomBytes(12).toString("hex");
  const staged = "sp_stage_" + token;
  const recovery = "sp_old_" + token;
  const original = target?.name ?? "";
  if (target) {
    assertValidIdentifier(original, "Veritabanı");
    assertValidIdentifier(target.owner, "Kullanıcı");
  }
  if (engine === "postgres") {
    const url = new URL(env.DATABASE_URL);
    if (original && original === decodeURIComponent(url.pathname.slice(1))) throw Error("Panel veritabanı değiştirilemez.");
    const admin = new Client({ connectionString: env.DATABASE_URL });
    await admin.connect();
    const run = (sql: string) => admin.query(sql);
    let created = false;
    const close = async () => {
      try { if (created) await run('DROP DATABASE IF EXISTS "' + staged + '"'); }
      finally { await admin.end(); }
    };
    try {
      await run('CREATE DATABASE "' + staged + '"' + (target ? ' OWNER "' + target.owner + '"' : ""));
      created = true;
      await exec(psqlBinary(), ["-X", "-q", "-h", url.hostname, "-p", url.port || "5432", "-U",
        decodeURIComponent(url.username), "-d", staged, "-v", "ON_ERROR_STOP=1", "-f", dump], {
        env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) }, timeout: 300_000,
      });
    } catch (error) { await close(); throw error; }

    // Both renames share one transaction. PostgreSQL rejects a busy target
    // without disconnecting a site's active requests.
    const swap = async (source: string, destination: string) => {
      if (!target) throw Error("Doğrulama veritabanı yayınlanamaz.");
      await run("BEGIN");
      try {
        await run("SET LOCAL lock_timeout = '5s'");
        await run('ALTER DATABASE "' + original + '" RENAME TO "' + destination + '"');
        await run('ALTER DATABASE "' + source + '" RENAME TO "' + original + '"');
        await run("COMMIT");
      } catch (error) { await run("ROLLBACK"); throw error; }
    };
    return { original, recovery, activate: () => swap(staged, recovery), undo: () => swap(recovery, staged), close };
  }

  if (engine !== "mysql") throw Error("Bilinmeyen veritabanı motoru");
  const host = process.env.MYSQL_HOST || "127.0.0.1";
  const port = process.env.MYSQL_PORT || "3306";
  const user = process.env.MYSQL_ADMIN_USER || "root";
  const password = process.env.MYSQL_ADMIN_PASSWORD;
  if (!password) throw Error("MYSQL_ADMIN_PASSWORD gerekli.");
  const db = await mysql.createConnection({ host, port: Number(port), user, password });
  const query = (sql: string) => db.query(sql);
  const quote = mysql.escapeId;
  let created = false;
  const close = async () => {
    try { if (created) await query("DROP DATABASE IF EXISTS " + quote(staged)); }
    finally { await db.end(); }
  };
  try {
    await query("CREATE DATABASE " + quote(staged) + " CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    created = true;
    await exec("mysql", ["-h", host, "-P", port, "-u", user, "--abort-source-on-error", staged, "-e", "SOURCE " + dump],
      { env: { ...process.env, MYSQL_PWD: password }, timeout: 300_000 });
    const tables = async (name: string) => {
      const [rows] = await db.query<RowDataPacket[]>("SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=?", [name]);
      const [extra] = await db.query<RowDataPacket[]>(
        "SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=? UNION ALL SELECT 1 FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=? UNION ALL SELECT 1 FROM information_schema.EVENTS WHERE EVENT_SCHEMA=?",
        [name, name, name]);
      if (extra.length || rows.some(row => row.ENGINE !== "InnoDB")) {
        throw Error("Otomatik MariaDB geçişi yalnızca tetikleyicisiz, yordam ve görünüm içermeyen InnoDB şemalarını destekler.");
      }
      return rows.map(r => mysql.escapeId(r.TABLE_NAME, true));
    };
    const before = target ? await tables(original) : [];
    const after = target ? await tables(staged) : [];
    if (target) {
      await query("SET SESSION lock_wait_timeout=5");
      await query("CREATE DATABASE " + quote(recovery));
    }
    const move = (names: string[], from: string, to: string) =>
      names.map(n => quote(from) + "." + n + " TO " + quote(to) + "." + n);
    const rename = async (parts: string[]) => {
      if (!target) throw Error("Doğrulama veritabanı yayınlanamaz.");
      if (parts.length) await query("RENAME TABLE " + parts.join(", "));
    };
    return {
      original, recovery,
      activate: () => rename([...move(before, original, recovery), ...move(after, staged, original)]),
      undo: () => rename([...move(after, original, staged), ...move(before, recovery, original)]),
      close,
    };
  } catch (error) { await close(); throw error; }
}
