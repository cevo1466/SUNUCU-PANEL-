import { request } from "./api";

export interface Redirect { from: string; to: string; code: 301 | 302; match: "exact" | "prefix"; keep_query: boolean }
export interface PhpSettings {
  memory_mb?: number; upload_mb?: number; post_mb?: number; max_execution_time?: number; max_input_time?: number; max_input_vars?: number;
  display_errors?: boolean; opcache?: boolean; opcache_revalidate?: number; allow_url_fopen?: boolean; timezone?: string; workers?: number;
}
export interface WebConfig {
  engine: "nginx" | "apache";
  canonical: "auto" | "apex" | "www" | "both";
  https_redirect: boolean;
  noindex: boolean;
  redirects: Redirect[];
  error_pages: Partial<Record<string, string>>;
  php: PhpSettings;
}
export interface SiteAlias { id: number; name: string; kind: "alias" | "redirect"; created_at: string; https: boolean }
export interface WebState {
  domain: string;
  runtime_type: "static" | "php" | "proxy" | "app";
  settings: WebConfig;
  document_root: string;
  published: boolean;
  paused: boolean;
  https: boolean;
  isolated: boolean;
  php: {
    recorded: string | null;
    actual: string | null;
    plan_default: string;
    limits: { version: string | null; memory_mb: number | null; workers: number | null };
    versions: Array<{ name: string; bugfix?: string; security?: string; eol: boolean | null }>;
  };
  certificate: { names: string[] } | null;
  aliases: SiteAlias[];
  www_covered: boolean;
  subdomains: Array<{ id: number; domain_name: string }>;
}
export interface SiteChangeResult { applied: boolean; pending: boolean; before: number | null; after: number | null; warning: string | null }
export type WebChange = Partial<WebConfig> & { php_version?: string; document_root?: string };

export const readWeb = (id: number) => request<WebState>(`/api/domains/${id}/web`);
export const saveWeb = (id: number, change: WebChange) => request<SiteChangeResult>(`/api/domains/${id}/web`, { method: "PUT", body: JSON.stringify(change) });
export const addAlias = (id: number, name: string, kind: SiteAlias["kind"]) => request<{ alias: SiteAlias; dns_hint: string }>(`/api/domains/${id}/aliases`, { method: "POST", body: JSON.stringify({ name, kind }) });
export const removeAlias = (id: number, alias: number) => request<unknown>(`/api/domains/${id}/aliases/${alias}`, { method: "DELETE" });
export const phpActual = (id: number) => request<Record<string, unknown>>(`/api/domains/${id}/php/actual`);

/** Kaydın sonucu: hemen yayında mı, ilk yayını mı bekliyor? */
export const changeText = (result: SiteChangeResult): string => result.warning ?? (result.pending ? "Site henüz yayında değil; ayar ilk yayında uygulanır." : "Ayar yayına alındı ve site denetlendi.");
