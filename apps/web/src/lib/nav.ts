import type { ComponentType, SVGProps } from "react";
import type { Role } from "@studio-panel/shared";
import type { CurrentUser, HostingRights, MemberArea } from "./api";
import {
  ArchiveBoxIcon,
  ArchiveBoxXMarkIcon,
  ArrowsRightLeftIcon,
  CalendarDaysIcon,
  LifebuoyIcon,
  PencilSquareIcon,
  RectangleGroupIcon,
  TableCellsIcon,
  TicketIcon,
  UsersIcon,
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
  /** Ekip üyesinde bu alanın yetkisi yoksa görünmez. */
  area?: MemberArea;
  /** Hesap sahibinin sayfası: ekip üyesine hiç görünmez. */
  ownerOnly?: boolean;
  /** Araçlar sayfasında adın altındaki açıklama. */
  description?: string;
}


/** Menüyü gören giriş: rolü, etkin paket yetkileri ve ekip üyesiyse alanı. */
export interface Viewer {
  role: Role;
  member?: { areas: Partial<Record<MemberArea, "read" | "write">>; domains: number[] | null } | null;
  rights?: HostingRights;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/** Sol menü: her gün kullanılan sayfalar. Mobil çekmece de aynı diziyi okur. */
export const NAV_GROUPS: NavGroup[] = [
  {
    title: "",
    items: [
      {
        href: "/dashboard",
        label: "Panel özeti",
        icon: Squares2X2Icon,
        keywords: ["dashboard", "genel", "ozet", "özet", "durum"],
      },
    ],
  },
  {
    title: "Barındırma",
    items: [
      {
        href: "/domains",
        label: "Alan adları",
        icon: GlobeAltIcon,
        keywords: ["domain", "alan adi", "alan adı", "site", "vhost"],
      },
      {
        href: "/mail",
        label: "E-posta",
        icon: EnvelopeIcon,
        area: "mail",
        keywords: ["eposta", "e-posta", "email", "mail", "posta", "kutu", "webmail", "imap", "smtp"],
      },
      {
        href: "/dns",
        label: "DNS",
        icon: CloudIcon,
        area: "dns",
        keywords: ["dns", "kayıt", "a", "aaaa", "cname", "txt", "mx", "caa", "cloudflare", "zone", "içe aktar", "dışa aktar"],
      },
      {
        href: "/files",
        label: "Dosyalar",
        icon: FolderIcon,
        area: "files",
        keywords: ["dosya", "file", "klasor", "klasör", "dizin", "upload"],
      },
      {
        href: "/databases",
        label: "Veritabanları",
        icon: CircleStackIcon,
        area: "databases",
        keywords: ["veritabani", "veritabanı", "database", "db", "postgres", "postgresql", "mysql", "mariadb", "sql"],
      },
      {
        href: "/wordpress",
        label: "WordPress",
        icon: PencilSquareIcon,
        area: "wordpress",
        keywords: ["wp", "eklenti", "tema", "staging", "deneme kopyası", "güncelleme"],
      },
      {
        href: "/apps",
        label: "Uygulamalar",
        icon: RocketLaunchIcon,
        appsModule: true,
        area: "apps",
        keywords: ["uygulama", "app", "github", "deploy", "yayinla", "yayınla", "node", "nextjs", "next.js", "commit"],
      },
      {
        href: "/store",
        label: "Uygulama mağazası",
        icon: ShoppingBagIcon,
        roles: ["reseller", "customer"],
        area: "apps",
        keywords: ["magaza", "mağaza", "wordpress", "n8n", "uptime kuma", "kur", "hazir uygulama", "hazır uygulama"],
      },
      {
        href: "/ssl",
        label: "SSL sertifikaları",
        icon: LockClosedIcon,
        roles: ["reseller", "customer"],
        area: "ssl",
        keywords: ["ssl", "tls", "sertifika", "https", "certbot", "lets encrypt"],
      },
    ],
  },
  {
    title: "Hesap",
    items: [
      {
        href: "/customers",
        label: "Müşteriler",
        icon: UserGroupIcon,
        roles: ["admin", "reseller"],
        ownerOnly: true,
        keywords: ["musteri", "müşteri", "bayi", "paket", "kota", "limit", "sinir", "sınır", "hesap", "kullanici", "kullanıcı"],
      },
      {
        href: "/subscriptions",
        label: "Abonelikler",
        icon: CalendarDaysIcon,
        roles: ["admin", "reseller"],
        ownerOnly: true,
        keywords: ["abonelik", "yenileme", "askıya alma", "ödeme", "süre", "borç"],
      },
      {
        href: "/plans",
        label: "Paketler",
        icon: RectangleGroupIcon,
        roles: ["admin", "reseller"],
        ownerOnly: true,
        keywords: ["paket", "kota", "limit", "sınır", "hosting paketi"],
      },
      {
        href: "/members",
        label: "Kullanıcılar",
        icon: UsersIcon,
        ownerOnly: true,
        keywords: ["ekip", "kullanıcı", "alt kullanıcı", "yetki", "üye", "çalışan"],
      },
      {
        href: "/account",
        label: "Hesabım",
        icon: ShieldCheckIcon,
        roles: ["reseller", "customer"],
        keywords: [
          "hesap", "guvenlik", "güvenlik", "parola", "sifre", "şifre", "2fa", "totp",
          "iki adimli", "iki adımlı", "oturum", "cihaz", "kurtarma",
        ],
      },
    ],
  },
  {
    title: "İşletim",
    items: [
      {
        href: "/backups",
        label: "Yedekler",
        icon: ArchiveBoxIcon,
        area: "backups",
        keywords: ["yedek", "backup", "tar", "arsiv", "arşiv", "indir"],
      },
      {
        href: "/diagnosis",
        label: "Teşhis Merkezi",
        icon: LifebuoyIcon,
        area: "diagnose",
        keywords: ["teşhis", "sorun", "açılmıyor", "hata", "502", "500", "yavaş", "arıza", "kontrol"],
      },
      {
        href: "/migration",
        label: "Taşıma Merkezi",
        icon: ArrowsRightLeftIcon,
        adminOnly: true,
        keywords: ["taşı", "aktar", "cpanel", "plesk", "directadmin", "göç", "içe aktar"],
      },
      {
        href: "/tools",
        label: "Araçlar ve ayarlar",
        icon: WrenchScrewdriverIcon,
        adminOnly: true,
        keywords: ["araçlar", "ayarlar", "tools", "settings", "sunucu ayarı"],
      },
    ],
  },
];

/** "Araçlar ve ayarlar" dizini: seyrek açılan, çoğu sunucu geneli sayfalar. Aramada menüyle birlikte görünür. */
export const TOOL_GROUPS: NavGroup[] = [
  {
    title: "Güvenlik",
    items: [
      {
        href: "/security",
        label: "Güvenlik özeti",
        description: "Korumaların durumu ve bekleyen işler",
        icon: ShieldCheckIcon,
        adminOnly: true,
        keywords: ["guvenlik", "güvenlik", "merkez", "koruma", "saldiri", "saldırı"],
      },
      {
        href: "/security/events",
        label: "Güvenlik olayları",
        description: "Saldırı ve engelleme kayıtları",
        icon: BellAlertIcon,
        adminOnly: true,
        keywords: ["olay", "alarm", "uyari", "uyarı", "bildirim", "saldiri", "saldırı", "telegram"],
      },
      {
        href: "/security/firewall",
        label: "Güvenlik duvarı",
        description: "Açık portlar ve kurallar",
        icon: FireIcon,
        adminOnly: true,
        keywords: ["firewall", "guvenlik duvari", "güvenlik duvarı", "port", "nftables", "ufw", "firewalld"],
      },
      {
        href: "/security/fail2ban",
        label: "Fail2ban",
        description: "Hatalı girişleri otomatik engelleme",
        icon: NoSymbolIcon,
        adminOnly: true,
        keywords: ["fail2ban", "hatali giris", "hatalı giriş", "ban", "engel", "brute force", "wordpress"],
      },
      {
        href: "/security/waf",
        label: "WAF",
        description: "Sitelere gelen saldırı isteklerini süzme",
        icon: BugAntIcon,
        adminOnly: true,
        keywords: ["waf", "modsecurity", "owasp", "crs", "sql", "xss", "saldiri", "saldırı", "kural", "istisna"],
      },
      {
        href: "/security/malware",
        label: "Zararlı yazılım",
        description: "Site dosyalarında zararlı yazılım arama",
        icon: DocumentMagnifyingGlassIcon,
        adminOnly: true,
        keywords: ["malware", "virus", "virüs", "clamav", "tarama", "karantina", "antivirus"],
      },
      {
        href: "/security/access",
        label: "Erişim kuralları",
        description: "Ülke ve panel girişi kısıtlamaları",
        icon: GlobeEuropeAfricaIcon,
        adminOnly: true,
        keywords: ["ulke", "ülke", "geoip", "cografi", "coğrafi", "konum", "erisim", "erişim", "panel girisi", "kisitlama", "kısıtlama"],
      },
      {
        href: "/security/addresses",
        label: "IP yönetimi",
        description: "Güvenilen ve engelli adresler",
        icon: MapPinIcon,
        adminOnly: true,
        keywords: ["ip", "adres", "engelle", "guvenilir", "güvenilir", "izin", "beyaz liste", "kara liste", "cidr"],
      },
      {
        href: "/security/ssh",
        label: "SSH güvenliği",
        description: "Sunucu anahtarları ve oturumları",
        icon: CommandLineIcon,
        adminOnly: true,
        keywords: ["ssh", "anahtar", "key", "oturum", "sunucu girisi", "sunucu girişi"],
      },
      {
        href: "/account",
        label: "Hesap güvenliği",
        description: "Parolanız, iki adımlı giriş ve oturumlar",
        icon: ShieldCheckIcon,
        roles: ["admin"],
        keywords: [
          "hesap", "guvenlik", "güvenlik", "parola", "sifre", "şifre", "2fa", "totp",
          "iki adimli", "iki adımlı", "oturum", "cihaz", "kurtarma",
        ],
      },
    ],
  },
  {
    title: "Posta sunucusu",
    items: [
      {
        href: "/mail/queue",
        label: "Mail kuyruğu",
        description: "Gönderilmeyi bekleyen iletiler",
        icon: InboxStackIcon,
        adminOnly: true,
        keywords: ["kuyruk", "queue", "postfix", "gitmeyen", "ertelenen", "bekleyen", "smtp"],
      },
      {
        href: "/mail/spam",
        label: "Spam yönetimi",
        description: "Spam puanları ve adres listeleri",
        icon: FunnelIcon,
        adminOnly: true,
        keywords: ["spam", "rspamd", "istenmeyen", "filtre", "kara liste", "beyaz liste", "engelle"],
      },
      {
        href: "/mail/quarantine",
        label: "Karantina",
        description: "Tutulan iletileri inceleme",
        icon: ArchiveBoxXMarkIcon,
        adminOnly: true,
        keywords: ["karantina", "spam", "bekletilen", "yanlış yakalanan", "gelmeyen posta"],
      },
      {
        href: "/mail/limits",
        label: "Gönderim limitleri",
        description: "Saatlik ve günlük gönderim sınırları",
        icon: ChartBarIcon,
        adminOnly: true,
        keywords: ["limit", "saatlik", "günlük", "gunluk", "spam", "toplu", "smtp giris", "sasl"],
      },
      {
        href: "/mail/deliveries",
        label: "Teslimat günlükleri",
        description: "İletinin ulaşıp ulaşmadığı",
        icon: PaperAirplaneIcon,
        adminOnly: true,
        keywords: ["teslimat", "günlük", "log", "gitti mi", "ulaştı mı", "reddedildi", "bounce"],
      },
      {
        href: "/mail/health",
        label: "E-posta sağlığı",
        description: "SPF, DKIM, DMARC ve kara liste denetimi",
        icon: HeartIcon,
        adminOnly: true,
        keywords: ["spf", "dkim", "dmarc", "ptr", "ters dns", "kara liste", "sertifika", "sağlık", "port 25"],
      },
    ],
  },
  {
    title: "DNS sunucusu",
    items: [
      {
        href: "/dns/dnssec",
        label: "DNSSEC",
        description: "Bölge imzalama ve DS kayıtları",
        icon: KeyIcon,
        adminOnly: true,
        keywords: ["dnssec", "ds", "imza", "anahtar", "registrar"],
      },
      {
        href: "/dns/secondary",
        label: "İkincil DNS",
        description: "Yedek ad sunucusu",
        icon: ServerStackIcon,
        adminOnly: true,
        keywords: ["ikincil", "secondary", "slave", "ns2", "zone transfer", "axfr", "cluster", "yedek dns"],
      },
      {
        href: "/dns/templates",
        label: "DNS şablonları",
        description: "Hazır kayıt grupları",
        icon: DocumentDuplicateIcon,
        adminOnly: true,
        keywords: ["şablon", "template", "google workspace", "microsoft 365"],
      },
      {
        href: "/dns/history",
        label: "DNS geçmişi",
        description: "Değişiklikleri görme ve geri alma",
        icon: ClockIcon,
        area: "dns",
        keywords: ["geçmiş", "geri al", "değişiklik", "undo", "eski kayıt"],
      },
      {
        href: "/dns/health",
        label: "DNS sağlığı",
        description: "Yetkili sunucuların tutarlılığı",
        icon: HeartIcon,
        adminOnly: true,
        keywords: ["sağlık", "soa", "seri", "ns", "yetkili sunucu", "tutarlılık"],
      },
    ],
  },
  {
    title: "Uygulama altyapısı",
    items: [
      {
        href: "/store",
        label: "Uygulama mağazası",
        description: "Hazır uygulama kurma",
        icon: ShoppingBagIcon,
        roles: ["admin"],
        keywords: ["magaza", "mağaza", "wordpress", "n8n", "uptime kuma", "kur", "hazir uygulama", "hazır uygulama"],
      },
      {
        href: "/apps/github",
        label: "GitHub bağlantıları",
        description: "Depo erişimi",
        icon: CodeBracketSquareIcon,
        appsModule: true,
        area: "apps",
        keywords: ["github", "app", "depo", "repo", "webhook", "ozel", "özel"],
      },
      {
        href: "/apps/environments",
        label: "Çalışma ortamları",
        description: "Hesap başına yalıtılmış ortamlar",
        icon: Square3Stack3DIcon,
        adminOnly: true,
        appsModule: true,
        keywords: ["ortam", "izolasyon", "yalitim", "yalıtım", "musteri", "müşteri", "rootless", "disk", "kota"],
      },
      {
        href: "/docker",
        label: "Docker",
        description: "Konteyner, imaj ve veri alanları",
        icon: CubeIcon,
        adminOnly: true,
        appsModule: true,
        keywords: ["docker", "konteyner", "container", "imaj", "image", "volume", "veri alani", "veri alanı", "network"],
      },
    ],
  },
  {
    title: "Sunucu",
    items: [
      {
        href: "/tools/modules",
        label: "Modül Merkezi",
        description: "İsteğe bağlı servis ve modülleri tek tıkla kurma ve yönetme",
        icon: Squares2X2Icon,
        adminOnly: true,
        keywords: ["modül", "modul", "module", "eklenti", "servis", "kur", "fail2ban", "waf", "clamav", "rspamd", "windows", "docker"],
      },
      {
        href: "/servers",
        label: "Sunucular",
        description: "Bağlı sunucular",
        icon: ComputerDesktopIcon,
        adminOnly: true,
        keywords: ["sunucu", "sunucular", "coklu", "çoklu", "vds", "vps", "agent", "uzak", "node"],
      },
      {
        href: "/server",
        label: "Sunucu sağlığı",
        description: "Servisler, sertifikalar ve kotalar",
        icon: ServerStackIcon,
        adminOnly: true,
        keywords: [
          "sunucu", "saglik", "sağlık", "durum", "sertifika", "uptime", "izleme", "hetrix", "kota", "redis",
        ],
      },
      {
        href: "/tools/php",
        label: "PHP sürümleri",
        description: "Sürümler ve eklentiler",
        icon: CodeBracketSquareIcon,
        keywords: ["php", "eklenti", "extension", "imagick", "sürüm", "8.3", "8.4", "8.5"],
        adminOnly: true,
      },
      {
        href: "/server/services",
        label: "Servis yönetimi",
        description: "Başlatma, durdurma ve zamanlanmış görevler",
        icon: WrenchScrewdriverIcon,
        adminOnly: true,
        keywords: ["servis", "yeniden baslat", "yeniden başlat", "restart", "cron", "zamanlanmis", "zamanlanmış"],
      },
      {
        href: "/monitoring",
        label: "Kaynak izleme",
        description: "İşlemci, bellek, disk ve ağ geçmişi",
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
        description: "Tarayıcıdan komut satırı",
        icon: CommandLineIcon,
        adminOnly: true,
        keywords: ["terminal", "konsol", "shell", "kabuk", "komut", "bash"],
      },
      {
        href: "/server/logs",
        label: "Sistem günlükleri",
        description: "Servislerin günlükleri",
        icon: DocumentTextIcon,
        adminOnly: true,
        keywords: ["gunluk", "günlük", "log", "nginx", "php", "hata", "docker"],
      },
      {
        href: "/server/updates",
        label: "Güncellemeler",
        description: "Panel sürümü ve güncelleme",
        icon: ArrowUpCircleIcon,
        adminOnly: true,
        keywords: ["surum", "sürüm", "guncelle", "güncelle", "guncelleme", "güncelleme", "yukselt", "yükselt"],
      },
    ],
  },
  {
    title: "Panel",
    items: [
      {
        href: "/settings",
        label: "Panel ayarları",
        description: "Panel adresi, adı ve logosu",
        icon: Cog6ToothIcon,
        adminOnly: true,
        keywords: ["ayar", "panel adi", "panel adı", "logo", "marka", "gorunum", "görünüm"],
      },
      {
        href: "/ssl",
        label: "SSL sertifikaları",
        description: "Bütün sitelerin sertifikaları",
        icon: LockClosedIcon,
        roles: ["admin"],
        keywords: ["ssl", "tls", "sertifika", "https", "certbot", "lets encrypt"],
      },
      {
        href: "/audit",
        label: "İşlem geçmişi",
        description: "Kim, ne zaman, ne yaptı",
        icon: ClipboardDocumentListIcon,
        adminOnly: true,
        keywords: ["islem", "işlem", "gecmis", "geçmiş", "kayit", "kayıt", "log", "giris", "giriş", "audit"],
      },
      {
        href: "/reports",
        label: "Hesap raporu",
        description: "Hesapların kullanımı ve yenilemeleri",
        icon: TableCellsIcon,
        roles: ["admin", "reseller"],
        ownerOnly: true,
        keywords: ["rapor", "kullanım", "csv", "fatura", "hesap"],
      },
      {
        href: "/license",
        label: "Lisans ve faturalama",
        description: "Haklar ve dış fatura sistemi",
        icon: TicketIcon,
        adminOnly: true,
        keywords: ["lisans", "fatura", "sağlayıcı", "whmcs", "hak"],
      },
    ],
  },
];

const TOOL_ITEMS = TOOL_GROUPS.flatMap((group) => group.items);
export const NAV_ITEMS: NavItem[] = [...NAV_GROUPS.flatMap((group) => group.items), ...TOOL_ITEMS];

const NAV_AREA_TO_RIGHT: Partial<Record<MemberArea, keyof NonNullable<CurrentUser["rights"]>>> = {
  dns: "dns",
  ssl: "ssl",
  mail: "mail",
  ftp: "ftp",
  databases: "databases",
  wordpress: "wordpress",
  backups: "backups",
  apps: "apps",
};

/** Bu girişin açabileceği menü öğesi mi? */
export function isNavItemVisible(item: NavItem, viewer: Viewer | null | undefined, appsModule: boolean): boolean {
  const role = viewer?.role ?? "customer", member = viewer?.member;
  const roleAllowed = item.roles ? item.roles.includes(role) : !item.adminOnly || role === "admin";
  if (!roleAllowed || (item.appsModule && !appsModule)) return false;
  if (role !== "admin" && item.area && viewer?.rights) {
    const right = NAV_AREA_TO_RIGHT[item.area];
    if (right && viewer.rights[right] === false) return false;
  }
  return !member || (!item.ownerOnly && (!item.area || Boolean(member.areas[item.area])));
}

const covers = (href: string, pathname: string) => href === pathname || pathname.startsWith(`${href}/`);

/**
 * Menüde işaretlenecek öğe. /domains/12 gibi alt yollar üst öğeyi işaretler; menüde yeri olmayan bir araç sayfası
 * açıkken (ör. /mail/queue) yöneticide "Araçlar ve ayarlar", ötekilerde en yakın üst sayfa işaretlenir.
 */
export function activeNavHref(pathname: string, menu: ReadonlyArray<{ href: string }>): string | null {
  const nearest = (items: ReadonlyArray<{ href: string }>) =>
    items.filter((item) => covers(item.href, pathname)).sort((a, b) => b.href.length - a.href.length)[0]?.href ?? null;
  const exact = nearest(NAV_ITEMS), inMenu = nearest(menu);
  if (exact === null || exact === inMenu) return inMenu;
  return menu.some((item) => item.href === "/tools") ? "/tools" : inMenu;
}
