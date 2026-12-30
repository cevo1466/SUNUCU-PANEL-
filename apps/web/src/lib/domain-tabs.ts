import {
  ArchiveBoxIcon, ArrowsRightLeftIcon, BoltIcon, CircleStackIcon, ClockIcon, CloudIcon, Cog6ToothIcon, CommandLineIcon, DocumentTextIcon, EnvelopeIcon, FolderIcon, FunnelIcon, GlobeAltIcon, InboxArrowDownIcon, LifebuoyIcon, LockClosedIcon, MagnifyingGlassIcon,
  PencilSquareIcon, ServerStackIcon, Squares2X2Icon, UserIcon,
} from "@heroicons/react/24/outline";
import type { CurrentUser, MemberArea } from "./api";
import type { NavIcon } from "./nav";

/**
 * Bir alan adının araçları. Alan adı sayfasındaki sekmeler, listede açılan satır ve üst çubuk araması aynı diziyi okur.
 * `id` adresteki `?tab=` değeridir; eski bağlantılar çalışmaya devam etsin diye değiştirilmez.
 */
export const DOMAIN_TOOLS = [
  { id: "panel", group: "general", label: "Genel bakış", icon: Squares2X2Icon, keywords: "panel özet durum" },
  { id: "web", group: "hosting", label: "Barındırma ayarları", icon: GlobeAltIcon, area: "web", keywords: "yönlendirme www takma ad alias https apache htaccess klasör document root hata sayfası alt alan adı subdomain" },
  { id: "runtime", group: "hosting", label: "PHP ve çalışma ortamı", icon: CommandLineIcon, area: "web", keywords: "php sürüm memory limit uzantı proxy node statik runtime" },
  { id: "dns", group: "hosting", label: "DNS kayıtları", icon: CloudIcon, area: "dns", keywords: "dns a cname txt mx cloudflare bölge" },
  { id: "ssl", group: "hosting", label: "SSL sertifikası", icon: LockClosedIcon, area: "ssl", keywords: "ssl tls https sertifika lets encrypt" },
  { id: "nginx", group: "hosting", label: "Yayın ve Nginx", icon: Cog6ToothIcon, area: "web", keywords: "nginx yayın durdur config" },
  { id: "files", group: "data", label: "Dosyalar", icon: FolderIcon, area: "files", keywords: "dosya klasör yükle zip" },
  { id: "ftp", group: "data", label: "FTP hesapları", icon: ServerStackIcon, area: "ftp", keywords: "ftp ftps filezilla" },
  { id: "databases", group: "data", label: "Veritabanları", icon: CircleStackIcon, area: "databases", keywords: "mysql mariadb postgresql sql adminer" },
  { id: "backups", group: "data", label: "Yedekler", icon: ArchiveBoxIcon, area: "backups", keywords: "yedek geri yükle arşiv" },
  { id: "mail", group: "mail", label: "Posta kutuları", icon: EnvelopeIcon, area: "mail", keywords: "posta e-posta kutu webmail hesap kota mail" },
  { id: "mailrules", group: "mail", label: "Yönlendirme ve filtreler", icon: FunnelIcon, area: "mail", keywords: "yönlendirme takma ad alias catch-all tatil otomatik yanıt filtre spam" },
  { id: "mailroute", group: "mail", label: "Posta yönü ve ayarları", icon: ArrowsRightLeftIcon, area: "mail", keywords: "mx spf dkim dmarc google microsoft imap smtp port outlook telefon" },
  { id: "mailtrace", group: "mail", label: "Teslimat takibi", icon: MagnifyingGlassIcon, area: "mail", keywords: "posta gitmedi ulaşmadı teslim geri döndü iz" },
  { id: "mailimport", group: "mail", label: "Kutu taşıma", icon: InboxArrowDownIcon, area: "mail", keywords: "imap aktar gmail yandex kutu taşı" },
  { id: "wordpress", group: "apps", label: "WordPress", icon: PencilSquareIcon, area: "wordpress", keywords: "wp eklenti tema güncelleme staging" },
  { id: "cron", group: "apps", label: "Zamanlanmış görevler", icon: ClockIcon, area: "cron", keywords: "cron görev zamanlama" },
  { id: "redis", group: "apps", label: "Redis önbelleği", icon: BoltIcon, area: "web", keywords: "redis önbellek cache" },
  { id: "diagnosis", group: "health", label: "Teşhis", icon: LifebuoyIcon, area: "diagnose", keywords: "teşhis sorun açılmıyor hata yavaş 502 500" },
  { id: "logs", group: "health", label: "Günlükler", icon: DocumentTextIcon, area: "diagnose", keywords: "log günlük erişim hata" },
  { id: "access", group: "health", label: "Müşteri girişi", icon: UserIcon, adminOnly: true, keywords: "müşteri hesap parola giriş" },
] as const satisfies ReadonlyArray<{ id: string; group: string; label: string; icon: NavIcon; area?: MemberArea; adminOnly?: boolean; keywords: string }>;

export type DomainTab = (typeof DOMAIN_TOOLS)[number]["id"];
export type DomainTool = (typeof DOMAIN_TOOLS)[number];
export const DOMAIN_GROUPS = [
  { id: "general", label: "Genel" },
  { id: "hosting", label: "Barındırma ve DNS" },
  { id: "data", label: "Dosyalar ve veriler" },
  { id: "mail", label: "E-posta" },
  { id: "apps", label: "Uygulamalar" },
  { id: "health", label: "Teşhis ve erişim" },
] as const;
export type DomainGroup = (typeof DOMAIN_GROUPS)[number]["id"];

/** Alan ile paket yetkisi eşlemesi. */
const AREA_TO_RIGHT: Partial<Record<MemberArea, keyof NonNullable<CurrentUser["rights"]>>> = {
  dns: "dns",
  ssl: "ssl",
  mail: "mail",
  ftp: "ftp",
  databases: "databases",
  wordpress: "wordpress",
  backups: "backups",
  apps: "apps",
};

/** Bu girişin kullanabileceği araçlar; asıl denetim API'dedir. */
export const toolsFor = (user: CurrentUser | null): DomainTool[] =>
  DOMAIN_TOOLS.filter((tool) => {
    if ("adminOnly" in tool && tool.adminOnly) return user?.role === "admin";
    if (user?.role !== "admin" && "area" in tool && user?.rights) {
      const right = AREA_TO_RIGHT[tool.area];
      if (right && user.rights[right] === false) return false;
    }
    return !user?.member || !("area" in tool) || Boolean(user.member.areas[tool.area]);
  });
export const domainHref = (id: number, tab: DomainTab = "panel"): string => `/domains/${id}${tab === "panel" ? "" : `?tab=${tab}`}`;
