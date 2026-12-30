import type { Pool, PoolClient } from "pg";
import type { CurrentUser } from "../plugins/auth.js";
import { withAccountLock } from "./databases.js";
import { accountPlan, limitMessage, type Plan } from "./plans.js";

type Db = Pool | PoolClient;

/**
 * Paket bazlı 14 barındırma yetkisi.
 *
 * Kurallar:
 * - Yönetici (admin) tüm yetkilere sahiptir.
 * - Müşteri / bayi kendi hosting paketinin yetkilerine tabidir.
 * - Bayiye bağlı müşterinin etkin yetkisi: (müşterinin paketi) ∩ (bayinin paketi).
 *   Bayi kendisinde olmayan bir yetkiyi müşterisine veremez.
 * - Paketi olmayan hesaplarda mevcut (v3.3.0 öncesi) temel yetkiler açık kalır;
 *   yeni opt-in yetkiler (domain_create, domain_delete, windows_hosting, apps) kapalıdır.
 * - Ekip üyesi (member) hiçbir koşulda ana alan adı ekleyemez veya silemez; diğer
 *   alanlarda kendi kapsamı ile hesap sahibinin paket yetkilerinin kesişimini alır.
 */
export interface HostingRights {
  domain_create: boolean;
  domain_delete: boolean;
  subdomains: boolean;
  aliases: boolean;
  dns: boolean;
  ssl: boolean;
  mail: boolean;
  ftp: boolean;
  databases: boolean;
  wordpress: boolean;
  backups: boolean;
  apps: boolean;
  linux_hosting: boolean;
  windows_hosting: boolean;
  platform_choice: boolean;
  php: boolean;
  aspnet_core: boolean;
  aspnet_framework: boolean;
  classic_asp: boolean;
  mysql: boolean;
  mssql: boolean;
}

export type HostingRightKey = keyof HostingRights;

export const ALL_HOSTING_RIGHTS: HostingRights = {
  domain_create: true,
  domain_delete: true,
  subdomains: true,
  aliases: true,
  dns: true,
  ssl: true,
  mail: true,
  ftp: true,
  databases: true,
  wordpress: true,
  backups: true,
  apps: true,
  linux_hosting: true,
  windows_hosting: true,
  platform_choice: true,
  php: true,
  aspnet_core: true,
  aspnet_framework: true,
  classic_asp: true,
  mysql: true,
  mssql: true,
};

/** Paketi seçilmemiş hesaplar için geriye dönük uyumlu varsayılan yetkiler. */
export const NO_PLAN_RIGHTS: HostingRights = {
  domain_create: false,
  domain_delete: false,
  subdomains: true,
  aliases: true,
  dns: true,
  ssl: true,
  mail: true,
  ftp: true,
  databases: true,
  wordpress: true,
  backups: true,
  apps: false,
  linux_hosting: true,
  windows_hosting: false,
  platform_choice: false,
  php: true,
  aspnet_core: false,
  aspnet_framework: false,
  classic_asp: false,
  mysql: true,
  mssql: false,
};

export const HOSTING_RIGHT_LABELS: Record<HostingRightKey, string> = {
  domain_create: "alan adı ekleme",
  domain_delete: "alan adı silme",
  subdomains: "alt alan adı oluşturma",
  aliases: "ek alan adı (alias) oluşturma",
  dns: "DNS yönetimi",
  ssl: "SSL yönetimi",
  mail: "e-posta yönetimi",
  ftp: "FTP yönetimi",
  databases: "veritabanı oluşturma",
  wordpress: "WordPress yönetimi",
  backups: "yedekleme ve geri yükleme",
  apps: "uygulama yayınlama",
  linux_hosting: "Linux barındırma",
  windows_hosting: "Windows barındırma",
  platform_choice: "barındırma platformu seçimi",
  php: "PHP desteği",
  aspnet_core: "ASP.NET Core desteği",
  aspnet_framework: "ASP.NET Framework desteği",
  classic_asp: "Classic ASP desteği",
  mysql: "MySQL/MariaDB desteği",
  mssql: "Microsoft SQL Server desteği",
};

export const PLAN_PERMISSION_COLUMNS = [
  "allow_domain_create",
  "allow_domain_delete",
  "allow_subdomains",
  "allow_aliases",
  "allow_dns",
  "allow_ssl",
  "allow_mail",
  "allow_ftp",
  "allow_databases",
  "allow_wordpress",
  "allow_backups",
  "allow_linux_hosting",
  "allow_windows_hosting",
  "allow_platform_choice",
  "allow_php",
  "allow_aspnet_core",
  "allow_aspnet_framework",
  "allow_classic_asp",
  "allow_mysql",
  "allow_mssql",
] as const;

