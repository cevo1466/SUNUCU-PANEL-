import type { FastifyRequest } from "fastify";
import type { Pool, PoolClient } from "pg";
import { accountPlan, accountsDisk, limitMessage, type Plan } from "./plans.js";
import { measureAccounts } from "./quota.js";
import { storeApp } from "./store.js";

/**
 * Müşterinin uygulama yayınlama yetkisi. Sahiplik `apps.user_id` sütunundadır;
 * boşsa uygulama yöneticinindir ve alan adı müşteride olsa bile müşteri onu
 * göremez. İzinler hosting paketinden gelir ve varsayılan olarak kapalıdır.
 */
type Db = Pick<Pool | PoolClient, "query">;
type Actor = NonNullable<FastifyRequest["currentUser"]>;

/** Paketin izin vermediği iş. `retry` değilse yeniden denemek sonucu değiştirmez. */
export class AppPolicyError extends Error {
  constructor(
    public status: number,
    message: string,
    public retry = false,
  ) {
    super(message);
  }
}

export const LOCAL_SERVER = 0;
export const DEFAULT_BUILD_MINUTES = 20;

export interface AppRights {
  enabled: boolean;
  /** Kapalıysa nedeni. */
  reason: string | null;
  github: boolean;
  auto_deploy: boolean;
  store: boolean;
  compose: boolean;
  servers: number[];
  build_minutes: number;
  max_builds: number;
  daily_deploys: number | null;
  disk_mb: number | null;
}

const CLOSED: AppRights = {
  enabled: false, reason: null, github: false, auto_deploy: false, store: false, compose: false, servers: [],
  build_minutes: DEFAULT_BUILD_MINUTES, max_builds: 1, daily_deploys: 0, disk_mb: null,
};

function rightsOf(plan: Plan | null, whose: string): AppRights {
  if (!plan) return { ...CLOSED, reason: `${whose} için hosting paketi seçilmemiş; uygulama yayınlama kapalı.` };
  if (!plan.apps_enabled) return { ...CLOSED, reason: `${plan.name} paketinde uygulama yayınlama kapalı. Hosting sağlayıcınızla görüşün.` };
  return {
    enabled: true, reason: null, github: plan.allow_github, auto_deploy: plan.allow_github && plan.allow_auto_deploy, store: plan.allow_store,
    compose: plan.allow_github && plan.allow_compose, servers: plan.app_servers, build_minutes: plan.build_minutes ?? DEFAULT_BUILD_MINUTES,
    max_builds: plan.max_builds ?? 1, daily_deploys: plan.daily_deploys, disk_mb: plan.disk_mb,
  };
}

const lower = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));

/** İki paketin ortak izni: bayi, kendisine verilmeyen bir izni müşterisine veremez. */
export function intersectRights(own: AppRights, parent: AppRights): AppRights {
  if (!own.enabled) return own;
  if (!parent.enabled) return { ...CLOSED, reason: "Hosting sağlayıcınızın paketinde uygulama yayınlama kapalı." };
  return {
    enabled: true, reason: null,
    github: own.github && parent.github, auto_deploy: own.auto_deploy && parent.auto_deploy,
    store: own.store && parent.store, compose: own.compose && parent.compose,
    servers: own.servers.filter((server) => parent.servers.includes(server)),
    build_minutes: Math.min(own.build_minutes, parent.build_minutes),
    max_builds: Math.min(own.max_builds, parent.max_builds),
    daily_deploys: lower(own.daily_deploys, parent.daily_deploys),
    disk_mb: lower(own.disk_mb, parent.disk_mb),
  };
}

export async function appRights(pg: Pool | PoolClient, userId: number): Promise<AppRights> {
  const { rows } = await pg.query<{ role: string; reseller_id: number | null; suspended: string | null }>(
    "SELECT role, reseller_id, account_suspended(id, 'apps') AS suspended FROM users WHERE id = $1",
    [userId],
  );
  if (!rows[0]) return CLOSED;
  if (rows[0].suspended === "closed") return { ...CLOSED, reason: "Abonelik askıda; uygulama yayınlanamaz ve başlatılamaz." };
  const own = rightsOf((await accountPlan(pg, userId)).plan, "Hesabınız");
  if (!rows[0].reseller_id) return own;
  return intersectRights(own, rightsOf((await accountPlan(pg, rows[0].reseller_id)).plan, "Hosting sağlayıcınız"));
}

