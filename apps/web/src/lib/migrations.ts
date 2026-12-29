import { ApiError, request } from "./api";
import type { StepRow } from "@/components/ui/Steps";
import type { BadgeTone } from "@/components/ui/Bits";

export type MigrationPart = "files" | "databases" | "mail" | "dns" | "ssl" | "ftp" | "cron";
export type MigrationStatus = "analyzing" | "ready" | "queued" | "running" | "paused" | "ok" | "partial" | "failed" | "reverted" | "closed";
export interface SourceDomain {
  name: string;
  kind: "ana" | "ek" | "alt" | "site";
  parent: string | null;
  folders: string[];
  files: { files: number; bytes: number };
  runtime: string;
  php: string | null;
  engine: "nginx" | "apache";
  wordpress: boolean;
  aliases: Array<{ name: string; kind: "alias" | "redirect" }>;
  has_dns: boolean;
  mailboxes: Array<{ local: string; quota_mb: number | null; files: number; bytes: number; password: boolean; messages: boolean }>;
  mail_aliases: unknown[];
  ftp: Array<{ user: string; password: boolean }>;
  cron: Array<{ schedule: string; command: string }>;
  redirects: unknown[];
  certificate: { ends: string | null } | null;
}
export interface MigrationPlan {
  kind: string;
  kind_label: string;
  version: string;
  account: string;
  domains: SourceDomain[];
  databases: Array<{ engine: "mysql" | "postgres"; name: string; bytes: number; user: string | null; domain: string; password: boolean; dump: boolean }>;
  issues: Array<{ level: "manual" | "changed" | "info"; area: string; text: string; domain: string }>;
  totals: { files: number; bytes: number };
}
export interface Choices {
  owner_id: number;
  domains: Array<{ name: string; take: boolean; target: string; owner_id?: number | null; php: string | null; parts: MigrationPart[] }>;
  databases: Array<{ engine: "mysql" | "postgres"; name: string; take: boolean; as: string; user: string; domain: string }>;
  revert_on_error: boolean;
}
export interface Review { conflicts: Array<{ level: "block" | "warn"; domain: string; text: string }>; needed_bytes: number; free_bytes: number | null }
interface Created { domains: Array<{ id: number; name: string; cut_at?: string }>; databases: Array<{ engine: string; source: string; name: string; user: string }> }
export interface MigrationStep { key: string; domain: string; label: string; state: "waiting" | "running" | "ok" | "partial" | "failed" | "skipped"; text?: string; notes?: string[]; seconds?: number }
export interface Migration {
  id: number;
  kind: string | null;
  files: Array<{ name: string; bytes: number; sha256?: string }>;
  status: MigrationStatus;
  cancel: boolean;
  progress: { text: string; percent?: number } | null;
  plan: MigrationPlan | null;
  choices: Choices | null;
  steps: MigrationStep[];
  created: Created;
  error: string | null;
  actor: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}
export type MigrationRow = Pick<Migration, "id" | "kind" | "files" | "status" | "progress" | "error" | "actor" | "created_at" | "finished_at" | "created"> & { domains: number };
export interface InboxFile { name: string; bytes: number; modified_at: string }
export interface CutoverResult { applied: string[]; problems: string[]; todo: string[] }

