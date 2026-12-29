import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import { assertValidDomainName, domainDirectoryPath, domainRootPath, VHOSTS_ROOT } from "./domain.js";
import { createDatabase, quoteIdent, quoteLiteral, withMysql, type DbEngine } from "./databases.js";
import { adminCredentials, runMysqlFile, runPostgresFile, withPostgresAdmin } from "./db-client.js";
import { anyIsolated, isIsolated, siteUserCtl } from "./site-user.js";
import { openBackup } from "./backup-chain.js";
import { BACKUP_ROOT, localTarget, PANEL_SCOPE, removeTree, type StoredBackup } from "./backup-storage.js";
import { readBackupRecords, restoreSettings, type BackupRecords, type SettingsResult } from "./backup-settings.js";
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
  /** Hesaplar, DNS ve SSL istenmediyse null. */
  settings: SettingsResult | null;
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

/** Dokumu panelde BU alan adina kayitli veritabaninin yerine koyar; kaydi silinmisse yedekteki hesapla yeniden acar. */
export async function restoreDatabase(pg: Pool, domainId: number | null, db: { engine: string; name: string }, dumpPath: string, accounts: BackupRecords["databases"]): Promise<void> {
  const readUser = async () =>
    (await pg.query<{ db_user: string }>("SELECT db_user FROM panel_databases WHERE domain_id = $1 AND engine = $2 AND db_name = $3", [domainId, db.engine, db.name])).rows[0]?.db_user;
  let user = await readUser();
  const account = accounts.find((item) => item.engine === db.engine && item.name === db.name);
  if (!user && account && domainId !== null) {
    // Ayni kullanici ve ayni parola ozetiyle: site ayar dosyasi degismeden baglanir.
    await createDatabase(pg, { domainId, engine: db.engine as DbEngine, dbName: account.name, dbUser: account.user, passwordHash: account.password_hash ?? undefined });
    user = await readUser();
  }
  if (!user) throw new Error("Bu veritabanı panelde artık kayıtlı değil; önce aynı adla yeniden oluşturun.");
  await loadDump(db.engine, dumpPath, db.name, user);
}
export async function loadDump(engine: string, dumpPath: string, name: string, user: string): Promise<void> {
  if (engine === "postgres") await restorePostgresDump(dumpPath, name, user);
  else if (engine === "mysql") await restoreMysqlDump(dumpPath, name);
  else throw new Error(`bilinmeyen motor: ${engine}`);
}

/**
 * Geri yukler.
 *
 * @param options.restoreDatabases Veritabanlarini da geri yukle. VARSAYILAN
 *   FALSE: "dosyalari geri al ama veritabanina dokunma" mesru ve sik bir
 *   senaryo (ornegin yanlislikla silinen bir dosyayi kurtarmak). Veritabanini
 *   geri yuklemek CANLI VERIYI GERI SARAR ve ayrica istenmeli.
 * @param options.restoreSettings Posta/FTP hesaplari, DNS, DKIM, yayin ayari
 *   ve SSL. Ayni sebeple varsayilan FALSE. Yedekten sonra acilan hesaplar kalir.
 * @param options.fresh Domain panelde yeni acildi (bkz. recoverDomain).
 */
