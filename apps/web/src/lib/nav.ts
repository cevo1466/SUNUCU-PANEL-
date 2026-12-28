import type { ComponentType, SVGProps } from "react";
import type { Role } from "@studio-panel/shared";
import {
  ArchiveBoxIcon,
  ArchiveBoxXMarkIcon,
  ArrowUpCircleIcon,
  ChartBarIcon,
  CircleStackIcon,
  ClipboardDocumentListIcon,
  CodeBracketSquareIcon,
  BugAntIcon,
  DocumentMagnifyingGlassIcon,
  DocumentTextIcon,
  CommandLineIcon,
  Cog6ToothIcon,
  ClockIcon,
  CloudIcon,
  ComputerDesktopIcon,
  CubeIcon,
  DocumentDuplicateIcon,
  EnvelopeIcon,
  FireIcon,
  FolderIcon,
  FunnelIcon,
  HeartIcon,
  InboxStackIcon,
  GlobeAltIcon,
  KeyIcon,
  LockClosedIcon,
  BellAlertIcon,
  GlobeEuropeAfricaIcon,
  MapPinIcon,
  NoSymbolIcon,
  PaperAirplaneIcon,
  RocketLaunchIcon,
  ServerStackIcon,
  ShieldCheckIcon,
  ShoppingBagIcon,
  Square3Stack3DIcon,
  Squares2X2Icon,
  UserGroupIcon,
  WrenchScrewdriverIcon,
} from "@heroicons/react/24/outline";

export type NavIcon = ComponentType<SVGProps<SVGSVGElement>>;

