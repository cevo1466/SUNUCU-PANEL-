// apps/api ile tek temas noktası. Tarayıcıda çalışır (credentials:'include'
// ile cookie tabanlı oturum apps/api'ye taşınır — CORS origin izinli listede).
// Tarayıcı her zaman panelin kendi origin'ine konuşur. Next.js `/api/*`
// isteklerini sunucu tarafında Fastify'a aktarır (next.config.ts). Böylece
// public erişimde 3001 portunu açmak veya kullanıcının bilgisayarındaki
// `localhost`a yanlışlıkla istek göndermek gerekmez.
import type { AlertEvent, AlertThresholds, CronJobInput, HostMetrics, Monitoring, MonitoringRange, Role } from "@studio-panel/shared";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: unknown,
  ) {
    super(message);
  }
}

export interface DockerStatus {
  enabled: boolean;
  info: { version: string; containers: number; running: number; images: number; cpus: number; memory_bytes: number } | null;
  error: string | null;
}
export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  created_at: string;
  ports: number[];
  project: string | null;
  app?: string | null;
  can_rollback?: boolean;
  previous_image?: string | null;
}
export interface DockerSystemContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  created_at: string;
  protected: boolean;
  read_only: boolean;
}
export interface DockerContainerDetail {
  id: string;
  name: string;
  image: string;
  memory_mb: number | null;
  cpus: number | null;
  env_names: string[];
  volumes: Array<{ name: string | null; path: string }>;
  networks: string[];
  health: string | null;
  exit_code: number;
  out_of_memory: boolean;
}
export interface DockerStats {
  id: string;
  cpu_percent: number | null;
  memory_bytes: number | null;
}
export interface DockerImage {
  id: string;
  tags: string[];
  size_bytes: number;
  created_at: string;
}
export interface DockerPull {
  image: string;
  status: "running" | "ok" | "failed";
  error: string | null;
}
export interface DockerVolume {
  name: string;
  created_at: string | null;
  used_by: string[];
}
export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  subnet: string | null;
  system: boolean;
}
export interface DockerContainerInput {
  name: string;
  image: string;
  port: number | null;
  memory_mb: number;
  cpus: number;
  network: string | null;
  env: Record<string, string>;
  volumes: Array<{ name: string; path: string }>;
  restart: boolean;
}
export type DockerKind = "containers" | "images" | "volumes" | "networks";

/** Siteye özel Redis; bkz. apps/api/src/lib/redis.ts. */
export interface SiteRedis {
  enabled: boolean;
  available: boolean;
  memory_mb: number | null;
  max_memory_mb: number;
  socket: string | null;
  password: string | null;
  rotated_at: string | null;
  stats: {
    used_bytes: number;
    max_bytes: number;
    keys: number;
    clients: number;
    hits: number;
    misses: number;
    evicted: number;
    uptime_seconds: number;
  } | null;
  shared_files: string[];
}
export interface SharedRedis {
  enabled: boolean;
  running: boolean;
  keys: number;
  used_bytes: number;
  clients: number;
}
export interface RedisOverview {
  shared: SharedRedis;
  legacy: Array<{ id: number; domain_name: string; files: string[]; error?: string }>;
  sites: Array<{ id: number; domain_name: string; memory_mb: number; running: boolean; used_bytes: number; keys: number }>;
}

/** Tek bir domain dizininin diskte kapladığı alan. */
/** null = sınırsız. */
export interface PlanLimits {
  max_domains: number | null;
  disk_mb: number | null;
  max_databases: number | null;
  max_mail_accounts: number | null;
  max_ftp_accounts: number | null;
  max_cron_jobs: number | null;
  traffic_gb: number | null;
  max_apps: number | null;
  max_memory_mb: number | null;
  max_cpus: number | null;
  max_customers: number | null;
  redis_mb: number | null;
  max_inodes: number | null;
  build_minutes: number | null;
  max_builds: number | null;
  daily_deploys: number | null;
  max_subdomains: number | null;
  max_aliases: number | null;
  php_memory_mb: number | null;
  php_workers: number | null;
  web_cpu_percent: number | null;
  web_memory_mb: number | null;
  web_processes: number | null;
  web_io_mbps: number | null;
  max_connections: number | null;
  entry_processes: number | null;
  db_connections: number | null;
  windows_max_sites: number | null;
  windows_max_mssql_dbs: number | null;
  windows_disk_mb: number | null;
  windows_memory_mb: number | null;
}
export type TrafficPolicy = "warn" | "pause";
/** Müşterinin kendi uygulamasını yayınlaması. Hepsi kapalı gelir. */
export interface PlanAppRights {
  apps_enabled: boolean;
  allow_github: boolean;
  allow_auto_deploy: boolean;
  allow_store: boolean;
  allow_compose: boolean;
  /** 0 = panelin kendi sunucusu. */
  app_servers: number[];
}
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
  platform_choice?: boolean;
  php?: boolean;
  aspnet_core?: boolean;
  aspnet_framework?: boolean;
  classic_asp?: boolean;
  mysql?: boolean;
  mssql?: boolean;
}
export interface PlanPermissions {
  allow_domain_create: boolean;
  allow_domain_delete: boolean;
  allow_subdomains: boolean;
  allow_aliases: boolean;
  allow_dns: boolean;
  allow_ssl: boolean;
  allow_mail: boolean;
  allow_ftp: boolean;
  allow_databases: boolean;
  allow_wordpress: boolean;
  allow_backups: boolean;
  allow_linux_hosting: boolean;
  allow_windows_hosting: boolean;
  default_platform: "linux" | "windows";
  allow_platform_choice: boolean;
  server_assignment_mode: "auto" | "manual";
  linux_servers: number[];
  windows_servers: number[];
  allow_php: boolean;
  allow_aspnet_core: boolean;
  allow_aspnet_framework: boolean;
  allow_classic_asp: boolean;
  allow_mysql: boolean;
  allow_mssql: boolean;
}
export interface HostingPlatformCard {
  platform: "linux" | "windows";
  available: boolean;
  disabled_reason: string | null;
  technologies: string[];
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
export interface HostingPlatformResolution {
  default_platform: "linux" | "windows";
  allow_platform_choice: boolean;
  server_assignment_mode: "auto" | "manual";
  platforms: {
    linux: HostingPlatformCard;
    windows: HostingPlatformCard;
  };
}
export type PlanInput = PlanLimits & PlanAppRights & PlanPermissions & { name: string; traffic_policy: TrafficPolicy; php_version: string | null };
export type HostingPlan = PlanInput & { id: number; customers: number };
export interface PlanUsageCounts {
  domains: number;
  databases: number;
  mail: number;
  ftp: number;
  cron: number;
  apps?: number;
  memory_mb?: number;
  cpus?: number;
  customers?: number;
  subdomains?: number;
  aliases?: number;
  redis_mb?: number;
}

export interface Customer {
  id: number;
  username: string;
  email: string;
  role?: "reseller" | "customer";
  reseller_id?: number | null;
  reseller_username?: string | null;
  created_at: string;
  plan_id: number | null;
  renews_at: string | null;
  suspended_at: string | null;
  custom_limits: boolean;
  two_factor: boolean;
  usage: PlanUsageCounts;
  domains: Array<{ id: number; domain_name: string }>;
}

/** `complete: false` = bir kısmı ölçülemedi, gerçek değer daha büyük olabilir. */
export interface CustomerDisk {
  id: number;
  bytes: number;
  complete: boolean;
}

export interface AccountPlan {
  plan: (PlanInput & { id: number }) | null;
  rights?: HostingRights;
  usage: PlanUsageCounts;
  disk: { bytes: number; complete: boolean } | null;
  traffic?: CustomerDisk | null;
}

export interface DomainOverview {
  domain_id: number;
  hosting_platform: "linux" | "windows";
  document_root: string;
  server_ip: string | null;
  system_user: string | null;
  disk_bytes: number | null;
  traffic_bytes: number | null;
  traffic_requests: number | null;
  measured_at: string;
  counts: {
    dns: number;
    databases: number;
    mail: number;
    ftp: number;
    cron: number;
    aliases: number;
    subdomains: number;
    wordpress: number;
    apps: number;
    redis: number;
    backups: number | null;
  };
  windows: {
    site_name: string;
    app_pool_name: string;
    site_kind: string;
    status: string;
  } | null;
  subscription: {
    owner_id: number;
    name: string;
    status: "active" | "suspended";
    plan_name: string | null;
    owner_username: string | null;
    renews_at: string | null;
    disk_used_bytes: number | null;
    disk_limit_mb: number | null;
    traffic_used_bytes: number | null;
    traffic_limit_gb: number | null;
  } | null;
}

export interface DomainDeletePreview {
  domain_name: string;
  is_subdomain: boolean;
  disk_bytes: number | null;
  counts: {
    subdomains: number;
    aliases: number;
    databases: number;
    mail: number;
    ftp: number;
    cron: number;
    backups: number;
    apps: number;
    windows_sites: number;
  };
}

export interface DomainVerificationChallenge {
  domain_name: string;
  record_host: string;
  record_type: "TXT";
  record_value: string;
  verified: boolean;
  verified_at: string | null;
  expires_at: string;
}

export interface CustomerCloudflareMeta {
  configured: boolean;
  label: string;
  allowed_zones: string[];
  updated_at: string | null;
}

export type UsageLevel = "ok" | "warning" | "critical" | "full";
export type UsagePart = "web" | "mail" | "mysql" | "postgres" | "apps" | "volumes" | "ftp" | "logs" | "backups";
export interface AccountUsage {
  /** null = henüz ölçülmedi; tek bir bölümün null olması o bölümün ölçülemediğini söyler. */
  parts: Record<UsagePart, number | null> | null;
  /** `enforced`: sınırı çekirdek uyguluyor. false ise yalnız ölçülür. */
  disk: { bytes: number; complete: boolean; limit: number | null; level: UsageLevel; enforced: boolean };
  inodes: { used: number | null; limit: number | null; level: UsageLevel; enforced: boolean };
  traffic: { bytes: number; limit: number | null; level: UsageLevel; policy: TrafficPolicy; paused: boolean };
  group: { bytes: number; inodes: number; traffic: number; customers: number } | null;
  measured_at: string | null;
  history: Array<{ day: string; bytes: number }>;
  months: Array<{ month: string; bytes: number; requests: number }>;
}

export interface QuotaOverview {
  status: {
    fs: string;
    device: string;
    project: "off" | "accounting" | "enforced";
    user: "off" | "accounting" | "enforced";
    reason: "fs_unsupported" | "device_missing" | "tools_missing" | "not_enabled" | null;
  };
  at: string | null;
  error: string | null;
}

export interface DomainDiskUsage {
  id: number;
  domain_name: string;
  /** Diskte kaplanan bayt. Ölçülemediyse null (o zaman `error` doludur). */
  bytes: number | null;
  /** Dizin henüz yoksa true; bytes 0 gelir. */
  missing: boolean;
  measured_at: string;
  error?: string;
}

export interface DiskUsageResponse {
  items: DomainDiskUsage[];
  /** Yalnızca ÖLÇÜLEBİLENLERİN toplamı. */
  total_bytes: number;
  measured_count: number;
  total_count: number;
}

export interface BackupVersion {
  name: string;
  size_bytes: number;
  created_at: string;
  file_count: number | null;
  databases: Array<{ engine: string; name: string }>;
  /** Beklenen her parca alindi mi. null = bilinmiyor (eski kayit). */
  complete: boolean | null;
  warnings: string[];
  /** null = HIC dogrulanmadi. "ok" = geri yuklenebildigi KANITLANDI. */
  verify_status: "ok" | "failed" | null;
  verified_at: string | null;
  verify_error: string | null;
  /** null = dış depoya gönderilmedi. */
  offsite_status: "running" | "ok" | "failed" | null;
  /** Artımlı yedek yalnız değişen dosyaları taşır; `base` dayandığı yedektir. */
  mode: "full" | "incremental";
  base: string | null;
  changed_files: number | null;
}

export interface BackupPolicy {
  mode: "full" | "incremental";
  /** Artımlı planda kaç yedekte bir tam yedek alınır. */
  full_every: number;
  keep: number | null;
  frequency: "off" | "6h" | "daily" | "weekly";
  /** UTC saati; yedek o saatin 40. dakikasında başlar. */
  hour: number;
}

export interface BackupListResponse {
  retention: number;
  policy: BackupPolicy & { inherited: boolean };
  backups: BackupVersion[];
}

export interface BackupSchedule {
  enabled: boolean;
  backup_utc: string;
  verify_utc: string;
  policy: BackupPolicy;
}

export interface BackupCreated {
  name: string;
  size_bytes: number;
  created_at: string;
  complete: boolean;
  warnings: string[];
  databases: Array<{ engine: string; name: string }>;
  rotated_out: string[];
  mode: "full" | "incremental";
  changed_files: number | null;
}

export interface BackupVerifyResult {
  name: string;
  ok: boolean;
  error?: string;
  detail: {
    archive_readable: boolean;
    manifest_found: boolean;
    parts_checked: number;
    parts_failed: string[];
    file_count_expected: number | null;
    file_count_actual: number | null;
    databases_loaded: string[];
    databases_failed: Array<{ name: string; error: string }>;
  };
}

export interface RestorePlan {
  domain_name: string;
  archive: string;
  created_at: string;
  target_dir: string;
  file_count: number;
  databases: Array<{ engine: string; name: string }>;
  parts: Array<{ path: string; note: string }>;
  warnings: string[];
  current_file_count: number | null;
}

/** Yuklenecek tek dosya + hedef klasore gore goreli yolu (klasor yuklemesi). */
export interface UploadItem {
  file: File;
  /** Örn. "dist/assets/app.js" — düz dosyada sadece dosya adı. */
  relPath: string;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Content-Type YALNIZCA gerçekten gövde varken gönderilir. Başlığı gövdesiz
  // bir isteğe koymak Fastify'ı FST_ERR_CTP_EMPTY_JSON_BODY ile 400'e düşürür;
  // silme, yedek alma, config üretme gibi gövdesiz yedi uç bu yüzden çalışmıyordu.
  const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) };
  if (init?.body !== undefined && init.body !== null) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });
  const rawBody = await res.text();
  let body: unknown = {};
  if (rawBody) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      body = { raw: rawBody.slice(0, 500) };
    }
  }
  if (!res.ok) {
    const upstreamMessage =
      res.status >= 500
        ? `Panel API servisi geçici olarak kullanılamıyor (${res.status}). Servis durumu otomatik izleniyor.`
        : undefined;
    throw new ApiError(
      (body as { error?: string }).error ?? upstreamMessage ?? `İstek başarısız (${res.status})`,
      res.status,
      body,
    );
  }
  return body as T;
}

