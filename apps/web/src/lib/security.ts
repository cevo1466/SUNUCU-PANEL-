import { request } from "./api";

export interface PendingChange {
  token: string;
  /** Yanıt üretildiği anda kalan saniye; saat farkından etkilenmez. */
  seconds: number;
  summary: string;
  actor: string;
}

export interface AddressRow {
  id: string;
  address: string;
  note: string;
  created_at: number;
  actor: string;
  expires_at?: number | null;
}

export type PortAccess = "open" | "limited" | "closed";

export interface PortRow {
  id: string;
  protocol: "tcp" | "udp";
  port: string;
  access: PortAccess;
  sources: string[];
  /** Eski kurallarda bulunmaz. */
  countries?: string[];
  note: string;
  created_at: number;
  actor: string;
}

export interface FirewallStatus {
  revision: number;
  enabled: boolean;
  active: boolean;
  strict: boolean;
  blocks: AddressRow[];
  trusted: AddressRow[];
  ports: PortRow[];
  pending: PendingChange | null;
  counters: { blocked_addresses?: number; closed_ports?: number };
  listening: Array<{ protocol: "tcp" | "udp"; port: number; process: string; addresses: string[] }>;
  ssh_ports: string[];
  ssh_peers: string[];
  hosting: Array<{ protocol: "tcp" | "udp"; port: string; label: string }>;
  others: Array<{ name: string; active: boolean; detail: string; rules: string[] }>;
  history: Array<{ revision: number; at: number; actor: string; ip: string; summary: string; restorable: boolean }>;
}

export type FirewallChange =
  | { kind: "enable" | "disable" }
  | { kind: "strict"; data: { on: boolean } }
  | { kind: "block_add"; data: { address: string; note?: string; minutes?: number | null } }
  | { kind: "trust_add"; data: { address: string; note?: string } }
  | { kind: "block_remove" | "trust_remove" | "port_remove"; data: { id: string } }
  | {
      kind: "port_set";
      data: { protocol: "tcp" | "udp"; port: string; access: PortAccess; sources?: string[]; countries?: string[]; note?: string };
    }
  | { kind: "import"; data: { rules: Record<string, unknown> } }
  | { kind: "revert"; data: { revision: number } };

export interface FirewallPreview {
  summary: string;
  warnings: string[];
  needs_confirm: boolean;
  revision: number;
  before: string;
  after: string;
}

export interface Ban {
  address: string;
  since: number;
  until: number | null;
}

export interface JailSettings {
  enabled: boolean;
  maxretry: number;
  findtime: number;
  bantime: number;
}

export interface Jail extends JailSettings {
  name: string;
  label: string;
  active: boolean;
  failed_now: number | null;
  failed_total: number | null;
  banned_total: number | null;
  banned: Ban[];
  unenforced: string[];
}

export interface GuardJob {
  name: string | null;
  state: "idle" | "running" | "done" | "failed";
  message: string;
}

export interface Fail2banStatus {
  installed: boolean;
  running: boolean;
  managed: boolean;
  version: string | null;
  jails: Jail[];
  other_jails: Array<{ name: string; banned: Ban[] }>;
  job?: GuardJob;
}

export type SecurityOverview =
  | { installed: false }
  | {
      installed: true;
      firewall: { enabled: boolean; active: boolean; strict: boolean; blocks: number; pending: PendingChange | null };
      fail2ban: Fail2banStatus;
      logins: Array<{ at: number; kind: string; address: string; site: string }>;
      job: GuardJob;
    };

export interface AccessPolicy {
  /** only: seçilen ülkeler ve izinli adresler; except: seçilen ülkeler dışındakiler. */
  countries: "any" | "only" | "except";
  codes: string[];
  allow: string[];
  deny: string[];
}
export interface AccessStatus {
  geo: { month: string; at: number; ranges: number } | null;
  panel: AccessPolicy | null;
  sites: Array<{ domain: string; policy: AccessPolicy | null }>;
}
export interface AccessStats {
  since: string | null;
  sites: Record<string, number>;
  top: Array<{ domain: string; ip: string; count: number; country: string }>;
}

export interface SecurityEvent {
  id: number;
  label: string;
  /** 0 bilgilendirme, 1 düşük, 2 orta, 3 yüksek, 4 kritik */
  level: 0 | 1 | 2 | 3 | 4;
  /** Süren durum: elle kapatılamaz, nedeni giderilince kapanır. */
  ongoing: boolean;
  domain: string | null;
  subject: string | null;
  detail: string;
  impact: string;
  advice: string;
  href: string;
  count: number;
  first_at: string;
  last_at: string;
  seen_at: string | null;
  closed_at: string | null;
  history: Array<{ at: string; actor: string; text: string }>;
}
export interface SecurityEvents {
  events: SecurityEvent[];
  failed: Array<{ label: string; error: string }>;
  checked_at: string | null;
  notify_level: number | null;
  telegram: boolean;
}

