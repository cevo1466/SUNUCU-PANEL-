import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { databaseSizes } from "./database-sizes.js";
import { domainsDiskUsage } from "./disk-usage.js";
import { checkFamilyQuota, hostingRightProblem, withFamilyLock, type HostingRightKey } from "./hosting-rights.js";
import { collectTraffic, currentMonth } from "./quota.js";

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
  /** Dosya ve klasör sayısı; çekirdek kotası açıksa zorunlu, değilse ölçülür. */
  max_inodes: optionalInt(1_000, 1_000_000_000),
  /** Aylık trafik dolunca: yalnız uyar ya da ay sonuna dek siteyi durdur. */
  traffic_policy: z.enum(["warn", "pause"]).default("warn"),
  /** Müşterinin kendi uygulamasını yayınlaması. Kapalı gelir; yönetici açıkça açar (lib/app-access.ts). */
  apps_enabled: z.boolean().default(false),
  allow_github: z.boolean().default(false),
  allow_auto_deploy: z.boolean().default(false),
  allow_store: z.boolean().default(false),
  allow_compose: z.boolean().default(false),
  /** 0 = panelin kendi sunucusu, diğerleri managed_servers.id. */
  app_servers: z.array(z.number().int().min(0)).max(100).default([]).transform((ids) => [...new Set(ids)].sort((a, b) => a - b)),
  build_minutes: optionalInt(1, 60),
  max_builds: optionalInt(1, 10),
  daily_deploys: optionalInt(0, 10_000),
  max_subdomains: optionalInt(0),
  max_aliases: optionalInt(0),
  /** Yeni PHP sitesinin sürümü; boşsa panelin varsayılanı. Var olan siteyi değiştirmez. */
  php_version: z.string().regex(/^\d\.\d$/).nullish().transform((value) => value ?? null),
  php_memory_mb: optionalInt(32, 4096),
  php_workers: optionalInt(1, 100),
  /** Hesabın PHP, Apache, Redis ve görev süreçlerinin toplamı; 100 = bir çekirdek (lib/site-limits.ts). */
  web_cpu_percent: optionalInt(10, 6400),
  web_memory_mb: optionalInt(128, 10_000_000),
  web_processes: optionalInt(20),
  web_io_mbps: optionalInt(1),
  /** Site başına eşzamanlı istek ve eşzamanlı dinamik istek. */
  max_connections: optionalInt(1),
  entry_processes: optionalInt(1, 10_000),
  db_connections: optionalInt(1, 10_000),
  /** Paket bazlı barındırma yetkileri (v3.4.0). Geriye dönük uyumlu varsayılanlar. */
  allow_domain_create: z.boolean().default(false),
  allow_domain_delete: z.boolean().default(false),
  allow_subdomains: z.boolean().default(true),
  allow_aliases: z.boolean().default(true),
  allow_dns: z.boolean().default(true),
  allow_ssl: z.boolean().default(true),
  allow_mail: z.boolean().default(true),
  allow_ftp: z.boolean().default(true),
  allow_databases: z.boolean().default(true),
  allow_wordpress: z.boolean().default(true),
  allow_backups: z.boolean().default(true),
  allow_linux_hosting: z.boolean().default(true),
  allow_windows_hosting: z.boolean().default(false),
  /** Unified Linux & Windows platform yapılandırması (v3.5.0). */
  default_platform: z.enum(["linux", "windows"]).default("linux"),
  allow_platform_choice: z.boolean().default(true),
  server_assignment_mode: z.enum(["auto", "manual"]).default("auto"),
  linux_servers: z.array(z.number().int().min(0)).max(100).default([0]).transform((ids) => [...new Set(ids)].sort((a, b) => a - b)),
  windows_servers: z.array(z.number().int().min(1)).max(100).default([]).transform((ids) => [...new Set(ids)].sort((a, b) => a - b)),
  allow_php: z.boolean().default(true),
  allow_aspnet_core: z.boolean().default(false),
  allow_aspnet_framework: z.boolean().default(false),
  allow_classic_asp: z.boolean().default(false),
  allow_mysql: z.boolean().default(true),
  allow_mssql: z.boolean().default(false),
  windows_max_sites: optionalInt(0, 10_000),
  windows_max_mssql_dbs: optionalInt(0, 10_000),
  windows_disk_mb: optionalInt(1, 100_000_000),
  windows_memory_mb: optionalInt(64, 10_000_000),
}).superRefine((plan, context) => {
  if (!plan.allow_linux_hosting && !plan.allow_windows_hosting) {
    context.addIssue({ code: "custom", message: "En az bir barındırma platformu (Linux veya Windows) etkin olmalıdır." });
  }
  if (plan.default_platform === "windows" && !plan.allow_windows_hosting) {
    context.addIssue({ code: "custom", message: "Varsayılan platform Windows seçilebilmesi için Windows hosting açık olmalıdır." });
  }
  if (plan.default_platform === "linux" && !plan.allow_linux_hosting) {
    context.addIssue({ code: "custom", message: "Varsayılan platform Linux seçilebilmesi için Linux hosting açık olmalıdır." });
  }
  if (!plan.apps_enabled) return;
  // Müşteri kodu sınırsız kaynakla çalıştırılmaz.
  const missing = ([["disk_mb", "Disk"], ["max_apps", "Uygulama sayısı"], ["max_memory_mb", "Uygulama belleği"], ["max_cpus", "Uygulama işlemcisi"]] as const)
    .filter(([key]) => plan[key] === null);
  if (missing.length) context.addIssue({ code: "custom", message: `Uygulama yayınlama açıkken şu sınırlar boş bırakılamaz: ${missing.map(([, label]) => label).join(", ")}.` });
  if (!plan.app_servers.length) context.addIssue({ code: "custom", message: "Uygulama yayınlama için en az bir hedef sunucu seçin." });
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
  'domains', (SELECT COUNT(*) FROM domains d WHERE d.user_id = users.id AND d.parent_id IS NULL),
  'subdomains', (SELECT COUNT(*) FROM domains d WHERE d.user_id = users.id AND d.parent_id IS NOT NULL),
  'aliases', (SELECT COUNT(*) FROM domain_aliases x JOIN domains d ON d.id = x.domain_id WHERE d.user_id = users.id)${Object.entries(COUNTED)
    .map(
      ([key, { table }]) =>
        `,\n  '${key}', (SELECT COUNT(*) FROM ${table} x JOIN domains d ON d.id = x.domain_id WHERE d.user_id = users.id)`,
    )
    .join("")},
  'apps', (SELECT COUNT(*) FROM apps a LEFT JOIN domains d ON d.id = a.domain_id WHERE COALESCE(a.user_id, d.user_id) = users.id),
  'memory_mb', (SELECT COALESCE(SUM(a.memory_mb), 0) FROM apps a LEFT JOIN domains d ON d.id = a.domain_id WHERE COALESCE(a.user_id, d.user_id) = users.id),
  'cpus', (SELECT COALESCE(SUM(a.cpus), 0)::float8 FROM apps a LEFT JOIN domains d ON d.id = a.domain_id WHERE COALESCE(a.user_id, d.user_id) = users.id),
  'redis_mb', (SELECT COALESCE(SUM(r.memory_mb), 0) FROM domain_redis r JOIN domains d ON d.id = r.domain_id WHERE d.user_id = users.id),
  'customers', (SELECT COUNT(*) FROM users c WHERE c.reseller_id = users.id))`;

export type Usage = Record<Counted | "domains" | "subdomains" | "aliases" | "apps" | "memory_mb" | "cpus" | "redis_mb" | "customers", number>;
export type Plan = PlanInput & { id: number };

export async function accountPlan(pg: Pool | PoolClient, userId: number): Promise<{ plan: Plan | null; usage: Usage }> {
  const { rows } = await pg.query<{ plan: Plan | null; usage: Usage }>(
    `SELECT (SELECT to_jsonb(p) - 'created_at' FROM account_plan(users.id) p) AS plan,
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

const COUNTED_RIGHT: Partial<Record<Counted, HostingRightKey>> = {
  databases: "databases",
  mail: "mail",
  ftp: "ftp",
};

/**
 * Müşterinin veya bayinin açtığı kaynağı paket yetkisi ve üst bayi kotasıyla
 * sınırlar. Yönetici sınırlanmaz: müşteri adına bilerek fazladan hesap açabilir.
 * Aile kilidi, aynı anda gelen isteklerin sınırı birlikte aşmasını önler.
 */
export function planned(fastify: FastifyInstance, resource: Counted, handler: RouteHandlerMethod): RouteHandlerMethod {
  return async function (request, reply) {
    const user = request.currentUser!;
    if (user.role === "admin" && !user.member) return handler.call(this, request, reply);
    let ownerId = user.id;
    const rawDomainId = (request.params as { id?: string } | undefined)?.id;
    const domainId = rawDomainId ? Number(rawDomainId) : NaN;
    if (Number.isInteger(domainId) && domainId > 0) {
      const { rows } = await fastify.pg.query<{ user_id: number }>("SELECT user_id FROM domains WHERE id = $1", [domainId]);
      if (rows[0]) ownerId = rows[0].user_id;
    }
    const right = COUNTED_RIGHT[resource];
    if (right) {
      const denied = await hostingRightProblem(fastify.pg, user, right, ownerId);
      if (denied) {
        reply.code(403);
        return { error: denied };
      }
    }
    return withFamilyLock(fastify.pg, ownerId, async () => {
      const problem = await checkFamilyQuota(fastify.pg, ownerId, resource, 1);
      if (problem) {
        reply.code(409);
        return { error: problem };
      }
      return handler.call(this, request, reply);
    });
  };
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

/** Hesabın kendi paketi ve bağlı olduğu bayinin paketi; bayi sınırı müşterileriyle ortaktır. */
async function diskScopes(pg: Pool, userId: number): Promise<Array<{ name: string; disk_mb: number; ids: number[]; reseller: boolean }>> {
  const { rows } = await pg.query<{ name: string; disk_mb: number; ids: number[]; reseller: boolean }>(
    `SELECT p.name, p.disk_mb, owner.id <> $1 AS reseller,
            ARRAY(SELECT x.id FROM users x WHERE x.id = owner.id OR x.reseller_id = owner.id) AS ids
       FROM users me JOIN users owner ON owner.id IN (me.id, me.reseller_id) CROSS JOIN LATERAL account_plan(owner.id) p
      WHERE me.id = $1 AND p.disk_mb IS NOT NULL ORDER BY reseller`,
    [userId],
  );
  return rows;
}

/**
 * Panelden gelen dosyayı disk sınırına göre baştan reddeder. Sitenin kendi
 * kodunu, FTP'yi ve gelen postayı ancak çekirdek kotası durdurur (lib/quota.ts).
 */
export function diskGuard(fastify: FastifyInstance) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const user = request.currentUser;
    if (!user || user.role === "admin") return;
    const incoming = Number(request.headers["content-length"] ?? 0) || 0;
    for (const scope of await diskScopes(fastify.pg, user.id)) {
      const limit = scope.disk_mb * 1024 * 1024;
      const over = async (refresh: boolean) =>
        [...(await accountsDisk(fastify.pg, scope.ids, refresh)).values()].reduce((sum, item) => sum + item.bytes, incoming) > limit;
      // Ölçüm iki dakika saklanır: yer açan müşteri eski değere takılmasın.
      if (!(await over(false)) || !(await over(true))) continue;
      // Yükleme gövdesi okunmadan 409 dönüldüğünde ters vekil akışın bitmesini bekleyip
      // 504'e düşmesin diye kalan gövde tüketilir ve bağlantı kapatılır.
      request.raw.resume();
      reply.header("connection", "close");
      return reply.code(409).send({
        error: scope.reseller
          ? "Hosting sağlayıcınızın disk alanı doldu. Sağlayıcınızla görüşün."
          : `${scope.name} paketinin ${scope.disk_mb} MB disk sınırı bu işlem için yetmiyor. Yer açın veya hosting sağlayıcınızla görüşün.`,
      });
    }
  };
}

/** Hesapların bu ayki web trafiği. Günlük okunamadıysa son bilinen değer complete=false ile döner. */
export async function accountsTraffic(pg: Pool, userIds: number[]): Promise<Map<number, DiskTotal>> {
  const complete = await collectTraffic(pg).then(() => true, () => false);
  const totals = new Map<number, DiskTotal>(userIds.map((id) => [id, { bytes: 0, complete }]));
  const { rows } = await pg.query<{ user_id: number; bytes: string }>(
    "SELECT user_id, SUM(bytes) AS bytes FROM domain_traffic WHERE month = $2 AND user_id = ANY($1) GROUP BY user_id",
    [userIds, currentMonth()],
  );
  for (const row of rows) totals.get(row.user_id)!.bytes = Number(row.bytes);
  return totals;
}
