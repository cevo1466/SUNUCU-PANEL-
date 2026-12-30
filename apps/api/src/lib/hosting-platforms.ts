import type { Pool, PoolClient } from "pg";
import type { CurrentUser } from "../plugins/auth.js";
import { hostingRights, type HostingRights } from "./hosting-rights.js";
import { accountPlan, type Plan } from "./plans.js";
import type { ManagedServerRow } from "./servers.js";
import { callWindowsAgent, WindowsHostingError } from "./windows.js";

type Db = Pool | PoolClient;

export type HostingPlatform = "linux" | "windows";
export type WindowsSiteKind = "static" | "aspnet_core" | "aspnet_framework" | "classic_asp";

export interface PlatformCardState {
  platform: HostingPlatform;
  available: boolean;
  disabled_reason: string | null;
  technologies: string[];
  /** Yalnız yönetici veya manuel sunucu ataması yetkiliyse dolu gelir; müşteriye iç altyapı detayı sızdırılmaz. */
  eligible_servers?: Array<{
    id: number;
    name: string;
    status: string;
    hosted_domains: number;
    max_domains_capacity: number | null;
    available_capacity: number | null;
    maintenance_mode: boolean;
    accepting_accounts: boolean;
  }>;
}

export interface PlatformResolution {
  default_platform: HostingPlatform;
  allow_platform_choice: boolean;
  server_assignment_mode: "auto" | "manual";
  platforms: {
    linux: PlatformCardState;
    windows: PlatformCardState;
  };
}

export interface ServerWithLoad extends ManagedServerRow {
  hosted_domains: number;
}

const LINUX_ALL_TECH = ["PHP", "WordPress", "Nginx", "Apache", "MySQL/MariaDB"];
const WINDOWS_ALL_TECH = [
  "Microsoft IIS",
  "ASP.NET Framework",
  "ASP.NET Core",
  "Web Forms",
  "Classic ASP",
  "Microsoft SQL Server",
];

/** Planın izin verdiği teknolojileri kart rozeti listesine dönüştürür. */
export function platformTechBadges(platform: HostingPlatform, rights: HostingRights): string[] {
  if (platform === "linux") {
    const list: string[] = [];
    if (rights.php) list.push("PHP");
    if (rights.wordpress) list.push("WordPress");
    list.push("Nginx", "Apache");
    if (rights.mysql) list.push("MySQL/MariaDB");
    return list.length ? list : LINUX_ALL_TECH;
  }
  const list: string[] = ["Microsoft IIS"];
  if (rights.aspnet_framework) list.push("ASP.NET Framework", "Web Forms");
  if (rights.aspnet_core) list.push("ASP.NET Core");
  if (rights.classic_asp) list.push("Classic ASP");
  if (rights.mssql) list.push("Microsoft SQL Server");
  return list.length > 1 ? list : WINDOWS_ALL_TECH;
}

/** Sunucuların barındırdığı alan adı/site yüküyle birlikte listesini getirir. */
export async function listServersWithLoad(pg: Db, platform?: HostingPlatform): Promise<ServerWithLoad[]> {
  const { rows } = await pg.query<ServerWithLoad>(
    `SELECT s.*,
            (
              CASE WHEN s.platform = 'windows' THEN (
                SELECT COUNT(*)::int FROM (
                  SELECT d.id FROM domains d WHERE d.hosting_platform = 'windows' AND d.windows_server_id = s.id AND d.parent_id IS NULL
                  UNION ALL
                  SELECT w.id FROM windows_sites w WHERE w.server_id = s.id AND w.domain_id IS NULL
                ) t
              ) ELSE (
                SELECT COUNT(*)::int FROM domains d WHERE d.hosting_platform = 'linux' AND d.linux_server_id = s.id AND d.parent_id IS NULL
              ) END
            ) AS hosted_domains
       FROM managed_servers s
      WHERE ($1::text IS NULL OR s.platform = $1)
      ORDER BY s.name`,
    [platform ?? null],
  );
  return rows.map((row) => ({ ...row, hosted_domains: Number(row.hosted_domains ?? 0) }));
}

interface EffectivePlanChain {
  ownPlan: Plan | null;
  resellerPlan: Plan | null;
  isAdmin: boolean;
}

