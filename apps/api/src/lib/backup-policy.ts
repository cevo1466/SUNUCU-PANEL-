import fsSync from "node:fs";
import type { Pool } from "pg";
import { z } from "zod";
import { env } from "../env.js";
import { createDomainSnapshot, type BackupManifest } from "./backup-snapshot.js";
import { BACKUP_ROOT, freeBytes, isIncremental, localTarget, PANEL_SCOPE, rotateBackups, withChains, type StoredBackup } from "./backup-storage.js";

/** Yedek planı: ne sıklıkta, tam mı artımlı mı, kaç sürüm. Zamanlayıcı saat başını 40 geçe bakar. */
type Db = Pick<Pool, "query">;
export const policySchema = z
  .object({
    mode: z.enum(["full", "incremental"]),
    full_every: z.number().int().min(2).max(31),
    keep: z.number().int().min(1).max(365).nullable(),
    frequency: z.enum(["off", "6h", "daily", "weekly"]),
    hour: z.number().int().min(0).max(23),
  })
  .strict();
export type BackupPolicy = z.infer<typeof policySchema>;
export const DEFAULT_SCOPE = "*";
const DEFAULT: BackupPolicy = { mode: "full", full_every: 7, keep: null, frequency: "daily", hour: 2 };
const COLUMNS = "scope, mode, full_every, keep, frequency, hour";

export async function readPolicies(pg: Db): Promise<Map<string, BackupPolicy>> {
  const { rows } = await pg.query<BackupPolicy & { scope: string }>(`SELECT ${COLUMNS} FROM backup_policies`);
  return new Map(rows.map(({ scope, ...policy }) => [scope, policy]));
}
export const policyFor = (policies: Map<string, BackupPolicy>, scope: string): BackupPolicy & { inherited: boolean } => {
  const own = policies.get(scope);
  return { ...(own ?? policies.get(DEFAULT_SCOPE) ?? DEFAULT), inherited: !own };
};
export const keepOf = (policy: BackupPolicy): number => policy.keep ?? env.BACKUP_KEEP;

/** `null`: alan adı yeniden varsayılan planı kullanır. */
export async function writePolicy(pg: Db, scope: string, policy: BackupPolicy | null): Promise<void> {
  if (!policy) return void (await pg.query("DELETE FROM backup_policies WHERE scope = $1", [scope]));
  await pg.query(
    `INSERT INTO backup_policies (${COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (scope) DO UPDATE SET mode = $2, full_every = $3, keep = $4, frequency = $5, hour = $6, updated_at = NOW()`,
    [scope, policy.mode, policy.full_every, policy.keep, policy.frequency, policy.hour],
  );
}

const HOUR = 3_600_000;
/** Planın `now` anından önceki son zamanı. */
export function lastSlot(policy: BackupPolicy, now: Date): Date | null {
  if (policy.frequency === "off") return null;
  const step = policy.frequency === "6h" ? 6 : 24;
  const slot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), policy.hour, 40));
  while (slot > now) slot.setTime(slot.getTime() - step * HOUR);
  while (slot.getTime() + step * HOUR <= now.getTime()) slot.setTime(slot.getTime() + step * HOUR);
  if (policy.frequency === "weekly") slot.setTime(slot.getTime() - slot.getUTCDay() * 24 * HOUR); // pazar
  return slot;
}
/** Sunucu o saatte kapalıysa yedek en çok üç saat gecikmeyle alınır; gün ortasında sürpriz yük olmaz. */
export function isDue(policy: BackupPolicy, now: Date, lastStart: Date | null): boolean {
  const slot = lastSlot(policy, now);
  return slot !== null && now.getTime() - slot.getTime() < 3 * HOUR && (lastStart === null || lastStart < slot);
}

/** Zamanı gelen siteler, uygulamalar ve panel ayarları. */
export async function dueScopes(pg: Db, now = new Date()): Promise<string[]> {
  const [policies, { rows }] = await Promise.all([
    readPolicies(pg),
    pg.query<{ scope: string; last: Date | null }>(
      `SELECT s.scope, (SELECT MAX(r.started_at) AT TIME ZONE current_setting('TimeZone') FROM backup_runs r WHERE r.domain_name = s.scope AND r.archive_name NOT LIKE 'RESTORE:%') AS last
         FROM (SELECT domain_name::text AS scope, 0 AS part FROM domains UNION ALL SELECT '_app-' || name, 1 FROM apps UNION ALL SELECT '${PANEL_SCOPE}', 2) s ORDER BY part, scope`,
    ),
  ]);
  return rows.filter((row) => isDue(policyFor(policies, row.scope), now, row.last)).map((row) => row.scope);
}

