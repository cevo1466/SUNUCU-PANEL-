import { request } from "./api";

export interface MssqlExpressLimit {
  edition: string;
  max_db_size_gb: number;
  max_buffer_pool_mb: number;
  max_compute: string;
  license_note: string;
}

export interface WindowsCapabilities {
  iis_static?: boolean;
  aspnet_core_bundle?: boolean;
  aspnet_framework_4x?: boolean;
  classic_asp?: boolean;
  url_rewrite?: boolean;
  mssql_present?: boolean;
}

export interface WindowsServerSummary {
  id: number;
  name: string;
  slug: string;
  host: string;
  port: number;
  enabled: boolean;
  status: "pending" | "online" | "offline" | "error";
  last_seen_at: string | null;
  last_error: string | null;
  os_info: string | null;
  cpu_cores: number | null;
  memory_total_bytes: number | null;
  platform: "windows";
  capabilities: WindowsCapabilities;
  offline_cached?: boolean;
}

export interface WindowsCompatibilityReport {
  os_caption?: string;
  os_version?: string;
  cpu_cores?: number;
  memory_total_bytes?: number;
  disk_c_free_bytes?: number;
  iis_installed?: boolean;
  iis_running?: boolean;
  port_80_free?: boolean;
  port_443_free?: boolean;
  existing_sites?: string[];
  existing_app_pools?: string[];
  capabilities?: WindowsCapabilities;
  sql_services?: Array<{ name: string; status: string }>;
  pending_reboot?: boolean;
}

export interface WindowsSiteRow {
  id: number;
  domain_id: number | null;
  domain_name: string | null;
  server_id: number;
  server_name: string;
  server_status: string;
  site_name: string;
  app_pool_name: string;
  site_kind: "static" | "aspnet_core" | "aspnet_framework" | "classic_asp";
  physical_path: string;
  clr_version: string;
  pipeline_mode: "Integrated" | "Classic";
  enable_32bit: boolean;
  imported_existing: boolean;
  status: string;
  default_doc?: string;
  https_redirect?: boolean;
  custom_error_pages?: Record<string, string>;
  ssl_subject?: string | null;
  ssl_expires_at?: string | null;
  ftp_enabled?: boolean;
  idle_timeout_minutes?: number;
  recycle_minutes?: number;
  created_at: string;
}

export interface DomainWindowsWorkspace {
  domain: { id: number; domain_name: string; hosting_platform: "windows" };
  site: WindowsSiteRow | null;
  server: {
    id?: number;
    name?: string;
    status: string;
    os_info?: string | null;
    capabilities?: WindowsCapabilities;
  } | null;
  databases: WindowsMssqlDatabase[];
  mssql_instances: Array<{
    id: number;
    server_id: number;
    instance_name: string;
    edition: string;
    version: string | null;
    max_db_size_gb: number | null;
  }>;
  allowed_technologies: {
    aspnet_core: boolean;
    aspnet_framework: boolean;
    classic_asp: boolean;
    mssql: boolean;
  };
  live: Record<string, unknown> | null;
}

export interface WindowsMssqlInstance {
  id: number;
  server_id: number;
  server_name: string;
  instance_name: string;
  edition: string;
  version: string | null;
  tls_verified: boolean;
  max_db_size_gb: number | null;
  status: string;
}

export interface WindowsMssqlDatabase {
  id: number;
  instance_id: number;
  instance_name: string;
  edition: string;
  server_name: string;
  db_name: string;
  login_name: string;
  collation: string;
  quota_mb: number | null;
  used_mb: number | null;
  status: string;
}