async function loadPlanChain(pg: Db, ownerId: number): Promise<EffectivePlanChain> {
  const { rows } = await pg.query<{ role: string; reseller_id: number | null }>(
    "SELECT role, reseller_id FROM users WHERE id = $1",
    [ownerId],
  );
  if (!rows[0] || rows[0].role === "admin") {
    return { ownPlan: null, resellerPlan: null, isAdmin: true };
  }
  const ownPlan = (await accountPlan(pg, ownerId)).plan;
  const resellerPlan = rows[0].reseller_id ? (await accountPlan(pg, rows[0].reseller_id)).plan : null;
  return { ownPlan, resellerPlan, isAdmin: false };
}

/**
 * Bir hesap sahibinin belirli bir platformdaki hangi yönetilen sunuculara erişebileceğini hesaplar.
 * - Yönetici: tüm aktif sunucular.
 * - Müşteri/Bayi: paketindeki `windows_servers` / `linux_servers` (boşsa: Windows için paket
 *   `allow_windows_hosting` açıksa tüm Windows sunucuları; Linux için `{0}` yani yerel sunucu)
 *   ∩ üst bayi paketi ∩ müşteri bazlı `customer_server_restrictions` (deny çıkar, allow varsa daralt).
 *   Her müşteri için manuel `server_permissions` zorunlu değildir.
 */
export async function eligibleWindowsServers(
  pg: Db,
  ownerId: number,
  opts: { includeAllStates?: boolean } = {},
): Promise<{
  servers: ServerWithLoad[];
  assignmentMode: "auto" | "manual";
  hasPlanRight: boolean;
}> {
  const [{ ownPlan, resellerPlan, isAdmin }, rights, allWin] = await Promise.all([
    loadPlanChain(pg, ownerId),
    hostingRights(pg, ownerId),
    listServersWithLoad(pg, "windows"),
  ]);

  if (isAdmin) {
    const enabled = opts.includeAllStates ? allWin : allWin.filter((s) => s.enabled);
    return { servers: enabled, assignmentMode: "manual", hasPlanRight: true };
  }

  if (!rights.windows_hosting) {
    return { servers: [], assignmentMode: ownPlan?.server_assignment_mode ?? "auto", hasPlanRight: false };
  }

  const enabledWin = allWin.filter((s) => s.enabled);

  // Paket izin listesi (boş dizi = tüm Windows sunucuları paket kapsamında)
  const planAllows = (plan: Plan | null, serverId: number): boolean => {
    if (!plan) return false;
    if (!plan.allow_windows_hosting) return false;
    const list = plan.windows_servers ?? [];
    if (list.length === 0) return true;
    return list.includes(serverId);
  };

  let candidates = enabledWin.filter((s) => {
    if (!planAllows(ownPlan, s.id)) return false;
    if (resellerPlan && !planAllows(resellerPlan, s.id)) return false;
    return true;
  });

  // Müşteri bazlı özel kısıtlamalar (customer_server_restrictions)
  const { rows: restrictions } = await pg.query<{ server_id: number; mode: "allow" | "deny" }>(
    `SELECT r.server_id, r.mode
       FROM customer_server_restrictions r
       JOIN managed_servers s ON s.id = r.server_id
      WHERE r.user_id = $1 AND s.platform = 'windows'`,
    [ownerId],
  );
  const denied = new Set(restrictions.filter((r) => r.mode === "deny").map((r) => r.server_id));
  const allowedOnly = new Set(restrictions.filter((r) => r.mode === "allow").map((r) => r.server_id));

  candidates = candidates.filter((s) => !denied.has(s.id));
  if (allowedOnly.size > 0) {
    candidates = candidates.filter((s) => allowedOnly.has(s.id));
  }

  return {
    servers: candidates,
    assignmentMode: ownPlan?.server_assignment_mode ?? "auto",
    hasPlanRight: true,
  };
}

/** Sunucunun yeni hesap almaya hazır olup olmadığını sınıflandırır. */
export function serverAvailabilityState(
  server: ServerWithLoad,
): "ready" | "not_ready" | "maintenance" | "capacity_full" {
  if (!server.enabled || server.status === "pending") return "not_ready";
  if (server.maintenance_mode || server.status === "offline" || server.status === "error") return "maintenance";
  if (!server.accepting_accounts) return "capacity_full";
  if (server.max_domains_capacity !== null && server.max_domains_capacity !== undefined) {
    if (server.hosted_domains >= Number(server.max_domains_capacity)) return "capacity_full";
  }
  return "ready";
}

/**
 * Birden fazla uygun sunucu varsa kapasite oranı, CPU/RAM kullanımı ve gecikmeye göre
 * en uygun sunucuyu deterministik olarak puanlar (düşük puan = daha uygun).
 */