/** Site yedeği alır, kaydeder ve eskileri planın sınırına göre siler. API ve zamanlayıcı aynı yolu kullanır. */
export async function takeBackup(pg: Pool, name: string, mode?: BackupPolicy["mode"]): Promise<{ stored: StoredBackup; manifest: BackupManifest; removed: string[] }> {
  const policy = policyFor(await readPolicies(pg), name);
  const { rows } = await pg.query<{ id: number }>(
    "INSERT INTO backup_runs (domain_name, kind, archive_name, status) VALUES ($1,'domain','(devam ediyor)','running') RETURNING id",
    [name],
  );
  try {
    const { stored, manifest } = await createDomainSnapshot(pg, name, { incremental: (mode ?? policy.mode) === "incremental", fullEvery: policy.full_every });
    await pg.query("UPDATE backup_runs SET archive_name=$1, size_bytes=$2, manifest=$3, status='ok', finished_at=NOW() WHERE id=$4", [stored.name, stored.sizeBytes, JSON.stringify(manifest), rows[0].id]);
    const verified = await pg.query<{ archive_name: string }>("SELECT archive_name FROM backup_runs WHERE domain_name = $1 AND verify_status = 'ok'", [name]);
    return { stored, manifest, removed: await rotateBackups(name, keepOf(policy), new Set(verified.rows.map((row) => row.archive_name))) };
  } catch (err) {
    await pg.query("UPDATE backup_runs SET status='failed', error=$1, finished_at=NOW() WHERE id=$2", [(err as Error).message, rows[0].id]);
    throw err;
  }
}

/** Bu sürüm silinirse açılamayacak yedekler. */
export async function dependents(scope: string, name: string): Promise<string[]> {
  const names = (await localTarget.list(scope)).map((item) => item.name);
  return names.filter((other) => other !== name && withChains(names, [other]).has(name));
}

/** Yedeklerin yeri, sıradaki turun tahmini boyutu ve ölçülmüş geri yükleme süresi. */
export async function backupOverview(pg: Db) {
  const [policies, { rows }] = await Promise.all([
    readPolicies(pg),
    pg.query<{ scope: string; last_ok_at: Date | null; last_status: string | null; verify_status: string | null; verified_at: Date | null; verify_ms: number | null }>(
      `SELECT s.scope, o.at AS last_ok_at, l.status AS last_status, v.verify_status, v.verified_at, v.verify_ms
         FROM (SELECT domain_name::text AS scope, 0 AS part FROM domains UNION ALL SELECT '_app-' || name, 1 FROM apps UNION ALL SELECT '${PANEL_SCOPE}', 2) s
         LEFT JOIN LATERAL (SELECT started_at AS at FROM backup_runs r WHERE r.domain_name = s.scope AND r.status = 'ok' AND r.archive_name NOT LIKE 'RESTORE:%' ORDER BY r.id DESC LIMIT 1) o ON TRUE
         LEFT JOIN LATERAL (SELECT status FROM backup_runs r WHERE r.domain_name = s.scope AND r.archive_name NOT LIKE 'RESTORE:%' ORDER BY r.id DESC LIMIT 1) l ON TRUE
         LEFT JOIN LATERAL (SELECT verify_status, verified_at, (verify_detail->>'duration_ms')::float AS verify_ms FROM backup_runs r WHERE r.domain_name = s.scope AND r.verified_at IS NOT NULL ORDER BY r.verified_at DESC LIMIT 1) v ON TRUE
        ORDER BY part, scope`,
    ),
  ]);
  const scopes = await Promise.all(
    rows.map(async (row) => {
      const list = await localTarget.list(row.scope), policy = policyFor(policies, row.scope);
      // Sıradaki yedek: aynı türdeki son yedeğin boyutu; artımlı planda yine de tam yedek kadar yer aranır.
      const full = list.find((item) => !isIncremental(item.name));
      return { ...row, count: list.length, bytes: list.reduce((sum, item) => sum + item.sizeBytes, 0), next_estimate_bytes: full?.sizeBytes ?? null, policy: { ...policy, keep: keepOf(policy) } };
    }),
  );
  const free = freeBytes();
  let total: number | null = null;
  try {
    const stat = fsSync.statfsSync(BACKUP_ROOT);
    total = Number(stat.blocks) * Number(stat.bsize);
  } catch {
    /* henüz yedek klasörü yok */
  }
  const next = scopes.filter((item) => item.policy.frequency !== "off").reduce((sum, item) => sum + (item.next_estimate_bytes ?? 0), 0);
  return { disk: { free_bytes: free, total_bytes: total, used_bytes: scopes.reduce((sum, item) => sum + item.bytes, 0), next_run_bytes: next, enough: free === null ? null : free > next * 1.2 }, default_policy: { ...policyFor(policies, DEFAULT_SCOPE), keep: keepOf(policyFor(policies, DEFAULT_SCOPE)) }, scopes };
}
