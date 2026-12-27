import type { PlanLimits } from "./api";
import { formatBytes } from "./format";

/** Paket sınırlarının ekrandaki sırası ve adları. */
export const PLAN_FIELDS: Array<{ key: keyof PlanLimits; label: string; unit: string; min: number; hint?: string }> = [
  { key: "max_domains", label: "Domain sayısı", unit: "domain", min: 1 },
  {
    key: "disk_mb",
    label: "Disk (MB)",
    unit: "",
    min: 1,
    hint: "Site dosyaları, posta kutuları ve veritabanları. Dolunca panelden yükleme durur; sitenin kendi yazdığı dosyalar ve gelen posta durdurulmaz.",
  },
  { key: "max_databases", label: "Veritabanı sayısı", unit: "veritabanı", min: 0 },
  { key: "max_mail_accounts", label: "E-posta hesabı sayısı", unit: "e-posta", min: 0 },
  { key: "max_ftp_accounts", label: "FTP hesabı sayısı", unit: "FTP", min: 0 },
  { key: "max_cron_jobs", label: "Zamanlanmış görev sayısı", unit: "görev", min: 0 },
];

export function planSummary(plan: PlanLimits): string {
  const parts = PLAN_FIELDS.flatMap(({ key, unit }) => {
    const value = plan[key];
    if (value === null) return [];
    return [key === "disk_mb" ? `${formatBytes(value * 1024 * 1024)} disk` : `${value} ${unit}`];
  });
  return parts.length ? parts.join(", ") : "Sınır yok";
}