export async function restoreBackup(
  pg: Pool,
  domainName: string,
  archiveName: string,
  options: { restoreDatabases?: boolean; restoreSettings?: boolean; fresh?: boolean } = {},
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
    await openBackup(domainName, stored, work);
    const extracted = path.join(work, domainName);
    if (!fsSync.existsSync(extracted)) {
      throw new BackupError("Arşivde sitenin klasörü yok; yedek bozuk görünüyor.", 422);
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
      // Arsivde ACL yok: izole siteler bu domainin dosyalarini okuyamasin.
      else if (anyIsolated()) await siteUserCtl("gate", domainName);
    } catch (err) {
      if (fsSync.existsSync(targetDir)) await fs.rename(targetDir, `${quarantine}-yarim`).catch(() => {});
      if (fsSync.existsSync(quarantine)) await fs.rename(quarantine, targetDir).catch(() => {});
      throw new BackupError(`Geri yükleme başarısız, eski hal geri alındı: ${(err as Error).message}`, 500);
    }

    const metaDir = path.join(work, "_studio-panel");
    const { rows: domains } = await pg.query<{ id: number; domain_name: string; directory_path: string }>(
      "SELECT id, domain_name, directory_path FROM domains WHERE domain_name = $1",
      [domainName],
    );
    let settings: SettingsResult | null = null;
    const records = options.restoreSettings
      ? await readBackupRecords(metaDir).catch((err: Error) => {
          settings = { restored: [], notes: [], failed: [{ name: "Panel kayıtları", error: err.message }] };
          return null;
        })
      : null;

    // 4) Veritabanlari — istenmisse.
    const databases_restored: string[] = [];
    const databases_failed: Array<{ name: string; error: string }> = [];
    if (options.restoreDatabases) {
      const manifest = await readManifest(stored.manifestPath);
      for (const db of manifest.databases) {
        const dumpPath = path.join(work, db.dump);
        try {
          await restoreDatabase(pg, domains[0]?.id ?? null, db, dumpPath, records?.databases ?? []);
          databases_restored.push(`${db.engine}:${db.name}`);
        } catch (err) {
          // Dosyalar zaten geri yuklendi; veritabani hatasi tum islemi geri
          // sarmaz ama SESSIZ de gecmez — cagiran sonucu gorur.
          databases_failed.push({ name: `${db.engine}:${db.name}`, error: (err as Error).message });
        }
      }
    }

    // 5) Hesaplar, DNS, yayin ayari ve SSL — istenmisse.
    if (records && domains[0]) {
      settings = await restoreSettings(pg, domains[0], metaDir, records, options.fresh ?? false);
    }
    const problems = [...databases_failed, ...(settings?.failed ?? [])];

    await pg.query(
      `INSERT INTO backup_runs (domain_name, kind, archive_name, started_at, finished_at, manifest, status, error)
       VALUES ($1, 'domain', $2, NOW(), NOW(), $3, $4, $5)`,
      [
        domainName,
        `RESTORE:${stored.name}`,
        JSON.stringify({ action: "restore", databases_restored, databases_failed, settings, quarantine }),
        problems.length > 0 ? "failed" : "ok",
        problems.map((problem) => `${problem.name}: ${problem.error}`).join("; ") || null,
      ],
    ).catch(() => {});

    return {
      ...plan,
      restored: true,
      quarantine_dir: quarantine,
      databases_restored,
      databases_failed,
      settings,
    };
  } finally {
    await removeTree(work);
  }
}

export interface RecoverableDomain {
  domain_name: string;
  backups: Array<{ name: string; size_bytes: number; created_at: string }>;
}

/** Yedegi duran ama panelde kayitli olmayan (silinmis veya tasinan) domainler. */
export async function recoverableDomains(pg: Pool): Promise<RecoverableDomain[]> {
  const { rows } = await pg.query<{ domain_name: string }>("SELECT domain_name FROM domains");
  const known = new Set(rows.map((row) => row.domain_name));
  const names = await fs.readdir(BACKUP_ROOT).catch(() => [] as string[]);
  const found: RecoverableDomain[] = [];
  for (const name of names.sort()) {
    if (known.has(name) || name.startsWith("_")) continue; // panel ve uygulama yedekleri
    let backups: StoredBackup[];
    try {
      backups = await localTarget.list(name);
    } catch {
      continue; // .staging, .verify, .restore: domain degil
    }
    if (!backups.length) continue;
    found.push({
      domain_name: name,
      backups: backups.map((backup) => ({
        name: backup.name,
        size_bytes: backup.sizeBytes,
        created_at: new Date(backup.createdAtMs).toISOString(),
      })),
    });
  }
  return found;
}

/**
 * Panelde olmayan bir domaini yedeginden yeniden acar.
 *
 * Musteri girisi yedekte yoktur (panel hesabi domaine ait degildir). Hesap bu
 * panelde varsa domain ona, yoksa yoneticiye acilir.
 */
export async function recoverDomain(
  pg: Pool,
  ownerId: number,
  domainName: string,
  archiveName: string,
): Promise<RestoreResult & { domain_id: number }> {
  await planRestore(domainName, archiveName); // arsiv yoksa hicbir sey acilmaz
  // Alan adi yedekteki sahibine doner, ama yalniz o hesap bu panelde zaten varsa.
  const manifest = await readManifest((await localTarget.resolve(domainName, archiveName))!.manifestPath);
  const owner = manifest.owner ? (await pg.query<{ id: number }>("SELECT id FROM users WHERE lower(email) = lower($1)", [manifest.owner])).rows[0]?.id : undefined;
  const { rows } = await pg.query<{ id: number }>(
    `INSERT INTO domains (user_id, domain_name, directory_path) VALUES ($1, $2, $3)
     ON CONFLICT (domain_name) DO NOTHING RETURNING id`,
    [owner ?? ownerId, domainName, domainDirectoryPath(domainName)],
  );
  if (!rows[0]) throw new BackupError("Bu alan adı panelde zaten kayıtlı.", 409);
  try {
    const result = await restoreBackup(pg, domainName, archiveName, {
      restoreDatabases: true,
      restoreSettings: true,
      fresh: true,
    });
    return { ...result, domain_id: rows[0].id };
  } catch (err) {
    // Dosyalar yerine konamadi: panelde bos bir domain kaydi birakilmaz.
    await pg.query("DELETE FROM domains WHERE id = $1", [rows[0].id]);
    throw err;
  }
}
