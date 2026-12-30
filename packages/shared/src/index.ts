import { z } from "zod";

export const PRODUCT_NAME = "Katvo";

/** Önceki kurulumlar varsayılan adı .env dosyasına yazıyordu. Özel adları koru. */
export function installedPanelName(name?: string | null): string {
  return !name || name === "Studio Panel" ? PRODUCT_NAME : name;
}

// Verilen PostgreSQL şemasıyla birebir eşleşir (AGENTS.md § 4).

export const userSchema = z.object({
  id: z.number().int(),
  username: z.string().min(3).max(100),
  email: z.string().email().max(255),
  created_at: z.coerce.date(),
});
export type User = z.infer<typeof userSchema>;

export const registerInputSchema = z.object({
  username: z.string().min(3).max(100),
  email: z.string().email().max(255),
  password: z.string().min(10).max(256),
});
export type RegisterInput = z.infer<typeof registerInputSchema>;

export const loginInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

/** Doğrulama uygulamasının kodu (6 rakam) veya bir kurtarma kodu. */
export const secondFactorCodeSchema = z.string().trim().min(6).max(20);

/**
 * Domain oluşturulurken DNS'in kimin elinde olacağı — admin'e SORULUR
 * (formda zorunlu alan), sessizce "none" varsayılmaz. "local" = bu
 * sunucunun kendi BIND9'u, "cloudflare" = gerçek Cloudflare hesabı,
 * "none" = şimdilik hiçbiri, kayıtlar yerelde bekler (admin sonra elle
 * karar verir). Seçime göre routes/domains.ts oluşturma anında otomatik
 * push/apply tetikler.
 */
export const dnsProviderSchema = z.enum(["local", "cloudflare", "none"]);
export type DnsProvider = z.infer<typeof dnsProviderSchema>;

export const domainSchema = z.object({
  id: z.number().int(),
  user_id: z.number().int(),
  domain_name: z.string().max(255),
  directory_path: z.string().max(512),
  ssl_status: z.boolean(),
  ssl_expiry: z.coerce.date().nullable(),
  dns_provider: dnsProviderSchema,
  created_at: z.coerce.date(),
});
export type Domain = z.infer<typeof domainSchema>;

export const createDomainInputSchema = z.object({
  domain_name: z.string().min(1).max(255),
  // Panel UI'si bunu HER ZAMAN açıkça gönderir (kullanıcıya sorulur — bkz.
  // apps/web/domains sayfası); varsayılan sadece programatik çağrılar
  // (self-test, gelecekteki API entegrasyonları) için geriye dönük uyumluluk.
  dns_provider: dnsProviderSchema.default("none"),
});
export type CreateDomainInput = z.infer<typeof createDomainInputSchema>;

export const dnsRecordTypeSchema = z.enum(["A", "AAAA", "CNAME", "TXT", "MX", "SRV", "CAA", "NS"]);
export type DnsRecordType = z.infer<typeof dnsRecordTypeSchema>;

export const dnsRecordSchema = z.object({
  id: z.number().int(),
  domain_id: z.number().int(),
  record_type: dnsRecordTypeSchema,
  name: z.string().max(255),
  content: z.string(),
  ttl: z.number().int().default(3600),
  // MX: priority zorunlu. SRV: priority/weight/port zorunlu. A/CNAME/TXT: üçü de null.
  priority: z.number().int().nullable(),
  weight: z.number().int().nullable(),
  port: z.number().int().nullable(),
  // Cloudflare proxy (turuncu bulut) — yalnizca A/CNAME icin anlamli.
  // Mail hedefleri (mail./webmail. A kayitlari, MX) ASLA proxied:true
  // uretilmez (bkz. lib/dnsProvision.ts) — SMTP/IMAP/POP3 Cloudflare
  // proxy'sinden gecmez.
  proxied: z.boolean(),
  cloudflare_id: z.string().max(255).nullable(),
  synced_at: z.coerce.date(),
});
export type DnsRecord = z.infer<typeof dnsRecordSchema>;

// Zone dosyasında her kayıt tek satırdır; satır sonu taşıyan bir değer dosyaya
// ikinci bir satır (ör. $INCLUDE) ekleyebilirdi.
const singleLine = /^[^\u0000-\u001f\u007f]+$/;