export type MemberArea = "files" | "web" | "dns" | "mail" | "databases" | "ftp" | "ssl" | "cron" | "backups" | "diagnose" | "wordpress" | "apps";

export interface CurrentUser {
  id: number;
  username: string;
  email: string;
  role: "admin" | "reseller" | "customer";
  /** Doluysa bu giriş sınırlı bir ekip üyesidir. */
  member?: { areas: Partial<Record<MemberArea, "read" | "write">>; domains: number[] | null } | null;
  /** Askıdaki hesabın panel erişimi. */
  suspended?: "readonly" | "closed" | null;
  /** Etkin paket + ekip üyesi yetkileri. */
  rights?: HostingRights;
}

/** Giriş yanıtı: oturum açıldı ya da ikinci adım bekleniyor. */
export type LoginResult = { user: CurrentUser } | { two_factor_required: true; challenge: string };

export type AuditOutcome = "ok" | "denied" | "error";

export interface AccountSession {
  id: string;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  /** null = bu özellikten önce açılmış, henüz kullanılmamış oturum. */
  last_seen_at: string | null;
  current: boolean;
}

export interface Branding {
  name: string;
  logo_url: string | null;
  logo_dark_url?: string | null;
  favicon_url?: string | null;
  login_logo_url?: string | null;
  is_custom?: boolean;
}

