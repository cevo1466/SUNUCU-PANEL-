import type { Pool } from "pg";
import { env } from "../env.js";
import type { BackupManifest } from "./backup-snapshot.js";
import { localTarget, rotateBackups, type StoredBackup } from "./backup-storage.js";

type Db = Pick<Pool, "query">;
export interface FinishedBackup {
  stored: StoredBackup;
  manifest: BackupManifest;
}

/** Yedeği alır, backup_runs'a yazar ve eski sürümleri temizler. */
export async function recordBackup(
  pg: Db,
  scope: string,
  kind: BackupManifest["kind"],
  create: () => Promise<FinishedBackup>,
): Promise<FinishedBackup> {
  const { rows } = await pg.query<{ id: number }>(
    `INSERT INTO backup_runs (domain_name, kind, archive_name, status)
     VALUES ($1, $2, '(devam ediyor)', 'running') RETURNING id`,
    [scope, kind],
  );
  try {
    const result = await create();
    await pg.query(
      `UPDATE backup_runs SET archive_name = $1, size_bytes = $2, manifest = $3, status = 'ok', finished_at = NOW()
        WHERE id = $4`,
      [result.stored.name, result.stored.sizeBytes, JSON.stringify(result.manifest), rows[0].id],
    );
    const verified = await pg.query<{ archive_name: string }>(
      "SELECT archive_name FROM backup_runs WHERE domain_name = $1 AND verify_status = 'ok'",
      [scope],
    );
    await rotateBackups(scope, env.BACKUP_KEEP, new Set(verified.rows.map((row) => row.archive_name)));
    return result;
  } catch (err) {
    await pg.query("UPDATE backup_runs SET status = 'failed', error = $1, finished_at = NOW() WHERE id = $2", [
      (err as Error).message,
      rows[0].id,
    ]);
    throw err;
  }
}

/** Yerelde duran sürümler, doğrulama ve dış kopya durumlarıyla; en yeni önce. */
export async function listRecorded(pg: Db, scope: string) {
  const { rows } = await pg.query<{
    archive_name: string;
    verify_status: "ok" | "failed" | null;
    offsite_status: "running" | "ok" | "failed" | null;
    manifest: BackupManifest | null;
  }>("SELECT archive_name, verify_status, offsite_status, manifest FROM backup_runs WHERE domain_name = $1", [scope]);
  const runs = new Map(rows.map((row) => [row.archive_name, row]));
  return (await localTarget.list(scope)).map((backup) => {
    const run = runs.get(backup.name);
    return {
      name: backup.name,
      size_bytes: backup.sizeBytes,
      created_at: new Date(backup.createdAtMs).toISOString(),
      content: run?.manifest?.parts?.[0]?.note ?? null,
      verify_status: run?.verify_status ?? null,
      offsite_status: run?.offsite_status ?? null,
    };
  });
}
