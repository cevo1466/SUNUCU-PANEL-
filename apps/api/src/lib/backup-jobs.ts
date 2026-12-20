import type { Pool } from "pg";
import { env } from "../env.js";
import { createDomainSnapshot, BackupError } from "./backup-snapshot.js";
import { withDomainLock } from "./domain-lock.js";
import { localTarget, rotateBackups } from "./backup-storage.js";
import { verifyBackup } from "./backup-verify.js";
import { copyRemote, remoteEnabled, verifyRemote } from "./remote-backup.js";

export async function runSnapshot(pg: Pool, name: string, domainId?: number) {
  return withDomainLock(name, async () => {
    const { rows: domains } = await pg.query("SELECT id FROM domains WHERE domain_name=$1", [name]);
    if (!domains.length || (domainId && domains[0].id !== domainId)) throw new BackupError("Domain bulunamadı.", 404);
    const { rows } = await pg.query("INSERT INTO backup_runs(domain_name,kind,archive_name,status) VALUES($1,'domain','(devam ediyor)','running') RETURNING id", [name]);
    const id = rows[0].id;
    try {
      const { stored, manifest } = await createDomainSnapshot(pg, name);
      const warnings = [...manifest.warnings];
      if (remoteEnabled()) {
        try { await copyRemote(pg, domains[0].id, stored); }
        catch (err) {
          console.error("Remote copy failed", err);
          warnings.push("Yerel kopya alındı ancak uzak kopya doğrulanamadı.");
        }
      }
      const complete = !warnings.length;
      await pg.query("UPDATE backup_runs SET archive_name=$1,size_bytes=$2,manifest=$3,status=$4,finished_at=now() WHERE id=$5",
        [stored.name, stored.sizeBytes, JSON.stringify({ ...manifest, complete, warnings }), complete ? "ok" : "failed", id]);
      const verified = await pg.query("SELECT archive_name FROM backup_runs WHERE domain_name=$1 AND verify_status='ok'", [name]);
      // Failed or incomplete snapshots must never evict a good copy.
      const removed = complete ? await rotateBackups(name, Math.max(1, env.BACKUP_KEEP), new Set(verified.rows.map(r => r.archive_name))) : [];
      return { name: stored.name, size_bytes: stored.sizeBytes, created_at: new Date(stored.createdAtMs).toISOString(),
        complete, warnings, databases: manifest.databases.map(({ engine, name }) => ({ engine, name })), rotated_out: removed };
    } catch (error) {
      await pg.query("UPDATE backup_runs SET status='failed',error=$1,finished_at=now() WHERE id=$2", [(error as Error).message, id]);
      throw error;
    }
  });
}

export async function runVerification(pg: Pool, name: string, archive?: string) {
  return withDomainLock(name, async () => {
    const target = archive ? await localTarget.resolve(name, archive) : (await localTarget.list(name))[0];
    if (!target) throw new BackupError("Doğrulanacak yedek yok.", 404);
    const result = await verifyBackup(target);
    await pg.query("UPDATE backup_runs SET verified_at=now(),verify_status=$1,verify_error=$2,verify_detail=$3 WHERE domain_name=$4 AND archive_name=$5",
      [result.ok ? "ok" : "failed", result.error ?? null, JSON.stringify(result.detail), name, target.name]);
    return { name: target.name, ...result };
  });
}

// Only one worker owns the queue. A restarted worker reports interrupted jobs
// instead of replaying a partially completed action.
export async function drainJobs(pg: Pool) {
  const worker = await pg.connect();
  try {
    const lock = await worker.query("SELECT pg_try_advisory_lock(78242,1) AS acquired");
    if (!lock.rows[0].acquired) return;
    try {
      await worker.query("UPDATE panel_jobs SET state='failed',detail='İşlem kesildi. Sonucu kontrol edin.',finished_at=now() WHERE state='running'");
      for (;;) {
        const { rows: [job] } = await worker.query("UPDATE panel_jobs SET state='running' WHERE id=(SELECT id FROM panel_jobs WHERE state='queued' ORDER BY id LIMIT 1) RETURNING *");
        if (!job) break;
        let state = "ok", detail = "";
        try {
          const allowed = await worker.query("SELECT 1 FROM domains d JOIN users u ON u.id=$1 WHERE d.id=$2 AND d.domain_name=$3 AND (u.role='admin' OR (d.user_id=u.id AND $4 <> 'remote'))",
            [job.actor, job.domain_id, job.domain_name, job.task]);
          if (!allowed.rowCount) throw new Error("Domain değişti");
          if (job.task === "snapshot") {
            const result = await runSnapshot(pg, job.domain_name, job.domain_id);
            if (!result.complete) state = "partial";
            detail = [result.name, ...result.warnings].join(" · ");
          } else if (job.task === "remote") {
            await withDomainLock(job.domain_name, () => verifyRemote(pg, job.domain_id, job.archive));
            detail = job.archive;
          } else {
            const result = await runVerification(pg, job.domain_name, job.archive);
            if (!result.ok) state = "failed";
            detail = result.error ?? result.name;
          }
        } catch (err) {
          console.error("Backup job", job.id, err);
          state = "failed";
          detail = err instanceof BackupError ? err.message : "İşlem tamamlanamadı. Panel günlüğünü kontrol edin.";
        }
        await worker.query("UPDATE panel_jobs SET state=$1,detail=$2,finished_at=now() WHERE id=$3", [state, detail, job.id]);
      }
    } finally { await worker.query("SELECT pg_advisory_unlock(78242,1)"); }
  } finally { worker.release(); }
}
