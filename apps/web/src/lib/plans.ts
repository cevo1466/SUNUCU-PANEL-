import type { PlanAppRights, PlanLimits, PlanPermissions } from "./api";
import { formatCount, formatBytes } from "./format";

export const PLAN_GROUPS = [
  { id: "space", title: "Siteler ve alan", note: null },
  { id: "services", title: "Hesap sayıları", note: null },
  { id: "resources", title: "Çalışma kaynakları (Linux)", note: "Hesabın bütün Linux siteleri bu payı paylaşır. Bir müşteri sunucunun tamamını tüketemez." },
  { id: "windows_resources", title: "Windows kaynak limitleri", note: "Yalnız Windows hosting açık olan paketlerde uygulanır." },
  { id: "apps", title: "Uygulamalar", note: "Yalnız uygulama yayınlama açıksa kullanılır." },
  { id: "reseller", title: "Bayi", note: null },
] as const;
export type PlanGroup = (typeof PLAN_GROUPS)[number]["id"];

export interface PlanField { key: keyof PlanLimits; group: PlanGroup; label: string; unit: string; min: number; max?: number; decimal?: boolean; hint?: string }
/** Paket sınırlarının ekrandaki sırası ve adları. */
export const PLAN_FIELDS: PlanField[] = [
  { key: "max_domains", group: "space", label: "Alan adı sayısı", unit: "alan adı", min: 1 },
  { key: "max_subdomains", group: "space", label: "Alt alan adı sayısı", unit: "alt alan adı", min: 0 },
  { key: "max_aliases", group: "space", label: "Ek alan adı sayısı", unit: "ek ad", min: 0 },
  { key: "disk_mb", group: "space", label: "Disk (MB)", unit: "", min: 1, hint: "Site dosyaları, posta, veritabanları ve uygulamalar. Dolunca panelden yükleme durur, hiçbir dosya silinmez. FTP, PHP ve gelen postanın da durması için sunucuda disk kotası açık olmalıdır." },
  { key: "max_inodes", group: "space", label: "Dosya sayısı", unit: "dosya", min: 1000, hint: "Disk kotası açık değilse yalnız ölçülür ve uyarılır." },
  { key: "traffic_gb", group: "space", label: "Aylık trafik (GB)", unit: "GB trafik", min: 1 },
  { key: "max_databases", group: "services", label: "Veritabanı", unit: "veritabanı", min: 0 },
  { key: "max_mail_accounts", group: "services", label: "Posta kutusu", unit: "posta kutusu", min: 0 },
  { key: "max_ftp_accounts", group: "services", label: "FTP hesabı", unit: "FTP", min: 0 },
  { key: "max_cron_jobs", group: "services", label: "Zamanlanmış görev", unit: "görev", min: 0 },
  { key: "db_connections", group: "services", label: "Veritabanı bağlantısı", unit: "veritabanı bağlantısı", min: 1, hint: "Her veritabanı kullanıcısının aynı anda açabildiği bağlantı." },
  { key: "web_cpu_percent", group: "resources", label: "İşlemci (%)", unit: "% işlemci", min: 10, max: 6400, hint: "100 bir çekirdek demektir. PHP, Apache, Redis ve görevlerin toplamıdır." },
  { key: "web_memory_mb", group: "resources", label: "Bellek (MB)", unit: "MB bellek", min: 128 },
  { key: "web_processes", group: "resources", label: "Süreç sayısı", unit: "süreç", min: 20 },
  { key: "web_io_mbps", group: "resources", label: "Disk hızı (MB/sn)", unit: "MB/sn disk", min: 1 },
  { key: "php_memory_mb", group: "resources", label: "PHP bellek sınırı (MB)", unit: "MB PHP", min: 32, max: 4096, hint: "Müşterinin memory_limit için seçebileceği en büyük değer." },
  { key: "php_workers", group: "resources", label: "Site başına PHP süreci", unit: "PHP süreci", min: 1, max: 100 },
  { key: "max_connections", group: "resources", label: "Site başına bağlantı", unit: "bağlantı", min: 1 },
  { key: "entry_processes", group: "resources", label: "Site başına eşzamanlı PHP isteği", unit: "PHP isteği", min: 1, max: 10_000 },
  { key: "redis_mb", group: "resources", label: "Redis belleği (MB)", unit: "MB Redis", min: 0, hint: "0 yazarsanız Redis açılamaz." },
  { key: "windows_max_sites", group: "windows_resources", label: "Windows sitesi sayısı", unit: "Windows sitesi", min: 0, hint: "Bu paketteki hesabın açabileceği en fazla Windows IIS sitesi." },
  { key: "windows_max_mssql_dbs", group: "windows_resources", label: "MSSQL veritabanı sayısı", unit: "MSSQL DB", min: 0, hint: "Microsoft SQL Server veritabanı kotası." },
  { key: "windows_disk_mb", group: "windows_resources", label: "Windows disk sınırı (MB)", unit: "MB Windows disk", min: 1 },
  { key: "windows_memory_mb", group: "windows_resources", label: "Application Pool belleği (MB)", unit: "MB AppPool", min: 64 },
  { key: "max_apps", group: "apps", label: "Uygulama sayısı", unit: "uygulama", min: 0 },
  { key: "max_memory_mb", group: "apps", label: "Uygulama belleği (MB)", unit: "MB uygulama belleği", min: 64 },
  { key: "max_cpus", group: "apps", label: "Uygulama işlemcisi (çekirdek)", unit: "çekirdek", min: 0.1, decimal: true },
  { key: "build_minutes", group: "apps", label: "Derleme süresi (dakika)", unit: "dk derleme", min: 1, max: 60, hint: "Boşsa 20 dakika uygulanır." },
  { key: "max_builds", group: "apps", label: "Sırada bekleyen yayın", unit: "eş zamanlı yayın", min: 1, max: 10, hint: "Boşsa 1. Sunucu derlemeleri sırayla yapar." },
  { key: "daily_deploys", group: "apps", label: "Günlük yayın sayısı", unit: "yayın/gün", min: 0 },
  { key: "max_customers", group: "reseller", label: "Müşteri sayısı", unit: "müşteri", min: 0, hint: "Yalnız bayi hesaplarında kullanılır." },
];

