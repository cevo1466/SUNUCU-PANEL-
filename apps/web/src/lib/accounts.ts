import { request, type HostingPlan, type MemberArea, type PlanLimits, type PlanUsageCounts, type UsageLevel } from "./api";
import type { BadgeTone } from "@/components/ui/Bits";

export type Term = { state: "none" } | { state: "active" | "soon" | "grace" | "over"; days: number };
export type EffectKey = "web" | "mail" | "ftp" | "cron" | "apps" | "panel";
export type Effects = Record<EffectKey, string>;
export type EffectTexts = Record<EffectKey, { label: string } & Record<string, string>>;
export interface Subscription {
  overrides: Partial<Record<keyof PlanLimits, number | null>>;
  renews_at: string | null; period_months: number | null; grace_days: number; notice_days: number; on_expiry: "notify" | "suspend"; note: string;
  suspended_at: string | null; suspend_reason: "manual" | "expired" | null; suspend_note: string; suspended_by_admin: boolean; effects: Effects | null;
}
export interface AccountEvent { id: number; at: string; actor: string; kind: string; detail: Record<string, unknown> }
export interface AccountDetail {
  customer: { id: number; email: string; username: string; role: "customer" | "reseller" };
  subscription: Subscription; term: Term; plan: HostingPlan | null; base_plan: HostingPlan | null; usage: PlanUsageCounts; over: string[];
  events: AccountEvent[]; overridable: Array<keyof PlanLimits>; effects: EffectTexts;
}
export interface SuspensionPreview {
  effects: Effects; choices: EffectTexts;
  rows: Array<{ key: EffectKey; label: string; choice: string; changes: boolean; text: string; affected: number | null; already_closed: number | null; unit: string }>;
  untouched: Array<{ key: string; label: string; text: string }>;
  domains: Array<{ name: string; open: boolean }>;
}
export interface ReportAccount {
  id: number; username: string; email: string; role: "customer" | "reseller"; reseller: string | null; plan: string | null; domains: number; created_at: string;
  usage: { bytes: number; disk_limit: number | null; disk_level: UsageLevel; inodes: number; traffic: number; traffic_limit: number | null; traffic_level: UsageLevel; paused: boolean } | null;
  term: Term; renews_at: string | null; suspended_at: string | null; suspend_reason: "manual" | "expired" | null;
}
export interface AccountsReport { accounts: ReportAccount[]; summary: { total: number; suspended: number; renewing: number; overdue: number; near_limit: number; domains: number; bytes: number } }
export interface MemberScope { areas: Partial<Record<MemberArea, "read" | "write">>; domains: number[] | null }
export interface Member { id: number; username: string; email: string; scope: MemberScope; created_at: string; two_factor: boolean; last_seen_at: string | null }
export interface MemberList { members: Member[]; areas: Record<MemberArea, string>; domains: Array<{ id: number; domain_name: string }> }
export interface Credentials { email: string; password: string }
export interface LimitUsage {
  cpu_usec: number; throttled: number; memory: number | null; memory_peak: number | null; oom_kills: number;
  processes: number | null; refused_processes: number; read_bytes: number; written_bytes: number;
}
export interface LimitStatus {
  at: number; enforced: boolean; reason: string | null; io_enforced: boolean; io_reason: string | null;
  accounts: Record<string, LimitUsage>;
  limits: Record<string, { id: number; cpu: number | null; memory_mb: number | null; processes: number | null; io_mbps: number | null; sites: string[] }>;
  sites: Record<string, { connections?: number; entry?: number }>;
  limited_sites: string[];
  failed?: string[];
}

const send = <T,>(path: string, method: string, body?: unknown) => request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const at = (id: number) => `/api/customers/${id}`;
export type SubscriptionInput = Pick<Subscription, "renews_at" | "period_months" | "grace_days" | "notice_days" | "on_expiry" | "note"> & { overrides?: Subscription["overrides"] };
export const accounts = {
  report: () => request<AccountsReport>("/api/reports/accounts"),
  limits: () => request<LimitStatus>("/api/limits"),
  read: (id: number) => request<AccountDetail>(`${at(id)}/subscription`),
  save: (id: number, input: SubscriptionInput) => send<unknown>(`${at(id)}/subscription`, "PUT", input),
  renew: (id: number, months: number) => send<{ renews_at: string; resumed: boolean; problems: string[] }>(`${at(id)}/subscription/renew`, "POST", { months }),
  previewPlan: (id: number, plan: number | null) => request<{ over: string[]; overrides: string[] }>(`${at(id)}/plan/preview${plan ? `?plan_id=${plan}` : ""}`),
  previewSuspension: (id: number, effects?: Effects) => send<SuspensionPreview>(`${at(id)}/suspension/preview`, "POST", effects ? { effects } : {}),
  suspend: (id: number, effects: Effects, note: string) => send<{ problems: string[] }>(`${at(id)}/suspension`, "POST", { effects, note }),
  resume: (id: number) => send<{ problems: string[] }>(`${at(id)}/suspension`, "DELETE"),
};
export const members = {
  list: () => request<MemberList>("/api/account/members"),
  add: (input: { username: string; email: string; confirm_password: string; password?: string; scope: MemberScope }) => send<Credentials>("/api/account/members", "POST", input),
  save: (id: number, scope: MemberScope) => send<unknown>(`/api/account/members/${id}`, "PUT", { scope }),
  reset: (id: number, confirm_password: string) => send<Credentials>(`/api/account/members/${id}/reset`, "POST", { confirm_password }),
  remove: (id: number) => send<unknown>(`/api/account/members/${id}`, "DELETE"),
};

/** Aboneliğin tek bakışta durumu; askı her şeyden önce gelir. */
export function termBadge(term: Term, suspended: boolean): { text: string; tone: BadgeTone } {
  if (suspended) return { text: "Askıda", tone: "err" };
  if (term.state === "none") return { text: "Süresiz", tone: "neutral" };
  if (term.state === "active") return { text: "Açık", tone: "ok" };
  if (term.state === "soon") return { text: term.days === 0 ? "Bugün yenilenecek" : `${term.days} gün kaldı`, tone: "warn" };
  if (term.state === "grace") return { text: `Ek süre: ${term.days} gün`, tone: "warn" };
  return { text: `${term.days} gün gecikti`, tone: "err" };
}
export const EVENT_TEXT: Record<string, string> = { settings: "Abonelik ayarı değişti", renew: "Abonelik yenilendi", suspend: "Hesap askıya alındı", resume: "Askı kaldırıldı", plan: "Paket değişti", notice: "Süre uyarısı gönderildi", payment: "Ödeme bildirimi", cancel: "İptal bildirimi" };
