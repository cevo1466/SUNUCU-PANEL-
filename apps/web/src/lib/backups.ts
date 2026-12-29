import { request, type BackupPolicy } from "./api";
import { formatDateTime } from "./format";
import type { StepRow } from "@/components/ui/Steps";

export type SettingsPart = "mail" | "dns" | "site" | "redis" | "ftp" | "cron" | "ssl";
export type RestoreItem =
  | { kind: "files"; paths: string[]; dest: string; conflict: "replace" | "skip" | "both" }
  | { kind: "database"; engine: "postgres" | "mysql"; name: string; as?: string; password?: string }
  | { kind: "mailbox"; local_part: string; mode: "merge" | "folder" }
  | { kind: "dns"; mode: "merge" | "replace" }
  | { kind: "settings"; parts: SettingsPart[] };
export interface BackupContents {
  name: string;
  created_at: string;
  folder: string;
  entries: Array<{ name: string; type: "f" | "d" | "l"; size: number; files: number }>;
  databases: Array<{ engine: "postgres" | "mysql"; name: string; bytes: number }>;
  mailboxes: Array<{ local_part: string; messages: number; bytes: number }>;
  settings: SettingsPart[];
}
export interface ItemPreview {
  item: RestoreItem["kind"];
  label: string;
  added: number;
  changed: number;
  same: number;
  bytes: number;
  sample: Array<{ name: string; state: "new" | "changed" | "conflict" | "removed" }>;
  notes: string[];
  blocked: string | null;
}
export interface RestorePreview { created_at: string; items: ItemPreview[]; warnings: string[]; ok: boolean }
export interface BackupJob {
  id: number;
  scope: string;
  domain_id: number | null;
  kind: "restore" | "account-backup" | "account-restore";
  archive_name: string | null;
  status: "running" | "ok" | "partial" | "failed" | "cancelled";
  cancel: boolean;
  steps: Array<{ label: string; state: "waiting" | "running" | "ok" | "partial" | "failed" | "skipped"; text?: string; notes?: string[] }>;
  safety_archive: string | null;
  error: string | null;
  actor: string;
  created_at: string;
  finished_at: string | null;
}
export interface OverviewScope {
  /** Alan adı, `_app-<ad>` veya `_panel`. */
  scope: string;
  last_ok_at: string | null;
  last_status: "running" | "ok" | "failed" | null;
  verify_status: "ok" | "failed" | null;
  verified_at: string | null;
  verify_ms: number | null;
  count: number;
  bytes: number;
  next_estimate_bytes: number | null;
  policy: BackupPolicy & { inherited: boolean; keep: number };
}
export interface BackupOverview {
  disk: { free_bytes: number | null; total_bytes: number | null; used_bytes: number; next_run_bytes: number; enough: boolean | null };
  default_policy: BackupPolicy & { keep: number };
  scopes: OverviewScope[];
}
export interface AccountSite { domain_name: string; domain_id: number | null; archive: string | null; created_at: string | null }

const send = <T,>(path: string, method: string, body?: unknown) => request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const at = (id: number) => `/api/domains/${id}/backups`;
export const backups = {
  contents: (id: number, name: string, path: string) => request<BackupContents>(`${at(id)}/contents?name=${encodeURIComponent(name)}&path=${encodeURIComponent(path)}`),
  preview: (id: number, name: string, items: RestoreItem[]) => send<RestorePreview>(`${at(id)}/preview`, "POST", { name, items }),
  restoreItems: (id: number, input: { name: string; items: RestoreItem[]; confirm_domain: string; safety: boolean }) => send<{ job_id: number }>(`${at(id)}/restore-items`, "POST", input),
  jobs: (id: number) => request<{ jobs: BackupJob[] }>(`${at(id)}/jobs`),
  cancel: (id: number, job: number) => send<{ message: string }>(`${at(id)}/jobs/${job}/cancel`, "POST"),
  setPolicy: (id: number, policy: BackupPolicy | null) => send<BackupPolicy & { inherited: boolean }>(`${at(id)}/policy`, "PUT", { policy }),
  overview: () => request<BackupOverview>("/api/backups/overview"),
  allJobs: () => request<{ jobs: BackupJob[] }>("/api/backups/jobs"),
  accountBackup: (user: number) => send<{ job_id: number }>(`/api/backups/accounts/${user}/backup`, "POST"),
  accountPlan: (user: number, before?: string) => send<{ sites: AccountSite[] }>(`/api/backups/accounts/${user}/plan`, "POST", { before }),
  accountRestore: (user: number, confirm_email: string, before?: string) => send<{ job_id: number }>(`/api/backups/accounts/${user}/restore`, "POST", { confirm_email, before }),
};

export const PART_TEXT: Record<SettingsPart, string> = { mail: "Posta hesapları ve parolaları", dns: "DNS ve DKIM", site: "Site ve PHP ayarı", redis: "Redis", ftp: "FTP hesapları", cron: "Zamanlanmış görevler", ssl: "SSL sertifikaları" };
export const ENGINE_TEXT = { postgres: "PostgreSQL", mysql: "MySQL" } as const;
export const JOB_STATUS = { running: { label: "Sürüyor", tone: "info" }, ok: { label: "Tamamlandı", tone: "ok" }, partial: { label: "Eksik tamamlandı", tone: "warn" }, failed: { label: "Tamamlanamadı", tone: "err" }, cancelled: { label: "Durduruldu", tone: "neutral" } } as const;
export const jobTitle = (job: BackupJob): string =>
  job.kind === "restore" ? "Geri yükleme" : `${job.scope.replace(/^hesap:/, "")} hesabını ${job.kind === "account-backup" ? "yedekleme" : "geri yükleme"}`;

const STATE: Record<BackupJob["steps"][number]["state"], StepRow["state"]> = { waiting: "pending", running: "running", ok: "done", partial: "partial", failed: "failed", skipped: "skipped" };
export const jobSteps = (job: BackupJob): StepRow[] => job.steps.map((step) => ({ name: step.label, state: STATE[step.state], detail: [step.text, ...(step.notes ?? [])].filter(Boolean).join(" · ") || null }));

/** Plan saati UTC tutulur; ekranda bu cihazın saat dilimine çevrilir. */
export function localHour(hour: number): string {
  const date = new Date();
  date.setUTCHours(hour, 40, 0, 0);
  return date.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
}
export const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function describePolicy(policy: BackupPolicy): string {
  if (policy.frequency === "off") return "Otomatik yedek alınmaz";
  const when = policy.frequency === "6h" ? "6 saatte bir" : policy.frequency === "daily" ? `Her gün ${localHour(policy.hour)}` : `Haftada bir, ${localHour(policy.hour)}`;
  return `${when}, ${policy.mode === "full" ? "tam yedek" : `artımlı (${policy.full_every} yedekte bir tam)`}`;
}
export const backupLabel = (backup: { created_at: string; mode?: "full" | "incremental" }): string => `${formatDateTime(backup.created_at)}${backup.mode === "incremental" ? " · artımlı" : ""}`;
