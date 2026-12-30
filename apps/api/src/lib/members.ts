import { z } from "zod";

/**
 * Ekip üyesi: hesabın sahibi adına, yalnız verilen alanlarda ve alan adlarında çalışan ayrı giriş.
 *
 * Yetki tek yerde ve varsayılan olarak KAPALI denetlenir (plugins/auth.ts): burada listelenmeyen uç ekip üyesine
 * hiç açılmaz. Böylece sonradan eklenen bir uç, biri bilerek açana kadar yetki sızdırmaz.
 */
export const AREAS = {
  files: "Dosyalar",
  web: "Site ayarları ve yayın",
  dns: "DNS",
  mail: "E-posta",
  databases: "Veritabanları",
  ftp: "FTP hesapları",
  ssl: "SSL sertifikaları",
  cron: "Zamanlanmış görevler",
  backups: "Yedekler",
  diagnose: "Teşhis ve günlükler",
  wordpress: "WordPress",
  apps: "Uygulamalar",
} as const;
export type Area = keyof typeof AREAS;
const areaNames = Object.keys(AREAS) as [Area, ...Area[]];

export const memberScopeSchema = z.object({
  areas: z.partialRecord(z.enum(areaNames), z.enum(["read", "write"])),
  /** null = hesabın bütün alan adları (sonradan eklenenler dahil). */
  domains: z.array(z.number().int().positive()).max(1000).nullable(),
}).strict().superRefine((scope, context) => {
  if (!Object.keys(scope.areas).length) context.addIssue({ code: "custom", message: "En az bir alanda yetki verin." });
  // Bu iki merkez bir alan adına değil hesabın tamamına bakar.
  if (scope.domains !== null && (scope.areas.wordpress || scope.areas.apps)) {
    context.addIssue({ code: "custom", message: "WordPress ve Uygulamalar yetkisi ancak bütün alan adları seçiliyken verilebilir." });
  }
});
export type MemberScope = z.infer<typeof memberScopeSchema>;

/** /api/domains/:id/ altındaki ilk parça → alan. */
const DOMAIN_AREAS: Record<string, Area> = {
  files: "files", web: "web", runtime: "web", aliases: "web", publish: "web", "publish-preview": "web", "nginx-config": "web", isolation: "web", php: "web", windows: "web",
  redis: "web", onizleme: "web", dns: "dns", "node-dns": "dns", mail: "mail", databases: "databases", ftp: "ftp", ssl: "ssl", "node-certificate": "ssl",
  cron: "cron", backups: "backups", diagnosis: "diagnose", logs: "diagnose", wordpress: "wordpress",
};
/** Hesap sahibinin değil, girişin kendisine ait uçlar: parola, iki adımlı giriş, oturumlar. */
const SELF = /^\/api\/(auth\/|account\/(security|password|two-factor|sessions|notices)(\/|$))/;
/** Bütün girişlere açık, hassas olmayan okumalar. */
const COMMON = new Set(["/api/health", "/api/branding", "/api/branding/logo", "/api/branding/logo-dark", "/api/branding/favicon", "/api/branding/login-logo", "/api/domains", "/api/domains/disk-usage", "/api/domains/verify/policy", "/api/hosting/platforms", "/api/account/plan", "/api/account/subscription", "/api/tasks",
  "/api/databases/engines", "/api/mail/autoconfig", "/api/mail/autodiscover"]);
/** Kendi oturumu olan veya jetonla çalışan uçlar panel girişine bakmaz. */
const SEPARATE = /^\/api\/(webmail\/|onizleme\/|webhooks\/)/;
const reads = (method: string) => method === "GET" || method === "HEAD" || method === "OPTIONS";

/** Ekip üyesi bu isteği yapabilir mi? Yapamıyorsa nedeni. */
export function memberProblem(scope: MemberScope, method: string, route: string | undefined, params: Record<string, string>): string | null {
  const refuse = "Hesabınızın bu işlem için yetkisi yok. Hesap sahibinden isteyin.";
  if (!route || !route.startsWith("/api/") || SELF.test(route) || SEPARATE.test(route)) return null;
  if (reads(method) && COMMON.has(route)) return null;
  let area: Area | undefined;
  if (route.startsWith("/api/domains/:id/")) {
    // Müşteri girişini yöneten uçlar listede yoktur, kapalı kalır.
    if (scope.domains !== null && !scope.domains.includes(Number(params.id))) return "Bu alan adı için yetkiniz yok.";
    if (reads(method) && route === "/api/domains/:id/overview") return null;
    area = DOMAIN_AREAS[route.split("/")[4]];
  } else if (/^\/api\/wordpress(\/|$)/.test(route)) area = "wordpress";
  else if (/^\/api\/(apps|store)(\/|$)/.test(route)) area = "apps";
  if (!area) return refuse;
  const level = scope.areas[area];
  if (!level) return `“${AREAS[area]}” için yetkiniz yok. Hesap sahibinden isteyin.`;
  if (level === "read" && !reads(method)) return `“${AREAS[area]}” için yalnız görüntüleme yetkiniz var.`;
  return null;
}

/**
 * Askıdaki hesabın panel erişimi. Salt okunurda müşteri her şeyi görür, yedek alır ve indirir; kendi parolasını ve
 * oturumlarını yönetir.
 */
export function suspendedProblem(access: "readonly" | "closed", method: string, route: string | undefined): string | null {
  if (!route || !route.startsWith("/api/") || SEPARATE.test(route) || route.startsWith("/api/auth/")) return null;
  if (reads(method) && /^\/api\/(branding|health)/.test(route)) return null;
  if (access === "closed") return "Aboneliğiniz askıda ve panel girişi kapalı. Hosting sağlayıcınızla görüşün.";
  if (reads(method) || SELF.test(route)) return null;
  if (method === "POST" && (route === "/api/domains/:id/backups" || route === "/api/domains/:id/backups/verify")) return null;
  return "Aboneliğiniz askıda; değişiklik yapılamaz. Verilerinizi ve yedeklerinizi görüp indirebilirsiniz.";
}