/** SQL parçası: `a` uygulamasını bu kullanıcı yönetebilir mi? İlk parametreden itibaren (rol, id). */
export const VISIBLE_SQL = (role: string, id: string) =>
  `(${role} = 'admin' OR a.user_id = ${id} OR (${role} = 'reseller' AND a.user_id IN (SELECT id FROM users WHERE reseller_id = ${id})))`;

export async function canManageOwner(pg: Db, actor: Actor, ownerId: number | null): Promise<boolean> {
  if (actor.role === "admin") return true;
  if (ownerId === null) return false;
  if (ownerId === actor.id) return true;
  if (actor.role !== "reseller") return false;
  return ((await pg.query("SELECT 1 FROM users WHERE id = $1 AND reseller_id = $2", [ownerId, actor.id])).rowCount ?? 0) > 0;
}

/** Yeni uygulamanın sahibi. Yönetici boş bırakırsa uygulama yöneticinindir. */
export async function resolveOwner(pg: Db, actor: Actor, requested: number | null | undefined): Promise<number | null> {
  if (actor.role === "admin") {
    if (!requested) return null;
    const { rows } = await pg.query<{ role: string }>("SELECT role FROM users WHERE id = $1", [requested]);
    if (!rows[0] || rows[0].role === "admin") throw new AppPolicyError(404, "Müşteri bulunamadı.");
    return requested;
  }
  const owner = requested ?? actor.id;
  // Başkasının hesabının var olup olmadığı söylenmez.
  if (!(await canManageOwner(pg, actor, owner))) throw new AppPolicyError(404, "Müşteri bulunamadı.");
  return owner;
}

/** Bağlanacak alan adı uygulamanın sahibine ait olmalı; yöneticinin uygulaması her alan adına bağlanabilir. */
export async function requireOwnersDomain(pg: Db, ownerId: number | null, domainId: number | null): Promise<void> {
  if (domainId === null) return;
  const { rowCount } = await pg.query("SELECT 1 FROM domains WHERE id = $1 AND ($2::int IS NULL OR user_id = $2)", [domainId, ownerId]);
  if (!rowCount) throw new AppPolicyError(404, "Alan adı bulunamadı.");
}

/**
 * Yöneticinin GitHub bağlantısı müşteri uygulamasında, müşterininki başkasında
 * kullanılamaz. Bayi müşterisinin uygulamasını yönetir ama onun bağlantısıyla
 * depo okuyamaz.
 */
export async function requireOwnersGitHub(pg: Db, actor: Actor, ownerId: number | null, githubAppId: number | null | undefined): Promise<void> {
  if (!githubAppId) return;
  requireOwnKeys(actor, ownerId);
  const { rowCount } = await pg.query("SELECT 1 FROM github_apps WHERE id = $1 AND user_id IS NOT DISTINCT FROM $2::int", [githubAppId, ownerId]);
  if (!rowCount) throw new AppPolicyError(404, "GitHub bağlantısı bulunamadı.");
}

export function requireOwnKeys(actor: Actor, ownerId: number | null): void {
  if (actor.role !== "admin" && actor.id !== ownerId) {
    throw new AppPolicyError(403, "Bu uygulama müşterinizin GitHub erişimini kullanıyor. Depoyu yalnız müşteriniz değiştirebilir.");
  }
}

export interface AppNeeds {
  server_id: number | null | undefined;
  store?: boolean;
  compose?: boolean;
  auto_deploy?: boolean;
}

export function checkRights(rights: AppRights, needs: AppNeeds): void {
  if (!rights.enabled) throw new AppPolicyError(403, rights.reason ?? "Uygulama yayınlama kapalı.");
  if (!rights.servers.includes(needs.server_id ?? LOCAL_SERVER)) throw new AppPolicyError(403, "Paketiniz bu sunucuda uygulama açmaya izin vermiyor.");
  if (needs.store && !rights.store) throw new AppPolicyError(403, "Paketinizde uygulama mağazası kapalı.");
  if (!needs.store && !rights.github) throw new AppPolicyError(403, "Paketinizde GitHub'dan yayınlama kapalı.");
  if (needs.compose && !rights.compose) throw new AppPolicyError(403, "Paketinizde Docker Compose projeleri kapalı.");
  if (needs.auto_deploy && !rights.auto_deploy) throw new AppPolicyError(403, "Paketinizde otomatik yayınlama kapalı.");
}