const createDnsRecordBaseSchema = z.object({
  record_type: dnsRecordTypeSchema,
  name: z.string().min(1).max(255).regex(singleLine, "Kayıt adı tek satır olmalı."),
  content: z.string().min(1).regex(singleLine, "Kayıt değeri tek satır olmalı."),
  ttl: z.number().int().min(60).max(86400).optional().default(3600),
  proxied: z.boolean().optional().default(false),
  priority: z.number().int().min(0).max(65535).optional(),
  weight: z.number().int().min(0).max(65535).optional(),
  port: z.number().int().min(1).max(65535).optional(),
});

// MX/SRV kayıtları Cloudflare'e priority/weight/port olmadan gönderilirse
// ya reddedilir ya da anlamsız bir varsayılana düşer — bu yüzden tipe göre
// zorunluluk burada, girdi sınırında uygulanıyor.
export const createDnsRecordInputSchema = createDnsRecordBaseSchema.superRefine((data, ctx) => {
  if (data.record_type === "MX" && data.priority === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["priority"], message: "MX kaydı için priority zorunlu." });
  }
  if (data.record_type === "SRV") {
    if (data.priority === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["priority"], message: "SRV kaydı için priority zorunlu." });
    }
    if (data.weight === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["weight"], message: "SRV kaydı için weight zorunlu." });
    }
    if (data.port === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["port"], message: "SRV kaydı için port zorunlu." });
    }
  }
  if (data.record_type !== "MX" && data.record_type !== "SRV") {
    if (data.priority !== undefined || data.weight !== undefined || data.port !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["record_type"],
        message: "priority/weight/port yalnızca MX veya SRV kayıtlarında kullanılabilir.",
      });
    }
  }
  const bad = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["content"], message });
  if (data.record_type === "AAAA" && !z.ipv6().safeParse(data.content).success) {
    bad("AAAA kaydının değeri bir IPv6 adresi olmalı.");
  }
  if (data.record_type === "CAA" && !/^(0|128) (issue|issuewild|iodef) "[^"\\]*"$/.test(data.content)) {
    bad('CAA kaydı 0 issue "letsencrypt.org" biçiminde yazılır.');
  }
  if (data.record_type === "NS" && !/^([a-z0-9_]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]+\.?$/i.test(data.content)) {
    bad("NS kaydının değeri ns1.ornek.com gibi bir sunucu adı olmalı.");
  }
});
export type CreateDnsRecordInput = z.infer<typeof createDnsRecordInputSchema>;

// .partial() burada bilerek KULLANILMIYOR: superRefine'lı bir şemanın
// üstüne .partial() çağrılamaz (ZodEffects .partial'ı desteklemez). Update
// zaten route seviyesinde mevcut satırla merge edilip createDnsRecordInputSchema
// ile yeniden doğrulanıyor (bkz. routes/dns.ts) — burası sadece "kısmi alan
// gönderilebilir" şeklini tanımlar, zorunluluk kontrolünü YAPMAZ.
export const updateDnsRecordInputSchema = createDnsRecordBaseSchema.partial();
export type UpdateDnsRecordInput = z.infer<typeof updateDnsRecordInputSchema>;

// Şemaya ek: auth cookie oturumları için (spesifikasyonda yok, login zorunlu kıldı).
export const sessionSchema = z.object({
  id: z.string().uuid(),
  user_id: z.number().int(),
  token_hash: z.string(),
  expires_at: z.coerce.date(),
  created_at: z.coerce.date(),
});
export type Session = z.infer<typeof sessionSchema>;

export const cgroupMetricsSchema = z.object({
  memory: z.object({
    limitBytes: z.number().nullable(),
    usedBytes: z.number(),
  }),
  cpu: z.object({
    quotaMicros: z.number().nullable(),
    periodMicros: z.number().nullable(),
    throttledUsec: z.number().nullable(),
    // cpu.stat > usage_usec. Konteynerin acilistan beri harcadigi toplam CPU
    // suresi; tek basina anlamli degil, iki ornek arasindaki farki alinir.
    usageUsec: z.number().nullable(),
    // KUMULATIF sayaclar: konteyner acilisindan beri toplam. Panelde tek
    // basina gosterilmez — gunler oncesinin toplami "su an sorun var" gibi
    // okunuyordu. Anlamli olan asagidaki pencere-ici alanlardir.
    nrThrottled: z.number().nullable(),
    nrPeriods: z.number().nullable(),
    // Son ornekleme penceresinde (iki okuma arasi) kotaya takilan periyot
    // sayisi ve o penceredeki toplam periyot sayisi. Ilk okumada referans
    // yok, bu yuzden null.
    throttledPeriodsDelta: z.number().nullable(),
    periodsDelta: z.number().nullable(),
    // Iki ornek arasindaki fark ile hesaplanan anlik kullanim yuzdesi.
    // Ilk ornekte referans yok, bu yuzden null.
    usagePercent: z.number().nullable(),
    // quotaMicros / periodMicros. cgroup limiti yoksa null.
    vcpus: z.number().nullable(),
  }),
  disk: z.object({
    path: z.string(),
    totalBytes: z.number(),
    usedBytes: z.number(),
    availableBytes: z.number(),
  }),
  sampledAt: z.coerce.date(),
});
export type CgroupMetrics = z.infer<typeof cgroupMetricsSchema>;

