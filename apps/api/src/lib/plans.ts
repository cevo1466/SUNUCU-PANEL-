import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { withAccountLock, withMysql } from "./databases.js";
import { domainsDiskUsage } from "./disk-usage.js";

const count = (min: number) => z.number().int().min(min).max(100_000).nullable();

/** null = sınırsız. */
export const planSchema = z.object({
  name: z.string().trim().min(1).max(60),
  max_domains: count(1),
  disk_mb: z.number().int().min(1).max(100_000_000).nullable(),
  max_databases: count(0),
  max_mail_accounts: count(0),
  max_ftp_accounts: count(0),
  max_cron_jobs: count(0),
});
export type PlanInput = z.infer<typeof planSchema>;
export const PLAN_COLUMNS = Object.keys(planSchema.shape) as Array<keyof PlanInput>;

/** Domain içinde açılan ve sayısı sınırlanan kaynaklar. */
export const COUNTED = {
  databases: { table: "panel_databases", limit: "max_databases", label: "veritabanı" },
  mail: { table: "mail_accounts", limit: "max_mail_accounts", label: "e-posta hesabı" },
  ftp: { table: "ftp_accounts", limit: "max_ftp_accounts", label: "FTP hesabı" },
  cron: { table: "cron_jobs", limit: "max_cron_jobs", label: "zamanlanmış görev" },
} as const;
export type Counted = keyof typeof COUNTED;

/** Hesabın bütün domainlerindeki kaynak sayıları; `users.id` ile kullanılır. */
export const USAGE_SQL = `json_build_object(
  'domains', (SELECT COUNT(*) FROM domains d WHERE d.user_id = users.id)${Object.entries(COUNTED)
    .map(
      ([key, { table }]) =>
        `,\n  '${key}', (SELECT COUNT(*) FROM ${table} x JOIN domains d ON d.id = x.domain_id WHERE d.user_id = users.id)`,
    )
    .join("")})`;

export type Usage = Record<Counted | "domains", number>;
export type Plan = PlanInput & { id: number };

export async function accountPlan(pg: Pool | PoolClient, userId: number): Promise<{ plan: Plan | null; usage: Usage }> {
  const { rows } = await pg.query<{ plan: Plan | null; usage: Usage }>(
    `SELECT (SELECT to_jsonb(p) - 'created_at' FROM hosting_plans p WHERE p.id = users.plan_id) AS plan,
            ${USAGE_SQL} AS usage
       FROM users WHERE id = $1`,
    [userId],
  );
  return rows[0];
}

export function limitMessage(plan: Plan, limit: number, label: string): string {
  return limit === 0
    ? `${plan.name} paketinde ${label} açılamıyor. Hosting sağlayıcınızla görüşün.`
    : `${plan.name} paketinin sınırına ulaştınız: en çok ${limit} ${label}. Paketi yükseltmek için hosting sağlayıcınızla görüşün.`;
}

/**
 * Müşterinin açtığı kaynağı paketiyle sınırlar. Yönetici sınırlanmaz: müşteri
 * adına bilerek fazladan hesap açabilir. Kilit, aynı anda gelen iki isteğin
 * sınırı birlikte aşmasını önler.
 */
export function planned(fastify: FastifyInstance, resource: Counted, handler: RouteHandlerMethod): RouteHandlerMethod {
  return async function (request, reply) {
    const user = request.currentUser!;
    if (user.role === "admin") return handler.call(this, request, reply);
    return withAccountLock(`plan:${user.id}`, async () => {
      const { plan, usage } = await accountPlan(fastify.pg, user.id);
      const { limit, label } = COUNTED[resource];
      const max = plan?.[limit] ?? null;
      if (plan && max !== null && usage[resource] >= max) {
        reply.code(409);
        return { error: limitMessage(plan, max, label) };
      }
      return handler.call(this, request, reply);
    });
  };
}