export interface ApiKey {
  id: number;
  name: string;
  prefix: string;
  read_only: boolean;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface AccountSecurity {
  two_factor: { enabled: boolean; enabled_at: string | null; recovery_codes_left: number };
  sessions: AccountSession[];
  events: Array<{ id: number; created_at: string; label: string; outcome: AuditOutcome; ip: string | null }>;
}

export interface AuditEvent {
  id: number;
  created_at: string;
  kind: "auth" | "change";
  actor: string;
  label: string;
  target: string | null;
  outcome: AuditOutcome;
  ip: string | null;
}

export type DnsProvider = "local" | "cloudflare" | "none";

export interface Domain {
  id: number;
  domain_name: string;
  directory_path: string;
  ssl_status: boolean;
  ssl_expiry: string | null;
  dns_provider: DnsProvider;
  created_at: string;
  directory_exists: boolean;
  config_generated: boolean;
  nginx_deployed: boolean;
  publish_paused: boolean;
  /** Site kendi yetkisiz kullanıcısıyla çalışıyor. */
  isolated: boolean;
  /** Yayındaki PHP sitesi hâlâ ortak kullanıcıyla çalışıyor. */
  shared_php: boolean;
  has_customer_account: boolean;
  /** Müşteri kendi hesabında iki adımlı girişi açmış. */
  customer_two_factor: boolean;
  customer_email: string | null;
  runtime_type: "static" | "php" | "proxy" | "app";
  php_version: string | null;
  proxy_port: number | null;
  /** Alt alan adıysa bağlı olduğu alan adı. */
  parent_id: number | null;
  hosting_platform?: "linux" | "windows";
  windows_server_id?: number | null;
}

export interface NginxConfigResult {
  /** Dosya üretildi ve Nginx'e uygulandı. false ise site eski yapılandırmayla yayında kalır. */
  applied: boolean;
  apply_error?: string;
  https: boolean;
  content: string;
}

export interface IsolationCheck {
  acl: boolean;
  files: number;
  foreign: number;
  outside_links: number;
  other_paths: number;
  shell_calls: number;
  unreadable: number;
}

export interface IsolationStatus {
  isolated: boolean;
  shared_php: boolean;
  check: IsolationCheck | { error: string };
}

export interface DomainRuntime {
  runtime_type: "static" | "php" | "proxy" | "app";
  php_version: string | null;
  proxy_port: number | null;
  /** runtime_type "app": siteyi sunan uygulama. */
  app_name?: string | null;
}

export interface RuntimeSelection {
  runtime_type: "static" | "php" | "proxy";
  php_version: string | null;
  proxy_port: number | null;
}
/** Bir alan adını uygulamaya bağlamanın veya ayırmanın sonucu. */
export interface PublishPreview {
  domain_id: number;
  domain_name: string;
  document_root: string;
  runtime_type: "static" | "php" | "proxy" | "app";
  https: boolean;
  isolated: boolean;
  published: boolean;
  paused: boolean;
  custom_vhost: boolean;
  previous: RuntimeSelection | null;
  previous_unknown: boolean;
  suggestion: (RuntimeSelection & { saved_at: string }) | null;
}

export type AppReleaseStatus = "queued" | "cloning" | "pulling" | "copying" | "building" | "starting" | "checking" | "live" | "failed";
export interface AppRelease {
  id: number;
  status: AppReleaseStatus;
  error: string | null;
  commit_sha: string | null;
  message: string | null;
  kind: string | null;
  trigger: "manual" | "webhook" | "rollback";
  target_id?: number | null;
  created_at: string;
  finished_at: string | null;
}
export interface AccountRuntime {
  id: number;
  username: string;
  disk_mb: number | null;
  apps: number;
  isolated: number;
  state: "on" | "off" | "unreachable";
  disk: { quota: "enforced" | "off" | "error" | null; limit_mb: number | null; bytes: number | null; error: string | null } | null;
}
export interface AppSummary {
  id: number;
  name: string;
  repo: string;
  branch: string;
  store_id: string | null;
  domain_name: string | null;
  ssl_status: boolean | null;
  auto_deploy: boolean;
  last_release: AppRelease | null;
  server_id?: number | null;
  server_name?: string | null;
  runtime: number | null;
  /** null = yöneticinin uygulaması. */
  user_id: number | null;
  owner_name: string | null;
}
/** Hesabın uygulama yayınlama hakkı. Yöneticide `rights` null'dur (sınır yok). */
export interface AppAccess {
  admin: boolean;
  module_enabled: boolean;
  servers: Array<{ id: number; name: string }>;
  rights: {
    enabled: boolean;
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
  } | null;
}
export type AppSourceType = "git" | "zip" | "publish";

export interface AppSettings {
  source_type?: AppSourceType;
  repo: string;
  branch: string;
  root_dir: string;
  project_path?: string | null;
  run_tests?: boolean;
  source_archive_id?: string | null;
  build_command: string | null;
  start_command: string | null;
  compose_service: string | null;
  port: number | null;
  health_path: string;
  data_path: string | null;
  memory_mb: number;
  cpus: number;
}
export interface AppDetail extends AppSettings {
  id: number;
  name: string;
  domain_id: number | null;
  domain: { domain_name: string; ssl_status: boolean; runtime_type: string } | null;
  server_id?: number | null;
  server_name?: string | null;
  github_app_id?: number | null;
  user_id: number | null;
  /** Uygulama hesabın kendi ortamındaysa hesap numarası. */
  runtime: number | null;
  /** Taşımadan kalan kapalı eski kopya: 0 ortak ortamda, eksi sayı hesap ortamında. */
  moved_from: number | null;
  move_pending: boolean;
  owner_name: string | null;
  /** Disk sınırını aştığı için durdurulduysa nedeni. */
  halted: string | null;
  env_names: string[];
  has_token: boolean;
  has_nuget_config?: boolean;
  auto_deploy: boolean;
  releases: AppRelease[];
  /** 0: hiç yayınlanmadı. null: uygulama servisi yanıt vermedi. */
  active_release: number | null;
  kept_releases: number[];
  /** Compose projesinde web dışındaki servisler. */
  services: string[];
  has_data: boolean;
  /** Yalnız mağazadan kurulan uygulamada. */
  store: {
    id: string;
    name: string;
    latest_version: string;
    /** null: henüz kurulmadı veya uygulama servisi yanıt vermedi. */
    installed_version: string | null;
    first_run: string;
    licence: string;
    licence_note: string | null;
    website: string;
  } | null;
}
/** Kurulumda üretilen giriş bilgisi; yalnız bu yanıtta gelir. */
export interface StoreSecret {
  label: string;
  user: string | null;
  value: string;
}

export interface StoreItem {
  id: string;
  name: string;
  summary: string;
  version: string;
  memory_mb: number;
  /** Yanındaki veritabanının sınırı; veritabanı istemeyende null. */
  database_memory_mb: number | null;
  licence: string;
  licence_note: string | null;
  website: string;
  first_run: string;
  installed: Array<{ id: number; name: string }>;
}

export interface AppBackup {
  id: string;
  version: string;
  size_bytes: number;
}
/** env değeri null: kayıtlı değer korunur. */
export type AppInput = AppSettings & {
  token?: string | null;
  nuget_config?: string | null;
  github_app_id?: number | null;
  env: Record<string, string | null>;
};

export interface GitHubAppConnection {
  id: number;
  name: string;
  app_id: string;
  installation_id: string;
  account_login: string | null;
  has_webhook_secret: boolean;
  created_at: string;
  updated_at: string;
}

export interface GitHubAppSetupGuide {
  create_url: string;
  permissions: Array<{ scope: string; level: string; why: string }>;
}

export interface GitHubAppRepo {
  full_name: string;
  default_branch: string;
  private: boolean;
}
export interface DotnetProjectCandidate {
  path: string;
  name: string;
  kind: "dotnet" | "blazor-wasm";
  framework: string | null;
}
export interface AppPlan {
  kind: string;
  compose_service: string | null;
  build_command: string | null;
  start_command: string | null;
  port: number;
  runtime_version?: string | null;
  project_file?: string | null;
  projects?: DotnetProjectCandidate[];
  target_framework?: string | null;
  eol_warning?: string | null;
  windows_only?: boolean;
  windows_reason?: string | null;
  windows_action?: "install_windows" | "select_windows_server" | null;
  entry_dll?: string | null;
  has_tests?: boolean;
  warnings?: string[];
}
export interface AppArchiveUploadResult {
  archive_id: string;
  size_bytes: number;
  sha256: string;
  plan: AppPlan | null;
  detect_error?: string;
  source_type?: AppSourceType;
  release_id?: number | null;
}
export interface AppEfMigration {
  id: number;
  database_engine: "postgresql" | "mariadb" | "mssql";
  migration_name: string;
  preview_sql: string;
  backup_ref: string | null;
  status: "previewed" | "approved" | "applied" | "failed";
  created_at: string;
  approved_at: string | null;
  applied_at: string | null;
  output: string | null;
  created_by_name?: string | null;
  approved_by_name?: string | null;
}

export interface FileEntry {
  name: string;
  type: "file" | "directory" | "other";
  size: number;
  mtimeMs: number;
}

export interface RestoreResult extends RestorePlan {
  restored: true;
  quarantine_dir: string;
  databases_restored: string[];
  databases_failed: Array<{ name: string; error: string }>;
  settings: SettingsResult | null;
}

export interface SettingsResult {
  restored: string[];
  notes: string[];
  failed: Array<{ name: string; error: string }>;
}

/** Panel hesaplarının ve ayarlarının yedeği. */
export interface PanelBackupVersion {
  name: string;
  size_bytes: number;
  created_at: string;
  content: string | null;
  verify_status: "ok" | "failed" | null;
  offsite_status: "running" | "ok" | "failed" | null;
}

export type OffsiteStatus =
  | { connected: false }
  | {
      connected: true;
      endpoint: string;
      region: string;
      bucket: string;
      prefix: string;
      access_key: string;
      keep: number;
      sending: boolean;
      last: { domain_name: string; ok: boolean; at: string; error: string | null } | null;
    };

export interface OffsiteInput {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  access_key: string;
  secret_key?: string;
  keep: number;
  recovery_key?: string;
}

export interface OffsiteArchive {
  domain_name: string;
  name: string;
  size_bytes: number;
  created_at: string;
  /** Aynı sürüm sunucuda da duruyor. */
  local: boolean;
}

export interface AppBackupRow {
  id: number;
  name: string;
  has_data: boolean;
  latest: PanelBackupVersion | null;
}

/** Yedeği duran ama panelde olmayan uygulama. */
export interface RecoverableApp {
  name: string;
  backups: PanelBackupVersion[];
}

export interface RecoverableDomain {
  domain_name: string;
  backups: Array<{ name: string; size_bytes: number; created_at: string }>;
}

export interface BackupInfo {
  exists: boolean;
  sizeBytes?: number;
  mtimeMs?: number;
  path?: string;
}

export interface DnsRecord {
  id: number;
  domain_id: number;
  record_type: "A" | "AAAA" | "CNAME" | "TXT" | "MX" | "SRV" | "CAA" | "NS";
  name: string;
  content: string;
  ttl: number;
  priority: number | null;
  weight: number | null;
  port: number | null;
  proxied: boolean;
  cloudflare_id: string | null;
  synced_at: string;
}

export type CloudflareStatus =
  | { status: "not_configured" }
  | { status: "zone_not_found"; domain: string }
  /** `permission` = token'a yetki eklenmeli, `upstream` = Cloudflare tarafı arızalı. */
  | { status: "error"; message: string; httpStatus?: number; reason?: "permission" | "upstream" }
  | { status: "ok"; zone: { id: string; name: string; status: string }; liveRecordCount: number };

export interface SslInfo {
  id: number;
  domain_name: string;
  ssl_status: boolean;
  ssl_expiry: string | null;
  /** nginx'in sundugu sertifika: certbot (letsencrypt) veya panelden yuklenen ucretli CA (custom). */
  ssl_type?: "letsencrypt" | "custom";
  ssl_issuer?: string | null;
}

/** Sertifikanin acik alanlari (ozel anahtar ASLA donmez). */
export interface SslCertDetails {
  present: boolean;
  type?: "letsencrypt" | "custom";
  subject?: string;
  issuer?: string;
  serial?: string;
  notBefore?: string | null;
  notAfter?: string | null;
  fingerprint?: string;
  sans: string[];
  keyAlgo?: string;
  keyBits?: number | null;
  chainLength?: number;
  /** CSR uretildi, CA'dan gelen sertifika henuz yuklenmedi. */
  pendingCsr: boolean;
}

export interface SslCsrInput {
  commonName: string;
  sans: string[];
  organization: string;
  unit: string;
  country: string;
  state: string;
  city: string;
  email: string;
  keyType: "rsa2048" | "rsa4096" | "ec256";
}

export interface FtpAccount {
  id: number;
  domain_id: number;
  username: string;
  home_dir: string;
  quota_mb: number | null;
  enabled: boolean;
  created_at: string;
}

export interface FtpServiceStatus {
  installed: boolean;
  running: boolean;
  note: string;
}

export type DbEngine = "postgres" | "mysql";

/** Motorun GERÇEK durumu. `available:false` ise sunucu yok/yanıt vermiyor. */
export interface DbEngineStatus {
  engine: DbEngine;
  /** Gerçek sunucu etiketi ("MySQL"/"MariaDB"/"PostgreSQL"); tespit edilemediyse null. */
  label: string | null;
  available: boolean;
  host: string;
  port: number;
  note: string;
}

export interface DbConnection {
  host: string;
  port: number;
}

export interface PanelDatabase {
  id: number;
  domain_id: number;
  engine: DbEngine;
  db_name: string;
  db_user: string;
  created_at: string;
  /** null: motor yanıt vermediği için ölçülemedi. */
  size_bytes?: number | null;
}

export const DB_ENGINE_LABEL: Record<DbEngine, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL / MariaDB",
};

export interface ResourceMetrics {
  memory: { limitBytes: number | null; usedBytes: number };
  cpu: {
    quotaMicros: number | null;
    periodMicros: number | null;
    throttledUsec: number | null;
    usageUsec: number | null;
    /** Konteyner açılışından beri KÜMÜLATİF. Tek başına gösterilmez. */
    nrThrottled: number | null;
    nrPeriods: number | null;
    /** Son örnekleme penceresine ait fark. İlk okumada null. */
    throttledPeriodsDelta: number | null;
    periodsDelta: number | null;
    /** Anlık kullanım yüzdesi. İlk örnekte referans olmadığı için null olabilir. */
    usagePercent: number | null;
    vcpus: number | null;
  };
  disk: { path: string; totalBytes: number; usedBytes: number; availableBytes: number };
  sampledAt: string;
}

export interface AlertSettings {
  thresholds: AlertThresholds;
  defaults: AlertThresholds;
  telegram: boolean;
  events: AlertEvent[];
}

export type MetricsRange = "5m" | "30m" | "1h";

export interface MetricsSample {
  /** Unix epoch milisaniye. */
  t: number;
  cpuPercent: number | null;
  memPercent: number | null;
  memUsedBytes: number;
  /** Bu örneğin kendi aralığındaki throttle sayıları. Kümülatif DEĞİL. */
  throttledPeriods: number | null;
  periods: number | null;
}

export interface MetricsHistory {
  samples: MetricsSample[];
  intervalMs: number;
  capacity: number;
  range: MetricsRange;
}

export interface MailAccount {
  id: number;
  domain_id: number;
  local_part: string;
  address: string;
  maildir: string;
  quota_mb: number | null;
  enabled: boolean;
  created_at: string;
  /** Posta kutusunun diskte kapladığı alan. null = ÖLÇÜLEMEDİ (0 değil). */
  used_bytes: number | null;
  usage_error: string | null;
}

/** Host'taki güncelleme servisinin durumu (panel-updater.sh yazar). */
export interface PanelUpdateInfo {
  /** false: servis bu sunucuda kurulu değil. */
  available: boolean;
  /** Bırakılan istek henüz host tarafından alınmadı. */
  pending: boolean;
  status: {
    state: "idle" | "updating";
    step: string | null;
    current: { version: string | null; commit: string } | null;
    latest: {
      version: string;
      name: string;
      notes: string;
      published_at: string | null;
      url: string | null;
    } | null;
    development?: { version: string; available: boolean; maintenance: boolean; subject: string } | null;
    development_error?: string | null;
    update_available: boolean;
    /** Sıradaki sürüm altyapıyı da değiştiriyor: siteler kısa süre kapanır. */
    maintenance: boolean;
    /** Yenisi bekleyen altyapı paketleri. */
    infra: { packages: number; command: string } | null;
    checked_at: string | null;
    check_error: string | null;
    last_update: {
      status: "success" | "failed" | "broken" | "interrupted";
      version: string;
      message: string;
      finished_at: string;
    } | null;
  } | null;
}