export function rightsFromPlan(plan: Plan | null): HostingRights {
  if (!plan) return { ...NO_PLAN_RIGHTS };
  return {
    domain_create: Boolean(plan.allow_domain_create),
    domain_delete: Boolean(plan.allow_domain_delete),
    subdomains: Boolean(plan.allow_subdomains),
    aliases: Boolean(plan.allow_aliases),
    dns: Boolean(plan.allow_dns),
    ssl: Boolean(plan.allow_ssl),
    mail: Boolean(plan.allow_mail),
    ftp: Boolean(plan.allow_ftp),
    databases: Boolean(plan.allow_databases),
    wordpress: Boolean(plan.allow_wordpress),
    backups: Boolean(plan.allow_backups),
    apps: Boolean(plan.apps_enabled),
    linux_hosting: Boolean(plan.allow_linux_hosting),
    windows_hosting: Boolean(plan.allow_windows_hosting),
    platform_choice: Boolean(plan.allow_platform_choice),
    php: Boolean(plan.allow_php),
    aspnet_core: Boolean(plan.allow_aspnet_core),
    aspnet_framework: Boolean(plan.allow_aspnet_framework),
    classic_asp: Boolean(plan.allow_classic_asp),
    mysql: Boolean(plan.allow_mysql),
    mssql: Boolean(plan.allow_mssql),
  };
}

export function intersectHostingRights(own: HostingRights, parent: HostingRights): HostingRights {
  return {
    domain_create: own.domain_create && parent.domain_create,
    domain_delete: own.domain_delete && parent.domain_delete,
    subdomains: own.subdomains && parent.subdomains,
    aliases: own.aliases && parent.aliases,
    dns: own.dns && parent.dns,
    ssl: own.ssl && parent.ssl,
    mail: own.mail && parent.mail,
    ftp: own.ftp && parent.ftp,
    databases: own.databases && parent.databases,
    wordpress: own.wordpress && parent.wordpress,
    backups: own.backups && parent.backups,
    apps: own.apps && parent.apps,
    linux_hosting: own.linux_hosting && parent.linux_hosting,
    windows_hosting: own.windows_hosting && parent.windows_hosting,
    platform_choice: own.platform_choice && parent.platform_choice,
    php: own.php && parent.php,
    aspnet_core: own.aspnet_core && parent.aspnet_core,
    aspnet_framework: own.aspnet_framework && parent.aspnet_framework,
    classic_asp: own.classic_asp && parent.classic_asp,
    mysql: own.mysql && parent.mysql,
    mssql: own.mssql && parent.mssql,
  };
}

/** Hesap sahibinin (bayi üst sınırı dahil) etkin hosting yetkileri. */
export async function hostingRights(pg: Db, userId: number): Promise<HostingRights> {
  const { rows } = await pg.query<{ role: string; reseller_id: number | null }>(
    "SELECT role, reseller_id FROM users WHERE id = $1",
    [userId],
  );
  if (!rows[0]) {
    return {
      domain_create: false,
      domain_delete: false,
      subdomains: false,
      aliases: false,
      dns: false,
      ssl: false,
      mail: false,
      ftp: false,
      databases: false,
      wordpress: false,
      backups: false,
      apps: false,
      linux_hosting: false,
      windows_hosting: false,
      platform_choice: false,
      php: false,
      aspnet_core: false,
      aspnet_framework: false,
      classic_asp: false,
      mysql: false,
      mssql: false,
    };
  }
  if (rows[0].role === "admin") return { ...ALL_HOSTING_RIGHTS };
  const own = rightsFromPlan((await accountPlan(pg, userId)).plan);
  if (!rows[0].reseller_id) return own;
  const parent = rightsFromPlan((await accountPlan(pg, rows[0].reseller_id)).plan);
  return intersectHostingRights(own, parent);
}