export function scoreServerForPlacement(server: ServerWithLoad): number {
  const cap = server.max_domains_capacity ? Number(server.max_domains_capacity) : null;
  const capacityRatio = cap && cap > 0 ? server.hosted_domains / cap : server.hosted_domains / 100;
  const metrics = (server.last_metrics ?? null) as { cpu_percent?: number; memory_percent?: number; disk_percent?: number } | null;
  const cpuPct = typeof metrics?.cpu_percent === "number" ? metrics.cpu_percent : 20;
  const memPct = typeof metrics?.memory_percent === "number" ? metrics.memory_percent : 20;
  const diskPct = typeof metrics?.disk_percent === "number" ? metrics.disk_percent : 20;
  const latencyScore = Math.min(10, (server.latency_ms ?? 50) / 100);
  return capacityRatio * 50 + cpuPct * 0.2 + memPct * 0.2 + diskPct * 0.1 + latencyScore;
}

export function pickBestReadyServer(servers: ServerWithLoad[]): ServerWithLoad | null {
  const ready = servers.filter((s) => serverAvailabilityState(s) === "ready");
  if (ready.length === 0) return null;
  return [...ready].sort((a, b) => {
    const diff = scoreServerForPlacement(a) - scoreServerForPlacement(b);
    if (Math.abs(diff) > 0.0001) return diff;
    if (a.hosted_domains !== b.hosted_domains) return a.hosted_domains - b.hosted_domains;
    return a.id - b.id;
  })[0];
}

/** Kullanılamayan Windows platformu için kullanıcıya gösterilecek gerçek Türkçe neden. */
export function windowsDisabledReason(servers: ServerWithLoad[], hasPlanRight: boolean): string | null {
  if (!hasPlanRight) return "Hosting paketiniz Windows desteği içermiyor.";
  const ready = servers.filter((s) => serverAvailabilityState(s) === "ready");
  if (ready.length > 0) return null;
  const activeStates = servers.map((s) => serverAvailabilityState(s));
  if (servers.length === 0 || activeStates.every((st) => st === "not_ready")) {
    return "Windows hosting altyapısı henüz hazır değil.";
  }
  if (activeStates.some((st) => st === "capacity_full")) {
    return "Kullanılabilir sunucu kapasitesi bulunmuyor.";
  }
  if (activeStates.some((st) => st === "maintenance")) {
    return "Windows sunucusu geçici olarak bakımda.";
  }
  return "Windows hosting altyapısı henüz hazır değil.";
}

/**
 * Alan adı ekleme ekranı için Linux ve Windows platform kart durumlarını hesaplar.
 * Müşteriye gereksiz iç sunucu IP'leri veya altyapı komutları asla döndürülmez.
 */
