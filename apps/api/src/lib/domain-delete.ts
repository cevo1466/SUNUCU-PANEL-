import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { FastifyBaseLogger } from "fastify";
import type { Pool } from "pg";
import { env } from "../env.js";
import { dropDatabasesForDomain } from "./databases.js";
import { cleanupWindowsDatabasesForDomain, cleanupWindowsSitesForDomain } from "./hosting-platforms.js";
import { domainBackupPath, domainConfPath, domainRootPath, GENERATED_DIR, VHOSTS_ROOT } from "./domain.js";
import { applyPureFtpdReload, writePureFtpdPasswd } from "./ftp.js";
import { zoneFilePath } from "./localDns.js";
import { applyMailReload, writeDovecotUsers } from "./mail.js";
import { syncNode } from "./node-publishing.js";
import { redisCtl } from "./redis.js";
import { rootArgs } from "./root.js";
import { isIsolated, siteUserCtl } from "./site-user.js";

const execFileAsync = promisify(execFile);
const PENDING_DELETIONS_LOG = path.join(GENERATED_DIR, "pending-directory-deletions.jsonl");

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function recordPendingCleanup(domainName: string, targets: string[], errors: string[]) {
  await fs.mkdir(GENERATED_DIR, { recursive: true });
  await fs.appendFile(
    PENDING_DELETIONS_LOG,
    JSON.stringify({
      domain_name: domainName,
      targets,
      errors,
      recorded_at: new Date().toISOString(),
    }) + "\n",
    "utf8",
  );
}