export interface TerminalStatus {
  /** Yalnız sunucuda root ile açılır. */
  enabled: boolean;
  active: boolean;
  user: string;
  lifetime: number;
  idle: number;
  two_factor: boolean;
  secure: boolean;
}

export interface SshStatus {
  running: boolean;
  settings: Record<string, string | null>;
  ports: string[];
  sessions: Array<{ id: string; user: string; address: string; tty: string; since: string; state: string }>;
  history: {
    available: boolean;
    logins: Array<{ at: number; method: string; user: string; address: string }>;
    failures: Array<{ address: string; count: number; last: number }>;
    failed_total: number;
  };
  accounts: string[];
  keys: Array<{ user: string; label: string; options: boolean; bits: number; fingerprint: string; type: string }>;
}

export type WafMode = "off" | "monitor" | "block";
export interface WafException {
  rule: string;
  path: string;
}
export interface WafSite {
  domain: string;
  mode: WafMode;
  exceptions: WafException[];
  undo: boolean;
  caught: number;
}
export interface WafEvent {
  id: string;
  at: string | null;
  domain: string;
  address: string;
  method: string;
  path: string;
  blocked: boolean;
  rules: Array<{ id: string; message: string; kind: string; match: string }>;
}
export interface WafStatus {
  enabled: boolean;
  installed: boolean;
  outdated: boolean;
  crs: string;
  job: { state: "running" | "done" | "failed"; error: string } | null;
  sites: WafSite[];
  events: WafEvent[];
}

export interface ScanSchedule {
  every: "off" | "daily" | "weekly";
  hour: number;
}
/** Zamanlar saniye cinsindendir. */
export interface ScanReport {
  id: string;
  at: number;
  seconds: number;
  target: string;
  path: string;
  scanned: number;
  unchecked: number;
  warning: string;
  findings: number;
}
export interface ScanFinding {
  domain: string;
  path: string;
  signature: string;
  quarantined?: string;
}
export interface QuarantinedFile {
  id: string;
  at: number;
  domain: string;
  path: string;
  signature: string;
  size: number;
}
export interface ScanStatus {
  ready: boolean;
  signatures_at: number | null;
  memory: { available_mb: number; needed_mb: number };
  job: { state: "running" | "done" | "failed"; kind: "scan" | "update"; step: string; error: string; target: string } | null;
  schedule: ScanSchedule;
  reports: ScanReport[];
  quarantine: QuarantinedFile[];
}

const send = <T>(path: string, body: unknown = {}, method = "POST") =>
  request<T>(`/api/security/${path}`, { method, body: JSON.stringify(body) });