/** Alanın metnini sınıra çevirir. Boş metin "sınırsız"dır; hata metni alanın altında gösterilir. */
export function parseLimit(field: PlanField, raw: string): { value: number | null } | { error: string } {
  const text = raw.trim().replace(",", ".");
  if (!text) return { value: null };
  const value = Number(text);
  if (!(field.decimal ? /^\d{1,6}(\.\d{1,3})?$/ : /^\d{1,9}$/).test(text) || value < field.min || (field.max !== undefined && value > field.max)) {
    return { error: field.max === undefined ? `En az ${formatCount(field.min)} yazın veya boş bırakın.` : `${formatCount(field.min)} ile ${formatCount(field.max)} arasında bir sayı yazın.` };
  }
  return { value };
}
export const limitText = (field: PlanField, value: number | null | undefined): string =>
  value === null || value === undefined ? "Sınırsız" : field.key === "disk_mb" ? `${formatBytes(value * 1024 * 1024)} disk` : `${formatCount(value)} ${field.unit}`;

export function planSummary(plan: PlanLimits): string {
  const parts = PLAN_FIELDS.filter(({ key }) => plan[key] !== null && plan[key] !== undefined).map((field) => limitText(field, plan[field.key]));
  const perms = plan as Partial<PlanAppRights & PlanPermissions>;
  const flags = [
    perms.allow_domain_create ? "alan adı ekleme açık" : null,
    perms.allow_windows_hosting ? "Windows hosting açık" : null,
    perms.apps_enabled ? "uygulama yayınlama açık" : null,
  ].filter((item): item is string => Boolean(item));
  return parts.length || flags.length ? [...parts, ...flags].join(", ") : "Sınır yok";
}

