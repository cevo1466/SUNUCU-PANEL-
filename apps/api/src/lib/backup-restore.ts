import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import { stageDatabase, type DatabaseStage } from "./stage-database.js";
import { assertValidDomainName, domainRootPath, VHOSTS_ROOT } from "./domain.js";
import { sha256File } from "./backup-verify.js";
import { BACKUP_ROOT, localTarget } from "./backup-storage.js";
import type { BackupManifest } from "./backup-snapshot.js";
import { BackupError } from "./backup-snapshot.js";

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
 * Önizleme planRestore çağrısıdır. HTTP katmanı geri yükleme öncesi domain adını doğrular.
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
  recovery_databases: Record<string,string>;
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
  const stamp = randomUUID();
  const quarantine = path.join(VHOSTS_ROOT.resolved, `.studio-panel-trash`, `restore-${stamp}`);

  const stages: DatabaseStage[] = [];
  const active: DatabaseStage[] = [];
  const recovery_databases: Record<string,string> = {};
  const databases_restored: string[] = [];
  let quarantined = false;
  let switched = false;
  const run = await pg.query(
    "INSERT INTO backup_runs(domain_name,kind,archive_name,status) VALUES ($1,'domain',$2,'running') RETURNING id",
    [domainName, "RESTORE:" + stored.name]);
  try {
    await execFileAsync("tar", ["-xzf", stored.absolutePath, "-C", work]);
    const extracted = path.join(work, domainName);
    const manifest = await readManifest(path.join(work, "_studio-panel/manifest.json"));
    if (manifest.domain_name !== domainName ||
        JSON.stringify(manifest) !== JSON.stringify(await readManifest(stored.manifestPath)) ||
        !(await fs.lstat(extracted)).isDirectory() || await countFiles(extracted) !== manifest.file_count)
      throw new BackupError("Arşiv içeriği doğrulanamadı.", 422);

    if (options.restoreDatabases) {
      for (const db of manifest.databases) {
        const owned = await pg.query(
          "SELECT p.db_user FROM panel_databases p JOIN domains d ON d.id=p.domain_id WHERE d.domain_name=$1 AND p.engine=$2 AND p.db_name=$3",
          [domainName, db.engine, db.name]);
        const dump = path.join(work, db.dump);
        const part = manifest.parts.find(p => p.path === db.dump);
        if (!owned.rowCount || !part || db.dump !== "_studio-panel/db-" + db.engine + "-" + db.name + ".sql" ||
            await sha256File(dump) !== part.sha256)
          throw new BackupError("Veritabanı eşleşmedi veya döküm bozuk: " + db.name, 422);
        const stage = await stageDatabase(db.engine, dump, { name: db.name, owner: owned.rows[0].db_user });
        stages.push(stage);
        const key = db.engine + ":" + db.name;
        databases_restored.push(key);
        recovery_databases[key] = stage.recovery;
      }
    }
    const detail = JSON.stringify({ action: "restore", quarantine, recovery_databases });
    await pg.query("UPDATE backup_runs SET manifest=$1 WHERE id=$2", [detail, run.rows[0].id]);
    await fs.mkdir(path.dirname(quarantine), { recursive: true, mode: 0o700 });
    for (const stage of stages) {
      await stage.activate();
      active.push(stage);
    }
    if (fsSync.existsSync(targetDir)) {
      await fs.rename(targetDir, quarantine);
      quarantined = true;
    }
    await fs.rename(extracted, targetDir);
    switched = true;
    await pg.query("UPDATE backup_runs SET status='ok', finished_at=NOW() WHERE id=$1", [run.rows[0].id]);
    return { ...plan, restored: true, quarantine_dir: quarantine, recovery_databases,
      databases_restored, databases_failed: [] };
  } catch (error) {
    const failed: string[] = [];
    if (switched) await fs.rename(targetDir, path.join(work, domainName)).catch(() => failed.push(targetDir));
    if (quarantined) await fs.rename(quarantine, targetDir).catch(() => failed.push(quarantine));
    for (const stage of active.reverse()) await stage.undo().catch(() => failed.push(stage.recovery));
    const message = failed.length ? "Kısmi geri dönüş. Yönetici kontrolü gerekli: " + failed.join(", ")
      : "Geri yükleme tamamlanamadı. Canlı dizin ve veritabanlarını kontrol edin.";
    await pg.query("UPDATE backup_runs SET status='failed', error=$1, finished_at=NOW() WHERE id=$2",
      [message, run.rows[0].id]).catch(console.error);
    console.error("Restore failed", error);
    throw failed.length || !(error instanceof BackupError) ? new BackupError(message, failed.length ? 500 : 409) : error;
  } finally {
    for (const stage of stages) await stage.close().catch(console.error);
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