/** Gecmis grafigi icin tutulan tek ornek. Halka tamponda saklanir. */
export const metricsSampleSchema = z.object({
  /** Unix epoch milisaniye. */
  t: z.number(),
  cpuPercent: z.number().nullable(),
  memPercent: z.number().nullable(),
  memUsedBytes: z.number(),
  /**
   * Bu ornekleme araliginda kotaya takilan periyot sayisi ve o araliktaki
   * toplam periyot sayisi. KUMULATIF DEGIL — her ornek yalnizca kendi 5
   * saniyesini tasir. Grafik, secili aralikta bunlari toplayarak "son 30
   * dakikada ne kadar kota beklemesi oldu" sorusunu yanitlar.
   */
  throttledPeriods: z.number().nullable(),
  periods: z.number().nullable(),
});
export type MetricsSample = z.infer<typeof metricsSampleSchema>;

export const metricsHistoryRangeSchema = z.enum(["5m", "30m", "1h"]);
export type MetricsHistoryRange = z.infer<typeof metricsHistoryRangeSchema>;

export const metricsHistorySchema = z.object({
  samples: z.array(metricsSampleSchema),
  /** Ornekleme araligi (ms). Grafikte bosluk tespiti icin. */
  intervalMs: z.number(),
  /** Tamponun toplam kapasitesi (ornek adedi). */
  capacity: z.number(),
  range: metricsHistoryRangeSchema,
});
export type MetricsHistory = z.infer<typeof metricsHistorySchema>;

/** Sunucunun kendisi. null = ölçülemedi. Ağ yalnız panel konteynerinin trafiğidir. */
export interface HostMetrics {
  cpu: { percent: number | null; cores: number | null };
  memory: { totalBytes: number; usedBytes: number } | null;
  swap: { totalBytes: number; usedBytes: number } | null;
  load: [number, number, number] | null;
  uptimeSeconds: number | null;
  inodes: { total: number; used: number } | null;
  diskIo: { readBps: number | null; writeBps: number | null };
  network: { rxBps: number | null; txBps: number | null };
}

export const MONITORING_RANGES = ["1h", "24h", "7d", "30d"] as const;
export type MonitoringRange = (typeof MONITORING_RANGES)[number];

/** Yüzdeler 0-100, hızlar bayt/saniye. null = o aralıkta ölçüm yok. */
export interface MonitoringSample {
  t: number;
  cpu: number | null;
  mem: number | null;
  swap: number | null;
  load1: number | null;
  diskRead: number | null;
  diskWrite: number | null;
  netRx: number | null;
  netTx: number | null;
  panelCpu: number | null;
  /** Panel konteynerinin belleği, bayt. */
  panelMem: number | null;
}

export interface Monitoring {
  host: HostMetrics;
  panel: CgroupMetrics;
  range: MonitoringRange;
  intervalMs: number;
  samples: MonitoringSample[];
}

export const ALERT_METRICS = ["cpu", "memory", "disk"] as const;
export type AlertMetric = (typeof ALERT_METRICS)[number];

const alertThresholdSchema = z.object({
  percent: z.number().int().min(50, "Eşik en az %50 olabilir").max(99, "Eşik en fazla %99 olabilir"),
  minutes: z.number().int().min(1, "Süre en az 1 dakika olabilir").max(60, "Süre en fazla 60 dakika olabilir"),
});
export const alertThresholdsSchema = z.object({
  cpu: alertThresholdSchema,
  memory: alertThresholdSchema,
  disk: alertThresholdSchema,
});
export type AlertThresholds = z.infer<typeof alertThresholdsSchema>;

export interface AlertEvent {
  id: number;
  created_at: string;
  kind: "down" | "up";
  name: string;
  detail: string;
}

/* ---------------------------------------------------------------------------
 * Parola politikası — panelin TEK kaynağı
 * ------------------------------------------------------------------------- */

