import { request } from "./api";
import type { Delivery } from "./mail-server";

export type FilterCondition =
  | { field: "from" | "to" | "subject" | "header" | "body"; header?: string; op: "contains" | "not_contains" | "is" | "starts" | "ends"; value: string }
  | { field: "size"; op: "over" | "under"; value: number };
export type FilterAction = { type: "move" | "copy"; folder: string } | { type: "forward"; address: string } | { type: "read" | "flag" | "discard" };
export interface MailFilter { name: string; enabled: boolean; match: "all" | "any"; conditions: FilterCondition[]; action: FilterAction; stop: boolean }
export interface Vacation { enabled: boolean; subject: string; message: string; from: string | null; until: string | null; interval_days: number }
export interface AccountRules { forward: string[]; keep_copy: boolean; vacation: Vacation | null; filters: MailFilter[] }
export interface DomainFilters { spam: "inbox" | "junk"; filters: MailFilter[] }
export interface RuledAccount { id: number; address: string; rules: AccountRules }
export interface MailAlias { id: number; local_part: string; targets: string[]; enabled: boolean }
export interface MailRules { routing: "local" | "external"; filters: DomainFilters; accounts: RuledAccount[]; aliases: MailAlias[] }
export interface PlannedRecord { key: string; type: "MX" | "TXT" | "A"; name: string; current: string[]; wanted: string | null; action: "ok" | "add" | "change" | "keep" | "unknown"; note: string }
export interface MailRouting {
  routing: "local" | "external";
  mx: { provider: string; hosts: string[]; label: string; error?: string };
  warning: string | null;
  suggested: "local" | "external" | null;
  records: PlannedRecord[];
}
export interface ClientSettings { host: string; imap: Endpoint; pop3: Endpoint; smtp: Endpoint; smtp_starttls: Endpoint }
interface Endpoint { port: number; security: string }
export interface Waiting { id: string; at: number; sender: string; recipient: string; queue: string; reason: string }
export interface ImapSource { host: string; port: number; security: "tls" | "starttls"; verify: boolean; username: string; password: string }
export interface ImapFolder { source: string; target: string; messages: number; selected: boolean }
export interface MailImport {
  id: string; address: string; host: string; username: string; since: string | null; created_at: string;
  status: { state: "running" | "done" | "stopped" | "failed" | "unknown"; phase?: string | null; copied?: number; skipped?: number; failed?: number; total?: number; error?: string | null };
}
/** Kayıt durur ama posta servisi yeni kuralı alamamış olabilir; bu ayrı söylenir. */
export interface Applied { reload: { applied: boolean; error?: string } }

const send = <T,>(path: string, method: string, body?: unknown) => request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const at = (id: number) => `/api/domains/${id}/mail`;
export const mailRules = {
  read: (id: number) => request<MailRules>(`${at(id)}/rules`),
  saveAccount: (id: number, account: number, rules: AccountRules) => send<Applied>(`${at(id)}/${account}/rules`, "PUT", rules),
  saveFilters: (id: number, filters: DomainFilters) => send<Applied>(`${at(id)}/filters`, "PUT", filters),
  saveAlias: (id: number, alias: Omit<MailAlias, "id">, existing?: number) => send<Applied>(`${at(id)}/aliases${existing ? `/${existing}` : ""}`, existing ? "PUT" : "POST", alias),
  removeAlias: (id: number, alias: number) => send<Applied>(`${at(id)}/aliases/${alias}`, "DELETE"),
  routing: (id: number, shown?: "local" | "external") => request<MailRouting>(`${at(id)}/routing${shown ? `?routing=${shown}` : ""}`),
  setRouting: (id: number, routing: "local" | "external", confirm: boolean) => send<Applied>(`${at(id)}/routing`, "PUT", { routing, confirm }),
  trace: (id: number, address: string) => request<{ waiting: Waiting[]; deliveries: Delivery[] }>(`${at(id)}/trace${address ? `?address=${encodeURIComponent(address)}` : ""}`),
  client: (id: number) => request<ClientSettings>(`${at(id)}/client-settings`),
  checkSource: (id: number, source: ImapSource) => send<{ folders: ImapFolder[]; total: number }>(`${at(id)}/imports/check`, "POST", source),
  imports: (id: number) => request<{ imports: MailImport[] }>(`${at(id)}/imports`),
  startImport: (id: number, input: ImapSource & { account_id: number; folders: Array<{ source: string; target: string }>; since: string | null }) => send<{ id: string }>(`${at(id)}/imports`, "POST", input),
  resumeImport: (id: number, job: string, password: string) => send<unknown>(`${at(id)}/imports/${job}/resume`, "POST", { password }),
  stopImport: (id: number, job: string) => send<unknown>(`${at(id)}/imports/${job}/stop`, "POST"),
  forgetImport: (id: number, job: string) => send<unknown>(`${at(id)}/imports/${job}`, "DELETE"),
};

export const emptyFilter = (): MailFilter => ({ name: "", enabled: true, match: "all", conditions: [{ field: "from", op: "contains", value: "" }], action: { type: "move", folder: "Junk" }, stop: true });
export const FIELD_TEXT: Record<FilterCondition["field"], string> = { from: "Gönderen", to: "Alıcı", subject: "Konu", header: "Başlık satırı", body: "İleti metni", size: "Boyut (MB)" };
export const OP_TEXT = { contains: "içeriyorsa", not_contains: "içermiyorsa", is: "aynısıysa", starts: "ile başlıyorsa", ends: "ile bitiyorsa", over: "büyükse", under: "küçükse" } as const;
export const ACTION_TEXT: Record<FilterAction["type"], string> = { move: "Klasöre taşı", copy: "Klasöre kopyala", forward: "Adrese yönlendir", read: "Okundu işaretle", flag: "Yıldızla", discard: "Sil" };
/** Kuralı tek cümleyle anlatır; listede açmadan okunur. */
export function describeFilter(filter: MailFilter): string {
  const parts = filter.conditions.map((item) => `${FIELD_TEXT[item.field]}${item.field === "header" ? ` (${item.header})` : ""} "${item.value}" ${OP_TEXT[item.op]}`);
  const action = filter.action.type === "move" || filter.action.type === "copy" ? `${ACTION_TEXT[filter.action.type]}: ${filter.action.folder}` : filter.action.type === "forward" ? `${ACTION_TEXT.forward}: ${filter.action.address}` : ACTION_TEXT[filter.action.type];
  return `${parts.join(filter.match === "all" ? " ve " : " veya ")} → ${action}`;
}
/** Virgül, boşluk veya satırla ayrılmış adresler. */
export const splitAddresses = (text: string): string[] => [...new Set(text.split(/[\s,;]+/).map((item) => item.trim().toLowerCase()).filter(Boolean))];
export const looksLikeAddress = (text: string): boolean => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(text);
