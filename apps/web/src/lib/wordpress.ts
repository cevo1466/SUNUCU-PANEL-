import { request } from "./api";

export interface WpPlugin { file: string; slug: string; name: string; version: string; active: boolean; update: string | null; package: boolean; requires_php: string | null }
export interface WpTheme { slug: string; name: string; version: string; active: boolean; parent: boolean; update: string | null; package: boolean }
export interface AutoUpdate { core: "off" | "minor" | "all"; plugins: boolean; themes: boolean; exclude: string[] }
export interface WpSite {
  id: number;
  domain_id: number;
  domain_name: string;
  ssl_status: boolean;
  path: string;
  unsupported: string | null;
  unsupported_reason: string | null;
  inventory: Partial<{
    version: string; php: string; url: string; title: string; public: boolean; multisite: boolean; plugins: WpPlugin[]; themes: WpTheme[]; core_update: string | null;
    admins: Array<{ id: number; login: string; name: string }>; db_bytes: number; maintenance: boolean; woocommerce: boolean; last_checked: number;
  }>;
  error: string | null;
  checked_at: string | null;
  auto_update: AutoUpdate;
  staging_of: number | null;
  cloned_at: string | null;
  health: Array<{ level: "err" | "warn" | "unknown"; message: string }>;
  running?: { id: string; kind: string } | null;
}
export interface WpJob {
  id: string;
  site_id: number;
  kind: "update" | "staging" | "clone" | "push" | "revert";
  state: "running" | "done" | "failed" | "review" | "rolled_back";
  input: Record<string, unknown>;
  steps: Array<{ name: string; state: "running" | "done" | "failed" | "skipped"; detail?: string; at: string }>;
  result: { error?: string; note?: string; url?: string; site_id?: number; planned?: unknown; problems?: Array<{ page: string; level: "fail" | "review"; message: string }>; visual?: Record<string, number> | string };
  revertible: boolean;
  created_at: string;
  finished_at: string | null;
}
export interface PushTable { name: string; rows: number; state: "ok" | "changed" | "protected"; note?: string }
export interface UpdateInput { core: boolean; plugins: string[]; themes: string[]; accept_review?: boolean }

export const JOB_LABEL: Record<WpJob["kind"], string> = { update: "Güncelleme", staging: "Deneme kopyası", clone: "Kopyalama", push: "Canlıya aktarma", revert: "Geri alma" };
export const JOB_STATE: Record<WpJob["state"], { label: string; tone: "info" | "ok" | "err" | "warn" }> = {
  running: { label: "Sürüyor", tone: "info" }, done: { label: "Tamamlandı", tone: "ok" }, failed: { label: "Tamamlanamadı", tone: "err" }, review: { label: "Kararınızı bekliyor", tone: "warn" }, rolled_back: { label: "Geri alındı", tone: "warn" },
};

const post = <T>(path: string, body?: unknown, method = "POST") => request<T>(`/api/wordpress${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
type Changed = { site: WpSite };
export const wp = {
  sites: () => request<{ sites: WpSite[] }>("/api/wordpress/sites"),
  discover: (domain_id?: number) => post<{ sites: WpSite[]; errors: Array<{ domain: string; error: string }> }>("/discover", { domain_id }),
  site: (id: number) => request<{ site: WpSite; jobs: WpJob[] }>(`/api/wordpress/sites/${id}`),
  refresh: (id: number) => post<Changed>(`/sites/${id}/refresh`),
  update: (id: number, input: UpdateInput) => post<{ job: string }>(`/sites/${id}/update`, input),
  autoUpdate: (id: number, policy: AutoUpdate) => post<{ auto_update: AutoUpdate }>(`/sites/${id}/auto-update`, policy, "PUT"),
  login: (id: number, admin_id: number) => post<{ url: string; login: string }>(`/sites/${id}/login`, { admin_id }),
  maintenance: (id: number, enabled: boolean) => post<Changed>(`/sites/${id}/maintenance`, { enabled }),
  plugin: (id: number, slug: string, action: "activate" | "deactivate" | "delete") => post<Changed>(`/sites/${id}/plugins`, { slug, action }),
  theme: (id: number, slug: string, action: "activate" | "delete") => post<Changed>(`/sites/${id}/themes`, { slug, action }),
  clone: (id: number, domain_id: number, staging: boolean) => post<{ job: string }>(`/sites/${id}/clone`, { domain_id, staging }),
  pushPlan: (id: number) => request<{ live: { id: number; domain_name: string }; cloned_at: string | null; tables: PushTable[] }>(`/api/wordpress/sites/${id}/push`),
  push: (id: number, input: { files: string[]; tables: string[]; overwrite: string[] }) => post<{ job: string }>(`/sites/${id}/push`, input),
  revert: (job: string, database: boolean) => post<{ job: string }>(`/jobs/${job}/revert`, { database }),
  bulk: (site_ids: number[], action: "refresh" | "update" | "maintenance_on" | "maintenance_off") => post<{ results: Array<{ site_id: number; domain?: string; job?: string; ok: boolean; error?: string }> }>("/bulk", { site_ids, action }),
  browser: () => request<{ installed: boolean; bytes: number }>("/api/wordpress/browser"),
  installBrowser: () => post<{ installed: boolean; bytes: number }>("/browser"),
  removeBrowser: () => post<{ installed: boolean; bytes: number }>("/browser", undefined, "DELETE"),
};

/** Bekleyen ve panelin indirebildiği güncellemeler. */
export const pendingUpdates = (site: WpSite) => ({
  core: Boolean(site.inventory.core_update),
  plugins: (site.inventory.plugins ?? []).filter((item) => item.update && item.package),
  themes: (site.inventory.themes ?? []).filter((item) => item.update && item.package),
});
export const updateCount = (site: WpSite): number => {
  const due = pendingUpdates(site);
  return Number(due.core) + due.plugins.length + due.themes.length;
};
export const siteName = (site: WpSite): string => `${site.domain_name}${site.path && site.path !== "." ? `/${site.path}` : ""}`;
/** WordPress yönetimine tek kullanımlık bağlantıyla girer. Sekme tıklama anında açılır, yoksa tarayıcı engeller. */
export async function openAdmin(id: number, adminId: number): Promise<void> {
  const tab = window.open("", "_blank");
  try {
    const { url } = await wp.login(id, adminId);
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else window.location.href = url;
  } catch (err) {
    tab?.close();
    throw err;
  }
}