/** Oturum açmış kullanıcının (ekip üyesi kısıtları dahil) arayüzde göreceği ve API'de kullanacağı yetkiler. */
export async function effectiveRights(pg: Db, user: CurrentUser): Promise<HostingRights> {
  if (user.role === "admin" && !user.member) return { ...ALL_HOSTING_RIGHTS };
  const base = await hostingRights(pg, user.id);
  if (!user.member) return base;
  const areas = user.member.areas;
  return {
    domain_create: false,
    domain_delete: false,
    subdomains: base.subdomains && areas.web === "write",
    aliases: base.aliases && areas.web === "write",
    dns: base.dns && Boolean(areas.dns),
    ssl: base.ssl && Boolean(areas.ssl),
    mail: base.mail && Boolean(areas.mail),
    ftp: base.ftp && Boolean(areas.ftp),
    databases: base.databases && Boolean(areas.databases),
    wordpress: base.wordpress && Boolean(areas.wordpress),
    backups: base.backups && Boolean(areas.backups),
    apps: base.apps && Boolean(areas.apps),
    linux_hosting: base.linux_hosting,
    windows_hosting: base.windows_hosting,
    platform_choice: false,
    php: base.php,
    aspnet_core: base.aspnet_core,
    aspnet_framework: base.aspnet_framework,
    classic_asp: base.classic_asp,
    mysql: base.mysql,
    mssql: base.mssql && Boolean(areas.databases),
  };
}

/**
 * İşlem için paket yetkisi var mı? Yoksa kullanıcıya dönecek Türkçe 403 nedeni.
 * Yönetici sınırlanmaz. Bayi müşterisi adına işlem yapıyorsa hem bayinin hem
 * müşterinin etkin paket yetkisi aranır (zaten kesişim olduğu için targetOwnerId yeterlidir,
 * bayi kendi hesabı için de kontrol edilir).
 */
export async function hostingRightProblem(
  pg: Db,
  actor: CurrentUser,
  right: HostingRightKey,
  targetOwnerId?: number,
): Promise<string | null> {
  if (actor.role === "admin" && !actor.member) return null;
  if (actor.member && (right === "domain_create" || right === "domain_delete")) {
    return "Ekip üyeleri ana alan adı ekleyemez veya silemez. Hesap sahibinden isteyin.";
  }
  const ownerId = targetOwnerId ?? actor.id;
  const rights = await hostingRights(pg, ownerId);
  if (rights[right]) {
    if (actor.role === "reseller" && ownerId !== actor.id) {
      const ownRights = await hostingRights(pg, actor.id);
      if (!ownRights[right]) {
        return `Bayi paketinizde ${HOSTING_RIGHT_LABELS[right]} yetkisi kapalı. Sunucu yöneticinizle görüşün.`;
      }
    }
    return null;
  }
  return `Hosting paketinizde ${HOSTING_RIGHT_LABELS[right]} yetkisi kapalı. Hosting sağlayıcınızla görüşün.`;
}

// --- Paylaşılan bayi aile kotası ve kilidi -----------------------------------

export type FamilyQuotaResource =
  | "domains"
  | "subdomains"
  | "aliases"
  | "databases"
  | "mail"
  | "ftp"
  | "cron"
  | "redis_mb"
  | "windows_sites"
  | "windows_mssql_dbs";

const FAMILY_LIMIT_META: Record<FamilyQuotaResource, { column: keyof Plan; label: string; unit?: string }> = {
  domains: { column: "max_domains", label: "alan adı" },
  subdomains: { column: "max_subdomains", label: "alt alan adı" },
  aliases: { column: "max_aliases", label: "ek alan adı" },
  databases: { column: "max_databases", label: "veritabanı" },
  mail: { column: "max_mail_accounts", label: "e-posta hesabı" },
  ftp: { column: "max_ftp_accounts", label: "FTP hesabı" },
  cron: { column: "max_cron_jobs", label: "zamanlanmış görev" },
  redis_mb: { column: "redis_mb", label: "MB Redis belleği" },
  windows_sites: { column: "windows_max_sites", label: "Windows sitesi" },
  windows_mssql_dbs: { column: "windows_max_mssql_dbs", label: "MSSQL veritabanı" },
};

/** Hesabın bağlı olduğu kök hesap: bayinin müşterisiyse bayinin id'si, yoksa kendisi. */
export async function familyRootId(pg: Db, userId: number): Promise<number> {
  const { rows } = await pg.query<{ root: number }>(
    "SELECT COALESCE(reseller_id, id) AS root FROM users WHERE id = $1",
    [userId],
  );
  return rows[0]?.root ?? userId;
}

/** Aynı bayi ailesindeki eşzamanlı kota yarışlarını tek sıraya alır. */
export async function withFamilyLock<T>(pg: Db, userId: number, work: () => Promise<T>): Promise<T> {
  const root = await familyRootId(pg, userId);
  return withAccountLock(`family:${root}`, work);
}