/** Veritabanlarının diskteki boyutu. Okunamayan motor null döner. */
async function databaseSizes(pg: Pool): Promise<{ postgres: Map<string, number> | null; mysql: Map<string, number> | null }> {
  const [postgres, mysql] = await Promise.all([
    pg
      .query<{ name: string; bytes: string }>(
        `SELECT datname AS name, pg_database_size(oid) AS bytes FROM pg_database
          WHERE datname IN (SELECT db_name FROM panel_databases WHERE engine = 'postgres')`,
      )
      .then(({ rows }) => new Map(rows.map((row) => [row.name, Number(row.bytes)])))
      .catch(() => null),
    withMysql(async (conn) => {
      const [rows] = (await conn.query(
        "SELECT table_schema AS name, SUM(data_length + index_length) AS bytes FROM information_schema.tables GROUP BY table_schema",
      )) as [Array<{ name: string; bytes: string | number | null }>];
      return new Map(rows.map((row) => [row.name, Number(row.bytes ?? 0)]));
    }).catch(() => null),
  ]);
  return { postgres, mysql };
}

export interface DiskTotal {
  /** Ölçülebilenlerin toplamı: siteler, posta kutuları ve veritabanları. */
  bytes: number;
  /** false = bir kısmı ölçülemedi, gerçek değer daha büyük olabilir. */
  complete: boolean;
}

export async function accountsDisk(pg: Pool, userIds: number[], refresh = false): Promise<Map<number, DiskTotal>> {
  const { rows } = await pg.query<{ user_id: number; domain_name: string; dbs: Array<{ engine: "postgres" | "mysql"; name: string }> }>(
    `SELECT d.user_id, d.domain_name,
            (SELECT COALESCE(json_agg(json_build_object('engine', x.engine, 'name', x.db_name)), '[]')
               FROM panel_databases x WHERE x.domain_id = d.id) AS dbs
       FROM domains d WHERE d.user_id = ANY($1)`,
    [userIds],
  );
  const totals = new Map<number, DiskTotal>(userIds.map((id) => [id, { bytes: 0, complete: true }]));
  const [sites, sizes] = await Promise.all([
    domainsDiskUsage(rows.map((row) => row.domain_name), { refresh }),
    rows.some((row) => row.dbs.length) ? databaseSizes(pg) : null,
  ]);
  rows.forEach((row, index) => {
    const total = totals.get(row.user_id)!;
    const add = (bytes: number | null) => {
      if (bytes === null) total.complete = false;
      else total.bytes += bytes;
    };
    add(sites[index].bytes);
    // Boş MariaDB veritabanının tablosu yoktur, listede de görünmez.
    for (const db of row.dbs) add(sizes?.[db.engine] ? (sizes[db.engine]!.get(db.name) ?? 0) : null);
  });
  return totals;
}

/**
 * Panelden gelen dosyayı disk sınırına göre reddeder. Sitenin kendi kodunun,
 * FTP'nin ve gelen postanın yazdığı burada durdurulamaz; ölçüme girer.
 */
export function diskGuard(fastify: FastifyInstance) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const user = request.currentUser;
    if (!user || user.role === "admin") return;
    const { plan } = await accountPlan(fastify.pg, user.id);
    if (!plan?.disk_mb) return;
    const limit = plan.disk_mb * 1024 * 1024;
    const incoming = Number(request.headers["content-length"] ?? 0) || 0;
    const over = async (refresh: boolean) =>
      (await accountsDisk(fastify.pg, [user.id], refresh)).get(user.id)!.bytes + incoming > limit;
    // Ölçüm iki dakika saklanır: yer açan müşteri eski değere takılmasın.
    if ((await over(false)) && (await over(true))) {
      await reply.code(409).send({
        error: `${plan.name} paketinin ${plan.disk_mb} MB disk sınırı bu işlem için yetmiyor. Yer açın veya hosting sağlayıcınızla görüşün.`,
      });
    }
  };
}