/**
 * Panelde açılan hesapların (e-posta, FTP, müşteri girişi) parola kuralı.
 *
 * NEDEN BURADA: kural daha önce dört ayrı yerde ve üç farklı değerle
 * yazılıydı (e-posta 12, FTP 12, müşteri 10, veritabanı 8). Aynı panelde
 * aynı işin üç farklı sınırı olması keyfî; kullanıcı hangi formda ne
 * isteneceğini bilemiyordu. Tek yerde tanımlanıp hem sunucu hem arayüz
 * tarafından okunuyor, böylece ikisi ayrışamaz.
 *
 * NEDEN 12 DEĞİL: 12 karakter dayatması kullanıcının makul parolalarını
 * ("Ornek135." gibi) reddediyordu ve pratikte insanları parolayı boş bırakıp
 * üretilen rastgele diziyi bir yere yapıştırmaya itiyordu. Kural artık
 * uzunluk YA DA çeşitlilik istiyor:
 *
 *   - 12 karakter ve üzeri: başka koşul yok. Uzun bir parola ("kirmizi at
 *     mavi deniz") tek başına güçlüdür ve karmaşıklık dayatması onu
 *     ezberlenemez hale getirir.
 *   - 8-11 karakter: büyük harf, küçük harf, rakam ve simgeden en az ÜÇÜ.
 *     "Ornek135." dördünü de taşır ve geçer; "ornek135" ikisini taşır ve
 *     geçmez.
 *   - 8'in altı: kabul edilmez. Bu kutular internete açık (IMAP/SMTP/FTP)
 *     ve kaba kuvvet denemesi alıyorlar.
 */
export const PASSWORD_MIN_LENGTH = 8;

/** Bu uzunluktan itibaren karakter çeşitliliği aranmaz. */
export const PASSWORD_RELAXED_LENGTH = 12;

/** Kısa parolalarda gereken en az karakter sınıfı sayısı. */
export const PASSWORD_MIN_CLASSES = 3;

function characterClasses(value: string): number {
  let classes = 0;
  if (/[a-zçğıöşü]/.test(value)) classes += 1;
  if (/[A-ZÇĞİÖŞÜ]/.test(value)) classes += 1;
  if (/[0-9]/.test(value)) classes += 1;
  // Harf ve rakam DIŞINDAKİ her şey simge sayılır (boşluk dahil — parola
  // cümlelerinde boşluk gerçek bir çeşitlilik kaynağıdır).
  if (/[^A-Za-z0-9ÇĞİÖŞÜçğıöşü]/.test(value)) classes += 1;
  return classes;
}

/**
 * Parola kuralı sağlanıyor mu. Sağlanıyorsa `null`, sağlanmıyorsa
 * kullanıcıya gösterilecek Türkçe sebep döner.
 */
export function passwordProblem(value: string): string | null {
  if (value.length < PASSWORD_MIN_LENGTH) {
    return `Parola en az ${PASSWORD_MIN_LENGTH} karakter olmalı — şu an ${value.length}.`;
  }
  if (value.length >= PASSWORD_RELAXED_LENGTH) return null;
  if (characterClasses(value) < PASSWORD_MIN_CLASSES) {
    return (
      `${PASSWORD_RELAXED_LENGTH} karakterden kısa parolalarda büyük harf, küçük harf, ` +
      `rakam ve simgeden en az ${PASSWORD_MIN_CLASSES} tanesi bulunmalı. ` +
      `Ya da ${PASSWORD_RELAXED_LENGTH} karakter ve üzeri bir parola yazın.`
    );
  }
  return null;
}

/** Formlarda gösterilecek tek satırlık kural özeti. */
export const PASSWORD_HINT =
  `En az ${PASSWORD_MIN_LENGTH} karakter. ${PASSWORD_RELAXED_LENGTH} karakterin altındaysa ` +
  `büyük harf, küçük harf, rakam ve simgeden en az ${PASSWORD_MIN_CLASSES} tanesini içermeli.`;

/**
 * Zod alanı. `.optional()` çağıran tarafta eklenir — bazı uçlarda parola
 * zorunlu, bazılarında boş bırakılınca üretiliyor.
 */
