import { request } from "./api";

export type ModuleState =
  | "installed_running"
  | "not_installed"
  | "installed_stopped"
  | "disconnected"
  | "unauthorized"
  | "version_incompatible"
  | "partial"
  | "insufficient_resources"
  | "unknown";

export type ModuleAction = "install" | "enable" | "disable" | "remove" | "update" | "repair";
export type ModuleCategory = "security" | "mail" | "apps" | "hosting" | "database" | "platform";
export type JobStatus = "queued" | "running" | "succeeded" | "partial" | "failed" | "rolled_back" | "cancelled";
export type JobStage = "preflight" | "downloading" | "verifying" | "installing" | "health_check" | "ready" | "rolling_back" | "failed";

export interface JobStageEntry {
  stage: JobStage;
  status: JobStatus;
  detail: string;
  at: string;
}

export interface ModuleJob {
  id: string;
  idempotency_key: string | null;
  module_id: string;
  action: ModuleAction;
  server_id: number | null;
  target_scope: string;
  status: JobStatus;
  stage: JobStage;
  stages: JobStageEntry[];
  options: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  actor_email: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

export interface ModuleItem {
  id: string;
  name: string;
  description: string;
  category: ModuleCategory;
  target: "linux-host" | "linux-container" | "remote-windows";
  target_label: string;
  dependencies: string[];
  required_ram_mb: number | null;
  required_disk_mb: number | null;
  service_impact: string;
  manage_href: string | null;
  installed_version: string | null;
  catalog_version: string;
  update_available: boolean;
  state: ModuleState;
  state_detail: string | null;
  primary_action: ModuleAction | null;
  allowed_actions: ModuleAction[];
  reauth_actions: ModuleAction[];
  optional_features?: Array<{ key: string; label: string; description: string; default: boolean }>;
  availability: "available" | "catalog_only";
  availability_note?: string;
  active_job: ModuleJob | null;
  diagnostics: Record<string, unknown>;
}

export interface ModulesResponse {
  server: { id: number | null; name: string; kind: "local" | "remote-linux" };
  servers: Array<{ id: number | null; name: string; status: string; kind: string }>;
  runner: {
    available: boolean;
    version: string | null;
    updated_at: string | null;
    host_os: string | null;
    free_ram_mb: number | null;
    free_disk_mb: number | null;
  };
  modules: ModuleItem[];
}

export type ModuleFilter = "all" | "installed" | "installable" | "updates" | "attention";

export const STATE_LABELS: Record<ModuleState, { label: string; tone: "ok" | "neutral" | "warn" | "err" | "info" }> = {
  installed_running: { label: "Kurulu ve çalışıyor", tone: "ok" },
  not_installed: { label: "Kurulu değil", tone: "neutral" },
  installed_stopped: { label: "Kurulu ama durmuş", tone: "warn" },
  disconnected: { label: "Bağlantı kesildi", tone: "err" },
  unauthorized: { label: "Yetki yok", tone: "neutral" },
  version_incompatible: { label: "Sürüm uyumsuz", tone: "err" },
  partial: { label: "Kısmi kurulum", tone: "warn" },
  insufficient_resources: { label: "Kaynak yetersiz", tone: "err" },
  unknown: { label: "Bilinmiyor", tone: "neutral" },
};

export const ACTION_LABELS: Record<ModuleAction, string> = {
  install: "Kur",
  enable: "Etkinleştir",
  disable: "Devre dışı bırak",
  remove: "Kaldır",
  update: "Güncelle",
  repair: "Onar",
};

export const JOB_STAGE_ORDER: ReadonlyArray<{ id: JobStage; label: string }> = [
  { id: "preflight", label: "Ön kontrol" },
  { id: "downloading", label: "İndiriliyor" },
  { id: "verifying", label: "Doğrulanıyor" },
  { id: "installing", label: "Kuruluyor" },
  { id: "health_check", label: "Sağlık kontrolü" },
  { id: "ready", label: "Hazır" },
];

export const JOB_STATUS_META: Record<JobStatus, { label: string; tone: "ok" | "neutral" | "warn" | "err" | "info" }> = {
  queued: { label: "Sırada", tone: "info" },
  running: { label: "Sürüyor", tone: "info" },
  succeeded: { label: "Tamamlandı", tone: "ok" },
  partial: { label: "Kısmi başarı", tone: "warn" },
  failed: { label: "Başarısız", tone: "err" },
  rolled_back: { label: "Geri alındı", tone: "warn" },
  cancelled: { label: "İptal edildi", tone: "neutral" },
};

export const isJobActive = (job: Pick<ModuleJob, "status"> | null | undefined): boolean =>
  Boolean(job && (job.status === "queued" || job.status === "running"));

export function needsAttention(item: Pick<ModuleItem, "state">): boolean {
  return (
    item.state === "installed_stopped" ||
    item.state === "disconnected" ||
    item.state === "partial" ||
    item.state === "insufficient_resources" ||
    item.state === "version_incompatible" ||
    item.state === "unauthorized" ||
    item.state === "unknown"
  );
}

export function filterModules(items: readonly ModuleItem[], filter: ModuleFilter, query: string): ModuleItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === "installed" && item.state !== "installed_running" && item.state !== "installed_stopped" && item.state !== "partial") {
      return false;
    }
    if (filter === "installable" && item.state !== "not_installed") return false;
    if (filter === "updates" && !item.update_available) return false;
    if (filter === "attention" && !needsAttention(item)) return false;
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      item.target_label.toLowerCase().includes(q) ||
      item.dependencies.some((d) => d.toLowerCase().includes(q))
    );
  });
}

export const modulesApi = {
  list: (serverId?: number | null) =>
    request<ModulesResponse>(serverId ? `/api/modules?server_id=${serverId}` : "/api/modules"),
  detail: (id: string) =>
    request<{ module: ModuleItem; runner: ModulesResponse["runner"]; jobs: ModuleJob[] }>(`/api/modules/${encodeURIComponent(id)}`),
  jobs: (moduleId?: string) =>
    request<{ jobs: ModuleJob[] }>(moduleId ? `/api/modules/jobs?module_id=${encodeURIComponent(moduleId)}` : "/api/modules/jobs"),
  job: (jobId: string) =>
    request<{ job: ModuleJob }>(`/api/modules/jobs/${encodeURIComponent(jobId)}`),
  act: (
    id: string,
    body: {
      action: ModuleAction;
      server_id?: number | null;
      options?: { with_fail2ban?: boolean; account_id?: number };
      password?: string;
      idempotency_key?: string;
    },
  ) =>
    request<{ job: ModuleJob; deduplicated: boolean }>(`/api/modules/${encodeURIComponent(id)}/actions`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