/** Pakette tek tek açılıp kapatılan barındırma yetkileri (v3.4.0). */
export const PLAN_PERMISSION_ITEMS: Array<{
  key:
    | "allow_domain_create"
    | "allow_domain_delete"
    | "allow_subdomains"
    | "allow_aliases"
    | "allow_dns"
    | "allow_ssl"
    | "allow_mail"
    | "allow_ftp"
    | "allow_databases"
    | "allow_wordpress"
    | "allow_backups";
  label: string;
  hint: string;
  group: "domains" | "services";
}> = [
  { key: "allow_domain_create", label: "Alan adı ekleme", hint: "Müşteri/bayi paket limiti dahilinde yeni ana alan adı ekleyebilir.", group: "domains" },
  { key: "allow_domain_delete", label: "Alan adı silme", hint: "Müşteri/bayi kendi ana alan adını onay vererek silebilir.", group: "domains" },
  { key: "allow_subdomains", label: "Alt alan adı oluşturma", hint: "Mevcut alan adının altında alt alan adı açıp silebilir.", group: "domains" },
  { key: "allow_aliases", label: "Alias (ek alan adı) oluşturma", hint: "Mevcut siteye ek alan adı veya yönlendirme ekleyebilir.", group: "domains" },
  { key: "allow_dns", label: "DNS yönetimi", hint: "Kayıt ekleyip düzenleyebilir; kendi Cloudflare anahtarıyla eşitleyebilir.", group: "services" },
  { key: "allow_ssl", label: "SSL yönetimi", hint: "Let's Encrypt veya özel SSL sertifikası kurabilir.", group: "services" },
  { key: "allow_mail", label: "E-posta yönetimi", hint: "Posta kutusu, yönlendirme ve filtreleri yönetebilir.", group: "services" },
  { key: "allow_ftp", label: "FTP yönetimi", hint: "FTP hesapları oluşturup yönetebilir.", group: "services" },
  { key: "allow_databases", label: "Veritabanı oluşturma", hint: "MySQL/PostgreSQL veritabanı açıp yönetebilir.", group: "services" },
  { key: "allow_wordpress", label: "WordPress yönetimi", hint: "WordPress Merkezi, güncelleme ve kopyalama kullanabilir.", group: "services" },
  { key: "allow_backups", label: "Yedekleme ve geri yükleme", hint: "Site yedeği alabilir, doğrulayabilir ve güvenli geri yükleme yapabilir.", group: "services" },
];

export const PLAN_TECH_ITEMS: Array<{
  key: "allow_php" | "allow_mysql" | "allow_aspnet_core" | "allow_aspnet_framework" | "allow_classic_asp" | "allow_mssql";
  platform: "linux" | "windows";
  label: string;
  hint: string;
}> = [
  { key: "allow_php", platform: "linux", label: "PHP desteği", hint: "Linux sitelerinde PHP-FPM çalışma zamanı seçimi." },
  { key: "allow_mysql", platform: "linux", label: "MySQL / MariaDB desteği", hint: "Linux siteleri için MySQL/MariaDB veritabanı." },
  { key: "allow_aspnet_core", platform: "windows", label: "ASP.NET Core desteği", hint: "IIS ANCM V2 ile .NET Core / .NET 8–10 uygulamaları." },
  { key: "allow_aspnet_framework", platform: "windows", label: "ASP.NET Framework desteği", hint: ".NET Framework 4.x Web Forms (.aspx) ve MVC 5." },
  { key: "allow_classic_asp", platform: "windows", label: "Classic ASP desteği", hint: "Klasik .asp uygulamaları (isteğe bağlı)." },
  { key: "allow_mssql", platform: "windows", label: "Microsoft SQL Server (MSSQL) desteği", hint: "Windows sunucusundaki SQL Server veritabanları." },
];

export const DEFAULT_PLAN_PERMISSIONS: PlanPermissions = {
  allow_domain_create: false,
  allow_domain_delete: false,
  allow_subdomains: true,
  allow_aliases: true,
  allow_dns: true,
  allow_ssl: true,
  allow_mail: true,
  allow_ftp: true,
  allow_databases: true,
  allow_wordpress: true,
  allow_backups: true,
  allow_linux_hosting: true,
  allow_windows_hosting: false,
  default_platform: "linux",
  allow_platform_choice: true,
  server_assignment_mode: "auto",
  linux_servers: [0],
  windows_servers: [],
  allow_php: true,
  allow_aspnet_core: false,
  allow_aspnet_framework: false,
  allow_classic_asp: false,
  allow_mysql: true,
  allow_mssql: false,
};

/** Pakette tek tek açılan uygulama izinleri. */
export const PLAN_APP_RIGHTS: Array<{ key: Exclude<keyof PlanAppRights, "app_servers" | "apps_enabled">; label: string }> = [
  { key: "allow_github", label: "GitHub deposundan yayınlayabilsin (kendi bağlantısıyla)" },
  { key: "allow_auto_deploy", label: "GitHub'a gönderilen kod kendiliğinden yayınlansın" },
  { key: "allow_store", label: "Mağazadaki hazır uygulamaları kurabilsin" },
  { key: "allow_compose", label: "Docker Compose projesi yayınlayabilsin" },
];
