import { z } from "zod";

/**
 * Site başına web ayarları (domains.web_settings). Boş kayıt v2.x davranışıdır:
 * o durumda üretilen Nginx dosyası da değişmez (publishing-self-test).
 *
 * Buradaki her metin Nginx veya PHP ayarına yazılır; bu yüzden izin verilen
 * karakterler dar tutulur ve tırnak, `$`, `;`, `{`, satır sonu hiçbir alanda geçmez.
 */
const PATH = /^\/[A-Za-z0-9._~!*'()@:%+,=\/-]*$/;
const TARGET = /^(https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?)?(\/[A-Za-z0-9._~!*()@:%+,=\/?&#-]*)?$/;
const safePath = z.string().max(500).regex(PATH, "Yol / ile başlamalı; yalnız harf, rakam ve . _ - ~ % gibi işaretler kullanılabilir.");

export const redirectSchema = z.object({
  from: safePath.refine((path) => !path.startsWith("/.well-known/acme-challenge"), "Sertifika doğrulama adresi yönlendirilemez."),
  to: z.string().min(1).max(1000).regex(TARGET, "Hedef /sayfa ya da https://ornek.com/sayfa biçiminde olmalı."),
  code: z.union([z.literal(301), z.literal(302)]).default(301),
  /** exact: yalnız bu adres. prefix: altındaki bütün adresler, kalan yol hedefe eklenir. */
  match: z.enum(["exact", "prefix"]).default("exact"),
  keep_query: z.boolean().default(true),
});
export type Redirect = z.infer<typeof redirectSchema>;

const int = (min: number, max: number) => z.number().int().min(min).max(max).optional();
export const phpSettingsSchema = z
  .object({
    memory_mb: int(32, 4096),
    upload_mb: int(1, 2048),
    post_mb: int(1, 2048),
    max_execution_time: int(5, 3600),
    max_input_time: int(5, 3600),
    max_input_vars: int(100, 100_000),
    display_errors: z.boolean().optional(),
    opcache: z.boolean().optional(),
    opcache_revalidate: int(0, 3600),
    allow_url_fopen: z.boolean().optional(),
    timezone: z.string().regex(/^[A-Za-z]{1,20}(\/[A-Za-z_]{1,30}){0,2}$/, "Saat dilimi Europe/Istanbul biçiminde olmalı.").optional(),
    workers: int(1, 100),
  })
  .superRefine((php, context) => {
    const add = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
    const post = php.post_mb ?? Math.max(64, php.upload_mb ?? 0);
    if ((php.upload_mb ?? 64) > post) add("post_mb", `Form sınırı (${post} MB) dosya yükleme sınırından (${php.upload_mb ?? 64} MB) küçük olamaz.`);
    if (post > (php.memory_mb ?? 128)) add("memory_mb", `Bellek sınırı (${php.memory_mb ?? 128} MB) form sınırından (${post} MB) küçük olamaz.`);
    if (php.opcache_revalidate !== undefined && !php.opcache) add("opcache_revalidate", "Yenileme süresi yalnız OPcache açıkken ayarlanır.");
  });
export type PhpSettings = z.infer<typeof phpSettingsSchema>;

export const ERROR_CODES = ["403", "404", "500", "502", "503", "504"] as const;

export const webSettingsSchema = z
  .object({
    /** nginx: varsayılan. apache: Nginx'in arkasında siteye özel Apache, sınırlı .htaccess. */
    engine: z.enum(["nginx", "apache"]).default("nginx"),
    /** auto: v2 davranışı (HTTPS'te www'siz ada yönlenir, HTTP'de ikisi de açılır). */
    canonical: z.enum(["auto", "apex", "www", "both"]).default("auto"),
    https_redirect: z.boolean().default(true),
    noindex: z.boolean().default(false),
    redirects: z.array(redirectSchema).max(500).default([]),
    error_pages: z.partialRecord(z.enum(ERROR_CODES), safePath).default({}),
    php: phpSettingsSchema.default({}),
  })
  .strict();
export type WebSettings = z.infer<typeof webSettingsSchema>;
export type AliasRow = { name: string; kind: "alias" | "redirect" };

export const DEFAULT_WEB: WebSettings = webSettingsSchema.parse({});
/** Kayıttaki ayar; tanınmayan (ileri sürümden kalan) kayıt siteyi düşürmez, varsayılana döner. */
export function parseWebSettings(value: unknown): WebSettings {
  const parsed = webSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : DEFAULT_WEB;
}

/** Site klasörü: domain klasörünün içinde, göreli. */
export const documentRootSchema = z
  .string()
  .trim()
  .max(200)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/, "Klasör adı yalnız harf, rakam, nokta, alt çizgi ve tire içerebilir.")
  .refine((path) => path.split("/")[0] !== "mail", "Posta klasörü yayınlanamaz.");

/**
 * Yönlendirmeler aynı site içinde dönüp duruyor mu? Her kuralın kaynağından
 * başlanır ve tarayıcının yapacağı gibi izlenir. Dönen metin kullanıcıya gösterilir.
 */
export function redirectLoop(redirects: Redirect[], ownNames: string[]): string | null {
  const names = new Set(ownNames.map((name) => name.toLowerCase()));
  const next = (path: string): string | null => {
    for (const rule of redirects) {
      let rest = "";
      if (rule.match === "exact") {
        if (path !== rule.from) continue;
      } else {
        const base = rule.from.replace(/\/$/, "");
        if (path !== base && path !== rule.from && !path.startsWith(`${base}/`)) continue;
        rest = path.slice(base.length);
      }
      const target = joinTarget(rule, rest);
      const absolute = /^https?:\/\/([^/:]+)(?::\d+)?(\/[^?#]*)?/.exec(target);
      if (absolute) return names.has(absolute[1].toLowerCase()) ? (absolute[2] ?? "/") : null;
      return target.split(/[?#]/)[0] || "/";
    }
    return null;
  };
  for (const rule of redirects) {
    const seen: string[] = [];
    for (let path: string | null = rule.from; path !== null; path = next(path)) {
      if (seen.includes(path) || seen.length >= 10) return [...seen, path].slice(0, 5).join(" → ");
      seen.push(path);
    }
  }
  return null;
}
const joinTarget = (rule: Redirect, rest: string) => (rule.match === "prefix" ? `${rule.to.replace(/\/$/, "")}${rest}` || "/" : rule.to);

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Kuralları Nginx `rewrite` satırlarına çevirir (server düzeyi, yazılan sırayla). */
export function redirectLines(redirects: Redirect[]): string[] {
  if (!redirects.length) return [];
  return [
    // Nginx yanında durduğu vekilin (Cloudflare) şemasını bilmez; göreli hedef göreli kalır.
    "    absolute_redirect off;",
    ...redirects.map((rule) => {
      // Nginx adresi çözülmüş hâliyle eşler.
      const decoded = decode(rule.from);
      const flag = rule.code === 301 ? "permanent" : "redirect";
      const tail = rule.keep_query ? "" : "?";
      if (rule.match === "exact") return `    rewrite "^${escapeRegex(decoded)}$" "${rule.to}${tail}" ${flag};`;
      const base = escapeRegex(decoded.replace(/\/$/, ""));
      return `    rewrite "^(?!/\\.well-known/acme-challenge/)${base}(/.*)?$" "${rule.to.replace(/\/$/, "")}$1${tail}" ${flag};`;
    }),
  ];
}
function decode(path: string): string {
  try {
    const text = decodeURIComponent(path);
    // Çözülünce tehlikeli karakter çıkıyorsa ham hâli kalır: ayar dosyası bozulamaz.
    return /["$\\\u0000-\u001f]/.test(text) ? path : text;
  } catch {
    return path;
  }
}

/** PHP-FPM havuz satırları; site-user.sh php-set aynı adları ve biçimi yeniden denetler. */
export function phpLines(php: PhpSettings): string[] {
  const lines: string[] = [];
  const admin = (name: string, value: string | number) => lines.push(`php_admin_value[${name}] = ${value}`);
  const flag = (name: string, value: boolean) => lines.push(`php_admin_flag[${name}] = ${value ? "on" : "off"}`);
  if (php.memory_mb) admin("memory_limit", `${php.memory_mb}M`);
  if (php.upload_mb || php.post_mb) {
    admin("upload_max_filesize", `${php.upload_mb ?? 64}M`);
    admin("post_max_size", `${php.post_mb ?? Math.max(64, php.upload_mb ?? 0)}M`);
  }
  if (php.max_execution_time) {
    // Kod set_time_limit() ile uzatabilsin diye php_value; kesin sınır sürecin kendisindedir.
    lines.push(`php_value[max_execution_time] = ${php.max_execution_time}`, `request_terminate_timeout = ${php.max_execution_time + 30}s`);
  }
  if (php.max_input_time) lines.push(`php_value[max_input_time] = ${php.max_input_time}`);
  if (php.max_input_vars) admin("max_input_vars", php.max_input_vars);
  if (php.display_errors !== undefined) flag("display_errors", php.display_errors);
  if (php.opcache !== undefined) flag("opcache.enable", php.opcache);
  if (php.opcache_revalidate !== undefined) admin("opcache.revalidate_freq", php.opcache_revalidate);
  if (php.allow_url_fopen !== undefined) flag("allow_url_fopen", php.allow_url_fopen);
  if (php.timezone) admin("date.timezone", php.timezone);
  if (php.workers) lines.push(`; workers=${php.workers}`);
  return lines;
}
/** Nginx'in kabul edeceği gövde (MB); ayarlanmamışsa genel 64 MB sınırı geçerlidir. */
export const bodyLimitMb = (php: PhpSettings): number | null =>
  php.upload_mb || php.post_mb ? (php.post_mb ?? Math.max(64, php.upload_mb ?? 0)) : null;
