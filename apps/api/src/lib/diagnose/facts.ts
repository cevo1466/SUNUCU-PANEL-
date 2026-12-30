/**
 * Studio Teşhis'in ölçümleri. Kurallar yalnız bu yapıyı görür; ağa, dosyaya veya veritabanına
 * kendileri bakmaz. Böylece her kural kayıtlı örnekle, çevrimdışı sınanır.
 */
export type Vantage = "panel" | "sunucu içi" | "çözümleyici" | "yetkili ad sunucusu" | "yerel posta sunucusu" | "günlük";
export interface Measured<T> {
  at: string;
  source: string;
  vantage: Vantage;
  /** null: ölçülemedi; `reason` nedenini söyler. "Yok" ile karışmaz. */
  value: T | null;
  reason?: string;
}

export interface HttpHop {
  url: string;
  status: number;
  location: string | null;
  ms: number;
  /** Sayfanın kendisi PHP veya WordPress hatası gösteriyor mu? */
  fatal: string | null;
  /** Yönlendirme sitenin kendi adları dışına çıktı; izlenmedi. */
  external?: boolean;
  error?: string;
}
export interface SiteFacts {
  at: number;
  uid: number | null;
  vhost: { present: boolean; paused: boolean; sockets?: string[]; roots?: string[]; upstreams?: string[]; https?: boolean; names?: string[]; changed_at?: number };
  expected_socket: string | null;
  php: string | null;
  fpm_master: boolean | null;
  pools: Record<string, { exists: boolean | null; answers: boolean | null }>;
  folder: { exists: boolean; entries?: number; index?: string[]; owner?: number; mode?: string; nginx_reads?: boolean; unreadable_index?: string[]; htaccess?: boolean; wordpress?: boolean; changed_at?: number };
  errors: string[] | null;
  codes: Record<string, number> | null;
  max_children: string[] | null;
  processes: { count: number; rss_mb: number } | null;
  apache: boolean;
  waf: string;
}
export interface CertificateFacts {
  name: string;
  served: boolean;
  covers: boolean;
  names: string[];
  valid_to: string | null;
  days: number | null;
  self_signed: boolean;
  /** Güven zincirinin sorunu; ad ve süre dışındaki neden. */
  chain_error: string | null;
}
export interface DnsAnswer {
  state: "found" | "none" | "error";
  values: string[];
  error?: string;
}
export type DnsKey = "A" | "AAAA" | "CNAME" | "NS" | "MX" | "SPF" | "DMARC" | "DKIM" | "www.A" | "www.AAAA" | "www.CNAME" | "mail.A" | "DS" | "DNSKEY";
export type DnsSet = Partial<Record<DnsKey, DnsAnswer>>;
export interface MailFacts {
  at: number;
  running: Record<"postfix" | "dovecot" | "opendkim", boolean>;
  accepts_locally: boolean | null;
  waiting: Array<{ id: string; at: number; sender: string; recipient: string; queue: string; reason: string }>;
  waiting_count: number;
  failed: Array<{ at: number; direction: "in" | "out"; sender: string | null; recipient: string; relay: string; state: string; code: string; reason: string }>;
  delivered: number;
  submit_closed: string[];
}
export interface ServerFacts {
  disk: { total: number; free: number };
  inodes: { total: number; free: number };
  memory: { total: number; available: number };
  load: number;
  cpus: number;
  pressure: { cpu: number | null; memory: number | null; io: number | null };
  connections: number;
}
export interface Facts {
  domain: string;
  panel: {
    runtime_type: "static" | "php" | "proxy" | "app";
    php_version: string | null;
    ssl: boolean;
    names: string[];
    server_ips: string[];
    routing: "local" | "external";
    own_dns: boolean;
    mailboxes: number;
    remote_app: boolean;
  };
  site?: Measured<SiteFacts>;
  http?: Measured<{ http: HttpHop[]; https: HttpHop[] | null }>;
  /** Aynı anda sunucudaki başka bir site nasıl? Sorunun tek siteye mi ait olduğunu ayırır. */
  neighbour?: Measured<{ ok: boolean }>;
  certificates?: Measured<CertificateFacts[]>;
  resolver?: Measured<DnsSet>;
  authority?: Measured<DnsSet>;
  mail?: Measured<MailFacts>;
  mail_tls?: Measured<Array<{ port: number; state: string; detail: string }>>;
  mail_external?: Measured<{ mx_provider: string; ptr: { state: string; detail: string } }>;
  mailboxes?: Measured<Array<{ address: string; used_mb: number; quota_mb: number | null }>>;
  quota?: Measured<{ disk_percent: number | null; inode_percent: number | null; traffic_paused: boolean }>;
  wordpress?: Measured<{ id: number; version: string | null; error: string | null; plugins: Array<{ slug: string; name: string }>; maintenance: boolean }>;
  waf?: Measured<{ mode: string; blocked: number; last: string | null }>;
  server?: Measured<ServerFacts>;
  backup?: Measured<{ last_at: string | null }>;
  changes?: Measured<Array<{ at: string; label: string }>>;
  app_dotnet?: Measured<{
    app_name: string;
    kind: string;
    active_release: number | null;
    last_status: string | null;
    last_error: string | null;
    has_dp_keys_volume: boolean;
    forwarded_headers_enabled: boolean;
  }>;
  windows_iis?: Measured<{
    site_name: string;
    site_kind: string;
    http_status: number | null;
    substatus?: number | null;
    web_config_valid: boolean;
    web_config_error?: string | null;
    app_pool_running: boolean;
    ancm_v2_installed: boolean;
    aspnet_fx4_installed: boolean;
    iis_running?: boolean | null;
    ntfs_ok?: boolean | null;
    ntfs_error?: string | null;
    mssql_ok?: boolean | null;
    mssql_error?: string | null;
    ssl_binding_ok?: boolean | null;
    ssl_binding_error?: string | null;
    agent_reachable?: boolean | null;
    agent_error?: string | null;
  }>;
}