async function countFamilyResource(pg: Db, ownerIds: number[], resource: FamilyQuotaResource): Promise<number> {
  let sql: string;
  switch (resource) {
    case "domains":
      sql = "SELECT COUNT(*)::int AS total FROM domains WHERE user_id = ANY($1) AND parent_id IS NULL";
      break;
    case "subdomains":
      sql = "SELECT COUNT(*)::int AS total FROM domains WHERE user_id = ANY($1) AND parent_id IS NOT NULL";
      break;
    case "aliases":
      sql = "SELECT COUNT(*)::int AS total FROM domain_aliases a JOIN domains d ON d.id = a.domain_id WHERE d.user_id = ANY($1)";
      break;
    case "databases":
      sql = "SELECT COUNT(*)::int AS total FROM panel_databases x JOIN domains d ON d.id = x.domain_id WHERE d.user_id = ANY($1)";
      break;
    case "mail":
      sql = "SELECT COUNT(*)::int AS total FROM mail_accounts x JOIN domains d ON d.id = x.domain_id WHERE d.user_id = ANY($1)";
      break;
    case "ftp":
      sql = "SELECT COUNT(*)::int AS total FROM ftp_accounts x JOIN domains d ON d.id = x.domain_id WHERE d.user_id = ANY($1)";
      break;
    case "cron":
      sql = "SELECT COUNT(*)::int AS total FROM cron_jobs x JOIN domains d ON d.id = x.domain_id WHERE d.user_id = ANY($1)";
      break;
    case "redis_mb":
      sql = "SELECT COALESCE(SUM(r.memory_mb), 0)::int AS total FROM domain_redis r JOIN domains d ON d.id = r.domain_id WHERE d.user_id = ANY($1)";
      break;
    case "windows_sites":
      sql = `SELECT (
        (SELECT COUNT(*)::int FROM domains WHERE user_id = ANY($1) AND parent_id IS NULL AND hosting_platform = 'windows')
        + (SELECT COUNT(*)::int FROM windows_sites WHERE user_id = ANY($1) AND domain_id IS NULL)
      )::int AS total`;
      break;
    case "windows_mssql_dbs":
      sql = "SELECT COUNT(*)::int AS total FROM windows_mssql_databases WHERE user_id = ANY($1)";
      break;
  }
  const { rows } = await pg.query<{ total: number }>(sql, [ownerIds]);
  return Number(rows[0]?.total ?? 0);
}

/**
 * Hem hesabın kendi paket sınırını hem de bağlı olduğu bayinin aile toplamını
 * (bayi + tüm müşterileri) denetler. Aşım varsa 409 Türkçe hata mesajı döner.
 */
export async function checkFamilyQuota(
  pg: Db,
  targetUserId: number,
  resource: FamilyQuotaResource,
  delta = 1,
): Promise<string | null> {
  const { rows } = await pg.query<{ id: number; role: string; reseller_id: number | null }>(
    "SELECT id, role, reseller_id FROM users WHERE id = $1",
    [targetUserId],
  );
  if (!rows[0] || rows[0].role === "admin") return null;

  const meta = FAMILY_LIMIT_META[resource];
  const scopes: Array<{ accountId: number; resellerScope: boolean }> = [
    { accountId: rows[0].id, resellerScope: rows[0].role === "reseller" },
  ];
  if (rows[0].reseller_id) {
    scopes.push({ accountId: rows[0].reseller_id, resellerScope: true });
  }

  for (const scope of scopes) {
    const { plan } = await accountPlan(pg, scope.accountId);
    if (!plan) continue;
    const limit = plan[meta.column] as number | null;
    if (limit === null || limit === undefined) continue;

    const ownerIds = scope.resellerScope
      ? (
          await pg.query<{ id: number }>(
            "SELECT id FROM users WHERE id = $1 OR reseller_id = $1",
            [scope.accountId],
          )
        ).rows.map((r) => r.id)
      : [scope.accountId];

    const used = await countFamilyResource(pg, ownerIds, resource);
    if (used + delta > limit) {
      const isUpper = scope.accountId !== targetUserId;
      if (isUpper) {
        return `Hosting sağlayıcınızın ${plan.name} paketinin toplam ${limit} ${meta.label} sınırı dolu. Sağlayıcınızla görüşün.`;
      }
      return limitMessage(plan, limit, meta.label);
    }
  }
  return null;
}