/** Yetki ve onay denetimi çağıranındır (routes/domains.ts silme düğmesi, lib/migration.ts geri alma). */
export async function deleteDomain(pg: Pool, domain: { id: number; domain_name: string }, log: FastifyBaseLogger): Promise<{ code: number; error?: string; detail?: unknown; cleanup_status?: string } & Record<string, unknown>> {
  const id = domain.id;
  // Gerçek veritabanları HER ŞEYDEN ÖNCE düşürülür.
  //
  // Neden burada: ON DELETE CASCADE yalnızca panel_databases SATIRINI siler;
  // PostgreSQL/MySQL sunucusundaki gerçek veritabanı ve rol öksüz kalırdı.
  // Neden dizin karantinasından önce: bu adım başarısız olursa henüz hiçbir
  // şey yok edilmemiş olur, silme işlemi hiç başlamadan durur.
  // Neden transaction dışında: CREATE/DROP DATABASE transaction içinde
  // çalışamaz.
  const dbFailures = await dropDatabasesForDomain(pg, id);
  if (dbFailures.length > 0) {
    return { code: 500,
      error: "Alan adına bağlı veritabanları düşürülemedi, silme işlemi yapılmadı.",
      detail: dbFailures,
    };
  }
  try {
    await cleanupWindowsDatabasesForDomain(pg, id);
  } catch (err) {
    log.error({ err, domainId: id }, "Windows veritabanı temizlenemedi");
    return { code: 502, error: "SQL Server veritabanları temizlenemedi. Alan adı silinmedi." };
  }
  const windowsCleanupErrors = await cleanupWindowsSitesForDomain(pg, id);

  const { rows: placed } = await pg.query<{ server_id: number }>("SELECT server_id FROM apps WHERE domain_id = $1 AND server_id IS NOT NULL", [id]);
  const domainRoot = domainRootPath(domain.domain_name);
  const trashRoot = path.join(VHOSTS_ROOT.resolved, ".studio-panel-trash");
  const quarantinedRoot = path.join(
    trashRoot,
    `${domain.domain_name}-${crypto.randomUUID()}`,
  );
  let quarantined = false;
  const client = await pg.connect();

  try {
    // PostgreSQL rollback, fs.rm işlemini geri alamaz. Domain kökü bu yüzden
    // önce aynı filesystem içindeki karantinaya atomik taşınır; DB adımı
    // başarısız olursa eski yerine geri konabilir.
    if (await pathExists(domainRoot)) {
      await fs.mkdir(trashRoot, { recursive: true, mode: 0o700 });
      await fs.rename(domainRoot, quarantinedRoot);
      quarantined = true;
    }

    await client.query("BEGIN");
    // Silme, YETKILENDIRMEYLE AYNI KURALI kullanmak zorunda.
    //
    // BUG (2026-08-28'de e-posta self-test'i yakaladi): burada
    // `AND user_id = $2` vardi ve $2 admin'in kendi id'siydi. Rota zaten
    // `requireAdmin` ile korunuyor ve yukaridaki getOwnedDomain() admin
    // icin user_id filtresi UYGULAMIYOR — yani admin, bir MUSTERIYE
    // atanmis domaini silmeye yetkili sayiliyor ama DELETE hicbir satira
    // dokunmuyordu. Sonuc yalnizca "silinemedi" degildi:
    // dropDatabasesForDomain() bu noktadan ONCE ve transaction DISINDA
    // calisiyor, yani GERCEK VERITABANLARI ZATEN DUSURULMUS oluyordu;
    // ardindan transaction geri alinip kullaniciya yaniltici bir
    // "Domain bulunamadi." donuyordu. Domain duruyor, veritabanlari yok.
    // Musteri hesabi acilmis her domain bu durumdaydi.
    const { rows } = await client.query(
      `DELETE FROM domains WHERE id = $1 RETURNING domain_name, directory_path`,
      [id],
    );
    if (rows.length === 0) {
      await client.query("ROLLBACK");
      if (quarantined) {
        await fs.rename(quarantinedRoot, domainRoot);
        quarantined = false;
      }
      return { code: 404, error: "Alan adı bulunamadı." };
    }

    // ON DELETE CASCADE FTP satırlarını da kaldırır; üretilen kaynak dosya
    // aynı transaction görünümünden yenilenmezse silinen hesap giriş yapmaya
    // devam ederdi.
    await writePureFtpdPasswd(client, env.VHOSTS_ROOT);
    // Ayni gerekce e-posta icin de gecerli: ON DELETE CASCADE yalnizca
    // mail_accounts SATIRLARINI siler; uretilen dosya bu transaction'in
    // gorunumunden yenilenmezse SILINEN DOMAIN'IN POSTA KUTUSU IMAP'e
    // giris yapmaya devam ederdi.
    await writeDovecotUsers(client, env.VHOSTS_ROOT);
    await client.query("COMMIT");
    await applyPureFtpdReload();
    await applyMailReload();

    const cleanupTargets = [
      ...(quarantined ? [quarantinedRoot] : []),
      domainBackupPath(rows[0].domain_name),
      domainConfPath(rows[0].domain_name),
      zoneFilePath(rows[0].domain_name),
    ];
    const isolationErrors: string[] = [];
    if (isIsolated(rows[0].domain_name)) {
      // Site süreçlerini durdurur ve dosyaları panele devreder; yoksa
      // aşağıdaki silme başka bir kullanıcının dosyalarında takılırdı.
      await redisCtl(["remove", rows[0].domain_name]).catch((err: Error) => {
        isolationErrors.push(`Redis: ${err.message}`);
      });
      await siteUserCtl("remove", rows[0].domain_name, quarantinedRoot).catch((err: Error) => {
        isolationErrors.push(`site kullanıcısı: ${err.message}`);
      });
    }
    const cleanupResults = await Promise.allSettled(
      cleanupTargets.map((target) => fs.rm(target, { recursive: true, force: true })),
    );
    const cleanupErrors = cleanupResults.flatMap((result, index) =>
      result.status === "rejected"
        ? [`${cleanupTargets[index]}: ${String(result.reason)}`]
        : [],
    );
    cleanupErrors.push(...isolationErrors, ...windowsCleanupErrors);

    // Canlıya alınmış olabilecek /etc/nginx/conf.d/<domain>.conf, deploy-vhost.sh
    // gibi dar kapsamlı sudo kuralıyla (remove-vhost.sh) kaldırılır — reload
    // deploy-vhost.sh'te olduğu gibi burada da YAPILMAZ, operatör elle tetikler.
    try {
      await execFileAsync("sudo", rootArgs("remove-vhost.sh", rows[0].domain_name), { timeout: 15_000 });
    } catch (err) {
      const message =
        err && typeof err === "object" && "stderr" in err && (err as { stderr?: string }).stderr
          ? (err as { stderr: string }).stderr.trim()
          : (err as Error).message;
      cleanupErrors.push(`/etc/nginx/conf.d/${rows[0].domain_name}.conf: ${message}`);
    }
    for (const { server_id } of placed) await syncNode(pg, server_id);
    const cleanupStatus = cleanupErrors.length === 0 ? "completed" : "pending";
    if (cleanupErrors.length > 0) {
      await recordPendingCleanup(rows[0].domain_name, cleanupTargets, cleanupErrors);
      log.error({ cleanupErrors, domain: rows[0].domain_name }, "domain cleanup pending");
    }

    return {
      code: 200,
      ok: true,
      cleanup_status: cleanupStatus,
      directory_removal: cleanupStatus,
      directory_path: rows[0].directory_path,
      domain_root_path: domainRoot,
      data_removal: "completed",
      note:
        cleanupStatus === "completed"
          ? "Alan adı, dosyaları, hesapları, DNS kayıtları ve bu sunucudaki yedekleri silindi. Sunucu dışındaki yedekler duruyor."
          : "Domain kayıtları silindi; kalan dosya temizliği operatör kuyruğuna alındı.",
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (quarantined && (await pathExists(quarantinedRoot)) && !(await pathExists(domainRoot))) {
      await fs.rename(quarantinedRoot, domainRoot).catch((restoreError) => {
        log.fatal(
          { restoreError, domainRoot, quarantinedRoot },
          "domain quarantine restore failed",
        );
      });
    }
    throw err;
  } finally {
    client.release();
  }
}
