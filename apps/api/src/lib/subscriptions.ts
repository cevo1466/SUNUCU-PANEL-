import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AppRow } from "./apps.js";
import { panelName } from "./branding.js";
import { emit } from "./entitlements.js";
import { isNginxDeployed, isPublishPaused } from "./domain.js";
import { applyPureFtpdReload, writePureFtpdPasswd } from "./ftp.js";
import { applyMailReload, writeDovecotUsers } from "./mail.js";
import { syncDomain } from "./node-publishing.js";
import { env } from "../env.js";
import { rootArgs } from "./root.js";
import { callTargetAgent } from "./servers.js";
import { formatAlertCard, sendTelegramMessage } from "./telegram.js";

/**
 * Abonelik ve askıya alma.
 *
 * Askı hiçbir kaydın "açık/kapalı" durumunu değiştirmez: FTP, posta ve cron ayarı üretilirken hesabın askıda olup
 * olmadığına ayrıca bakılır. Böylece askı kalkınca her şey kendiliğinden önceki haline döner, müşterinin önceden
 * kapattığı servis açılmaz. Durumu dosyada veya başka bir serviste yaşayan iki şey (yayın ve uygulama) için askının
 * kendi yaptığı değişiklik ayrıca işaretlenir ve yalnız o geri alınır. Hiçbir veri silinmez.
 */
const execFileAsync = promisify(execFile);
type Db = Pool | PoolClient;

export class SubscriptionError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// --- Etki tablosu --------------------------------------------------------------

export const effectsSchema = z.object({
  web: z.enum(["open", "closed"]).default("closed"),
  mail: z.enum(["open", "no_send", "closed"]).default("no_send"),
  ftp: z.enum(["open", "closed"]).default("closed"),
  cron: z.enum(["open", "closed"]).default("closed"),
  apps: z.enum(["open", "closed"]).default("closed"),
  panel: z.enum(["readonly", "closed"]).default("readonly"),
}).strict();
export type Effects = z.infer<typeof effectsSchema>;
export const DEFAULT_EFFECTS: Effects = effectsSchema.parse({});

/** Arayüzün gösterdiği açıklama; davranışın kendisi aşağıdaki işlevlerdedir. */
export const EFFECT_TEXTS = {
  web: { label: "Web siteleri", open: "Yayında kalır.", closed: "Ziyaretçi “yayın durduruldu” sayfasını görür (503). Dosyalar ve sertifikalar yerinde kalır." },
  mail: {
    label: "E-posta",
    open: "Etkilenmez.",
    no_send: "Gelen posta alınmaya ve okunmaya devam eder; gönderim kapanır.",
    closed: "Posta kutusuna giriş ve gönderim kapanır. Gelen posta kaybolmaz, kutuda birikir.",
  },
  ftp: { label: "FTP", open: "Etkilenmez.", closed: "FTP hesaplarıyla giriş kapanır, açık bağlantılar kesilir." },
  cron: { label: "Zamanlanmış görevler", open: "Çalışmaya devam eder.", closed: "Yeni görev başlamaz; süren görev biter." },
  apps: { label: "Uygulamalar", open: "Çalışmaya devam eder.", closed: "Çalışan uygulamalar durur, yeni sürüm yayınlanamaz. Verileri yerinde kalır." },
  panel: {
    label: "Panel girişi",
    readonly: "Müşteri panele girer, verilerini ve yedeklerini görüp indirir; değişiklik yapamaz.",
    closed: "Müşteri ve ekibi panele giremez. Yedeklere yalnız yönetici ulaşır.",
  },
} as const;
/** Askının hiç dokunmadıkları; önizlemede "değişmez" olarak gösterilir. */
export const UNTOUCHED = [
  { key: "dns", label: "DNS", text: "Alan adı kayıtları yayında kalır; site ve posta yeniden açılınca beklemeden çalışır." },
  { key: "ssh", label: "SSH", text: "Müşteri hesaplarına SSH erişimi verilmez, bu yüzden kapatılacak bir şey yoktur." },
  { key: "databases", label: "Veritabanları", text: "Veriler ve bağlantı bilgileri aynı kalır." },
  { key: "backups", label: "Yedekler", text: "Otomatik yedekler sürer, eldeki yedekler silinmez." },
  { key: "customers", label: "Bayinin müşterileri", text: "Bayi askıya alınınca müşterilerinin siteleri ve hizmetleri etkilenmez." },
] as const;