/** Bir hesabın uygulama kilidi: bayinin toplamı ortak olduğu için bayi ailesi tek sıradadır. */
export async function appLockKey(pg: Db, userId: number): Promise<string> {
  const { rows } = await pg.query<{ root: number }>("SELECT COALESCE(reseller_id, id) AS root FROM users WHERE id = $1", [userId]);
  return `apps:${rows[0]?.root ?? userId}`;
}

/**
 * Uygulamanın sayılan sınırı: ayardaki değer ile çalışan (ve kurulmakta olan)
 * sürümünkinin büyüğü. Ayarı küçültmek, yeniden yayınlanana kadar yer açmaz.
 */
const COUNTED = `
  LEFT JOIN LATERAL (
    SELECT MAX(r.memory_mb) AS memory_mb, MAX(r.cpus) AS cpus FROM app_releases r
     WHERE r.app_id = a.id AND (r.status NOT IN ('live', 'failed')
        OR r.id = (SELECT MAX(l.id) FROM app_releases l WHERE l.app_id = a.id AND l.status = 'live'))
  ) running ON TRUE`;
export interface AppLimits {
  memory_mb: number;
  cpus: number;
}
export async function countedLimits(pg: Db, appId: number): Promise<AppLimits> {
  const { rows } = await pg.query<AppLimits>(
    `SELECT GREATEST(a.memory_mb, running.memory_mb)::int AS memory_mb, GREATEST(a.cpus, running.cpus)::float8 AS cpus FROM apps a ${COUNTED} WHERE a.id = $1`,
    [appId],
  );
  return rows[0] ?? { memory_mb: 0, cpus: 0 };
}
/** Yayının gerçekte kullanacağı sınır: mağaza uygulamasının veritabanı da ayrı konteynerdir. */
export function releaseLimits(app: { store_id: string | null; memory_mb: number; cpus: string | number }): AppLimits {
  const database = storeApp(app.store_id)?.database;
  return { memory_mb: app.memory_mb + (database?.memory_mb ?? 0), cpus: Number(app.cpus) * (database ? 2 : 1) };
}

interface QuotaInput {
  memory_mb: number;
  cpus: number;
  excludeAppId?: number;
}

/**
 * Uygulama sayısı, bellek ve işlemci toplamı: hesabın kendi paketi ve bayisinin
 * paketi ayrı ayrı denetlenir. Yöneticinin müşteri alan adına bağladığı
 * uygulama da o müşterinin hakkından sayılır (v2.0.0 ile aynı).
 */
export async function checkAppQuota(pg: Pool | PoolClient, account: { ownerId: number | null; domainId: number | null }, next: QuotaInput): Promise<string | null> {
  const { rows } = await pg.query<{ id: number; reseller_id: number | null }>(
    `SELECT id, reseller_id FROM users
      WHERE id = COALESCE($1::int, (SELECT user_id FROM domains WHERE id = $2)) AND role <> 'admin'`,
    [account.ownerId, account.domainId],
  );
  if (!rows[0]) return null;
  for (const id of [rows[0].id, rows[0].reseller_id]) {
    if (!id) continue;
    const { plan } = await accountPlan(pg, id);
    if (!plan) continue;
    const { rows: used } = await pg.query<{ apps: number; memory_mb: number; cpus: number }>(
      `SELECT COUNT(*)::int AS apps, COALESCE(SUM(GREATEST(a.memory_mb, running.memory_mb)), 0)::int AS memory_mb,
              COALESCE(SUM(GREATEST(a.cpus, running.cpus)), 0)::float8 AS cpus
         FROM apps a LEFT JOIN domains d ON d.id = a.domain_id JOIN users u ON u.id = COALESCE(a.user_id, d.user_id) ${COUNTED}
        WHERE (u.id = $1 OR u.reseller_id = $1) AND ($2::int IS NULL OR a.id <> $2)`,
      [id, next.excludeAppId ?? null],
    );
    const prefix = id === rows[0].id ? "" : "Hosting sağlayıcınızın ";
    if (plan.max_apps !== null && used[0].apps + 1 > plan.max_apps) return prefix + limitMessage(plan, plan.max_apps, "uygulama");
    if (plan.max_memory_mb !== null && used[0].memory_mb + next.memory_mb > plan.max_memory_mb) {
      return `${prefix}${plan.name} paketinin toplam ${plan.max_memory_mb} MB uygulama bellek sınırı aşılıyor.`;
    }
    if (plan.max_cpus !== null && used[0].cpus + next.cpus > Number(plan.max_cpus) + 1e-6) {
      return `${prefix}${plan.name} paketinin toplam ${plan.max_cpus} çekirdek uygulama işlemci sınırı aşılıyor.`;
    }
  }
  return null;
}

