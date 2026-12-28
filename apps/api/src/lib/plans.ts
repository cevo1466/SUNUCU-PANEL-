import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { withAccountLock, withMysql } from "./databases.js";
import { domainsDiskUsage } from "./disk-usage.js";
import { rootArgs } from "./root.js";

const execFileAsync = promisify(execFile);

const count = (min: number) => z.number().int().min(min).max(100_000).nullable();
const optionalInt = (min: number, max = 100_000) =>
  z.number().int().min(min).max(max).nullish().transform((value) => value ?? null);
const optionalCpus = () =>
  z
    .union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/).transform(Number)])
    .pipe(z.number().min(0.1).max(64))
    .nullish()
    .transform((value) => (value == null ? null : Math.round(value * 10) / 10));

/** null = sınırsız. Yeni kota alanları isteğe bağlıdır (eski istemci ve yedeklerle uyumlu). */
export const planSchema = z.object({
  name: z.string().trim().min(1).max(60),
  max_domains: count(1),
  disk_mb: z.number().int().min(1).max(100_000_000).nullable(),
  max_databases: count(0),
  max_mail_accounts: count(0),
  max_ftp_accounts: count(0),
  max_cron_jobs: count(0),
  traffic_gb: optionalInt(1, 10_000_000),
  max_apps: optionalInt(0, 10_000),
  max_memory_mb: optionalInt(64, 10_000_000),
  max_cpus: optionalCpus(),
  max_customers: optionalInt(0, 10_000),
  /** Hesabın bütün Redis'lerinin toplam belleği; 0 = Redis kapalı. */
  redis_mb: optionalInt(0, 1_000_000),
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
    .join("")},
  'apps', (SELECT COUNT(*) FROM apps a JOIN domains d ON d.id = a.domain_id WHERE d.user_id = users.id),
  'memory_mb', (SELECT COALESCE(SUM(a.memory_mb), 0) FROM apps a JOIN domains d ON d.id = a.domain_id WHERE d.user_id = users.id),
  'cpus', (SELECT COALESCE(SUM(a.cpus), 0)::float8 FROM apps a JOIN domains d ON d.id = a.domain_id WHERE d.user_id = users.id),
  'redis_mb', (SELECT COALESCE(SUM(r.memory_mb), 0) FROM domain_redis r JOIN domains d ON d.id = r.domain_id WHERE d.user_id = users.id),
  'customers', (SELECT COUNT(*) FROM users c WHERE c.reseller_id = users.id))`;

export type Usage = Record<Counted | "domains" | "apps" | "memory_mb" | "cpus" | "redis_mb" | "customers", number>;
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
      // Yükleme gövdesi okunmadan 409 dönüldüğünde ters vekil akışın bitmesini bekleyip
      // 504'e düşmesin diye kalan gövde tüketilir ve bağlantı kapatılır.
      request.raw.resume();
      reply.header("connection", "close");
      return reply.code(409).send({
        error: `${plan.name} paketinin ${plan.disk_mb} MB disk sınırı bu işlem için yetmiyor. Yer açın veya hosting sağlayıcınızla görüşün.`,
      });
    }
  };
}

/** Hesapların aylık Nginx erişim trafiğini bayt cinsinden ölçer; ölçülemeyen complete=false döner. */
export async function accountsTraffic(pg: Pool, userIds: number[]): Promise<Map<number, DiskTotal>> {
  const totals = new Map<number, DiskTotal>(userIds.map((id) => [id, { bytes: 0, complete: true }]));
  if (!userIds.length) return totals;
  const { rows } = await pg.query<{ user_id: number; domain_name: string }>(
    "SELECT user_id, domain_name FROM domains WHERE user_id = ANY($1) ORDER BY domain_name",
    [userIds],
  );
  if (!rows.length) return totals;
  const uniqueDomains = [...new Set(rows.map((row) => row.domain_name))];
  try {
    const { stdout } = await execFileAsync("sudo", rootArgs("domain-traffic", ...uniqueDomains), { timeout: 15_000 });
    const byDomain = new Map<string, number>();
    for (const line of stdout.split("\n")) {
      const [domain, raw] = line.trim().split("\t");
      const bytes = Number(raw);
      if (domain && Number.isFinite(bytes) && bytes >= 0) byDomain.set(domain, bytes);
    }
    for (const row of rows) {
      const entry = totals.get(row.user_id)!;
      const measured = byDomain.get(row.domain_name);
      if (measured === undefined) entry.complete = false;
      else entry.bytes += measured;
    }
  } catch {
    for (const entry of totals.values()) entry.complete = false;
  }
  return totals;
}

/**
 * Bir domainin sahibinin paketindeki uygulama sayısı, toplam bellek (MB) ve
 * toplam işlemci (çekirdek) kotalarını doğrular. Sınır aşılırsa açıklayıcı hata döner.
 */
export async function checkAppQuota(
  pg: Pool | PoolClient,
  domainId: number | null,
  next: { memory_mb: number; cpus: number; excludeAppId?: number },
): Promise<string | null> {
  if (!domainId) return null;
  const { rows } = await pg.query<{ user_id: number; role: string }>(
    "SELECT d.user_id, u.role FROM domains d JOIN users u ON u.id = d.user_id WHERE d.id = $1",
    [domainId],
  );
  if (!rows[0] || rows[0].role === "admin") return null;
  const { plan } = await accountPlan(pg, rows[0].user_id);
  if (!plan) return null;
  const { rows: usedRows } = await pg.query<{ apps: string; memory_mb: string; cpus: string }>(
    `SELECT COUNT(*)::text AS apps, COALESCE(SUM(a.memory_mb), 0)::text AS memory_mb,
            COALESCE(SUM(a.cpus), 0)::float8::text AS cpus
       FROM apps a JOIN domains d ON d.id = a.domain_id
      WHERE d.user_id = $1 AND ($2::int IS NULL OR a.id <> $2)`,
    [rows[0].user_id, next.excludeAppId ?? null],
  );
  const usedApps = Number(usedRows[0]?.apps ?? 0);
  const usedMemory = Number(usedRows[0]?.memory_mb ?? 0);
  const usedCpus = Number(usedRows[0]?.cpus ?? 0);
  if (plan.max_apps !== null && usedApps + 1 > plan.max_apps) {
    return limitMessage(plan, plan.max_apps, "uygulama");
  }
  if (plan.max_memory_mb !== null && usedMemory + next.memory_mb > plan.max_memory_mb) {
    return `${plan.name} paketinin toplam ${plan.max_memory_mb} MB uygulama bellek sınırı aşılıyor.`;
  }
  if (plan.max_cpus !== null && usedCpus + next.cpus > Number(plan.max_cpus) + 1e-6) {
    return `${plan.name} paketinin toplam ${plan.max_cpus} çekirdek uygulama işlemci sınırı aşılıyor.`;
  }
  return null;
}