// --- Kayıt --------------------------------------------------------------------

export interface Subscription {
  user_id: number;
  overrides: Record<string, unknown>;
  renews_at: string | null;
  period_months: number | null;
  grace_days: number;
  notice_days: number;
  on_expiry: "notify" | "suspend";
  last_notice: string | null;
  note: string;
  suspended_at: string | null;
  suspend_reason: "manual" | "expired" | null;
  suspend_note: string;
  suspended_by_admin: boolean;
  effects: Effects | null;
  stopped_apps: number[];
}
const COLUMNS = `user_id, overrides, to_char(renews_at, 'YYYY-MM-DD') AS renews_at, period_months, grace_days, notice_days, on_expiry, last_notice,
  note, suspended_at, suspend_reason, suspend_note, suspended_by_admin, effects, stopped_apps`;

/** Kaydı olmayan hesabın aboneliği süresiz ve sınırsızdır; okumak kayıt açmaz. */
export async function getSubscription(pg: Db, userId: number): Promise<Subscription> {
  const { rows } = await pg.query<Subscription>(`SELECT ${COLUMNS} FROM subscriptions WHERE user_id = $1`, [userId]);
  return rows[0] ?? {
    user_id: userId, overrides: {}, renews_at: null, period_months: null, grace_days: 7, notice_days: 14, on_expiry: "notify", last_notice: null,
    note: "", suspended_at: null, suspend_reason: null, suspend_note: "", suspended_by_admin: false, effects: null, stopped_apps: [],
  };
}

export async function addEvent(pg: Db, userId: number, actor: string, kind: string, detail: Record<string, unknown> = {}): Promise<void> {
  await pg.query("INSERT INTO subscription_events (user_id, actor, kind, detail) VALUES ($1, $2, $3, $4)", [userId, actor.slice(0, 255), kind, JSON.stringify(detail)]);
  // Sağlayıcıdan gelen olayın sonucu ona geri bildirilmez.
  if (!("event" in detail)) await emit(pg, `subscription.${kind}`, userId, detail);
}

export async function addNotice(pg: Db, userId: number, level: "info" | "warning" | "critical", title: string, body = ""): Promise<void> {
  await pg.query("INSERT INTO account_notices (user_id, level, title, body) VALUES ($1, $2, $3, $4)", [userId, level, title.slice(0, 200), body]);
  await pg.query("DELETE FROM account_notices WHERE user_id = $1 AND id NOT IN (SELECT id FROM account_notices WHERE user_id = $1 ORDER BY id DESC LIMIT 100)", [userId]);
}

/** "2027-01-31" + 1 ay = "2027-02-28": ayın son günü taşmaz. */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(date, last))).toISOString().slice(0, 10);
}
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export type Term = { state: "none" } | { state: "active" | "soon" | "grace" | "over"; days: number };
/** Aboneliğin bugünkü durumu. `days`: yenilemeye, ek sürede ise askıya kalan gün; geçmişse geçen gün. */
export function termOf(sub: Pick<Subscription, "renews_at" | "grace_days" | "notice_days">, today: string): Term {
  if (!sub.renews_at) return { state: "none" };
  const left = daysBetween(today, sub.renews_at);
  if (left > sub.notice_days) return { state: "active", days: left };
  if (left >= 0) return { state: "soon", days: left };
  const grace = left + sub.grace_days;
  return grace >= 0 ? { state: "grace", days: grace } : { state: "over", days: -grace };
}

// --- Önizleme ------------------------------------------------------------------

interface Counts {
  sites: number;
  open_sites: number;
  mailboxes: number;
  open_mailboxes: number;
  ftp: number;
  open_ftp: number;
  cron: number;
  open_cron: number;
  apps: number;
  members: number;
}