/** Agent'ın da uyguladığı sınırlar (agent/releases.ts policyInput). */
export interface AgentPolicy {
  owner: number;
  compose: boolean;
  build_minutes: number;
  disk_mb: number | null;
}
export const agentPolicy = (ownerId: number, rights: AppRights): AgentPolicy => ({
  owner: ownerId, compose: rights.compose, build_minutes: rights.build_minutes, disk_mb: rights.disk_mb,
});

interface ReleaseApp {
  id: number;
  user_id: number | null;
  server_id?: number | null;
  store_id: string | null;
  compose_service: string | null;
  domain_id: number | null;
  memory_mb: number;
  cpus: string;
}

/**
 * Her yayından önce, aynı veritabanı işlemi içinde çağrılır: elle, GitHub
 * bildirimiyle ve sırada bekleyen yayın aynı kapıdan geçer.
 */
export async function authorizeRelease(client: PoolClient, app: ReleaseApp, trigger: "manual" | "webhook" | "rollback", limits: AppLimits): Promise<AgentPolicy | null> {
  if (app.user_id === null) return null;
  const rights = await appRights(client, app.user_id);
  checkRights(rights, { server_id: app.server_id, store: app.store_id !== null, compose: app.compose_service !== null, auto_deploy: trigger === "webhook" });
  // Hesap (ve bayisi) kilitlenir: aynı anda gelen iki yayın sınırı birlikte aşamasın.
  await client.query("SELECT 1 FROM users WHERE id = $1 OR id = (SELECT reseller_id FROM users WHERE id = $1) ORDER BY id FOR UPDATE", [app.user_id]);
  // Bayinin sınırları bütün müşterilerinin toplamıdır; yoksa hesap açarak çoğaltılırdı.
  const { rows: users } = await client.query<{ reseller_id: number | null }>("SELECT reseller_id FROM users WHERE id = $1", [app.user_id]);
  const reseller = users[0]?.reseller_id ?? null;
  const shared = reseller === null ? null : await appRights(client, reseller);
  const { rows } = await client.query<{ own: number; family: number }>(
    `SELECT COUNT(*) FILTER (WHERE a.user_id = $1)::int AS own, COUNT(*)::int AS family
       FROM app_releases r JOIN apps a ON a.id = r.app_id JOIN users u ON u.id = a.user_id
      WHERE (u.id IN ($1, $2::int) OR u.reseller_id = $2::int) AND r.status NOT IN ('live', 'failed')`,
    [app.user_id, reseller],
  );
  if (rows[0].own >= rights.max_builds) {
    throw new AppPolicyError(409, `Paketiniz aynı anda en çok ${rights.max_builds} yayınlamaya izin veriyor. Süren yayınlama bitince yeniden deneyin.`, true);
  }
  if (shared && rows[0].family >= shared.max_builds) {
    throw new AppPolicyError(409, "Hosting sağlayıcınızın aynı anda yayınlama sınırı dolu. Biraz sonra yeniden deneyin.", true);
  }
  const quota = await checkAppQuota(client, { ownerId: app.user_id, domainId: null }, { ...limits, excludeAppId: app.id });
  if (trigger === "rollback") {
    // Bozuk sürümden geri dönmek hiçbir sayaca takılmamalı; yalnız eski sürüm
    // bugün sayılandan büyükse paketin yetmesi gerekir.
    const counted = await countedLimits(client, app.id);
    if (quota && (limits.memory_mb > counted.memory_mb || limits.cpus > counted.cpus)) throw new AppPolicyError(409, `Bu sürüm daha yüksek sınırla çalışıyordu. ${quota}`);
    return agentPolicy(app.user_id, rights);
  }
  if (quota) throw new AppPolicyError(409, quota);
  if (shared && shared.daily_deploys !== null) {
    const { rows: today } = await client.query<{ total: number }>(
      "SELECT COALESCE(SUM(deploys), 0)::int AS total FROM app_deploy_days WHERE day = CURRENT_DATE AND user_id IN (SELECT id FROM users WHERE id = $1 OR reseller_id = $1)",
      [reseller],
    );
    if (today[0].total >= shared.daily_deploys) throw new AppPolicyError(429, "Hosting sağlayıcınızın günlük yayınlama hakkı doldu. Yarın yeniden deneyin.");
  }
  const { rowCount } = await client.query(
    `INSERT INTO app_deploy_days AS d (user_id, day, deploys) SELECT $1, CURRENT_DATE, 1 WHERE $2::int IS NULL OR $2 > 0
     ON CONFLICT (user_id, day) DO UPDATE SET deploys = d.deploys + 1 WHERE $2::int IS NULL OR d.deploys < $2`,
    [app.user_id, rights.daily_deploys],
  );
  if (!rowCount) throw new AppPolicyError(429, `Paketinizin günlük ${rights.daily_deploys} yayınlama hakkı doldu. Yarın yeniden deneyin.`);
  return agentPolicy(app.user_id, rights);
}