export const security = {
  overview: () => request<SecurityOverview>("/api/security/overview"),
  firewall: () => request<FirewallStatus>("/api/security/firewall"),
  exportRules: () => request<Record<string, unknown>>("/api/security/firewall/export"),
  preview: (change: FirewallChange) => send<FirewallPreview>("firewall/preview", { change }),
  apply: (change: FirewallChange, revision: number, password?: string) =>
    send<{ summary: string; pending: PendingChange | null }>("firewall/apply", { change, revision, password }),
  confirm: (token: string) => send("firewall/confirm", { token }),
  rollback: () => send("firewall/rollback"),
  fail2ban: () => request<Fail2banStatus>("/api/security/fail2ban"),
  installFail2ban: () => send("fail2ban/install"),
  saveJail: (name: string, input: JailSettings) => send(`fail2ban/jails/${name}`, input, "PUT"),
  ban: (name: string, address: string) => send("fail2ban/ban", { name, address }),
  unban: (name: string, address: string) => send("fail2ban/unban", { name, address }),
  waf: () => request<WafStatus>("/api/security/waf"),
  installWaf: () => send("waf/install"),
  removeWaf: (password: string) => send("waf/remove", { password }),
  saveWafSite: (domain: string, input: { mode: WafMode; exceptions: WafException[] }) => send(`waf/sites/${encodeURIComponent(domain)}`, input, "PUT"),
  undoWafSite: (domain: string) => send(`waf/sites/${encodeURIComponent(domain)}/undo`),
  scan: () => request<ScanStatus>("/api/security/scan"),
  scanReport: (id: string) => request<Omit<ScanReport, "findings"> & { findings: ScanFinding[] }>(`/api/security/scan/reports/${id}`),
  startScan: (domain: string | null, path = "") => send("scan/start", { domain, path }),
  cancelScan: () => send("scan/cancel"),
  updateSignatures: () => send("scan/signatures"),
  saveScanSchedule: (input: ScanSchedule) => send("scan/schedule", input, "PUT"),
  removeScanner: () => send("scan/remove"),
  quarantine: (report: string, index: number) => send("scan/quarantine", { report, index }),
  restoreFile: (id: string) => send("scan/restore", { id }),
  purgeFile: (id: string, password: string) => send("scan/purge", { id, password }),
  ssh: () => request<SshStatus>("/api/security/ssh"),
  addKey: (input: { user: string; key: string; label?: string; password: string }) => send("ssh/keys", input),
  removeKey: (input: { user: string; fingerprint: string; password: string }) => send("ssh/keys/remove", input),
  closeSession: (id: string) => send("ssh/sessions/close", { id }),
  events: () => request<SecurityEvents>("/api/security/events"),
  refreshEvents: () => send("events/refresh"),
  changeEvent: (id: number, action: "seen" | "close") => send("events/change", { id, action }),
  saveNotifyLevel: (notify_level: number | null) => send("events/settings", { notify_level }, "PUT"),
  access: () => request<AccessStatus>("/api/security/access"),
  accessStats: () => request<AccessStats>("/api/security/access/stats"),
  testAccess: (policy: AccessPolicy, ip: string) => send<{ allowed: boolean; country: string }>("access/test", { policy, ip }),
  saveSiteAccess: (domain: string, policy: AccessPolicy | null) => send("access/site", { domain, policy }),
  savePanelAccess: (policy: AccessPolicy | null, password: string) => send("access/panel", { policy, password }),
  updateCountries: () => send("access/update"),
  terminal: () => request<TerminalStatus>("/api/security/terminal"),
  startTerminal: (input: { password: string; code: string; cols: number; rows: number }) => send<{ id: string; seconds_left: number }>("terminal/start", input),
  readTerminal: (id: string, after: number, signal: AbortSignal) => request<{ data: string; next: number; closed: boolean; seconds_left: number }>(`/api/security/terminal/output?id=${id}&after=${after}`, { signal }),
  writeTerminal: (id: string, data: string) => send("terminal/input", { id, data }),
  resizeTerminal: (id: string, cols: number, rows: number) => send("terminal/resize", { id, cols, rows }),
  stopTerminal: () => send("terminal/stop", {}),
};

const inRange = (port: string, value: number) => {
  const [first, last] = port.split("-").map(Number);
  return value >= first && value <= (last ?? first);
};

/** Dinleyen bir portun güvenlik duvarındaki durumu. `rule` yoksa genel ayar geçerlidir. */
export function portAccess(status: FirewallStatus, protocol: "tcp" | "udp", port: number): { access: PortAccess; rule?: PortRow } {
  if (!status.enabled) return { access: "open" };
  const rule = status.ports.find((row) => row.protocol === protocol && inRange(row.port, port));
  if (rule) return { access: rule.access, rule };
  if (!status.strict) return { access: "open" };
  const needed =
    status.hosting.some((row) => row.protocol === protocol && inRange(row.port, port)) ||
    (protocol === "tcp" && status.ssh_ports.includes(String(port)));
  return { access: needed ? "open" : "closed" };
}

/** Her kuralda aynı olan çerçeve satırları; farkı okumayı zorlaştırır. */
const NOISE = /^(delete )?table |^counter \w+ \{|^(set|chain) |^type \w+_addr$|^flags |^auto-merge$|^\}$/;

/** İki kural metni arasındaki satır farkı; sıradan bağımsızdır. */
export function ruleDiff(before: string, after: string): Array<{ sign: "+" | "-"; text: string }> {
  const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter((line) => line && !NOISE.test(line));
  const rest = lines(after);
  const removed = lines(before).filter((line) => {
    const index = rest.indexOf(line);
    if (index < 0) return true;
    rest.splice(index, 1);
    return false;
  });
  return [...removed.map((text) => ({ sign: "-" as const, text })), ...rest.map((text) => ({ sign: "+" as const, text }))];
}

const PERIODS: Array<[number, string]> = [
  [86_400, "gün"],
  [3_600, "saat"],
  [60, "dakika"],
];

/** 3600 → "1 saat". Tam bölünmeyen süre dakika olarak yazılır. */
export function periodText(seconds: number): string {
  for (const [size, name] of PERIODS) if (seconds >= size && seconds % size === 0) return `${seconds / size} ${name}`;
  return `${Math.max(1, Math.round(seconds / 60))} dakika`;
}