/** Askı şimdi uygulansa ne değişir? Sayılar gerçek durumdan okunur, hiçbir şey değiştirilmez. */
export async function suspensionPreview(pg: Pool, userId: number, effects: Effects) {
  const { rows } = await pg.query<Omit<Counts, "sites" | "open_sites">>(
    `SELECT (SELECT COUNT(*)::int FROM mail_accounts m JOIN domains d ON d.id = m.domain_id WHERE d.user_id = $1) AS mailboxes,
            (SELECT COUNT(*)::int FROM mail_accounts m JOIN domains d ON d.id = m.domain_id WHERE d.user_id = $1 AND m.enabled) AS open_mailboxes,
            (SELECT COUNT(*)::int FROM ftp_accounts m JOIN domains d ON d.id = m.domain_id WHERE d.user_id = $1) AS ftp,
            (SELECT COUNT(*)::int FROM ftp_accounts m JOIN domains d ON d.id = m.domain_id WHERE d.user_id = $1 AND m.enabled) AS open_ftp,
            (SELECT COUNT(*)::int FROM cron_jobs m JOIN domains d ON d.id = m.domain_id WHERE d.user_id = $1) AS cron,
            (SELECT COUNT(*)::int FROM cron_jobs m JOIN domains d ON d.id = m.domain_id WHERE d.user_id = $1 AND m.enabled) AS open_cron,
            (SELECT COUNT(*)::int FROM apps a LEFT JOIN domains d ON d.id = a.domain_id WHERE COALESCE(a.user_id, d.user_id) = $1) AS apps,
            (SELECT COUNT(*)::int FROM users m WHERE m.owner_id = $1) AS members`,
    [userId],
  );
  const { rows: domains } = await pg.query<{ domain_name: string }>("SELECT domain_name FROM domains WHERE user_id = $1 ORDER BY domain_name", [userId]);
  const open = domains.filter((row) => isNginxDeployed(row.domain_name) && !isPublishPaused(row.domain_name)).map((row) => row.domain_name);
  const counts: Counts = { ...rows[0], sites: domains.length, open_sites: open.length };
  const row = (key: keyof Effects, total: number, active: number, unit: string) => ({
    key,
    label: EFFECT_TEXTS[key].label,
    choice: effects[key],
    changes: effects[key] !== "open" && (key === "panel" || active > 0),
    text: (EFFECT_TEXTS[key] as Record<string, string>)[effects[key]],
    affected: key === "panel" ? null : active,
    already_closed: key === "panel" ? null : total - active,
    unit,
  });
  return {
    effects,
    rows: [
      row("web", counts.sites, counts.open_sites, "site"),
      row("mail", counts.mailboxes, counts.open_mailboxes, "posta kutusu"),
      row("ftp", counts.ftp, counts.open_ftp, "FTP hesabı"),
      row("cron", counts.cron, counts.open_cron, "görev"),
      row("apps", counts.apps, counts.apps, "uygulama"),
      row("panel", 1 + counts.members, 1 + counts.members, "giriş"),
    ],
    untouched: UNTOUCHED,
    domains: domains.map((item) => ({ name: item.domain_name, open: open.includes(item.domain_name) })),
    choices: EFFECT_TEXTS,
  };
}

// --- Uygulama --------------------------------------------------------------------

async function publish(pg: Pool, domain: string, action: "pause" | "resume"): Promise<void> {
  await execFileAsync("sudo", rootArgs("pause-vhost.sh", domain, action), { timeout: 20_000 });
  await syncDomain(pg, domain);
}

/** Yayını askıya göre hizalar: yalnız askının durdurduğu açılır, başkasının durdurduğuna dokunulmaz. */
async function alignSites(pg: Pool, onlyUser: number | null): Promise<string[]> {
  const { rows } = await pg.query<{ id: number; domain_name: string; suspend_paused: boolean; closed: boolean }>(
    `SELECT id, domain_name, suspend_paused, COALESCE(account_suspended(user_id, 'web') = 'closed', FALSE) AS closed
       FROM domains WHERE $1::int IS NULL OR user_id = $1`,
    [onlyUser],
  );
  const problems: string[] = [];
  for (const row of rows) {
    try {
      if (row.closed && !row.suspend_paused && isNginxDeployed(row.domain_name) && !isPublishPaused(row.domain_name)) {
        await publish(pg, row.domain_name, "pause");
        await pg.query("UPDATE domains SET suspend_paused = TRUE WHERE id = $1", [row.id]);
      } else if (!row.closed && row.suspend_paused) {
        if (isPublishPaused(row.domain_name)) await publish(pg, row.domain_name, "resume");
        await pg.query("UPDATE domains SET suspend_paused = FALSE WHERE id = $1", [row.id]);
      }
    } catch (err) {
      problems.push(`${row.domain_name}: ${(err as { stderr?: string }).stderr?.trim() || (err as Error).message}`);
    }
  }
  return problems;
}

