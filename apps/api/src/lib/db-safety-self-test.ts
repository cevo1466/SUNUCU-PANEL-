import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import pgModule from "pg";
import type { Pool } from "pg";
import { env } from "../env.js";
import { restoreBackup } from "./backup-restore.js";
import { createDomainSnapshot } from "./backup-snapshot.js";
import { BACKUP_ROOT } from "./backup-storage.js";
import { verifyBackup } from "./backup-verify.js";
import {
  DatabaseError,
  createDatabase,
  dropDatabasesForDomain,
  mysqlConnection,
  resetDatabasePassword,
  type CreatedDatabase,
  type DbEngine,
} from "./databases.js";
import { importSqlDump } from "./db-import.js";
import { domainRootPath } from "./domain.js";
import { isPortOpen } from "./net.js";

const execFileAsync = promisify(execFile);

/** Veritabanının KENDİ hesabıyla sorgu çalıştırır — müşterinin sitesi gibi. */
async function queryAsOwner(db: CreatedDatabase, sql: string): Promise<string[]> {
  const { db_name: database, db_user: user, engine } = db.row;
  const { host, port } = db.connection;
  if (engine === "postgres") {
    const client = new pgModule.Client({ host, port, user, password: db.password, database });
    await client.connect();
    try {
      const { rows } = await client.query({ text: sql, rowMode: "array" });
      return rows.map((row: unknown[]) => String(row[0]));
    } finally {
      await client.end();
    }
  }
  const mysql = await import("mysql2/promise");
  const connection = await mysql.createConnection({ host, port, user, password: db.password, database });
  try {
    const [rows] = await connection.query({ sql, rowsAsArray: true });
    return Array.isArray(rows) ? rows.map((row) => String((row as unknown[])[0])) : [];
  } finally {
    await connection.end();
  }
}

/**
 * SQL içe aktarma ve geri yükleme — gerçek PostgreSQL ve gerçek MariaDB ile.
 *
 * İki kural sınanır:
 *  1. Müşterinin yüklediği SQL yalnızca KENDİ veritabanının yetkisiyle çalışır;
 *     istemcinin kabuk komutları ve başka veritabanları kapalıdır.
 *  2. Geri yükleme bozuk bir dökümü "başarılı" saymaz ve canlı veriyi bozmaz.
 */
