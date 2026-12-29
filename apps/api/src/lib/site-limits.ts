import type { Pool } from "pg";
import { quoteIdent, withMysql } from "./databases.js";
import { runRoot } from "./root.js";
import { siteUid } from "./site-user.js";

/**
 * Hesabın işlem, bağlantı ve veritabanı bağlantısı sınırları. Değer paketten (ve özel limitten) gelir, uygulayan
 * ops/scripts/limits-ctl.py'dir. Panel "zorlanıyor" sözünü pakete değil betiğin okuduğu gerçek duruma dayandırır.
 */
export interface LimitUsage {
  cpu_usec: number; throttled: number; memory: number | null; memory_peak: number | null; oom_kills: number;
  processes: number | null; refused_processes: number; read_bytes: number; written_bytes: number;
}
export interface LimitStatus {
  at: number;
  enforced: boolean;
  reason: string | null;
  io_enforced: boolean;
  io_reason: string | null;
  accounts: Record<string, LimitUsage>;
  limits: Record<string, { id: number; cpu: number | null; memory_mb: number | null; processes: number | null; io_mbps: number | null; sites: string[] }>;
  sites: Record<string, { connections?: number; entry?: number }>;
  limited_sites: string[];
  failed?: string[];
}

interface Row {
  id: number;
  domains: string[];
  web_cpu_percent: number | null; web_memory_mb: number | null; web_processes: number | null; web_io_mbps: number | null;
  max_connections: number | null; entry_processes: number | null; db_connections: number | null;
}

/** Son uygulanan ayar; boş metin "sınır yok", null "panel yeni açıldı, sunucuda ne kaldığı bilinmiyor". */
let last: string | null = null;
let lastAt = 0;
let lastError: string | null = null;
const REPEAT_MS = 30 * 60_000;

/** Sınırlar değiştiyse uygular; değişmediyse yarım saatte bir yine de uygular (sunucu yeniden kurulmuş olabilir). */
export async function applySiteLimits(pg: Pool): Promise<void> {
  const { rows } = await pg.query<Row>(
    `SELECT u.id, p.web_cpu_percent, p.web_memory_mb, p.web_processes, p.web_io_mbps, p.max_connections, p.entry_processes, p.db_connections,
            (SELECT COALESCE(json_agg(d.domain_name ORDER BY d.domain_name), '[]') FROM domains d WHERE d.user_id = u.id) AS domains
       FROM users u CROSS JOIN LATERAL account_plan(u.id) p WHERE u.role <> 'admin' ORDER BY u.id`,
  );
  const accounts = rows
    .filter((row) => row.web_cpu_percent || row.web_memory_mb || row.web_processes || row.web_io_mbps)
    .map((row) => ({ id: row.id, cpu: row.web_cpu_percent, memory_mb: row.web_memory_mb, processes: row.web_processes, io_mbps: row.web_io_mbps, sites: row.domains }));
  const sites = Object.fromEntries(
    rows.filter((row) => row.max_connections || row.entry_processes)
      .flatMap((row) => row.domains.map((name) => [name, { connections: row.max_connections, entry: row.entry_processes }])),
  );
  const wanted = JSON.stringify({ accounts, sites, isolated: accounts.map((account) => account.sites.filter((name) => siteUid(name) !== null)) });
  // Panel kapanmadan önce konmuş sınır, açılıştan hemen sonra paketten kalkmış olabilir; o da kaldırılmalı.
  if (last === null && !accounts.length && !Object.keys(sites).length) {
    const before = await limitStatus();
    last = Object.keys(before.limits).length || Object.keys(before.sites).length || Object.keys(before.accounts).length ? "?" : "";
  }
  if (wanted !== last || Date.now() - lastAt > REPEAT_MS) {
    // Hiç sınır konmamış kurulumda betik hiç çağrılmaz.
    if (accounts.length || Object.keys(sites).length || last) {
      const answer = JSON.parse(await runRoot(["limits-ctl.py", "apply"], { accounts, sites }, 600_000)) as LimitStatus;
      lastError = answer.failed?.length ? answer.failed.join("; ") : null;
    }
    if (!lastError) last = accounts.length || Object.keys(sites).length ? wanted : "";
    lastAt = Date.now();
    if (lastError) throw new Error(`Hesap sınırları: ${lastError}`);
  }
  await applyDatabaseLimits(pg, new Map(rows.map((row) => [row.id, row.db_connections])));
}

/** Veritabanı kullanıcısı başına eşzamanlı bağlantı; yalnız farklı olan değiştirilir. */
async function applyDatabaseLimits(pg: Pool, limits: Map<number, number | null>): Promise<void> {
  const { rows } = await pg.query<{ engine: "postgres" | "mysql"; db_user: string; user_id: number; managed: boolean }>(
    "SELECT x.engine, x.db_user, d.user_id, x.connection_limit AS managed FROM panel_databases x JOIN domains d ON d.id = x.domain_id",
  );
  const wanted = (row: { user_id: number }) => limits.get(row.user_id) ?? null;
  // Panelin koymadığı bir sınır (yönetici elle vermiş olabilir) kaldırılmaz.
  const relevant = rows.filter((row) => wanted(row) !== null || row.managed);
  if (!relevant.length) return;
  const { rows: roles } = await pg.query<{ rolname: string; rolconnlimit: number }>("SELECT rolname, rolconnlimit FROM pg_roles WHERE rolname = ANY($1)", [
    relevant.filter((row) => row.engine === "postgres").map((row) => row.db_user),
  ]);
  const current = new Map(roles.map((role) => [role.rolname, role.rolconnlimit]));
  for (const row of relevant.filter((item) => item.engine === "postgres")) {
    const limit = wanted(row) ?? -1;
    if (current.has(row.db_user) && current.get(row.db_user) !== limit) await pg.query(`ALTER ROLE ${quoteIdent(row.db_user, "postgres")} CONNECTION LIMIT ${Number(limit)}`);
  }
  const mysql = relevant.filter((row) => row.engine === "mysql");
  if (mysql.length) {
    await withMysql(async (conn) => {
      for (const row of mysql) {
        const [found] = (await conn.query(`SHOW CREATE USER ${quoteIdent(row.db_user, "mysql")}@'localhost'`)) as unknown as [Array<Record<string, string>>];
        const now = Number(/MAX_USER_CONNECTIONS (\d+)/.exec(Object.values(found[0] ?? {})[0] ?? "")?.[1] ?? 0);
        const limit = wanted(row) ?? 0;
        if (now !== limit) await conn.query(`ALTER USER ${quoteIdent(row.db_user, "mysql")}@'localhost' WITH MAX_USER_CONNECTIONS ${Number(limit)}`);
      }
    });
  }
  await pg.query(
    "UPDATE panel_databases x SET connection_limit = (x.db_user = ANY($1)) WHERE x.connection_limit IS DISTINCT FROM (x.db_user = ANY($1))",
    [relevant.filter((row) => wanted(row) !== null).map((row) => row.db_user)],
  );
}

export async function limitStatus(): Promise<LimitStatus> {
  return { ...(JSON.parse(await runRoot(["limits-ctl.py", "status"], undefined, 20_000)) as LimitStatus), failed: lastError ? [lastError] : [] };
}
