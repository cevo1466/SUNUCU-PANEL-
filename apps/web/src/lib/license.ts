import { request } from "./api";

export type Provider = "none" | "local" | "test";
export interface Entitlements { label: string; max_accounts: number | null; max_domains: number | null; valid_until: string | null }
export interface BillingEvent { id: number; direction: "in" | "out"; external_id: string; kind: string; status: string; attempts: number; error: string | null; created_at: string; handled_at: string | null; username: string | null }
export interface License {
  provider: Provider; entitlements: Entitlements; checked_at: string | null; ok_at: string | null; error: string | null;
  providers: Record<Provider, string>; used: { accounts: number; domains: number }; events: BillingEvent[]; inbound: Record<string, string>;
  test: { down: boolean; remote: Entitlements } | null; problems: { accounts: string | null; domains: string | null };
}
const send = <T,>(path: string, method: string, body?: unknown) => request<T>(`/api/entitlements${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
export const license = {
  read: () => request<License>("/api/entitlements"),
  save: (provider: Provider, entitlements?: Entitlements) => send<License>("", "PUT", { provider, ...(provider === "local" && entitlements ? { entitlements } : {}) }),
  check: () => send<License>("/check", "POST"),
  test: (remote: Entitlements, down: boolean) => send<License>("/test", "PUT", { remote, down }),
  event: (input: { id: string; kind: string; user_id: number; months: number }) => send<{ duplicate: boolean; status: string; error: string | null }>("/test/events", "POST", input),
  retry: (id: number) => send<unknown>(`/events/${id}/retry`, "POST"),
};