export async function resolvePlatformOptions(
  pg: Db,
  actor: CurrentUser,
  targetOwnerId?: number,
): Promise<PlatformResolution> {
  const ownerId = targetOwnerId ?? actor.id;
  const isAdmin = actor.role === "admin" && !actor.member;
  const [{ ownPlan, isAdmin: ownerIsAdmin }, rights, winInfo] = await Promise.all([
    loadPlanChain(pg, ownerId),
    hostingRights(pg, ownerId),
    eligibleWindowsServers(pg, ownerId),
  ]);

  const defaultPlatform: HostingPlatform = ownPlan?.default_platform === "windows" ? "windows" : "linux";
  const allowChoice = isAdmin || ownerIsAdmin ? true : ownPlan ? Boolean(ownPlan.allow_platform_choice) : true;
  const assignmentMode: "auto" | "manual" = isAdmin ? "manual" : ownPlan?.server_assignment_mode ?? "auto";

  // Linux durumu
  let linuxDisabled: string | null = null;
  if (!isAdmin && !ownerIsAdmin && !rights.linux_hosting) {
    linuxDisabled = "Hosting paketiniz Linux desteği içermiyor.";
  } else if (!isAdmin && !ownerIsAdmin && !allowChoice && defaultPlatform !== "linux") {
    linuxDisabled = "Hosting paketiniz yalnızca Windows barındırma için sabitlenmiş.";
  }

  // Windows durumu
  let winDisabled = windowsDisabledReason(winInfo.servers, isAdmin || ownerIsAdmin || winInfo.hasPlanRight);
  if (!winDisabled && !isAdmin && !ownerIsAdmin && !allowChoice && defaultPlatform !== "windows") {
    winDisabled = "Hosting paketiniz yalnızca Linux barındırma için sabitlenmiş.";
  }

  const exposeServers = isAdmin || assignmentMode === "manual";
  const winReadyList = winInfo.servers.filter((s) => serverAvailabilityState(s) === "ready");
  const serverSummary = (s: ServerWithLoad) => ({
    id: s.id,
    name: s.name,
    status: s.status,
    hosted_domains: s.hosted_domains,
    max_domains_capacity: s.max_domains_capacity !== null && s.max_domains_capacity !== undefined ? Number(s.max_domains_capacity) : null,
    available_capacity:
      s.max_domains_capacity !== null && s.max_domains_capacity !== undefined
        ? Math.max(0, Number(s.max_domains_capacity) - s.hosted_domains)
        : null,
    maintenance_mode: Boolean(s.maintenance_mode),
    accepting_accounts: s.accepting_accounts !== false,
  });

  // Müşteriye gösterilecek varsayılan seçim: kullanılabilir olanı seç
  let effectiveDefault: HostingPlatform = defaultPlatform;
  if (effectiveDefault === "windows" && winDisabled && !linuxDisabled) effectiveDefault = "linux";
  if (effectiveDefault === "linux" && linuxDisabled && !winDisabled) effectiveDefault = "windows";

  return {
    default_platform: effectiveDefault,
    allow_platform_choice: allowChoice,
    server_assignment_mode: assignmentMode,
    platforms: {
      linux: {
        platform: "linux",
        available: linuxDisabled === null,
        disabled_reason: linuxDisabled,
        technologies: platformTechBadges("linux", rights),
      },
      windows: {
        platform: "windows",
        available: winDisabled === null,
        disabled_reason: winDisabled,
        technologies: platformTechBadges("windows", rights),
        ...(exposeServers ? { eligible_servers: (isAdmin ? winInfo.servers : winReadyList).map(serverSummary) } : {}),
      },
    },
  };
}

/**
 * Windows barındırma için sunucuyu çözer ve yetki/kapasite/bakım kontrollerini API seviyesinde uygular.
 * - Müşteri/otomatik modda en uygun sunucuyu otomatik seçer.
 * - Yönetici veya manuel atama modunda `requestedServerId` doğrulayarak kullanır.
 */
export async function resolveTargetWindowsServer(
  pg: Db,
  actor: CurrentUser,
  ownerId: number,
  requestedServerId: number | null | undefined,
): Promise<{ server: ServerWithLoad } | { status: number; error: string }> {
  const isAdmin = actor.role === "admin" && !actor.member;
  const [{ ownPlan }, winInfo] = await Promise.all([
    loadPlanChain(pg, ownerId),
    eligibleWindowsServers(pg, ownerId),
  ]);

  if (!isAdmin && !winInfo.hasPlanRight) {
    return { status: 403, error: "Hosting paketiniz Windows desteği içermiyor." };
  }

  // Platform seçimi kapalı ve varsayılan Linux ise müşteri Windows açamaz.
  if (!isAdmin && ownPlan && !ownPlan.allow_platform_choice && ownPlan.default_platform !== "windows") {
    return { status: 403, error: "Hosting paketinizde platform seçimi Linux olarak sabitlenmiş." };
  }

  if (requestedServerId) {
    const found = winInfo.servers.find((s) => s.id === requestedServerId);
    if (!found) {
      // Sunucu var mı yoksa yetki dışı mı?
      const { rows } = await pg.query<{ id: number; platform: string; enabled: boolean }>(
        "SELECT id, platform, enabled FROM managed_servers WHERE id = $1",
        [requestedServerId],
      );
      if (!rows[0] || rows[0].platform !== "windows" || !rows[0].enabled) {
        return { status: 409, error: "Windows hosting altyapısı henüz hazır değil." };
      }
      return { status: 403, error: "Seçilen Windows sunucusu hosting paketiniz veya hesap kısıtlamalarınız kapsamında değil." };
    }
    const state = serverAvailabilityState(found);
    if (!isAdmin && state !== "ready") {
      const reason =
        state === "maintenance"
          ? "Windows sunucusu geçici olarak bakımda."
          : state === "capacity_full"
            ? "Kullanılabilir sunucu kapasitesi bulunmuyor."
            : "Windows hosting altyapısı henüz hazır değil.";
      return { status: 409, error: reason };
    }
    if (isAdmin && state === "not_ready") {
      return { status: 409, error: "Seçilen Windows sunucusu henüz eşleştirilmemiş veya devre dışı." };
    }
    return { server: found };
  }

  // Otomatik en iyi sunucu seçimi
  const best = pickBestReadyServer(winInfo.servers);
  if (!best) {
    const reason = windowsDisabledReason(winInfo.servers, true) ?? "Windows hosting altyapısı henüz hazır değil.";
    return { status: 409, error: reason };
  }
  return { server: best };
}