export interface NavItem {
  href: string;
  label: string;
  icon: NavIcon;
  /** Üst bar aramasında eşleşmeyi artıran ek terimler. */
  keywords: string[];
  /** Müşteri hesabı bu sayfanın verisini okuyamaz; menüde de görünmez. */
  adminOnly?: boolean;
  /** İzinli roller. Tanımlıysa `adminOnly` yerine bu liste kullanılır. */
  roles?: readonly Role[];
  /** Yalnız uygulama yayınlanabiliyorsa görünür: yöneticide modül, müşteride paketi açıkken. */
  appsModule?: boolean;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/**
 * Tek navigasyon kaynağı. Sol menü, mobil çekmece ve üst bar araması aynı
 * diziyi okur — bir sayfa eklendiğinde üçü birden güncellenir ve menüde
 * hiçbir zaman gitmeyen bir bağlantı kalmaz.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    title: "Genel",
    items: [
      {
        href: "/dashboard",
        label: "Panel özeti",
        icon: Squares2X2Icon,
        keywords: ["dashboard", "genel", "ozet", "özet", "durum"],
      },
      {
        href: "/account",
        label: "Hesap güvenliği",
        icon: ShieldCheckIcon,
        keywords: [
          "hesap", "guvenlik", "güvenlik", "parola", "sifre", "şifre", "2fa", "totp",
          "iki adimli", "iki adımlı", "oturum", "cihaz", "kurtarma",
        ],
      },
    ],
  },
  {
    title: "Web siteleri",
    items: [
      {
        href: "/domains",
        label: "Domainler",
        icon: GlobeAltIcon,
        keywords: ["domain", "alan adi", "alan adı", "site", "vhost"],
      },
      {
        href: "/customers",
        label: "Müşteriler ve paketler",
        icon: UserGroupIcon,
        roles: ["admin", "reseller"],
        keywords: ["musteri", "müşteri", "bayi", "paket", "kota", "limit", "sinir", "sınır", "hesap", "kullanici", "kullanıcı"],
      },
    ],
  },
  {
    title: "Hosting servisleri",
    items: [
      {
        href: "/files",
        label: "Dosya yöneticisi",
        icon: FolderIcon,
        keywords: ["dosya", "file", "klasor", "klasör", "dizin", "upload"],
      },
      {
        href: "/databases",
        label: "Veritabanları",
        icon: CircleStackIcon,
        keywords: ["veritabani", "veritabanı", "database", "db", "postgres", "postgresql", "mysql", "mariadb", "sql"],
      },
      {
        href: "/ssl",
        label: "SSL sertifikaları",
        icon: LockClosedIcon,
        keywords: ["ssl", "tls", "sertifika", "https", "certbot", "lets encrypt"],
      },
      {
        href: "/backups",
        label: "Yedekler",
        icon: ArchiveBoxIcon,
        keywords: ["yedek", "backup", "tar", "arsiv", "arşiv", "indir"],
      },
    ],
  },
  {
    title: "E-posta",
    items: [
      {
        href: "/mail",
        label: "E-postalar",
        icon: EnvelopeIcon,
        keywords: ["eposta", "e-posta", "email", "mail", "posta", "kutu", "webmail", "imap", "smtp"],
      },
      {
        href: "/mail/queue",
        label: "Mail kuyruğu",
        icon: InboxStackIcon,
        adminOnly: true,
        keywords: ["kuyruk", "queue", "postfix", "gitmeyen", "ertelenen", "bekleyen", "smtp"],
      },
      {
        href: "/mail/spam",
        label: "Spam yönetimi",
        icon: FunnelIcon,
        adminOnly: true,
        keywords: ["spam", "rspamd", "istenmeyen", "filtre", "kara liste", "beyaz liste", "engelle"],
      },
      {
        href: "/mail/quarantine",
        label: "Karantina",
        icon: ArchiveBoxXMarkIcon,
        adminOnly: true,
        keywords: ["karantina", "spam", "bekletilen", "yanlış yakalanan", "gelmeyen posta"],
      },
      {
        href: "/mail/limits",
        label: "Gönderim limitleri",
        icon: ChartBarIcon,
        adminOnly: true,
        keywords: ["limit", "saatlik", "günlük", "gunluk", "spam", "toplu", "smtp giris", "sasl"],
      },
      {
        href: "/mail/deliveries",
        label: "Teslimat günlükleri",
        icon: PaperAirplaneIcon,
        adminOnly: true,
        keywords: ["teslimat", "günlük", "log", "gitti mi", "ulaştı mı", "reddedildi", "bounce"],
      },
      {
        href: "/mail/health",
        label: "E-posta sağlığı",
        icon: HeartIcon,
        adminOnly: true,
        keywords: ["spf", "dkim", "dmarc", "ptr", "ters dns", "kara liste", "sertifika", "sağlık", "port 25"],
      },
    ],
  },
  {
    title: "DNS",
    items: [
      {
        href: "/dns",
        label: "DNS bölgeleri",
        icon: CloudIcon,
        keywords: ["dns", "kayıt", "a", "aaaa", "cname", "txt", "mx", "caa", "cloudflare", "zone", "içe aktar", "dışa aktar"],
      },
      {
        href: "/dns/dnssec",
        label: "DNSSEC",
        icon: KeyIcon,
        adminOnly: true,
        keywords: ["dnssec", "ds", "imza", "anahtar", "registrar"],
      },
      {
        href: "/dns/secondary",
        label: "İkincil DNS",
        icon: ServerStackIcon,
        adminOnly: true,
        keywords: ["ikincil", "secondary", "slave", "ns2", "zone transfer", "axfr", "cluster", "yedek dns"],
      },
      {
        href: "/dns/templates",
        label: "DNS şablonları",
        icon: DocumentDuplicateIcon,
        adminOnly: true,
        keywords: ["şablon", "template", "google workspace", "microsoft 365"],
      },
      {
        href: "/dns/history",
        label: "DNS geçmişi",
        icon: ClockIcon,
        keywords: ["geçmiş", "geri al", "değişiklik", "undo", "eski kayıt"],
      },
      {
        href: "/dns/health",
        label: "DNS sağlığı",
        icon: HeartIcon,
        adminOnly: true,
        keywords: ["sağlık", "soa", "seri", "ns", "yetkili sunucu", "tutarlılık"],
      },
    ],
  },
  {
    title: "Uygulamalar",
    items: [
      {
        href: "/store",
        label: "Uygulama mağazası",
        icon: ShoppingBagIcon,
        keywords: ["magaza", "mağaza", "wordpress", "n8n", "uptime kuma", "kur", "hazir uygulama", "hazır uygulama"],
      },
      {
        href: "/apps",
        label: "Uygulamalarım",
        icon: RocketLaunchIcon,
        appsModule: true,
        keywords: ["uygulama", "app", "github", "deploy", "yayinla", "yayınla", "node", "nextjs", "next.js", "commit"],
      },
      {
        href: "/apps/github",
        label: "GitHub bağlantıları",
        icon: CodeBracketSquareIcon,
        appsModule: true,
        keywords: ["github", "app", "depo", "repo", "webhook", "ozel", "özel"],
      },
      {
        href: "/apps/environments",
        label: "Çalışma ortamları",
        icon: Square3Stack3DIcon,
        adminOnly: true,
        appsModule: true,
        keywords: ["ortam", "izolasyon", "yalitim", "yalıtım", "musteri", "müşteri", "rootless", "disk", "kota"],
      },
      {
        href: "/docker",
        label: "Docker",
        icon: CubeIcon,
        adminOnly: true,
        appsModule: true,
        keywords: ["docker", "konteyner", "container", "imaj", "image", "volume", "veri alani", "veri alanı", "network"],
      },
    ],
  },
  {
    title: "Güvenlik Merkezi",
    items: [
      {
        href: "/security",
        label: "Genel bakış",
        icon: ShieldCheckIcon,
        adminOnly: true,
        keywords: ["guvenlik", "güvenlik", "merkez", "koruma", "saldiri", "saldırı"],
      },
      {
        href: "/security/events",
        label: "Güvenlik olayları",
        icon: BellAlertIcon,
        adminOnly: true,
        keywords: ["olay", "alarm", "uyari", "uyarı", "bildirim", "saldiri", "saldırı", "telegram"],
      },
      {
        href: "/security/firewall",
        label: "Güvenlik duvarı",
        icon: FireIcon,
        adminOnly: true,
        keywords: ["firewall", "guvenlik duvari", "güvenlik duvarı", "port", "nftables", "ufw", "firewalld"],
      },
      {
        href: "/security/fail2ban",
        label: "Fail2ban",
        icon: NoSymbolIcon,
        adminOnly: true,
        keywords: ["fail2ban", "hatali giris", "hatalı giriş", "ban", "engel", "brute force", "wordpress"],
      },
      {
        href: "/security/waf",
        label: "WAF",
        icon: BugAntIcon,
        adminOnly: true,
        keywords: ["waf", "modsecurity", "owasp", "crs", "sql", "xss", "saldiri", "saldırı", "kural", "istisna"],
      },
      {
        href: "/security/malware",
        label: "Zararlı yazılım",
        icon: DocumentMagnifyingGlassIcon,
        adminOnly: true,
        keywords: ["malware", "virus", "virüs", "clamav", "tarama", "karantina", "antivirus"],
      },
      {
        href: "/security/access",
        label: "Erişim kuralları",
        icon: GlobeEuropeAfricaIcon,
        adminOnly: true,
        keywords: ["ulke", "ülke", "geoip", "cografi", "coğrafi", "konum", "erisim", "erişim", "panel girisi", "kisitlama", "kısıtlama"],
      },
      {
        href: "/security/addresses",
        label: "IP yönetimi",
        icon: MapPinIcon,
        adminOnly: true,
        keywords: ["ip", "adres", "engelle", "guvenilir", "güvenilir", "izin", "beyaz liste", "kara liste", "cidr"],
      },
      {
        href: "/security/ssh",
        label: "SSH güvenliği",
        icon: CommandLineIcon,
        adminOnly: true,
        keywords: ["ssh", "anahtar", "key", "oturum", "sunucu girisi", "sunucu girişi"],
      },
    ],
  },
  {
    title: "Sunucu",
    items: [
      {
        href: "/servers",
        label: "Sunucular",
        icon: ComputerDesktopIcon,
        adminOnly: true,
        keywords: ["sunucu", "sunucular", "coklu", "çoklu", "vds", "vps", "agent", "uzak", "node"],
      },
      {
        href: "/server",
        label: "Sunucu sağlığı",
        icon: ServerStackIcon,
        adminOnly: true,
        keywords: [
          "sunucu", "saglik", "sağlık", "durum", "sertifika", "uptime", "izleme", "hetrix", "kota", "redis",
        ],
      },
      {
        href: "/server/services",
        label: "Servis yönetimi",
        icon: WrenchScrewdriverIcon,
        adminOnly: true,
        keywords: ["servis", "yeniden baslat", "yeniden başlat", "restart", "cron", "zamanlanmis", "zamanlanmış"],
      },
      {
        href: "/monitoring",
        label: "Kaynak izleme",
        icon: ChartBarIcon,
        adminOnly: true,
        keywords: [
          "kaynak", "izleme", "cpu", "islemci", "işlemci", "ram", "bellek", "swap", "takas", "disk", "inode",
          "ag", "ağ", "trafik", "yuk", "yük", "load", "grafik", "alarm", "esik", "eşik", "uyari", "uyarı",
        ],
      },
      {
        href: "/server/terminal",
        label: "Web terminali",
        icon: CommandLineIcon,
        adminOnly: true,
        keywords: ["terminal", "konsol", "shell", "kabuk", "komut", "bash"],
      },
      {
        href: "/server/logs",
        label: "Sistem günlükleri",
        icon: DocumentTextIcon,
        adminOnly: true,
        keywords: ["gunluk", "günlük", "log", "nginx", "php", "hata", "docker"],
      },
      {
        href: "/server/updates",
        label: "Güncellemeler",
        icon: ArrowUpCircleIcon,
        adminOnly: true,
        keywords: ["surum", "sürüm", "guncelle", "güncelle", "guncelleme", "güncelleme", "yukselt", "yükselt"],
      },
      {
        href: "/audit",
        label: "İşlem geçmişi",
        icon: ClipboardDocumentListIcon,
        adminOnly: true,
        keywords: ["islem", "işlem", "gecmis", "geçmiş", "kayit", "kayıt", "log", "giris", "giriş", "audit"],
      },
      {
        href: "/settings",
        label: "Panel ayarları",
        icon: Cog6ToothIcon,
        adminOnly: true,
        keywords: ["ayar", "panel adi", "panel adı", "logo", "marka", "gorunum", "görünüm"],
      },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((group) => group.items);

/** Hesabın görebileceği menü öğesi mi? */
export function isNavItemVisible(item: NavItem, roleOrIsAdmin: Role | boolean | undefined, appsModule: boolean): boolean {
  const role: Role =
    roleOrIsAdmin === true
      ? "admin"
      : roleOrIsAdmin === false || roleOrIsAdmin === undefined
        ? "customer"
        : roleOrIsAdmin;
  const roleAllowed = item.roles ? item.roles.includes(role) : !item.adminOnly || role === "admin";
  return roleAllowed && (appsModule || !item.appsModule);
}

/** Aktif menü öğesi. /domains/12 gibi alt yollar üst öğeyi işaretler. */
export function isNavItemActive(href: string, pathname: string): boolean {
  const covers = (target: string) => target === pathname || pathname.startsWith(`${target}/`);
  // /security/ssh açıkken yalnız o öğe işaretlenir, /security değil.
  return covers(href) && !NAV_ITEMS.some((item) => item.href.length > href.length && covers(item.href));
}