export const passwordField = z
  .string()
  .max(256)
  .superRefine((value, ctx) => {
    // superRefine kullaniliyor cunku mesaj DEGERE BAGLI: "en az 8 karakter"
    // ile "en az 3 karakter sinifi" ayri sebepler ve kullanici hangisine
    // takildigini gormeli. `.refine()` sabit bir mesaj alir.
    const problem = passwordProblem(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

export type Role = "admin" | "reseller" | "customer";

/**
 * Bütün sunucuyu ilgilendiren yetkiler. Domain içindeki işler burada yer almaz:
 * onları domainin sahipliği belirler (bkz. apps/api getOwnedDomain).
 */
export type Permission = "server.read" | "server.manage" | "audit.read";

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: ["server.read", "server.manage", "audit.read"],
  reseller: [],
  customer: [],
};

export function can(role: Role | undefined, permission: Permission): boolean {
  return role !== undefined && ROLE_PERMISSIONS[role].includes(permission);
}

/** Zamanlanmış görevler: beş alanlı cron biçimi (dakika saat gün ay haftanın-günü). */
const CRON_FIELDS: Array<[min: number, max: number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

export interface CronSchedule {
  /** Alan başına izinli değerler; haftanın günü 0 (pazar) – 6. */
  fields: Array<Set<number>>;
  /** Ayın günü ve haftanın günü birlikte kısıtlıysa cron ikisinden BİRİNİ yeterli sayar. */
  eitherDay: boolean;
}

/** @returns Geçersizse null. */
export function parseCron(expression: string): CronSchedule | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== CRON_FIELDS.length) return null;
  const fields: Array<Set<number>> = [];
  for (const [index, part] of parts.entries()) {
    const [min, max] = CRON_FIELDS[index];
    const values = new Set<number>();
    for (const item of part.split(",")) {
      const match = /^(?:\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(item);
      if (!match) return null;
      const step = match[3] === undefined ? 1 : Number(match[3]);
      const from = match[1] === undefined ? min : Number(match[1]);
      // "5/10" biçimi cron'larda farklı yorumlanır; belirsiz olduğu için kabul edilmez.
      if (match[1] !== undefined && match[2] === undefined && match[3] !== undefined) return null;
      const to = match[1] === undefined ? max : Number(match[2] ?? match[1]);
      if (step < 1 || from < min || to > max || from > to) return null;
      for (let value = from; value <= to; value += step) values.add(index === 4 ? value % 7 : value);
    }
    fields.push(values);
  }
  return { fields, eitherDay: !parts[2].startsWith("*") && !parts[4].startsWith("*") };
}

function cronDayMatches({ fields, eitherDay }: CronSchedule, date: Date): boolean {
  if (!fields[3].has(date.getMonth() + 1)) return false;
  const byDate = fields[2].has(date.getDate());
  const byWeekday = fields[4].has(date.getDay());
  return eitherDay ? byDate || byWeekday : byDate && byWeekday;
}

/** Saat dilimi, çalıştığı sürecin yerel saatidir. */
export function cronMatches(schedule: CronSchedule, date: Date): boolean {
  return (
    schedule.fields[0].has(date.getMinutes()) && schedule.fields[1].has(date.getHours()) && cronDayMatches(schedule, date)
  );
}

/** Sonraki çalışma; sekiz yıl içinde yoksa (ör. 30 Şubat) null. */
export function nextCronRun(schedule: CronSchedule, after: Date): Date | null {
  const time = new Date(after);
  time.setSeconds(0, 0);
  time.setMinutes(time.getMinutes() + 1);
  for (let day = 0; day < 366 * 8 + 2; day += 1) {
    if (cronDayMatches(schedule, time)) {
      const date = time.getDate();
      while (time.getDate() === date) {
        if (cronMatches(schedule, time)) return time;
        time.setMinutes(time.getMinutes() + 1);
      }
    } else {
      time.setDate(time.getDate() + 1);
      time.setHours(0, 0, 0, 0);
    }
  }
  return null;
}

export const cronJobInputSchema = z.object({
  name: z.string().trim().min(1, "Görev adı gerekli.").max(60, "Görev adı en çok 60 karakter olabilir."),
  schedule: z
    .string()
    .trim()
    .max(100)
    .refine((value) => {
      const schedule = parseCron(value);
      return schedule !== null && nextCronRun(schedule, new Date()) !== null;
    }, "Zamanlama geçersiz. Örnek: */15 * * * *"),
  command: z
    .string()
    .trim()
    .min(1, "Komut gerekli.")
    .max(1000, "Komut en çok 1000 karakter olabilir.")
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f]+$/, "Komut tek satır olmalı."),
  enabled: z.boolean().default(true),
});
export type CronJobInput = z.infer<typeof cronJobInputSchema>;