/** Windows sunucusunda müşteri veya bayi işlem yapabilir mi? (Paket + kısıt + sahip kontrolü.) */
export async function canUseWindowsServer(
  pg: Db,
  actor: CurrentUser,
  serverId: number,
  ownerId?: number,
): Promise<boolean> {
  if (actor.role === "admin" && !actor.member) return true;
  const targetId = ownerId ?? actor.id;
  const { servers, hasPlanRight } = await eligibleWindowsServers(pg, targetId);
  if (!hasPlanRight) return false;
  if (servers.some((s) => s.id === serverId)) return true;
  // Geriye dönük uyumluluk: açık server_permissions kaydı varsa ve kısıtlı değilse izin ver.
  const { rows } = await pg.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM server_permissions p
        WHERE p.server_id = $1 AND p.user_id = $2
     ) AND NOT EXISTS (
       SELECT 1 FROM customer_server_restrictions r
        WHERE r.server_id = $1 AND r.user_id = $2 AND r.mode = 'deny'
     ) AS ok`,
    [serverId, targetId],
  );
  return Boolean(rows[0]?.ok);
}

/** Güvenli, benzersiz ve izole IIS Application Pool adı üretir. */
export function buildIsolatedAppPoolName(ownerId: number, domainName: string): string {
  const clean = domainName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 42);
  return `sp_u${ownerId}_${clean}`;
}

export function hasRealMtlsBundle(server: Pick<ManagedServerRow, "ca_cert_pem" | "client_cert_pem">): boolean {
  return (
    typeof server.ca_cert_pem === "string" &&
    server.ca_cert_pem.includes("-----BEGIN CERTIFICATE-----") &&
    typeof server.client_cert_pem === "string" &&
    server.client_cert_pem.includes("-----BEGIN CERTIFICATE-----")
  );
}

export interface WindowsProvisionResult {
  provisioned: boolean;
  skipped_unpaired?: boolean;
  site_id?: number;
  site_name: string;
  app_pool_name: string;
  physical_path?: string;
  verified?: boolean;
}

/**
 * Windows Hosting alan adı için IIS sitesi + izole Application Pool + dizin + NTFS izinleri + doğrulama kurar.
 * Herhangi bir aşamada hata oluşursa uzak IIS sitesini ve havuzunu geri alır (sıfır artık).
 */
export async function provisionWindowsDomainOnAgent(
  pg: Pool,
  input: {
    domainId: number;
    domainName: string;
    ownerId: number;
    server: ManagedServerRow;
    siteKind?: WindowsSiteKind;
    https?: boolean;
  },
): Promise<WindowsProvisionResult> {
  const siteName = input.domainName;
  const appPoolName = buildIsolatedAppPoolName(input.ownerId, input.domainName);
  const siteKind: WindowsSiteKind = input.siteKind ?? "static";

  if (!hasRealMtlsBundle(input.server)) {
    return {
      provisioned: false,
      skipped_unpaired: true,
      site_name: siteName,
      app_pool_name: appPoolName,
    };
  }

  let remoteCreated = false;
  try {
    const created = await callWindowsAgent<{
      physical_path: string;
      clr_version: string;
      pipeline_mode: string;
      binding?: string;
    }>(
      input.server,
      "POST",
      "/windows/iis/sites",
      {
        siteName,
        appPoolName,
        siteKind,
        hostname: input.domainName,
        port: input.https ? 443 : 80,
        https: Boolean(input.https),
        clrVersion: siteKind === "aspnet_framework" ? "v4.0" : "",
        pipelineMode: "Integrated",
        enable32Bit: false,
        defaultDocument: siteKind === "aspnet_framework" ? "Default.aspx" : "index.html",
      },
      60_000,
    );
    remoteCreated = true;

    // Servis / site doğrulama adımı
    let verified = true;
    try {
      const diag = await callWindowsAgent<{ app_pool_running?: boolean; web_config_valid?: boolean }>(
        input.server,
        "GET",
        `/windows/iis/sites/${encodeURIComponent(siteName)}/diagnose`,
        undefined,
        15_000,
      );
      verified = diag.app_pool_running !== false && diag.web_config_valid !== false;
    } catch {
      // Eski 3.3.0 ajanında diagnose ucu varsa yoksa oluşturma başarılıdır; doğrulama belirsiz işaretlenir.
      verified = false;
    }

    const { rows } = await pg.query<{ id: number }>(
      `INSERT INTO windows_sites
         (domain_id, server_id, user_id, site_name, app_pool_name, site_kind, physical_path, clr_version, pipeline_mode, enable_32bit, bindings, default_doc, last_synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10::jsonb, $11, NOW())
       RETURNING id`,
      [
        input.domainId,
        input.server.id,
        input.ownerId,
        siteName,
        appPoolName,
        siteKind,
        created.physical_path,
        created.clr_version ?? "",
        created.pipeline_mode ?? "Integrated",
        JSON.stringify([{ protocol: input.https ? "https" : "http", host: input.domainName, port: input.https ? 443 : 80 }]),
        siteKind === "aspnet_framework" ? "Default.aspx" : "index.html",
      ],
    );

    return {
      provisioned: true,
      site_id: rows[0].id,
      site_name: siteName,
      app_pool_name: appPoolName,
      physical_path: created.physical_path,
      verified,
    };
  } catch (err) {
    if (remoteCreated) {
      await callWindowsAgent(
        input.server,
        "DELETE",
        `/windows/iis/sites/${encodeURIComponent(siteName)}?purge=true`,
        undefined,
        30_000,
      ).catch(() => undefined);
    }
    throw err instanceof WindowsHostingError
      ? err
      : new WindowsHostingError(502, `Windows IIS kurulumu başarısız oldu ve tüm değişiklikler geri alındı: ${(err as Error).message}`);
  }
}

/** Uzak silme doğrulanmadan yerel SQL kaydını kaldırma. */
export async function cleanupWindowsDatabasesForDomain(pg: Db, domainId: number): Promise<void> {
  const { rows } = await pg.query(
    `SELECT db.id, db.server_id, db.db_name, db.login_name, db.database_guid, db.login_sid,
            i.instance_name, i.tls_verified
       FROM windows_mssql_databases db JOIN windows_mssql_instances i ON i.id = db.instance_id
      WHERE db.domain_id = $1`, [domainId],
  );
  for (const row of rows) {
    const { rows: [server] } = await pg.query<ManagedServerRow>(
      "SELECT * FROM managed_servers WHERE id = $1 AND platform = 'windows'", [row.server_id],
    );
    if (!server?.enabled || !hasRealMtlsBundle(server)) {
      throw new WindowsHostingError(409, "SQL Server bağlantısı etkin değil. Veritabanı silinemedi.");
    }
    const result = await callWindowsAgent<{ ok: boolean }>(server, "POST", "/windows/mssql/databases/drop", {
      serverInstance: row.instance_name, databaseName: row.db_name, loginName: row.login_name,
      databaseGuid: row.database_guid, loginSid: row.login_sid, trustServerCertificate: !row.tls_verified,
    });
    if (!result.ok) throw new WindowsHostingError(502, "SQL Server silme işlemini doğrulamadı.");
    await pg.query("DELETE FROM windows_mssql_databases WHERE domain_id = $1 AND id = $2", [domainId, row.id]);
  }
}

export async function cleanupWindowsSitesForDomain(pg: Pool, domainId: number): Promise<string[]> {
  const { rows } = await pg.query<{
    id: number;
    site_name: string;
    server_id: number;
  }>("SELECT id, site_name, server_id FROM windows_sites WHERE domain_id = $1", [domainId]);

  const errors: string[] = [];
  for (const row of rows) {
    const { rows: srvRows } = await pg.query<ManagedServerRow>(
      "SELECT * FROM managed_servers WHERE id = $1 AND platform = 'windows'",
      [row.server_id],
    );
    const server = srvRows[0];
    if (server && server.enabled && hasRealMtlsBundle(server)) {
      try {
        await callWindowsAgent(
          server,
          "DELETE",
          `/windows/iis/sites/${encodeURIComponent(row.site_name)}?purge=true`,
          undefined,
          30_000,
        );
      } catch (err) {
        errors.push(`Windows IIS (${row.site_name}): ${(err as Error).message}`);
      }
    }
    await pg.query("DELETE FROM windows_sites WHERE id = $1", [row.id]).catch(() => undefined);
  }
  return errors;
}