export interface CronJob {
  id: number;
  name: string;
  schedule: string;
  command: string;
  enabled: boolean;
  last_started_at: string | null;
  last_finished_at: string | null;
  /** Bitmiş çalışmada null = yarıda kaldı. */
  last_exit_code: number | null;
  /** Sürüyor veya sırada bekliyor. */
  active: boolean;
  next_run_at: string | null;
}

export interface CronJobs {
  blocked: "not_isolated" | "paused" | "unpublished" | null;
  timezone: string;
  jobs: CronJob[];
}

export interface CronRun {
  id: string;
  started_at: string;
  finished_at: string | null;
  exit_code: number | null;
  output: string;
}

export interface ServerHealth {
  services: Array<{
    name: string;
    label: string;
    /** null = ağ portu yok. */
    port: number | null;
    host: string;
    /** null = ölçülemedi. */
    running: boolean | null;
    role: string;
    /** Günlük kaynağı; yoksa panelden okunamaz. */
    log?: string;
    /** Yeniden başlatılabiliyorsa o sırada neyin etkileneceği. */
    restart?: string;
  }>;
  certificates: Array<{
    name: string;
    domains: string[];
    expiresAt: string;
    daysLeft: number;
  }>;
  certificateError?: string;
  jobs: Array<{
    label: string;
    schedule: string;
    command: string;
    logPath: string | null;
    /** "Son çalışma" DEĞİL "son çıktı" — sessiz işler müdahale etmedikçe yazmaz. */
    lastOutputAt: string | null;
    quiet: boolean;
    enabled: boolean;
  }>;
  jobsError?: string;
}

export interface MailPort {
  label: string;
  port: number;
  open: boolean;
}

export interface MailServiceStatus {
  postfixInstalled: boolean;
  dovecotInstalled: boolean;
  installed: boolean;
  running: boolean;
  ports: MailPort[];
  usersFile: string;
  note: string;
}

export interface MailListResult {
  accounts: MailAccount[];
  suggestedLocalPart: string;
  defaultQuotaMb: number | null;
  /** Sunucu kotayi bu kullaniciya acik mi diyor — UI bunu gorunume yansitir. */
  canSetQuota: boolean;
  service: MailServiceStatus;
  /**
   * Bu domainin webmail adresi. `https` alanı, o ad için sertifikanın
   * GERÇEKTEN yayında olup olmadığını söyler — url'in şeması buna göre
   * seçilir, kullanıcı sertifika uyarısına gönderilmez.
   */
  webmail: { url: string; https: boolean };
  /**
   * Posta DNS kayıtlarının GERÇEK durumu — panelin kaydına değil DNS'e
   * bakılarak ölçülür. Eksik kayıt varsa posta ya hiç gelmez (MX) ya da
   * "gönderen doğrulanamadı" damgası yer (SPF/DKIM/DMARC).
   */
  dns: {
    entries: Array<{
      kind: "mail-a" | "mx" | "spf" | "dkim" | "dmarc";
      label: string;
      host: string;
      state: "var" | "eksik" | "bakilamadi";
      found?: string;
      error?: string;
    }>;
    complete: boolean;
    missing: number;
  };
}

export interface UptimeMonitor {
  id: string;
  name: string;
  target: string;
  uptime_status: string;
}

export type UptimeMetrics =
  | { status: "not_configured" }
  | { status: "error"; httpStatus: number; message: string }
  | { status: "ok"; monitors: UptimeMonitor[] };

export type ServerStatus = "pending" | "online" | "offline" | "error";

export type ServerAccessLevel = "viewer" | "operator" | "deployer";

export interface ManagedServer {
  id: number;
  name: string;
  slug: string;
  host: string;
  port: number;
  enabled: boolean;
  notes: string | null;
  status: ServerStatus;
  last_seen_at: string | null;
  last_error: string | null;
  latency_ms: number | null;
  agent_version: string | null;
  docker_version: string | null;
  os_info: string | null;
  cpu_cores: number | null;
  memory_total_bytes: number | null;
  last_metrics: HostMetrics | null;
  /** Ziyaretçinin gideceği adres; boşsa ve host bir IPv4 ise host kullanılır. */
  public_ip: string | null;
  web_status: {
    running?: boolean;
    sites?: Array<{ domain: string; app: string; published: boolean; https: { expires_at: string } | null; certificate_error: string | null }>;
    error: string | null;
    checked_at: string;
  } | null;
  platform?: "linux" | "windows";
  capabilities?: Record<string, unknown>;
  last_compatibility?: Record<string, unknown> | null;
  maintenance_mode?: boolean;
  accepting_accounts?: boolean;
  max_domains_capacity?: number | null;
  hosted_domains?: number;
  available_capacity?: number | null;
  access_level: ServerAccessLevel | "admin";
  created_at: string;
  updated_at: string;
}

export interface NodeDnsPreview {
  domain_name: string;
  server_name: string;
  address: string | null;
  switched: boolean;
  can_restore: boolean;
  changes: Array<{ name: string; from: string; to: string }>;
  managed_by: Array<"cloudflare" | "local">;
  site: { published: boolean; https: { expires_at: string } | null; certificate_error: string | null; next_try_at: string | null } | null;
  problem: string | null;
}

export interface LocalServerSummary {
  id: "local";
  name: string;
  host: string;
  platform?: "linux";
  os_info?: string;
  cpu_cores?: number;
  memory_total_bytes?: number;
  hosted_domains?: number;
  maintenance_mode?: boolean;
  accepting_accounts?: boolean;
  status: "online";
  apps_module: boolean;
  metrics: HostMetrics | null;
}

export interface ServerService {
  name: string;
  label: string;
  running: boolean | null;
  role: string;
  restartable?: boolean;
  restart_note?: string;
  log?: string;
}

export interface ServerPermission {
  user_id: number;
  username: string;
  email: string;
  role: Role;
  access_level: ServerAccessLevel;
}

export interface ServerTestResult {
  ok: boolean;
  status: ServerStatus;
  latency_ms: number | null;
  agent_version: string | null;
  docker_version: string | null;
  os_info: string | null;
  cpu_cores: number | null;
  memory_total_bytes: number | null;
  error: string | null;
}

function serverQuery(serverId?: number | null): string {
  return serverId ? `?server_id=${serverId}` : "";
}