export async function runDbSafetySelfTest(pg: Pool): Promise<void> {
  const stamp = Date.now().toString(36);
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "db-safety-"));
  const engines: DbEngine[] = ["postgres"];
  const my = mysqlConnection();
  if (process.env.MYSQL_ADMIN_PASSWORD && (await isPortOpen(my.host, my.port))) engines.push("mysql");
  else console.log("  (MariaDB yok: MySQL içe aktarma/geri yükleme bu ortamda SINANMADI)");

  const { rows: users } = await pg.query<{ id: number }>(
    "INSERT INTO users (username, email, password_hash, role) VALUES ($1, $2, 'x', 'customer') RETURNING id",
    [`dbsafe${stamp}`, `dbsafe+${stamp}@example.invalid`],
  );
  const makeDomain = async (label: string) => {
    const name = `dbsafe-${label}-${stamp}.test.invalid`;
    await fs.mkdir(path.join(domainRootPath(name), "public"), { recursive: true });
    await fs.writeFile(path.join(domainRootPath(name), "public", "index.html"), "canli");
    const { rows } = await pg.query<{ id: number }>(
      "INSERT INTO domains (user_id, domain_name, directory_path) VALUES ($1, $2, $3) RETURNING id",
      [users[0].id, name, domainRootPath(name)],
    );
    return { id: rows[0].id, name };
  };
  const domains: Array<{ id: number; name: string }> = [];

  try {
    for (const engine of engines) {
      const own = await makeDomain(`${engine}-a`);
      const other = await makeDomain(`${engine}-b`);
      domains.push(own, other);
      const short = engine === "postgres" ? "p" : "m";
      const mine = await createDatabase(pg, {
        domainId: own.id, engine, dbName: `sa_${short}_${stamp}`, dbUser: `ua_${short}_${stamp}`,
      });
      const theirs = await createDatabase(pg, {
        domainId: other.id, engine, dbName: `sb_${short}_${stamp}`, dbUser: `ub_${short}_${stamp}`,
      });
      await queryAsOwner(theirs, "CREATE TABLE gizli (v VARCHAR(50))");
      await queryAsOwner(theirs, "INSERT INTO gizli VALUES ('B')");

      const importSql = async (sql: string) => {
        const file = path.join(work, "yukle.sql");
        await fs.writeFile(file, sql);
        return importSqlDump(mine.row, file);
      };
      const refused = (sql: string, why: string) =>
        assert.rejects(importSql(sql), (err: unknown) => err instanceof DatabaseError && err.status === 409, why);

      // --- Kabuk komutu ---
      const marker = path.join(work, `kabuk-${engine}`);
      await refused(`SELECT 1;\n\\! touch ${marker}\n`, `${engine}: \\! reddedilmeli`);
      if (engine === "mysql") await refused(`system touch ${marker}\n`, "mysql: system reddedilmeli");
      else {
        await refused(`COPY (SELECT 1) TO PROGRAM 'touch ${marker}';\n`, "postgres: COPY PROGRAM reddedilmeli");
        // Dökümün kendi \unrestrict satırı kısıtı kaldıramamalı.
        await refused(`\\restrict abc\n\\unrestrict abc\n\\! touch ${marker}\n`, "postgres: kısıt kaldırılamamalı");
      }
      assert.ok(!fsSync.existsSync(marker), `${engine}: içe aktarma sunucuda komut çalıştırdı`);

      // --- Başka veritabanı ---
      if (engine === "mysql") {
        await refused(`USE ${theirs.row.db_name};\nUPDATE gizli SET v='A';\n`, "mysql: başka veritabanı reddedilmeli");
        await refused("CREATE USER kacak@localhost;\n", "mysql: hesap açılamamalı");
      } else {
        await refused(`\\c ${new URL(env.DATABASE_URL).pathname.slice(1)}\nCREATE TABLE kacak (v int);\n`, "postgres: \\c reddedilmeli");
        await refused("RESET ROLE;\nCREATE ROLE kacak;\n", "postgres: rol açılamamalı");
      }
      assert.deepEqual(await queryAsOwner(theirs, "SELECT v FROM gizli"), ["B"], `${engine}: komşu veri değişti`);

      // --- Hatalı SQL başarılı görünmemeli ---
      await refused("CREATE TABLE yarim (v int);\nBOZUK SATIR;\n", `${engine}: hatalı SQL reddedilmeli`);
      await queryAsOwner(mine, "DROP TABLE IF EXISTS yarim");

      // --- Gerçek döküm: başka sunucudan gelmiş gibi ---
      const dump =
        engine === "mysql"
          ? [
              "/*M!999999\\- enable the sandbox mode */ ",
              "CREATE TABLE siparis (id INT PRIMARY KEY, notu TEXT);",
              "INSERT INTO siparis VALUES (1,'ş;\\nDEFINER=`x`@`y`'),(2,'b'),(3,'c');",
              "/*!50001 CREATE ALGORITHM=UNDEFINED */",
              "/*!50013 DEFINER=`eski_sunucu`@`%` SQL SECURITY DEFINER */",
              "/*!50001 VIEW `v_siparis` AS SELECT id FROM siparis */;",
              "DELIMITER ;;",
              "/*!50003 CREATE*/ /*!50017 DEFINER=`eski_sunucu`@`%`*/ /*!50003 TRIGGER t1 BEFORE INSERT ON siparis FOR EACH ROW BEGIN SET NEW.notu = 'tetik'; END */;;",
              "CREATE DEFINER=`eski_sunucu`@`%` PROCEDURE `say`() BEGIN SELECT COUNT(*) FROM siparis; END ;;",
              "DELIMITER ;",
              "",
            ].join("\n")
          : [
              "\\restrict pgdumpanahtari",
              "CREATE TABLE siparis (id int PRIMARY KEY, notu text);",
              "COPY siparis (id, notu) FROM stdin;",
              "1\tş;",
              "2\tb",
              "3\tc",
              "\\.",
              "CREATE VIEW v_siparis AS SELECT id FROM siparis;",
              "CREATE FUNCTION metin() RETURNS text LANGUAGE sql AS $$ SELECT '",
              "\\restrict govde",
              "'::text $$;",
              "\\unrestrict pgdumpanahtari",
              "",
            ].join("\n");
      const imported = await importSql(dump);
      assert.equal(imported.database, mine.row.db_name);
      // Müşterinin PAROLASI değişmemiş ve yüklenen nesneler ona ait olmalı.
      assert.deepEqual(await queryAsOwner(mine, "SELECT count(*) FROM v_siparis"), ["3"]);
      if (engine === "mysql") {
        assert.deepEqual(await queryAsOwner(mine, "SELECT notu FROM siparis WHERE id=1"), ["ş;\nDEFINER=`x`@`y`"]);
        await queryAsOwner(mine, "INSERT INTO siparis VALUES (4,'x')");
        assert.deepEqual(await queryAsOwner(mine, "SELECT notu FROM siparis WHERE id=4"), ["tetik"]);
        await queryAsOwner(mine, "DELETE FROM siparis WHERE id=4");
        await queryAsOwner(mine, "CALL say()");
      } else {
        await queryAsOwner(mine, "ALTER TABLE siparis ADD COLUMN sahibim int");
        const { rows } = await pg.query("SELECT rolname FROM pg_roles WHERE rolname LIKE 'sp_import_%'");
        assert.deepEqual(rows, [], "geçici içe aktarma rolü geride kaldı");
      }

      if (engine === "postgres") {
        // pg_dump'ın kısıt satırı olmayan (eski sürüm) dökümde de fonksiyon
        // gövdesindeki benzer satır komut sanılıp silinmemeli.
        await importSql("CREATE FUNCTION metin2() RETURNS text LANGUAGE sql AS $$ SELECT '\n\\restrict govde\n'::text $$;\n");
        for (const fn of ["metin", "metin2"]) {
          assert.deepEqual(await queryAsOwner(mine, `SELECT ${fn}()`), ["\n\\restrict govde\n"], `${fn}: metin içeriği değişti`);
        }
      } else {
        // DEFINER yalnız tanımdan silinir; çok satırlı metnin içindeki veri aynen
        // kalır. Yorumdaki tek tırnak metin başlangıcı sanılmamalı.
        const literal = "ilk 'a'\nCREATE DEFINER=`x`@`y` PROCEDURE p() SELECT 1;\nson";
        await importSql(
          `-- don't\n/* it's */\nCREATE TABLE metin (v TEXT);\nINSERT INTO metin VALUES ('${literal.replace(/'/g, "\\'")}');\n` +
            "CREATE DEFINER=`eski_sunucu`@`%` PROCEDURE `say2`() SELECT 1;\n",
        );
        assert.deepEqual(await queryAsOwner(mine, "SELECT v FROM metin"), [literal], "mysql: metin içeriği değişti");
        await queryAsOwner(mine, "CALL say2()");

        // İçe aktarma hesabı hazırlarken gelen parola sıfırlama kaybolmamalı.
        const adminConnection = await (await import("mysql2/promise")).createConnection({
          host: my.host, port: my.port,
          user: process.env.MYSQL_ADMIN_USER ?? "root", password: process.env.MYSQL_ADMIN_PASSWORD,
        });
        try {
          for (let round = 0; round < 15; round += 1) {
            let running = true;
            const importing = importSql("SELECT 1;\n").finally(() => { running = false; });
            while (running) {
              const [rows] = await adminConnection.query(`SHOW CREATE USER '${mine.row.db_user}'@'localhost'`);
              if (/ OR /.test(JSON.stringify(rows))) break;
            }
            const reset = await resetDatabasePassword(pg, mine.row);
            await importing.catch(() => {}); // hesap elinden alınan yükleme düşebilir
            mine.password = reset.password;
            await assert.doesNotReject(queryAsOwner(mine, "SELECT 1"), `mysql: sıfırlanan parola geri alındı (tur ${round})`);
          }
        } finally {
          await adminConnection.end();
        }
      }

      // --- Yedek + doğrulama ---
      const { stored } = await createDomainSnapshot(pg, own.name);
      const verified = await verifyBackup(stored);
      assert.equal(verified.ok, true, `${engine}: sağlam yedek doğrulanamadı: ${verified.error} ${JSON.stringify(verified.detail)}`);

      // --- Sağlam yedekten geri yükleme ---
      await queryAsOwner(mine, "DELETE FROM siparis");
      const good = await restoreBackup(pg, own.name, stored.name, { restoreDatabases: true });
      assert.deepEqual(good.databases_failed, [], `${engine}: sağlam yedek geri yüklenemedi`);
      assert.deepEqual(await queryAsOwner(mine, "SELECT count(*) FROM siparis"), ["3"]);
      await queryAsOwner(mine, "ALTER TABLE siparis ADD COLUMN geri int");

      // --- Veritabanı panel dışında silinmişse de yedekten dönebilmeli ---
      const engineAdmin = async (sql: string) => {
        if (engine === "postgres") return void (await pg.query(sql));
        const connection = await (await import("mysql2/promise")).createConnection({
          host: my.host, port: my.port,
          user: process.env.MYSQL_ADMIN_USER ?? "root", password: process.env.MYSQL_ADMIN_PASSWORD,
        });
        await connection.query(sql).finally(() => connection.end());
      };
      await engineAdmin(`DROP DATABASE ${mine.row.db_name}`);
      const recovered = await restoreBackup(pg, own.name, stored.name, { restoreDatabases: true });
      assert.deepEqual(recovered.databases_failed, [], `${engine}: silinmiş veritabanı geri yüklenemedi`);
      await queryAsOwner(mine, "ALTER TABLE siparis ADD COLUMN geri int");

      // --- Bozuk döküm: canlı veri yerinde kalmalı, sonuç "başarısız" olmalı ---
      const tree = await fs.mkdtemp(path.join(work, "arsiv-"));
      await execFileAsync("tar", ["-xzf", stored.absolutePath, "-C", tree]);
      const dumpFile = path.join(tree, "_studio-panel", `db-${engine}-${mine.row.db_name}.sql`);
      const broken = (await fs.readFile(dumpFile, "utf8")).replace(/^(INSERT INTO|COPY) /m, "BOZUK $1 ");
      await fs.writeFile(dumpFile, broken);
      await execFileAsync("tar", ["-czf", stored.absolutePath, "-C", tree, own.name, "_studio-panel"]);
      await queryAsOwner(mine, "UPDATE siparis SET geri = 7");

      const brokenVerify = await verifyBackup(stored);
      assert.equal(brokenVerify.detail.databases_failed.length, 1, `${engine}: bozuk döküm doğrulamadan geçti`);
      const bad = await restoreBackup(pg, own.name, stored.name, { restoreDatabases: true });
      assert.equal(bad.databases_failed.length, 1, `${engine}: bozuk döküm "geri yüklendi" sayıldı`);
      assert.deepEqual(bad.databases_restored, []);
      assert.deepEqual(
        await queryAsOwner(mine, "SELECT count(*) FROM siparis WHERE geri = 7"),
        ["3"],
        `${engine}: başarısız geri yükleme canlı veritabanını bozdu`,
      );
      const { rows: runs } = await pg.query<{ status: string }>(
        "SELECT status FROM backup_runs WHERE domain_name = $1 AND archive_name LIKE 'RESTORE:%' ORDER BY id",
        [own.name],
      );
      assert.deepEqual(runs.map((run) => run.status), ["ok", "ok", "failed"], "kısmi geri yükleme başarısız kaydedilmeli");
      console.log(`✓ ${engine}: SQL içe aktarma yetki sınırı + yedek/doğrulama/geri yükleme self-test geçti`);
    }
  } finally {
    for (const domain of domains) {
      await dropDatabasesForDomain(pg, domain.id).catch(() => {});
      await pg.query("DELETE FROM backup_runs WHERE domain_name = $1", [domain.name]).catch(() => {});
      await fs.rm(domainRootPath(domain.name), { recursive: true, force: true });
      await fs.rm(path.join(BACKUP_ROOT, domain.name), { recursive: true, force: true });
      await removeRestoreQuarantine(domain.name);
    }
    await pg.query("DELETE FROM users WHERE id = $1", [users[0].id]).catch(() => {});
    await fs.rm(work, { recursive: true, force: true });
  }
}

async function removeRestoreQuarantine(domainName: string): Promise<void> {
  const trash = path.join(path.dirname(domainRootPath(domainName)), ".studio-panel-trash");
  const names = await fs.readdir(trash).catch(() => [] as string[]);
  for (const name of names.filter((entry) => entry.startsWith(`${domainName}-restore-`))) {
    await fs.rm(path.join(trash, name), { recursive: true, force: true });
  }
}