/** Uygulamaları askıya göre durdurur veya yalnız askının durdurduklarını açar. */
async function alignApps(pg: Pool, sub: Subscription): Promise<string[]> {
  const closed = sub.suspended_at !== null && sub.effects?.apps === "closed";
  const problems: string[] = [];
  const stopped = new Set(sub.stopped_apps);
  const { rows } = await pg.query<AppRow>(
    `SELECT a.* FROM apps a LEFT JOIN domains d ON d.id = a.domain_id WHERE ${closed ? "COALESCE(a.user_id, d.user_id) = $1" : "a.id = ANY($1)"}`,
    [closed ? sub.user_id : sub.stopped_apps],
  );
  const listed = new Map<string, Array<{ name: string; parked?: boolean; halted?: unknown }>>();
  for (const app of rows) {
    try {
      const target = String(app.agent_target);
      if (!listed.has(target)) listed.set(target, await callTargetAgent(pg, app.agent_target, "GET", "/apps", undefined, 20_000));
      const running = listed.get(target)!.find((item) => item.name === app.name);
      if (closed && running && !running.parked && !running.halted && !stopped.has(app.id)) {
        await callTargetAgent(pg, app.agent_target, "POST", `/apps/${app.name}/park`, {}, 180_000);
        stopped.add(app.id);
      } else if (!closed) {
        if (running) await callTargetAgent(pg, app.agent_target, "POST", `/apps/${app.name}/unpark`, {}, 180_000);
        stopped.delete(app.id);
      }
    } catch (err) {
      problems.push(`${app.name}: ${(err as Error).message}`);
    }
  }
  // Bu arada silinen uygulama listede kalmasın.
  if (!closed) for (const id of stopped) if (!rows.some((app) => app.id === id)) stopped.delete(id);
  await pg.query("UPDATE subscriptions SET stopped_apps = $2 WHERE user_id = $1", [sub.user_id, JSON.stringify([...stopped])]);
  return problems;
}

/** Hesabın bütün servislerini askı kaydına göre yeniden kurar. Yinelenebilir; bir bölümün hatası diğerlerini durdurmaz. */
export async function alignAccount(pg: Pool, userId: number): Promise<string[]> {
  const problems: string[] = [];
  const step = async (label: string, work: () => Promise<unknown>) => {
    try {
      const found = await work();
      if (Array.isArray(found)) problems.push(...found.map((item) => `${label}: ${item}`));
      const result = found as { applied?: boolean; error?: string | null } | undefined;
      if (result && !Array.isArray(found) && result.applied === false) problems.push(`${label}: ${result.error ?? "ayar uygulanamadı"}`);
    } catch (err) {
      problems.push(`${label}: ${(err as Error).message}`);
    }
  };
  await step("Web", () => alignSites(pg, userId));
  await step("FTP", async () => {
    await writePureFtpdPasswd(pg, env.VHOSTS_ROOT);
    return applyPureFtpdReload();
  });
  await step("E-posta", async () => {
    await writeDovecotUsers(pg, env.VHOSTS_ROOT);
    return applyMailReload();
  });
  await step("Uygulamalar", async () => alignApps(pg, await getSubscription(pg, userId)));
  return problems;
}

export async function suspend(
  pg: Pool, userId: number, input: { effects: Effects; note: string; reason: "manual" | "expired"; actor: string; byAdmin?: boolean },
): Promise<string[]> {
  const { rowCount } = await pg.query(
    `INSERT INTO subscriptions (user_id, suspended_at, suspend_reason, suspend_note, effects, suspended_by_admin) VALUES ($1, NOW(), $2, $3, $4, $5)
     ON CONFLICT (user_id) DO UPDATE SET suspended_at = NOW(), suspend_reason = $2, suspend_note = $3, effects = $4, suspended_by_admin = $5, updated_at = NOW()
       WHERE subscriptions.suspended_at IS NULL`,
    [userId, input.reason, input.note, JSON.stringify(input.effects), input.byAdmin ?? false],
  );
  if (!rowCount) throw new SubscriptionError(409, "Bu abonelik zaten askıda.");
  await addEvent(pg, userId, input.actor, "suspend", { reason: input.reason, note: input.note, effects: input.effects });
  await addNotice(pg, userId, "critical", "Aboneliğiniz askıya alındı", input.note || "Ayrıntı için hosting sağlayıcınızla görüşün. Verileriniz ve yedekleriniz yerinde duruyor.");
  return alignAccount(pg, userId);
}