export const windowsApi = {
  status: () =>
    request<{
      enabled: boolean;
      servers: WindowsServerSummary[];
      mssql_express_limits: Record<"2022" | "2025", MssqlExpressLimit>;
    }>("/api/windows/status"),

  startPairing: (input: { name: string; slug: string; host: string; port: number; public_ip?: string | null; notes?: string | null }) =>
    request<{
      server: WindowsServerSummary;
      pairing_code: string;
      expires_at: string;
      installer_package: string;
    }>("/api/windows/servers/pair", { method: "POST", body: JSON.stringify(input) }),

  checkCompatibility: (serverId: number) =>
    request<{
      online: boolean;
      offline_cached?: boolean;
      last_seen_at?: string | null;
      error?: string;
      report: WindowsCompatibilityReport | null;
    }>(`/api/windows/servers/${serverId}/compatibility`, { method: "POST", body: "{}" }),

  installFeatures: (
    serverId: number,
    input: {
      iis_static: boolean;
      aspnet_core_bundle: boolean;
      aspnet_framework_4x: boolean;
      classic_asp: boolean;
      url_rewrite: boolean;
      mssql_express: boolean;
      license_accepted: boolean;
    },
  ) =>
    request<{ ok: boolean; installed_features: string[]; already_present: string[]; restart_needed: boolean; note: string }>(
      `/api/windows/servers/${serverId}/features`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  assignPlans: (
    serverId: number,
    input: {
      plan_ids: number[];
      enable_windows_hosting?: boolean;
      enable_aspnet_core?: boolean;
      enable_aspnet_framework?: boolean;
      enable_classic_asp?: boolean;
      enable_mssql?: boolean;
    },
  ) =>
    request<{ ok: boolean; server_id: number; updated_plan_ids: number[] }>(
      `/api/windows/servers/${serverId}/assign-plans`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  domainWorkspace: (domainId: number) => request<DomainWindowsWorkspace>(`/api/domains/${domainId}/windows`),

  updateDomainAppPool: (
    domainId: number,
    input: {
      site_kind?: "static" | "aspnet_core" | "aspnet_framework" | "classic_asp";
      clr_version?: "" | "v4.0";
      pipeline_mode?: "Integrated" | "Classic";
      enable_32bit?: boolean;
      idle_timeout_minutes?: number;
      recycle_minutes?: number;
    },
  ) =>
    request<{ site: WindowsSiteRow }>(`/api/domains/${domainId}/windows/apppool`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),

  updateDomainSettings: (
    domainId: number,
    input: {
      https_redirect?: boolean;
      default_doc?: string;
      ftp_enabled?: boolean;
      custom_error_pages?: Record<string, string>;
    },
  ) =>
    request<{ site: WindowsSiteRow }>(`/api/domains/${domainId}/windows/settings`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),

  getWebConfig: (domainId: number) =>
    request<{ exists: boolean; content: string; valid: boolean; error?: string; note?: string }>(
      `/api/domains/${domainId}/windows/web-config`,
    ),

  saveWebConfig: (domainId: number, content: string) =>
    request<{ ok: boolean; bytes?: number }>(`/api/domains/${domainId}/windows/web-config`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    }),

  getDomainLogs: (domainId: number) =>
    request<{ access_lines: string[]; stdout_lines: string[]; error_lines?: string[] }>(
      `/api/domains/${domainId}/windows/logs`,
    ),

  getDomainFiles: (domainId: number, path = "") =>
    request<{ entries: Array<{ name: string; type: "dir" | "file"; size: number; modified_at: string }>; path?: string }>(
      `/api/domains/${domainId}/windows/files${path ? `?path=${encodeURIComponent(path)}` : ""}`,
    ),

  detachServer: (serverId: number) =>
    request<{ ok: boolean; detached: boolean; note: string }>(`/api/windows/servers/${serverId}/detach`, {
      method: "POST",
      body: "{}",
    }),

  listSites: () => request<{ sites: WindowsSiteRow[] }>("/api/windows/sites"),

  createSite: (input: {
    server_id: number;
    site_name: string;
    app_pool_name: string;
    site_kind: "static" | "aspnet_core" | "aspnet_framework" | "classic_asp";
    hostname: string;
    port: number;
    https: boolean;
    clr_version?: "" | "v4.0";
    pipeline_mode: "Integrated" | "Classic";
    enable_32bit: boolean;
    default_doc: string;
  }) => request<{ site: WindowsSiteRow }>("/api/windows/sites", { method: "POST", body: JSON.stringify(input) }),

  importSite: (input: {
    server_id: number;
    site_name: string;
    app_pool_name: string;
    physical_path: string;
    site_kind: "static" | "aspnet_core" | "aspnet_framework" | "classic_asp";
  }) => request<{ site: WindowsSiteRow }>("/api/windows/sites/import", { method: "POST", body: JSON.stringify(input) }),

  siteAction: (id: number, action: "start" | "stop" | "recycle") =>
    request<{ ok: boolean }>(`/api/windows/sites/${id}/${action}`, { method: "POST", body: "{}" }),

  detachSite: (id: number) =>
    request<{ ok: boolean; note: string }>(`/api/windows/sites/${id}`, { method: "DELETE" }),

  listMssqlInstances: () =>
    request<{ instances: WindowsMssqlInstance[]; express_limits: Record<"2022" | "2025", MssqlExpressLimit> }>("/api/windows/mssql/instances"),

  attachMssqlInstance: (input: { server_id: number; instance_name: string; trust_server_certificate: boolean }) =>
    request<{ instance: WindowsMssqlInstance }>("/api/windows/mssql/instances/attach", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listMssqlDatabases: () => request<{ databases: WindowsMssqlDatabase[] }>("/api/windows/mssql/databases"),

  createMssqlDatabase: (input: {
    instance_id: number;
    db_name: string;
    login_name: string;
    password: string;
    collation: string;
    quota_mb?: number | null;
    domain_id?: number | null;
  }) => request<{ database: WindowsMssqlDatabase }>("/api/windows/mssql/databases", { method: "POST", body: JSON.stringify(input) }),

  backupMssqlDatabase: (id: number) =>
    request<{ backup: { id: number; backup_file: string; size_bytes: number; sha256: string } }>(
      `/api/windows/mssql/databases/${id}/backup`,
      { method: "POST", body: "{}" },
    ),

  restoreVerifyBackup: (backupId: number, input: { target_db_name: string; verify_table?: string }) =>
    request<{ ok: boolean; restored_database: string; table_count: number; sample_row_count: number | null }>(
      `/api/windows/mssql/backups/${backupId}/restore-verify`,
      { method: "POST", body: JSON.stringify(input) },
    ),
};
