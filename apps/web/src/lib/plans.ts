import type { PlanAppRights, PlanLimits } from "./api";
import { formatBytes } from "./format";

/** Paket sınırlarının ekrandaki sırası ve adları. */
export const PLAN_FIELDS: Array<{
  key: keyof PlanLimits;
  label: string;
  unit: string;
  min: number;
  decimal?: boolean;
  hint?: string;
}> = [
  { key: "max_domains", label: "Domain sayısı", unit: "domain", min: 1 },
  {
    key: "disk_mb",
    label: "Disk (MB)",
    unit: "",
    min: 1,
    hint: "Site dosyaları, posta, veritabanları ve uygulamalar. Dolunca panelden yükleme durur; FTP, PHP ve gelen postanın da durması için sunucuda disk kotası açık olmalıdır (Sunucu sayfası). Hiçbir dosya silinmez.",
  },
  { key: "max_inodes", label: "Dosya sayısı", unit: "dosya", min: 1000, hint: "Dosya ve klasör sayısı. Sunucuda disk kotası açık değilse yalnız ölçülür ve uyarılır." },
  {
    key: "traffic_gb",
    label: "Aylık trafik (GB)",
    unit: "GB trafik",
    min: 1,
    hint: "Nginx erişim günlüklerinden ölçülen aylık toplam trafik.",
  },
  { key: "max_databases", label: "Veritabanı sayısı", unit: "veritabanı", min: 0 },
  { key: "max_mail_accounts", label: "E-posta hesabı sayısı", unit: "e-posta", min: 0 },
  { key: "max_ftp_accounts", label: "FTP hesabı sayısı", unit: "FTP", min: 0 },
  { key: "max_cron_jobs", label: "Zamanlanmış görev sayısı", unit: "görev", min: 0 },
  { key: "redis_mb", label: "Redis belleği (MB)", unit: "MB Redis", min: 0, hint: "Hesabın bütün sitelerindeki Redis'lerin toplamı. 0 yazarsanız Redis açılamaz." },
  { key: "max_apps", label: "Uygulama sayısı", unit: "uygulama", min: 0 },
  { key: "max_memory_mb", label: "Uygulama belleği (MB)", unit: "MB bellek", min: 64 },
  { key: "max_cpus", label: "Uygulama işlemcisi (çekirdek)", unit: "çekirdek", min: 0.1, decimal: true },
  { key: "build_minutes", label: "Derleme süresi (dakika)", unit: "dk derleme", min: 1, hint: "En çok 60. Boşsa müşteri uygulamalarında 20 dakika uygulanır." },
  {
    key: "max_builds",
    label: "Aynı anda bekleyen yayın",
    unit: "eş zamanlı yayın",
    min: 1,
    hint: "En çok 10; boşsa 1. Sunucu derlemeleri sırayla yapar: bu sayı, hesabın sırada kaç yayın tutabileceğidir.",
  },
  { key: "daily_deploys", label: "Günlük yayın sayısı", unit: "yayın/gün", min: 0 },
  {
    key: "max_customers",
    label: "Bayi müşteri sayısı",
    unit: "müşteri",
    min: 0,
    hint: "Yalnız bayi hesaplarında açabilecekleri müşteri sayısını sınırlar.",
  },
];

export function planSummary(plan: PlanLimits): string {
  const parts = PLAN_FIELDS.flatMap(({ key, unit, decimal }) => {
    const value = plan[key];
    if (value === null || value === undefined) return [];
    if (key === "disk_mb") return [`${formatBytes(value * 1024 * 1024)} disk`];
    if (decimal) return [`${value.toLocaleString("tr-TR")} ${unit}`];
    return [`${value} ${unit}`];
  });
  const apps = (plan as Partial<PlanAppRights>).apps_enabled ? ["uygulama yayınlama açık"] : [];
  return parts.length || apps.length ? [...parts, ...apps].join(", ") : "Sınır yok";
}

/** Pakette tek tek açılan uygulama izinleri. */
export const PLAN_APP_RIGHTS: Array<{ key: Exclude<keyof PlanAppRights, "app_servers" | "apps_enabled">; label: string }> = [
  { key: "allow_github", label: "GitHub deposundan yayınlayabilsin (kendi bağlantısıyla)" },
  { key: "allow_auto_deploy", label: "GitHub'a gönderilen kod kendiliğinden yayınlansın" },
  { key: "allow_store", label: "Mağazadaki hazır uygulamaları kurabilsin" },
  { key: "allow_compose", label: "Docker Compose projesi yayınlayabilsin" },
];
