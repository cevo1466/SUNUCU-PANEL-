import { request, type DnsRecord } from "./api";

export const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "SRV", "CAA", "NS"] as const;

export type NewDnsRecord = Pick<DnsRecord, "record_type" | "name" | "content" | "ttl"> & Partial<Pick<DnsRecord, "id" | "priority" | "weight" | "port" | "proxied">>;
export interface DnsChange {
  before: DnsRecord | null;
  after: NewDnsRecord | null;
}
export type DnsChangeRequest =
  | { kind: "ttl"; ids: number[]; ttl: number }
  | { kind: "content"; ids: number[]; from: string; to: string }
  | { kind: "delete"; ids: number[] }
  | { kind: "template"; template: string }
  | { kind: "import"; zone: string; replace: boolean }
  | { kind: "undo"; id: number };
export interface DnsPreview {
  changes: DnsChange[];
  warnings: string[];
  revision: string;
}
export interface DnsHistoryEntry {
  id: number;
  at: string;
  changes: DnsChange[];
}
export interface TemplateRecord {
  record_type: DnsRecord["record_type"];
  name: string;
  content: string;
  ttl?: number;
  priority?: number;
  weight?: number;
  port?: number;
}
export interface DnsTemplate {
  id: string;
  name: string;
  builtin: boolean;
  note?: string;
  records: TemplateRecord[];
}

const post = <T,>(path: string, body: unknown, method = "POST") => request<T>(path, { method, body: JSON.stringify(body) });

export const dnsChanges = {
  preview: (domain: number, change: DnsChangeRequest) => post<DnsPreview>(`/api/domains/${domain}/dns/changes/preview`, change),
  apply: (domain: number, change: DnsChangeRequest, revision: string) => post<{ applied: number; failed: Array<{ record: string; error: string }> }>(`/api/domains/${domain}/dns/changes`, { ...change, revision }),
  history: (domain: number, before?: number) => request<{ entries: DnsHistoryEntry[] }>(`/api/domains/${domain}/dns/history${before ? `?before=${before}` : ""}`),
  exportZone: (domain: number) => request<{ name: string; zone: string }>(`/api/domains/${domain}/dns/export`),
};
export const dnsTemplates = {
  list: () => request<{ templates: DnsTemplate[] }>("/api/dns/templates"),
  save: (name: string, records: TemplateRecord[]) => post("/api/dns/templates", { name, records }),
  remove: (id: string) => request(`/api/dns/templates/${id}`, { method: "DELETE" }),
};

/** off: DNSSEC kapalı · stale: kapalı ama üst bölgede DS duruyor · unknown: üst bölge sorgulanamadı */
export type DnssecChain = "off" | "stale" | "unknown" | "waiting" | "partial" | "mismatch" | "complete";
export interface DnsZone {
  domain: string;
  deployed: true;
  serial: number | null;
  parent_reachable: boolean;
  servers: Array<{ name: string; ip: string | null; serial: number | null; delegated: boolean | null; published: boolean }>;
  secondaries: Array<{ name: string; ip: string; serial: number | null }>;
  dnssec: {
    enabled: boolean;
    chain: DnssecChain;
    parent_ds: string[];
    /** ready_at: DS kaydının eklenebileceği an (saniye). */
    keys: Array<{ tag: number; ds: string; ready_at: number | null; retiring: boolean; at_parent: boolean | null }>;
  };
}
export interface DnsServer {
  role: "single" | "primary" | "secondary";
  running: boolean;
  server_ip: string | null;
  zones: Array<{ domain: string; dnssec: boolean }>;
  secondaries: Array<{ name: string; ip: string; reachable: boolean; in_sync: number; total: number; behind: string[]; unlisted: number }>;
  primary_ip: string | null;
  primary_reachable?: boolean;
  received: Array<{ domain: string; serial: number | null }>;
}
export const dnsServer = {
  status: () => request<DnsServer>("/api/dns-server"),
  zone: (domain: number) => request<DnsZone | { domain: string; deployed: false }>(`/api/dns-server/zones/${domain}`),
  dnssec: (domain: number, action: "enable" | "disable" | "rollover", password: string) => post(`/api/dns-server/zones/${domain}/dnssec`, { action, password }),
  secondaries: (secondaries: Array<{ name: string; ip: string }>, password: string) => post("/api/dns-server/secondaries", { secondaries, password }, "PUT"),
  pairing: (password: string) => post<{ code: string }>("/api/dns-server/pairing", { password }),
  join: (code: string, password: string) => post("/api/dns-server/join", { code, password }),
  leave: (password: string) => post("/api/dns-server/leave", { password }),
  republish: () => post<{ applied: number; failed: Array<{ domain: string; error: string }> }>("/api/dns-server/republish", {}),
};

type AnyRecord = Pick<DnsRecord, "record_type" | "content"> & { priority?: number | null; weight?: number | null; port?: number | null };
/** Kaydın bölge dosyasındaki gibi okunan değeri. */
export function recordValue(record: AnyRecord): string {
  if (record.record_type === "SRV") return `${record.priority ?? 0} ${record.weight ?? 0} ${record.port ?? 0} ${record.content}`;
  return record.record_type === "MX" ? `${record.priority ?? 0} ${record.content}` : record.content;
}

/** Şablon satırı: "MX @ 10 posta.{domain}". Süre yazılmaz, 3600 kullanılır. */
export function parseTemplateLines(text: string): TemplateRecord[] {
  return text.split("\n").map((line) => line.trim()).filter(Boolean).map((line, index) => {
    const [, type, name, rest] = /^(\S+)\s+(\S+)\s+(.+)$/.exec(line) ?? [];
    const record_type = type?.toUpperCase() as DnsRecord["record_type"];
    if (!rest || !RECORD_TYPES.includes(record_type)) throw new Error(`${index + 1}. satır okunamadı. Biçim: tür, ad, değer.`);
    const numbers = record_type === "MX" ? 1 : record_type === "SRV" ? 3 : 0;
    const parts = rest.split(/\s+/);
    if (numbers && (parts.length !== numbers + 1 || parts.slice(0, numbers).some((part) => !/^\d+$/.test(part)))) {
      throw new Error(`${index + 1}. satırda ${record_type === "MX" ? "önce öncelik, sonra sunucu adı" : "öncelik, ağırlık, port ve sunucu adı"} olmalı.`);
    }
    const [priority, weight, port] = parts.slice(0, numbers).map(Number);
    return { record_type, name, content: numbers ? parts[numbers] : rest, ...(numbers && { priority }), ...(numbers === 3 && { weight, port }) };
  });
}
export const templateLines = (records: TemplateRecord[]) => records.map((record) => `${record.record_type} ${record.name} ${recordValue(record)}`).join("\n");