export const api = {
  login: (input: { email: string; password: string }) =>
    request<LoginResult>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  verifyLogin: (input: { challenge: string; code: string }) =>
    request<{ user: CurrentUser }>("/api/auth/login/verify", { method: "POST", body: JSON.stringify(input) }),
  saveBranding: (input: {
    name?: string | null;
    logo?: string | null;
    logo_dark?: string | null;
    favicon?: string | null;
    login_logo?: string | null;
    reset?: boolean;
  }) => request<Branding>("/api/branding", { method: "PUT", body: JSON.stringify(input) }),
  apiKeys: () => request<{ keys: ApiKey[] }>("/api/account/api-keys"),
  createApiKey: (input: { name: string; read_only: boolean; days: number | null; password: string }) =>
    request<{ key: ApiKey; token: string }>("/api/account/api-keys", { method: "POST", body: JSON.stringify(input) }),
  deleteApiKey: (id: number) => request<{ ok: boolean }>(`/api/account/api-keys/${id}`, { method: "DELETE" }),
  accountSecurity: () => request<AccountSecurity>("/api/account/security"),
  setupTwoFactor: (password: string) =>
    request<{ secret: string; uri: string }>("/api/account/two-factor/setup", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  enableTwoFactor: (code: string) =>
    request<{ recovery_codes: string[] }>("/api/account/two-factor/enable", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  disableTwoFactor: (input: { password: string; code: string }) =>
    request<{ ok: boolean }>("/api/account/two-factor/disable", { method: "POST", body: JSON.stringify(input) }),
  renewRecoveryCodes: (input: { password: string; code: string }) =>
    request<{ recovery_codes: string[] }>("/api/account/two-factor/recovery-codes", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  changePassword: (input: { password: string; new_password: string }) =>
    request<{ ok: boolean; closed_sessions: number }>("/api/account/password", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  closeSession: (id: string) => request<{ ok: boolean }>(`/api/account/sessions/${id}`, { method: "DELETE" }),
  closeOtherSessions: () =>
    request<{ ok: boolean; closed_sessions: number }>("/api/account/sessions", { method: "DELETE" }),
  audit: (filter: { kind?: "auth" | "change"; problems?: boolean; before?: number }) => {
    const query = new URLSearchParams();
    if (filter.kind) query.set("kind", filter.kind);
    if (filter.problems) query.set("problems", "1");
    if (filter.before) query.set("before", String(filter.before));
    return request<{ events: AuditEvent[]; has_more: boolean }>(`/api/audit?${query}`);
  },
  resetCustomerTwoFactor: (id: number) =>
    request<{ ok: boolean }>(`/api/domains/${id}/customer-account/reset-two-factor`, { method: "POST" }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  me: () => request<{ user: CurrentUser }>("/api/auth/me"),
  health: () => request<{ status: string; db: string }>("/api/health"),
  resourceMetrics: () => request<ResourceMetrics>("/api/metrics/resources"),
  metricsHistory: (range: MetricsRange) =>
    request<MetricsHistory>(`/api/metrics/history?range=${range}`),
  uptimeMetrics: () => request<UptimeMetrics>("/api/metrics/uptime"),
  listDomains: () => request<{ domains: Domain[]; server_ip: string | null }>("/api/domains"),

  /**
   * Domain başına disk kullanımı — domain listesinden AYRI çağrılır.
   * Sunucuda `du` dizini gerçekten gezdiği için saniyeler sürebilir; liste
   * hızlı gelsin, kullanım sonradan dolsun diye ayrı uçta duruyor.
   * `refresh` önbelleği atlar.
   */
  domainsDiskUsage: (refresh = false) =>
    request<DiskUsageResponse>(`/api/domains/disk-usage${refresh ? "?refresh=1" : ""}`),
  hostingPlatforms: (userId?: number | null) =>
    request<HostingPlatformResolution>(`/api/hosting/platforms${userId ? `?user_id=${userId}` : ""}`),
  createDomain: (input: {
    domain_name: string;
    dns_provider: DnsProvider;
    hosting_platform?: "linux" | "windows";
    windows_server_id?: number | null;
    windows_site_kind?: "static" | "aspnet_core" | "aspnet_framework" | "classic_asp";
    user_id?: number | null;
  }) =>
    request<{
      domain: Domain;
      dns_warnings: string[];
      dns_deployment: { status?: string; applied?: boolean; apply_error?: string } | null;
      windows_provisioning?: { provisioned: boolean; site_name: string; app_pool_name: string; verified?: boolean };
    }>("/api/domains", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  domainDeletePreview: (id: number) =>
    request<DomainDeletePreview>(`/api/domains/${id}/delete-preview`),
  domainVerificationPolicy: () =>
    request<{ required: boolean }>("/api/domains/verify/policy"),
  setDomainVerificationPolicy: (required: boolean) =>
    request<{ required: boolean }>("/api/settings/domain-verification", {
      method: "PUT",
      body: JSON.stringify({ required }),
    }),
  startDomainVerification: (domain_name: string, user_id?: number | null) =>
    request<{ challenge: DomainVerificationChallenge }>("/api/domains/verify/start", {
      method: "POST",
      body: JSON.stringify({ domain_name, ...(user_id ? { user_id } : {}) }),
    }),
  checkDomainVerification: (domain_name: string) =>
    request<{ verified: boolean; challenge: DomainVerificationChallenge; found: string[]; error?: string }>(
      "/api/domains/verify/check",
      {
        method: "POST",
        body: JSON.stringify({ domain_name }),
      },
    ),
  accountCloudflare: () =>
    request<{ cloudflare: CustomerCloudflareMeta }>("/api/account/cloudflare"),
  saveAccountCloudflare: (input: { api_token: string; label?: string; allowed_zones?: string[] }) =>
    request<{ cloudflare: CustomerCloudflareMeta }>("/api/account/cloudflare", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  deleteAccountCloudflare: () =>
    request<{ ok: boolean; removed: boolean }>("/api/account/cloudflare", {
      method: "DELETE",
    }),
  deleteDomain: (id: number, confirm: string) =>
    request<{
      ok: boolean;
      cleanup_status: "completed" | "pending";
      directory_removal: "completed" | "pending";
      directory_path: string;
      domain_root_path: string;
      data_removal: "completed";
      note: string;
    }>(
      `/api/domains/${id}`,
      { method: "DELETE", body: JSON.stringify({ confirm }) },
    ),
  setPublishPaused: (id: number, paused: boolean) =>
    request<{ ok: boolean; publish_paused: boolean }>(
      `/api/domains/${id}/publish/${paused ? "pause" : "resume"}`,
      { method: "POST" },
    ),
  generateNginxConfig: (id: number) =>
    request<NginxConfigResult>(`/api/domains/${id}/nginx-config`, { method: "POST" }),
  listFiles: (id: number, path: string) =>
    request<{ path: string; entries: FileEntry[] }>(
      `/api/domains/${id}/files?path=${encodeURIComponent(path)}`,
    ),
  downloadFileUrl: (id: number, path: string) =>
    `/api/domains/${id}/files/download?path=${encodeURIComponent(path)}`,
  readFile: (id: number, path: string) =>
    request<{ path: string; content: string }>(
      `/api/domains/${id}/files/read?path=${encodeURIComponent(path)}`,
    ),
  createFile: (id: number, path: string, isDirectory: boolean, content = "") =>
    request<{ ok: boolean }>(`/api/domains/${id}/files`, {
      method: "POST",
      body: JSON.stringify({ path, isDirectory, content }),
    }),
  updateFile: (id: number, path: string, content: string) =>
    request<{ ok: boolean }>(`/api/domains/${id}/files`, {
      method: "PUT",
      body: JSON.stringify({ path, content }),
    }),
  deleteFile: (id: number, path: string) =>
    request<{ ok: boolean }>(`/api/domains/${id}/files?path=${encodeURIComponent(path)}`, {
      method: "DELETE",
    }),
  renameFile: (id: number, from: string, to: string) =>
    request<{ ok: boolean }>(`/api/domains/${id}/files/rename`, {
      method: "POST",
      body: JSON.stringify({ from, to }),
    }),
  /**
   * Klasör yapısını KORUYARAK yükler. Her dosya için göreli yolu (`relPath`)
   * dosyadan hemen önce ayrı bir alan olarak gönderilir — tarayıcının
   * FormData filename alanına `/` koymasına güvenmiyoruz. `count` alanı
   * sunucunun eksik alınan dosyayı fark etmesini sağlar.
   */
  /**
   * Dosya yükler ve YÜKLEME İLERLEMESİNİ bildirir.
   *
   * NEDEN fetch DEĞİL XMLHttpRequest: `fetch` istek GÖVDESİNİN gönderim
   * ilerlemesini vermez — yalnızca yanıt geldiğinde haber verir. (Streams
   * tabanlı bir çözüm var ama duplex istek gövdesi gerektiriyor ve
   * tarayıcılarda güvenilir değil.) XHR'ın `upload.onprogress` olayı 20 yıldır
   * her tarayıcıda çalışıyor ve tam olarak bu iş için var. Panelde 500 MB'lık
   * bir dosya yüklerken kullanıcının hiçbir geri bildirim görmemesinin sebebi
   * buydu.
   *
   * `signal` ile yükleme iptal edilebilir; XHR gerçekten `abort()` edilir,
   * yani bağlantı kapanır — sadece arayüzden vazgeçilmiş olmaz.
   */
  uploadFiles: (
    id: number,
    path: string,
    items: UploadItem[],
    options: {
      /** Gönderilen/toplam bayt. Tarayıcı sıkışırsa hiç çağrılmayabilir. */
      onProgress?: (loaded: number, total: number) => void;
      signal?: AbortSignal;
    } = {},
  ) => {
    const form = new FormData();
    form.append("path", path);
    form.append("count", String(items.length));
    for (const item of items) {
      form.append("relpath", item.relPath);
      form.append("file", item.file, item.file.name);
    }

    return new Promise<{ ok: boolean; files: Array<{ name: string; size: number }> }>(
      (resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `${API_BASE}/api/domains/${id}/files/upload`);
        xhr.withCredentials = true;

        if (options.onProgress) {
          xhr.upload.addEventListener("progress", (event) => {
            // lengthComputable, gövde boyutu bilinmiyorsa false olur; o
            // durumda yüzde hesaplanamaz, uydurmak yerine bildirmiyoruz.
            if (event.lengthComputable) options.onProgress!(event.loaded, event.total);
          });
        }

        function parseBody(): unknown {
          if (!xhr.responseText) return {};
          try {
            return JSON.parse(xhr.responseText);
          } catch {
            return { raw: xhr.responseText.slice(0, 500) };
          }
        }

        xhr.addEventListener("load", () => {
          const body = parseBody();
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(body as { ok: boolean; files: Array<{ name: string; size: number }> });
            return;
          }
          reject(
            new ApiError(
              (body as { error?: string }).error ?? `Yükleme başarısız (${xhr.status})`,
              xhr.status,
              body,
            ),
          );
        });

        // Ağ hatası: status 0'dır ve gövde yoktur. Genel "başarısız" demek
        // yerine sebebi söylüyoruz — bu uçta en sık görülen hata bu.
        xhr.addEventListener("error", () => {
          reject(new ApiError("Bağlantı koptu. Yükleme tamamlanamadı.", 0, {}));
        });
        xhr.addEventListener("timeout", () => {
          reject(new ApiError("Yükleme zaman aşımına uğradı.", 0, {}));
        });
        xhr.addEventListener("abort", () => {
          reject(new ApiError("Yükleme iptal edildi.", 0, { aborted: true }));
        });

        if (options.signal) {
          if (options.signal.aborted) {
            reject(new ApiError("Yükleme iptal edildi.", 0, { aborted: true }));
            return;
          }
          options.signal.addEventListener("abort", () => xhr.abort(), { once: true });
        }

        xhr.send(form);
      },
    );
  },
  extractArchive: (id: number, path: string) =>
    request<{ ok: boolean; extracted: number }>(`/api/domains/${id}/files/extract`, {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  bulkDeleteFiles: (id: number, paths: string[]) =>
    request<{ ok: boolean; deleted: string[]; failed: Array<{ path: string; error: string }> }>(
      `/api/domains/${id}/files/bulk-delete`,
      { method: "POST", body: JSON.stringify({ paths }) },
    ),
  /**
   * Yedek surumlerini listeler.
   *
   * `verify_status` NULL ise yedek HIC DOGRULANMAMISTIR ve arayuz onu yesil
   * gostermez — denenmemis yedek, calisir yedek degildir.
   */
  listBackups: (id: number) => request<BackupListResponse>(`/api/domains/${id}/backups`),
  backupSchedule: () => request<BackupSchedule>("/api/backups/schedule"),
  setBackupSchedule: (enabled: boolean, policy?: BackupPolicy) => request<BackupSchedule>("/api/backups/schedule", {
    method: "PUT",
    body: JSON.stringify({ enabled, policy }),
  }),
  createBackup: (id: number, mode?: BackupPolicy["mode"]) => request<BackupCreated>(`/api/domains/${id}/backups`, { method: "POST", body: JSON.stringify({ mode }) }),
  backupDownloadUrl: (id: number, name?: string) =>
    `${API_BASE}/api/domains/${id}/backups/download${name ? `?name=${encodeURIComponent(name)}` : ""}`,
  deleteBackup: (id: number, name: string) =>
    request<{ ok: boolean }>(`/api/domains/${id}/backups?name=${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),
  verifyBackup: (id: number, name?: string) =>
    request<BackupVerifyResult>(`/api/domains/${id}/backups/verify`, {
      method: "POST",
      body: JSON.stringify(name ? { name } : {}),
    }),
  restorePlan: (id: number, name: string) =>
    request<RestorePlan>(`/api/domains/${id}/backups/restore-plan`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  offsiteStatus: () => request<OffsiteStatus>("/api/backups/offsite"),
  connectOffsite: (input: OffsiteInput) =>
    request<{ recovery_key: string | null }>("/api/backups/offsite", { method: "PUT", body: JSON.stringify(input) }),
  disconnectOffsite: () => request<{ ok: boolean }>("/api/backups/offsite", { method: "DELETE" }),
  offsiteRecoveryKey: (password: string) =>
    request<{ recovery_key: string }>("/api/backups/offsite/recovery-key", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  syncOffsite: () => request<{ ok: boolean }>("/api/backups/offsite/sync", { method: "POST" }),
  offsiteArchives: () => request<{ archives: OffsiteArchive[] }>("/api/backups/offsite/archives"),
  fetchOffsite: (domainName: string, name: string) =>
    request<{ name: string; size_bytes: number }>("/api/backups/offsite/fetch", {
      method: "POST",
      body: JSON.stringify({ domain_name: domainName, name }),
    }),
  panelBackups: () => request<{ backups: PanelBackupVersion[] }>("/api/backups/panel"),
  createPanelBackup: () => request<{ name: string; size_bytes: number }>("/api/backups/panel", { method: "POST" }),
  restorePanelBackup: (name: string) =>
    request<SettingsResult>("/api/backups/panel/restore", { method: "POST", body: JSON.stringify({ name }) }),
  recoverableDomains: () => request<{ domains: RecoverableDomain[]; apps: RecoverableApp[] }>("/api/backups/recoverable"),
  panelAppBackups: () => request<{ apps: AppBackupRow[] }>("/api/backups/apps"),
  createPanelAppBackup: (id: number) => request<{ name: string; size_bytes: number }>(`/api/backups/apps/${id}`, { method: "POST" }),
  recoverApp: (app: string, name: string) =>
    request<{ id: number; release_id: number | null; notes: string[] }>("/api/backups/apps/recover", {
      method: "POST",
      body: JSON.stringify({ app, name }),
    }),
  recoverDomain: (domainName: string, name: string) =>
    request<RestoreResult & { domain_id: number }>("/api/backups/recover", {
      method: "POST",
      body: JSON.stringify({ domain_name: domainName, name }),
    }),
  restoreBackup: (
    id: number,
    name: string,
    confirmDomain: string,
    restoreDatabases: boolean,
    restoreSettings: boolean,
  ) =>
    request<RestoreResult>(
      `/api/domains/${id}/backups/restore`,
      {
        method: "POST",
        body: JSON.stringify({
          name,
          confirm_domain: confirmDomain,
          restore_databases: restoreDatabases,
          restore_settings: restoreSettings,
        }),
      },
    ),
  listDnsRecords: (id: number) => request<{ records: DnsRecord[] }>(`/api/domains/${id}/dns`),
  cloudflareStatus: (id: number) => request<CloudflareStatus>(`/api/domains/${id}/dns/cloudflare-status`),
  pullDnsFromCloudflare: (id: number) =>
    request<{ configured: boolean; zoneFound: boolean; zoneName?: string; pulled: number }>(
      `/api/domains/${id}/dns/pull`,
      { method: "POST" },
    ),
  createDnsRecord: (
    id: number,
    input: {
      record_type: string;
      name: string;
      content: string;
      ttl?: number;
      priority?: number;
      weight?: number;
      port?: number;
      proxied?: boolean;
    },
  ) =>
    request<{ record: DnsRecord; cloudflareStatus: string }>(`/api/domains/${id}/dns`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateDnsRecord: (
    id: number,
    recordId: number,
    input: {
      record_type?: string;
      name?: string;
      content?: string;
      ttl?: number;
      priority?: number;
      weight?: number;
      port?: number;
      proxied?: boolean;
    },
  ) =>
    request<{ record: DnsRecord; cloudflareStatus: string }>(
      `/api/domains/${id}/dns/${recordId}`,
      { method: "PUT", body: JSON.stringify(input) },
    ),
  deleteDnsRecord: (id: number, recordId: number) =>
    request<{ ok: boolean }>(`/api/domains/${id}/dns/${recordId}`, { method: "DELETE" }),
  deleteAllDnsRecords: (id: number) =>
    request<{ ok: boolean; deletedCount: number }>(`/api/domains/${id}/dns`, { method: "DELETE" }),
  pushDnsToCloudflare: (id: number) =>
    request<{
      status: "not_configured" | "zone_not_found" | "ok";
      zone?: { id: string; name: string };
      results: Array<{ id: number; ok: boolean; cloudflareId?: string; error?: string }>;
    }>(`/api/domains/${id}/dns/push-to-cloudflare`, { method: "POST" }),
  localDnsStatus: (id: number) =>
    request<{ zone_generated: boolean; zone_deployed: boolean; server_ip: string | null }>(
      `/api/domains/${id}/dns/local-status`,
    ),
  applyLocalDns: (id: number) =>
    request<{
      ok: boolean;
      generated_path: string;
      zone_deployed: boolean;
      applied: boolean;
      apply_error?: string;
      warnings: string[];
      content: string;
    }>(`/api/domains/${id}/dns/local-apply`, { method: "POST" }),
  sslStatus: (id: number) => request<{ ssl: SslInfo }>(`/api/domains/${id}/ssl`),
  /**
   * Certbot'u GERCEKTEN calistirir; donene kadar bekler (dakikaya varabilir).
   * Basarisizlikta ApiError.message, ssl-issue.sh'in yazdigi gercek sebeptir.
   */
  requestSsl: (id: number) =>
    request<{
      ok: boolean;
      status: "issued";
      ssl: SslInfo;
      /** Sertifika www.<domain> adını da kapsıyor mu. */
      www: boolean;
      /** webmail.<domain> sertifikasının sonucu. */
      webmail: "kuruldu" | "dns-yok" | "basarisiz" | "atlandi";
      /** SSL öncesi otomatik DNS hazırlığının sonucu (www ve webmail). */
      dns: Array<{
        host: string;
        outcome:
          | "zaten-var"
          | "olusturuldu"
          | "yayilmadi"
          | "cloudflare-yok"
          | "ip-yok"
          | "hata";
        detail?: string;
      }>;
      log: string;
    }>(`/api/domains/${id}/ssl/request`, { method: "POST" }),
  sslDetails: (id: number) => request<{ details: SslCertDetails }>(`/api/domains/${id}/ssl/details`),
  createSslCsr: (id: number, input: SslCsrInput) =>
    request<{ csr: string }>(`/api/domains/${id}/ssl/csr`, { method: "POST", body: JSON.stringify(input) }),
  pendingSslCsr: (id: number) => request<{ csr: string }>(`/api/domains/${id}/ssl/csr`),
  installCustomSsl: (id: number, input: { certificate: string; chain: string; privateKey: string }) =>
    request<{
      ok: boolean;
      ssl: SslInfo;
      www: boolean;
      chain: "ok" | "selfsigned";
      keySource: "csr" | "uploaded" | "current" | "";
    }>(`/api/domains/${id}/ssl/custom`, { method: "POST", body: JSON.stringify(input) }),
  removeCustomSsl: (id: number) =>
    request<{ ok: boolean; fallback: "letsencrypt" | "http"; ssl: SslInfo }>(
      `/api/domains/${id}/ssl/custom`,
      { method: "DELETE" },
    ),
  markSslIssued: (id: number, expiresAt: string) =>
    request<{ ssl: SslInfo }>(`/api/domains/${id}/ssl/mark-issued`, {
      method: "POST",
      body: JSON.stringify({ expiresAt }),
    }),
  /**
   * Disaridan SQL dokumu yukler. Dosya `fetch` ile dogrudan gonderilir —
   * `request()` JSON govde kuruyor, multipart burada elle yapiliyor.
   */
  importDatabase: async (
    id: number,
    dbId: number,
    file: File,
  ): Promise<{
    ok: boolean;
    engine: "postgres" | "mysql";
    database: string;
    bytes: number;
    gzipped: boolean;
    warnings: string[];
  }> => {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${API_BASE}/api/domains/${id}/databases/${dbId}/import`, {
      method: "POST",
      credentials: "include",
      body: form,
    });
    const raw = await res.text();
    let body: unknown = {};
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = { raw: raw.slice(0, 500) };
      }
    }
    if (!res.ok) {
      throw new ApiError(
        (body as { error?: string }).error ?? `Yükleme başarısız (${res.status})`,
        res.status,
        body,
      );
    }
    return body as {
      ok: boolean;
      engine: "postgres" | "mysql";
      database: string;
      bytes: number;
      gzipped: boolean;
      warnings: string[];
    };
  },
  /** Sunucu sağlığı: servisler, sertifika envanteri, zamanlanmış işler. */
  serverHealth: () => request<ServerHealth>("/api/server/health"),
  listCronJobs: (id: number) => request<CronJobs>(`/api/domains/${id}/cron`),
  createCronJob: (id: number, input: CronJobInput) =>
    request<{ job: CronJob }>(`/api/domains/${id}/cron`, { method: "POST", body: JSON.stringify(input) }),
  updateCronJob: (id: number, jobId: number, input: CronJobInput) =>
    request<{ job: CronJob }>(`/api/domains/${id}/cron/${jobId}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteCronJob: (id: number, jobId: number) =>
    request<{ ok: boolean }>(`/api/domains/${id}/cron/${jobId}`, { method: "DELETE" }),
  runCronJob: (id: number, jobId: number) =>
    request<{ ok: boolean }>(`/api/domains/${id}/cron/${jobId}/run`, { method: "POST" }),
  listCronRuns: (id: number, jobId: number) =>
    request<{ runs: CronRun[] }>(`/api/domains/${id}/cron/${jobId}/runs`),
  serverLog: (source: string) => request<{ lines: string[] }>(`/api/server/logs/${source}`),
  siteLog: (id: number, type: "access" | "error") =>
    request<{ lines: string[] }>(`/api/domains/${id}/logs?type=${type}`),
  restartService: (name: string) =>
    request<{ ok: boolean; pending: boolean }>(`/api/server/services/${name}/restart`, { method: "POST" }),
  monitoring: (range: MonitoringRange) => request<Monitoring>(`/api/server/monitoring?range=${range}`),
  alerts: () => request<AlertSettings>("/api/server/alerts"),
  saveAlertThresholds: (thresholds: AlertThresholds) =>
    request<{ thresholds: AlertThresholds }>("/api/server/alerts", { method: "PUT", body: JSON.stringify(thresholds) }),
  panelUpdate: () => request<PanelUpdateInfo>("/api/server/update"),
  checkPanelUpdate: () => request<{ ok: boolean }>("/api/server/update/check", { method: "POST" }),
  installPanelUpdate: (version: string) =>
    request<{ ok: boolean }>("/api/server/update", {
      method: "POST",
      body: JSON.stringify({ version }),
    }),
  listFtpAccounts: (id: number) =>
    request<{ accounts: FtpAccount[]; suggestedUsername: string; service: FtpServiceStatus }>(
      `/api/domains/${id}/ftp`,
    ),
  createFtpAccount: (
    id: number,
    input: { username: string; password?: string; quotaMb?: number | null },
  ) =>
    request<{ account: FtpAccount; password: string; service: FtpServiceStatus }>(
      `/api/domains/${id}/ftp`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  updateFtpAccount: (
    id: number,
    accountId: number,
    input: { password?: string; quotaMb?: number | null; enabled?: boolean },
  ) =>
    request<{ account: FtpAccount; password?: string }>(`/api/domains/${id}/ftp/${accountId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteFtpAccount: (id: number, accountId: number) =>
    request<{ ok: boolean }>(`/api/domains/${id}/ftp/${accountId}`, { method: "DELETE" }),
  listMailAccounts: (id: number) => request<MailListResult>(`/api/domains/${id}/mail`),
  /** Eksik posta DNS kayıtlarını gerçek sağlayıcıya yazar. */
  fixMailDns: (id: number) =>
    request<{
      ok: boolean;
      created: number;
      failed: Array<{ name: string; error: string }>;
      removed: string[];
      warnings: string[];
      unavailable?: string;
      dns: MailListResult["dns"];
    }>(`/api/domains/${id}/mail/dns`, { method: "POST" }),
  createMailAccount: (
    id: number,
    input: { localPart: string; password?: string; quotaMb?: number | null },
  ) =>
    request<{ account: MailAccount; password: string; service: MailServiceStatus }>(
      `/api/domains/${id}/mail`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  updateMailAccount: (
    id: number,
    accountId: number,
    input: { password?: string; enabled?: boolean },
  ) =>
    request<{ account: MailAccount; password?: string }>(`/api/domains/${id}/mail/${accountId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  setMailQuota: (id: number, accountId: number, quotaMb: number | null) =>
    request<{ account: MailAccount }>(`/api/domains/${id}/mail/${accountId}/quota`, {
      method: "PATCH",
      body: JSON.stringify({ quotaMb }),
    }),
  setMailQuotaDefault: (id: number, quotaMb: number | null) =>
    request<{ defaultQuotaMb: number | null }>(`/api/domains/${id}/mail/quota-default`, {
      method: "PUT",
      body: JSON.stringify({ quotaMb }),
    }),
  deleteMailAccount: (id: number, accountId: number) =>
    request<{ ok: boolean }>(`/api/domains/${id}/mail/${accountId}`, { method: "DELETE" }),
  databaseEngines: () => request<{ engines: DbEngineStatus[] }>("/api/databases/engines"),
  adminerStatus: () =>
    request<{
      installed: boolean;
      availablePhpBinaries: string[];
      selectedPhpBin: string | null;
      drivers: { postgres: boolean; mysql: boolean };
      note: string | null;
    }>("/api/adminer"),
  setAdminerPhpVersion: (phpBin: string) =>
    request<{ ok: boolean }>("/api/adminer/php-version", {
      method: "POST",
      body: JSON.stringify({ php_bin: phpBin }),
    }),
  listDatabases: (id: number) =>
    request<{
      databases: PanelDatabase[];
      suggestion: string;
      engines: DbEngineStatus[];
      adminerUrl: string | null;
    }>(`/api/domains/${id}/databases`),
  createDatabase: (
    id: number,
    input: { engine: DbEngine; dbName: string; dbUser: string; password?: string },
  ) =>
    request<{ database: PanelDatabase; password: string; connection: DbConnection }>(
      `/api/domains/${id}/databases`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  resetDatabasePassword: (id: number, dbId: number, password?: string) =>
    request<{ password: string; connection: DbConnection }>(
      `/api/domains/${id}/databases/${dbId}/password`,
      { method: "POST", body: JSON.stringify({ password }) },
    ),
  deleteDatabase: (id: number, dbId: number) =>
    request<{ ok: boolean }>(`/api/domains/${id}/databases/${dbId}`, { method: "DELETE" }),
  setCustomerAccount: (
    id: number,
    input: { username: string; email: string; password?: string },
  ) =>
    request<{ user: { id: number; username: string; email: string; role: "customer" }; password: string }>(
      `/api/domains/${id}/customer-account`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  removeCustomerAccount: (id: number) =>
    request<{ ok: boolean; account_kept: boolean }>(`/api/domains/${id}/customer-account`, { method: "DELETE" }),
  customers: () => request<{ customers: Customer[] }>("/api/customers"),
  customersDisk: () => request<{ disk: CustomerDisk[] }>("/api/customers/disk"),
  accountUsage: (refresh = false) => request<AccountUsage>(`/api/account/usage${refresh ? "?refresh=1" : ""}`),
  customerUsage: (id: number, refresh = false) => request<AccountUsage>(`/api/customers/${id}/usage${refresh ? "?refresh=1" : ""}`),
  quota: () => request<QuotaOverview>("/api/quota"),
  customersTraffic: () => request<{ traffic: CustomerDisk[] }>("/api/customers/traffic"),
  createCustomer: (input: { username: string; email: string; password?: string; plan_id: number | null; role?: "customer" | "reseller" }) =>
    request<{ id: number; email: string; password: string }>("/api/customers", { method: "POST", body: JSON.stringify(input) }),
  setCustomerPlan: (id: number, plan_id: number | null) =>
    request<{ ok: boolean }>(`/api/customers/${id}/plan`, { method: "PUT", body: JSON.stringify({ plan_id }) }),
  giveCustomerDomain: (id: number, domain_id: number) =>
    request<{ ok: boolean }>(`/api/customers/${id}/domains`, { method: "POST", body: JSON.stringify({ domain_id }) }),
  releaseCustomerDomain: (id: number, domainId: number) =>
    request<{ ok: boolean }>(`/api/customers/${id}/domains/${domainId}`, { method: "DELETE" }),
  deleteCustomer: (id: number) => request<{ ok: boolean }>(`/api/customers/${id}`, { method: "DELETE" }),
  plans: () => request<{ plans: HostingPlan[] }>("/api/plans"),
  createPlan: (input: PlanInput) => request<{ plan: HostingPlan }>("/api/plans", { method: "POST", body: JSON.stringify(input) }),
  updatePlan: (id: number, input: PlanInput) =>
    request<{ plan: HostingPlan }>(`/api/plans/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deletePlan: (id: number) => request<{ ok: boolean }>(`/api/plans/${id}`, { method: "DELETE" }),
  accountPlan: () => request<AccountPlan>("/api/account/plan"),
  listApps: () => request<{ apps: AppSummary[] }>("/api/apps"),
  appAccess: () => request<AppAccess>("/api/apps/rights"),
  appArchives: (id: number) => request<{ archives: Array<{ name: string; size_bytes: number; created_at: string }> }>(`/api/apps/${id}/archives`),
  createAppArchive: (id: number) => request<{ name: string; size_bytes: number }>(`/api/apps/${id}/archives`, { method: "POST" }),
  setAppOwner: (id: number, user_id: number | null) =>
    request<{ ok: boolean }>(`/api/apps/${id}/owner`, { method: "PUT", body: JSON.stringify({ user_id }) }),
  accountRuntimes: () => request<{ module_enabled: boolean; accounts: AccountRuntime[] }>("/api/apps/runtimes"),
  moveApp: (id: number, to: "account" | "shared") =>
    request<{ release_id: number }>(`/api/apps/${id}/move`, { method: "POST", body: JSON.stringify({ to }) }),
  undoAppMove: (id: number) => request<{ ok: boolean }>(`/api/apps/${id}/move/undo`, { method: "POST" }),
  dropOldAppCopy: (id: number, confirm: string) =>
    request<{ ok: boolean }>(`/api/apps/${id}/move/old`, { method: "DELETE", body: JSON.stringify({ confirm }) }),
  startApp: (id: number) => request<{ ok: boolean }>(`/api/apps/${id}/start`, { method: "POST" }),
  getApp: (id: number) => request<AppDetail>(`/api/apps/${id}`),
  appBranches: (repo: string, token: string | null, githubAppId?: number | null, serverId?: number | null, ownerId?: number | null) =>
    request<{ branches: string[]; default_branch: string | null }>("/api/apps/branches", {
      method: "POST",
      body: JSON.stringify({ repo, token, github_app_id: githubAppId ?? null, server_id: serverId ?? null, user_id: ownerId ?? null }),
    }),
  detectApp: (input: {
    repo?: string;
    branch?: string;
    root_dir: string;
    token?: string | null;
    archive_id?: string | null;
    project_path?: string | null;
    github_app_id?: number | null;
    server_id?: number | null;
    user_id?: number | null;
  }) => request<AppPlan>("/api/apps/detect", { method: "POST", body: JSON.stringify(input) }),
  uploadAppArchive: async (
    file: File,
    opts: { server_id?: number | null; user_id?: number | null; root_dir?: string; project_path?: string | null } = {},
  ): Promise<AppArchiveUploadResult> => {
    const qs = new URLSearchParams();
    if (opts.server_id) qs.set("server_id", String(opts.server_id));
    if (opts.user_id) qs.set("user_id", String(opts.user_id));
    if (opts.root_dir) qs.set("root_dir", opts.root_dir);
    if (opts.project_path) qs.set("project_path", opts.project_path);
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch(`${API_BASE}/api/apps/upload-archive${qs.toString() ? `?${qs.toString()}` : ""}`, {
      method: "POST",
      credentials: "include",
      body: form,
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    if (!res.ok) throw new ApiError(typeof body?.error === "string" ? body.error : `Yükleme başarısız (${res.status}).`, res.status, body);
    return body as unknown as AppArchiveUploadResult;
  },
  uploadExistingAppArchive: async (
    id: number,
    file: File,
    opts: { deploy?: boolean; source_type?: "zip" | "publish" } = {},
  ): Promise<AppArchiveUploadResult> => {
    const qs = new URLSearchParams();
    if (opts.deploy) qs.set("deploy", "1");
    if (opts.source_type) qs.set("source_type", opts.source_type);
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch(`${API_BASE}/api/apps/${id}/upload-archive${qs.toString() ? `?${qs.toString()}` : ""}`, {
      method: "POST",
      credentials: "include",
      body: form,
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    if (!res.ok) throw new ApiError(typeof body?.error === "string" ? body.error : `Yükleme başarısız (${res.status}).`, res.status, body);
    return body as unknown as AppArchiveUploadResult;
  },
  listEfMigrations: (id: number) => request<{ migrations: AppEfMigration[] }>(`/api/apps/${id}/ef-migrations`),
  previewEfMigration: (
    id: number,
    input: { database_engine: "postgresql" | "mariadb" | "mssql"; migration_name: string; preview_sql: string; backup_ref?: string | null },
  ) => request<{ migration: AppEfMigration }>(`/api/apps/${id}/ef-migrations/preview`, { method: "POST", body: JSON.stringify(input) }),
  approveEfMigration: (id: number, migrationId: number, input: { confirm: true; backup_ref: string; note?: string }) =>
    request<{ migration: AppEfMigration }>(`/api/apps/${id}/ef-migrations/${migrationId}/approve`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  /** `ownerId`: yönetici müşteri uygulamasını düzenlerken onun bağlantılarını listeler. */
  githubApps: (ownerId?: number | null) =>
    request<{ apps: GitHubAppConnection[]; setup_guide: GitHubAppSetupGuide }>(`/api/github-apps${ownerId ? `?user_id=${ownerId}` : ""}`),
  createGitHubApp: (input: {
    name: string;
    app_id: string;
    installation_id: string;
    private_key: string;
    webhook_secret?: string | null;
  }) => request<{ app: GitHubAppConnection }>("/api/github-apps", { method: "POST", body: JSON.stringify(input) }),
  deleteGitHubApp: (id: number) => request<{ ok: boolean }>(`/api/github-apps/${id}`, { method: "DELETE" }),
  testGitHubApp: (id: number) =>
    request<{ ok: boolean; account_login: string | null; repo_count: number; error: string | null }>(
      `/api/github-apps/${id}/test`,
      { method: "POST" },
    ),
  githubAppRepositories: (id: number) =>
    request<{ account_login: string | null; repositories: GitHubAppRepo[] }>(`/api/github-apps/${id}/repositories`),
  createApp: (input: AppInput & { name: string; domain_id: number | null; server_id?: number | null }) =>
    request<{ id: number; release_id: number | null }>("/api/apps", { method: "POST", body: JSON.stringify(input) }),
  updateApp: (id: number, input: AppInput & { remove_token?: boolean; remove_nuget_config?: boolean }) =>
    request<{ ok: boolean }>(`/api/apps/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  store: () => request<{ module_enabled: boolean; wordpress_version: string; apps: StoreItem[] }>("/api/store"),
  installStoreApp: (store: string, input: { name: string; domain_id: number; memory_mb: number; server_id?: number | null }) =>
    request<{ id: number; release_id: number; secret: StoreSecret | null }>(`/api/store/${store}/install`, { method: "POST", body: JSON.stringify(input) }),
  installWordPress: (domainId: number, input: { title: string; admin_user: string; admin_email: string }) =>
    request<{ url: string; admin_user: string; admin_password: string }>(`/api/domains/${domainId}/wordpress`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateStoreApp: (id: number, input: { memory_mb: number; cpus: number }) =>
    request<{ ok: boolean }>(`/api/apps/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  appBackups: (id: number) => request<{ backups: AppBackup[] }>(`/api/apps/${id}/backups`),
  createAppBackup: (id: number) => request<AppBackup>(`/api/apps/${id}/backups`, { method: "POST" }),
  restoreAppBackup: (id: number, backupId: string) =>
    request<{ release_id: number }>(`/api/apps/${id}/backups/${backupId}/restore`, { method: "POST" }),
  deleteAppBackup: (id: number, backupId: string) =>
    request<{ ok: boolean }>(`/api/apps/${id}/backups/${backupId}`, { method: "DELETE" }),
  deployApp: (id: number) => request<{ release_id: number }>(`/api/apps/${id}/deploy`, { method: "POST" }),
  rollbackApp: (id: number, releaseId: number) =>
    request<{ release_id: number }>(`/api/apps/${id}/rollback`, { method: "POST", body: JSON.stringify({ release_id: releaseId }) }),
  appReleaseLogs: (id: number, releaseId: number) => request<{ lines: string[] }>(`/api/apps/${id}/releases/${releaseId}/logs`),
  appLogs: (id: number, service?: string) =>
    request<{ lines: string[] }>(`/api/apps/${id}/logs${service ? `?service=${encodeURIComponent(service)}` : ""}`),
  publishPreview: (domainId: number) => request<{ preview: PublishPreview }>(`/api/domains/${domainId}/publish-preview`),
  setAppDomain: (id: number, domainId: number | null, restore: RuntimeSelection | null = null) =>
    request<{ ok: boolean; warning: string | null }>(`/api/apps/${id}/domain`, {
      method: "PUT",
      body: JSON.stringify({ domain_id: domainId, ...(restore && { restore }) }),
    }),
  nodeDns: (domainId: number) => request<{ preview: NodeDnsPreview | null }>(`/api/domains/${domainId}/node-dns`),
  setNodeDns: (domainId: number, action: "switch" | "restore") =>
    request<{ preview: NodeDnsPreview | null }>(`/api/domains/${domainId}/node-dns`, { method: "POST", body: JSON.stringify({ action }) }),
  issueNodeCertificate: (domainId: number) =>
    request<{ preview: NodeDnsPreview | null }>(`/api/domains/${domainId}/node-certificate`, { method: "POST" }),
  enableAppWebhook: (id: number) => request<{ path: string; secret: string }>(`/api/apps/${id}/webhook`, { method: "POST" }),
  disableAppWebhook: (id: number) => request<{ ok: boolean }>(`/api/apps/${id}/webhook`, { method: "DELETE" }),
  deleteApp: (id: number, confirm: string, deleteData: boolean, restore: RuntimeSelection | null = null) =>
    request<{ ok: boolean; data_kept: boolean; warning: string | null }>(`/api/apps/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ confirm, delete_data: deleteData, ...(restore && { restore }) }),
    }),
  servers: () => request<{ local: LocalServerSummary | null; servers: ManagedServer[] }>("/api/servers"),
  createServer: (input: { name: string; slug: string; host: string; port?: number; notes?: string | null; public_ip?: string | null }) =>
    request<{ server: ManagedServer }>("/api/servers", { method: "POST", body: JSON.stringify(input) }),
  updateServer: (
    id: number,
    input: {
      name: string;
      host: string;
      port: number;
      enabled: boolean;
      notes: string | null;
      public_ip: string | null;
      maintenance_mode?: boolean;
      accepting_accounts?: boolean;
      max_domains_capacity?: number | null;
    },
  ) => request<{ server: ManagedServer }>(`/api/servers/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  customerServerRestrictions: (customerId: number) =>
    request<{ restrictions: Array<{ server_id: number; mode: "allow" | "deny"; server_name: string; platform: "linux" | "windows" }> }>(
      `/api/customers/${customerId}/server-restrictions`,
    ),
  saveCustomerServerRestrictions: (customerId: number, restrictions: Array<{ server_id: number; mode: "allow" | "deny" }>) =>
    request<{ ok: boolean; count: number }>(`/api/customers/${customerId}/server-restrictions`, {
      method: "PUT",
      body: JSON.stringify({ restrictions }),
    }),
  deleteServer: (id: number) => request<{ ok: boolean }>(`/api/servers/${id}`, { method: "DELETE" }),
  testServer: (id: number) => request<ServerTestResult>(`/api/servers/${id}/test`, { method: "POST" }),
  rotateServerToken: (id: number) => request<{ ok: boolean }>(`/api/servers/${id}/rotate-token`, { method: "POST" }),
  serverInstallScript: (id: number) =>
    request<{ script: string; env_summary: { host: string; port: number; slug: string } }>(`/api/servers/${id}/install-script`),
  serverMetrics: (id: "local" | number) =>
    request<{ server_id: "local" | number; metrics: HostMetrics | null }>(`/api/servers/${id}/metrics`),
  serverServices: (id: "local" | number) => request<{ services: ServerService[] }>(`/api/servers/${id}/services`),
  restartServerService: (id: "local" | number, name: string) =>
    request<{ ok: boolean; pending?: boolean }>(`/api/servers/${id}/services/${encodeURIComponent(name)}/restart`, {
      method: "POST",
    }),
  serverLogs: (id: "local" | number, source: "agent" | "docker" | "nginx" | "system") =>
    request<{ lines: string[] }>(`/api/servers/${id}/logs/${source}`),
  serverPermissions: (id: number) =>
    request<{ permissions: ServerPermission[]; users: Array<{ id: number; username: string; email: string; role: Role }> }>(
      `/api/servers/${id}/permissions`,
    ),
  setServerPermission: (id: number, input: { user_id: number; access_level: ServerAccessLevel }) =>
    request<{ ok: boolean }>(`/api/servers/${id}/permissions`, { method: "PUT", body: JSON.stringify(input) }),
  deleteServerPermission: (id: number, userId: number) =>
    request<{ ok: boolean }>(`/api/servers/${id}/permissions/${userId}`, { method: "DELETE" }),
  dockerStatus: (serverId?: number | null) => request<DockerStatus>(`/api/docker/status${serverQuery(serverId)}`),
  dockerSystemContainers: (serverId?: number | null) =>
    request<DockerSystemContainer[]>(`/api/docker/system-containers${serverQuery(serverId)}`),
  dockerContainers: (serverId?: number | null) =>
    request<DockerContainer[]>(`/api/docker/containers${serverQuery(serverId)}`),
  dockerContainer: (id: string, serverId?: number | null) =>
    request<DockerContainerDetail>(`/api/docker/containers/${id}${serverQuery(serverId)}`),
  dockerLogs: (id: string, serverId?: number | null) =>
    request<{ lines: string[] }>(`/api/docker/containers/${id}/logs${serverQuery(serverId)}`),
  dockerStats: (serverId?: number | null) => request<DockerStats[]>(`/api/docker/stats${serverQuery(serverId)}`),
  dockerImages: (serverId?: number | null) => request<DockerImage[]>(`/api/docker/images${serverQuery(serverId)}`),
  dockerPulls: (serverId?: number | null) => request<DockerPull[]>(`/api/docker/pulls${serverQuery(serverId)}`),
  dockerVolumes: (serverId?: number | null) => request<DockerVolume[]>(`/api/docker/volumes${serverQuery(serverId)}`),
  dockerNetworks: (serverId?: number | null) =>
    request<DockerNetwork[]>(`/api/docker/networks${serverQuery(serverId)}`),
  createDockerContainer: (input: DockerContainerInput, serverId?: number | null) =>
    request<{ id: string; name: string }>(`/api/docker/containers${serverQuery(serverId)}`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  dockerAction: (id: string, action: "start" | "stop" | "restart", serverId?: number | null) =>
    request<{ ok: boolean }>(`/api/docker/containers/${id}/${action}${serverQuery(serverId)}`, { method: "POST" }),
  updateDockerContainer: (id: string, input: { image: string; pull?: boolean }, serverId?: number | null) =>
    request<{ id: string; name: string; image: string; previous_image: string }>(
      `/api/docker/containers/${encodeURIComponent(id)}/update${serverQuery(serverId)}`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  rollbackDockerContainer: (id: string, serverId?: number | null) =>
    request<{ id: string; name: string; image: string }>(
      `/api/docker/containers/${encodeURIComponent(id)}/rollback${serverQuery(serverId)}`,
      { method: "POST" },
    ),
  setDockerLimits: (id: string, input: { memory_mb: number; cpus: number }, serverId?: number | null) =>
    request<{ ok: boolean }>(`/api/docker/containers/${id}/limits${serverQuery(serverId)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  pullDockerImage: (image: string, serverId?: number | null) =>
    request<{ image: string }>(`/api/docker/images/pull${serverQuery(serverId)}`, {
      method: "POST",
      body: JSON.stringify({ image }),
    }),
  createDockerResource: (kind: "volumes" | "networks", name: string, serverId?: number | null) =>
    request<{ name: string }>(`/api/docker/${kind}${serverQuery(serverId)}`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  deleteDockerResource: (kind: DockerKind, id: string, serverId?: number | null) =>
    request<{ ok: boolean }>(`/api/docker/${kind}/${encodeURIComponent(id)}${serverQuery(serverId)}`, {
      method: "DELETE",
    }),
  getRuntime: (id: number) =>
    request<{ runtime: DomainRuntime; installedPhpVersions: string[] }>(`/api/domains/${id}/runtime`),
  domainOverview: (id: number, refresh = false) =>
    request<DomainOverview>(`/api/domains/${id}/overview${refresh ? "?refresh=1" : ""}`),
  getRedis: (id: number) => request<{ redis: SiteRedis }>(`/api/domains/${id}/redis`),
  enableRedis: (id: number, memory_mb: number) =>
    request<{ redis: SiteRedis }>(`/api/domains/${id}/redis`, { method: "POST", body: JSON.stringify({ memory_mb }) }),
  setRedisMemory: (id: number, memory_mb: number) =>
    request<{ redis: SiteRedis }>(`/api/domains/${id}/redis`, { method: "PUT", body: JSON.stringify({ memory_mb }) }),
  rotateRedisPassword: (id: number) => request<{ redis: SiteRedis }>(`/api/domains/${id}/redis/password`, { method: "POST" }),
  disableRedis: (id: number) => request<{ ok: true }>(`/api/domains/${id}/redis`, { method: "DELETE" }),
  redisOverview: () => request<RedisOverview>("/api/redis"),
  setSharedRedis: (enabled: boolean) =>
    request<{ shared: SharedRedis }>("/api/redis/shared", { method: "PUT", body: JSON.stringify({ enabled, confirm: true }) }),
  getIsolation: (id: number) => request<IsolationStatus>(`/api/domains/${id}/isolation`),
  setIsolation: (id: number, enabled: boolean) =>
    request<{ ok: boolean; isolated: boolean }>(`/api/domains/${id}/isolation`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  repairPermissions: (id: number) =>
    request<{ ok: boolean; check: IsolationCheck }>(`/api/domains/${id}/isolation/repair`, { method: "POST" }),
  setRuntime: (id: number, input: DomainRuntime) =>
    request<{ ok: boolean; runtime: DomainRuntime }>(`/api/domains/${id}/runtime`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
};