/** Disk dolu hesap yeni sürüm yayınlayamaz; çalışan sürüm değişmez. */
export async function requireDiskRoom(pg: Pool, ownerId: number | null): Promise<void> {
  if (ownerId === null) return;
  const { rows } = await pg.query<{ id: number; disk_mb: number; name: string; ids: number[] }>(
    `SELECT owner.id, p.disk_mb, p.name, ARRAY(SELECT x.id FROM users x WHERE x.id = owner.id OR x.reseller_id = owner.id) AS ids
       FROM users me JOIN users owner ON owner.id IN (me.id, me.reseller_id) CROSS JOIN LATERAL account_plan(owner.id) p
      WHERE me.id = $1 AND p.disk_mb IS NOT NULL`,
    [ownerId],
  );
  for (const scope of rows) {
    const used = async (refresh: boolean) => {
      const [disk, { rows: apps }] = await Promise.all([
        accountsDisk(pg, scope.ids, refresh),
        // Uygulama imajı ve verisi kayıtlı ölçümden okunur; her yayında agent'ı bekletmez.
        pg.query<{ bytes: string }>(
          `SELECT COALESCE(SUM(COALESCE(apps, 0) + COALESCE(volumes, 0)), 0) AS bytes
             FROM (SELECT DISTINCT ON (user_id) apps, volumes FROM account_usage WHERE user_id = ANY($1) ORDER BY user_id, day DESC) latest`,
          [scope.ids],
        ),
      ]);
      return [...disk.values()].reduce((sum, item) => sum + item.bytes, 0) + Number(apps[0].bytes);
    };
    const limit = scope.disk_mb * 1024 * 1024;
    if ((await used(false)) < limit) continue;
    // Yer açan müşteri eski ölçüme takılmasın.
    await measureAccounts(pg, scope.ids).catch(() => undefined);
    if ((await used(true)) >= limit) {
      throw new AppPolicyError(409, `${scope.id === ownerId ? "" : "Hosting sağlayıcınızın "}${scope.name} paketinin ${scope.disk_mb} MB disk alanı dolu. Yer açmadan yeni sürüm yayınlanamaz; çalışan sürüm değişmedi.`);
    }
  }
}

/** Adlar sunucuda ortaktır: önek, başka müşterinin silinmiş verisine ve adına ulaşılmasını önler. */
export const ownedName = (ownerId: number | null, name: string): string => (ownerId === null ? name : `m${ownerId}-${name}`);