export async function resume(pg: Pool, userId: number, actor: string, detail: Record<string, unknown> = {}): Promise<string[]> {
  const { rowCount } = await pg.query(
    `UPDATE subscriptions SET suspended_at = NULL, suspend_reason = NULL, suspend_note = '', suspended_by_admin = FALSE, effects = NULL, updated_at = NOW()
      WHERE user_id = $1 AND suspended_at IS NOT NULL`,
    [userId],
  );
  if (!rowCount) throw new SubscriptionError(409, "Bu abonelik askıda değil.");
  await addEvent(pg, userId, actor, "resume", detail);
  await addNotice(pg, userId, "info", "Aboneliğiniz yeniden açıldı", "Askıdan önce kapalı olan hizmetler kapalı kalır.");
  return alignAccount(pg, userId);
}

// --- Süre ----------------------------------------------------------------------

const EXPIRY_EVERY_MS = 60 * 60_000;
let checkedAt = 0;

/** Yaklaşan ve geçen süreleri bildirir; yalnız `on_expiry = suspend` seçilmişse ek süre bitince askıya alır. */
export async function expiryRound(pg: Pool, onError: (err: unknown) => void, today = new Date().toISOString().slice(0, 10)): Promise<void> {
  const { rows } = await pg.query<Subscription & { username: string }>(
    `SELECT ${COLUMNS.replace("user_id,", "s.user_id,")}, u.username FROM subscriptions s JOIN users u ON u.id = s.user_id
      WHERE renews_at IS NOT NULL AND suspended_at IS NULL AND renews_at - notice_days <= $1::date`,
    [today],
  );
  for (const sub of rows) {
    const term = termOf(sub, today);
    if (term.state === "none" || term.state === "active") continue;
    const mark = `${sub.renews_at}:${term.state}`;
    try {
      if (sub.last_notice !== mark) {
        const texts = {
          soon: ["warning", `Aboneliğiniz ${sub.renews_at} tarihinde yenilenecek`, "Kesinti yaşamamak için hosting sağlayıcınızla görüşün."],
          grace: ["critical", "Aboneliğinizin süresi doldu", `${addDays(sub.renews_at!, sub.grace_days)} tarihine kadar ek süreniz var; hizmetleriniz çalışmaya devam ediyor.`],
          over: ["critical", "Aboneliğinizin ek süresi de doldu", sub.on_expiry === "suspend" ? "Hizmetleriniz askıya alınıyor. Verileriniz yerinde kalır." : "Hizmetleriniz çalışmaya devam ediyor; hosting sağlayıcınızla görüşün."],
        } as const;
        const [level, title, body] = texts[term.state];
        await pg.query("UPDATE subscriptions SET last_notice = $2 WHERE user_id = $1", [sub.user_id, mark]);
        await addNotice(pg, sub.user_id, level, title, body);
        await addEvent(pg, sub.user_id, panelName(), "notice", { state: term.state, renews_at: sub.renews_at });
        await sendTelegramMessage(formatAlertCard(level === "warning" ? "status" : "critical", "Abonelik süresi", [["Hesap", sub.username], ["Yenileme", sub.renews_at!], ["Durum", title]])).catch(onError);
      }
      if (term.state === "over" && sub.on_expiry === "suspend") {
        const problems = await suspend(pg, sub.user_id, { effects: DEFAULT_EFFECTS, note: "Abonelik süresi ve ek süre doldu.", reason: "expired", actor: panelName() });
        for (const problem of problems) onError(new Error(`Askı (${sub.username}): ${problem}`));
      }
    } catch (err) {
      onError(err);
    }
  }
}
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Kota turuyla birlikte çalışır: yarıda kalan askıyı tamamlar, el değiştiren alan adını yeni sahibine göre hizalar. */
export async function subscriptionRound(pg: Pool, onError: (err: unknown) => void): Promise<void> {
  if (Date.now() - checkedAt > EXPIRY_EVERY_MS) {
    checkedAt = Date.now();
    await expiryRound(pg, onError);
  }
  for (const problem of await alignSites(pg, null)) onError(new Error(`Askı: ${problem}`));
  const { rows } = await pg.query<Subscription>(
    `SELECT ${COLUMNS} FROM subscriptions WHERE (suspended_at IS NULL AND stopped_apps <> '[]') OR (suspended_at IS NOT NULL AND effects ->> 'apps' = 'closed')`,
  );
  for (const sub of rows) for (const problem of await alignApps(pg, sub)) onError(new Error(`Askı: ${problem}`));
}