const send = <T,>(path: string, method: string, body?: unknown) => request<T>(`/api/migrations${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
export const migrations = {
  list: () => request<{ migrations: MigrationRow[]; inbox: { folder: string; files: InboxFile[]; free_bytes: number | null }; chunk_bytes: number }>("/api/migrations"),
  read: (id: number) => request<{ migration: Migration; review: Review | null }>(`/api/migrations/${id}`),
  removeFile: (name: string) => send(`/files/${encodeURIComponent(name)}`, "DELETE"),
  analyze: (input: { files: string[]; domain?: string; sha256?: string }) => send<{ id: number }>("", "POST", input),
  save: (id: number, choices: Choices) => send<Review>(`/${id}/choices`, "PUT", choices),
  start: (id: number) => send(`/${id}/start`, "POST"),
  stop: (id: number) => send(`/${id}/stop`, "POST"),
  delta: (id: number, files: string[]) => send(`/${id}/delta`, "POST", { files }),
  revert: (id: number, password: string) => send(`/${id}/revert`, "POST", { password }),
  close: (id: number, delete_archives: boolean) => send(`/${id}/close`, "POST", { delete_archives }),
  cutover: (id: number, input: { domain: string; provider: "local" | "cloudflare" | "none"; password: string }) => send<CutoverResult>(`/${id}/cutover`, "POST", input),
};

export const ACCEPT = ".tar,.tgz,.gz,.bz2,.xz,.zst,.tzst,.zip,.sql";
const PIECE = 16 * 1024 * 1024;
/**
 * Büyük yedeği parça parça gönderir. Bağlantı koparsa birkaç kez bekleyip aynı yerden sürer; sayfa
 * kapanırsa aynı dosya yeniden seçildiğinde sunucudaki yarım kopyadan (`from`) devam edilir.
 */
export async function uploadArchive(file: File, name: string, from: number, signal: AbortSignal, onProgress: (bytes: number) => void): Promise<void> {
  let offset = from, tries = 0;
  onProgress(offset);
  while (offset < file.size) {
    try {
      const answer = await fetch(`/api/migrations/files/${encodeURIComponent(name)}?offset=${offset}`, { method: "PUT", credentials: "include", headers: { "Content-Type": "application/octet-stream" }, body: file.slice(offset, offset + PIECE), signal });
      const body = (await answer.json().catch(() => ({}))) as { bytes?: number; error?: string };
      if (answer.ok || (answer.status === 409 && body.bytes !== undefined)) offset = body.bytes!;
      else if (answer.status < 500 || answer.status === 507) throw new ApiError(body.error ?? `Yükleme durdu (${answer.status}).`, answer.status, body);
      else throw new Error(body.error);
      tries = 0;
      onProgress(offset);
    } catch (err) {
      if (signal.aborted || err instanceof ApiError || ++tries > 6) throw err instanceof ApiError || signal.aborted ? err : new ApiError("Bağlantı kesildi. Aynı dosyayı yeniden seçerseniz yükleme kaldığı yerden sürer.", 0, null);
      await new Promise((done) => setTimeout(done, 2000 * tries));
    }
  }
}
/** Sunucunun kabul ettiği dosya adı; boşluk ve Türkçe harf sadeleşir. */
export const safeName = (name: string): string => name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").replace(/[^A-Za-z0-9._@+-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(-190);

export const PART_TEXT: Record<MigrationPart, string> = { files: "Dosyalar", databases: "Veritabanları", mail: "E-posta", dns: "DNS taslağı", ssl: "SSL", ftp: "FTP hesapları", cron: "Zamanlanmış görevler" };
export const KIND_TEXT: Record<string, string> = { cpanel: "cPanel", plesk: "Plesk", directadmin: "DirectAdmin", studio: "Studio Panel", manual: "Dosya ve SQL" };
export const DOMAIN_KIND: Record<SourceDomain["kind"], string> = { ana: "Ana alan adı", ek: "Ek alan adı", alt: "Alt alan adı", site: "Site" };
export const STATUS: Record<MigrationStatus, { label: string; tone: BadgeTone }> = {
  analyzing: { label: "Yedek okunuyor", tone: "info" }, ready: { label: "Eşleme bekliyor", tone: "warn" }, queued: { label: "Sırada", tone: "info" }, running: { label: "Taşınıyor", tone: "info" }, paused: { label: "Durduruldu", tone: "warn" },
  ok: { label: "Taşındı", tone: "ok" }, partial: { label: "Eksik taşındı", tone: "warn" }, failed: { label: "Tamamlanamadı", tone: "err" }, reverted: { label: "Geri alındı", tone: "neutral" }, closed: { label: "Kapatıldı", tone: "neutral" },
};
export const isBusy = (status: MigrationStatus): boolean => status === "analyzing" || status === "queued" || status === "running";
const STATE: Record<MigrationStep["state"], StepRow["state"]> = { waiting: "pending", running: "running", ok: "done", partial: "partial", failed: "failed", skipped: "skipped" };
export const stepRows = (steps: MigrationStep[]): StepRow[] => steps.map((step) => ({ name: step.label, state: STATE[step.state], detail: [step.text, ...(step.notes ?? [])].filter(Boolean).join(" · ") || null }));
