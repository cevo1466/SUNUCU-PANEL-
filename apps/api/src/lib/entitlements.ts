import crypto from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { addEvent, addMonths, addNotice, getSubscription, resume, SubscriptionError } from "./subscriptions.js";

/**
 * Lisans/abonelik sağlayıcısı arayüzü. Varsayılan KAPALIDIR.
 *
 * Değişmez kurallar:
 * - Haklar yalnız YENİ hesap ve alan adı açarken sorulur. Var olan site, posta, veritabanı ve panel hiçbir koşulda durdurulmaz.
 * - Sağlayıcıya ulaşılamıyorsa son bilinen haklar süresiz geçerli kalır.
 * - Bu sürümde gerçek sağlayıcı yoktur: "yerel" haklar elle girilir, "test" sağlayıcısı bu sunucunun içinde çalışır; ağ isteği yapılmaz.
 */
type Db = Pool | PoolClient;

export const entitlementsSchema = z.object({
  label: z.string().trim().max(80).default(""),
  max_accounts: z.number().int().min(0).max(1_000_000).nullable().default(null),
  max_domains: z.number().int().min(0).max(1_000_000).nullable().default(null),
  valid_until: z.iso.date().nullable().default(null),
}).strict();
export type Entitlements = z.infer<typeof entitlementsSchema>;

export const PROVIDERS = {
  none: "Kapalı",
  local: "Yerel haklar (elle girilir)",
  test: "Test sağlayıcısı (bu sunucunun içinde, ödeme almaz)",
} as const;
export type ProviderName = keyof typeof PROVIDERS;

export interface BillingEvent { id: number; external_id: string; kind: string; user_id: number | null; payload: Record<string, unknown> }
/** Gerçek bir sağlayıcı eklenecekse uygulanacak sözleşme. Hata fırlatması "ulaşılamıyor" demektir. */
export interface EntitlementProvider {
  entitlements(): Promise<Entitlements>;
  /** Paneldeki abonelik olayını sağlayıcıya bildirir; aynı external_id ile yinelenebilir olmalıdır. */
  publish(event: BillingEvent): Promise<void>;
}

interface State { provider: ProviderName; entitlements: Entitlements; settings: { down?: boolean; remote?: unknown }; checked_at: string | null; ok_at: string | null; error: string | null }

export async function readState(pg: Db): Promise<State> {
  const { rows } = await pg.query("SELECT provider, entitlements, settings, checked_at, ok_at, error FROM entitlement_state WHERE id = 1");
  const row = rows[0] ?? { provider: "none", entitlements: {}, settings: {}, checked_at: null, ok_at: null, error: null };
  const parsed = entitlementsSchema.safeParse(row.entitlements);
  return { ...row, entitlements: parsed.success ? parsed.data : entitlementsSchema.parse({}) };
}

function providerOf(state: State): EntitlementProvider | null {
  if (state.provider !== "test") return null;
  // Test sağlayıcısının "uzak" hali settings içinde durur; "down" kesintiyi canlandırır.
  const reach = () => {
    if (state.settings.down) throw new Error("Test sağlayıcısı kapalı (kesinti denemesi).");
  };
  return {
    async entitlements() {
      reach();
      return entitlementsSchema.parse(state.settings.remote ?? {});
    },
    async publish() {
      reach();
    },
  };
}

export async function saveState(pg: Db, provider: ProviderName, entitlements: Entitlements, settings: State["settings"]): Promise<void> {
  await pg.query(
    `INSERT INTO entitlement_state (id, provider, entitlements, settings) VALUES (1, $1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET provider = $1, entitlements = $2, settings = $3, checked_at = NULL, ok_at = NULL, error = NULL, updated_at = NOW()`,
    [provider, JSON.stringify(entitlements), JSON.stringify(settings)],
  );
}

/** Hakları yeniler. Hata son bilinen hakları değiştirmez. */
export async function refresh(pg: Db): Promise<void> {
  const state = await readState(pg);
  const provider = providerOf(state);
  if (!provider) return;
  try {
    const found = await provider.entitlements();
    await pg.query("UPDATE entitlement_state SET entitlements = $1, checked_at = NOW(), ok_at = NOW(), error = NULL WHERE id = 1", [JSON.stringify(found)]);
  } catch (err) {
    await pg.query("UPDATE entitlement_state SET checked_at = NOW(), error = $1 WHERE id = 1", [(err as Error).message.slice(0, 500)]);
  }
}

export interface Counts { accounts: number; domains: number }
export async function counts(pg: Db): Promise<Counts> {
  const { rows } = await pg.query<Counts>("SELECT (SELECT COUNT(*)::int FROM users WHERE role IN ('customer', 'reseller')) AS accounts, (SELECT COUNT(*)::int FROM domains WHERE parent_id IS NULL) AS domains");
  return rows[0];
}

/** Yeni kaynak açılabilir mi? Açılamıyorsa nedeni. Süresi geçmiş hak yalnız yeni açmayı durdurur. */
export function creationProblem(state: Pick<State, "provider" | "entitlements">, used: Counts, kind: keyof Counts, today: string): string | null {
  if (state.provider === "none") return null;
  const { max_accounts, max_domains, valid_until } = state.entitlements;
  const untouched = "Var olan siteler ve hesaplar etkilenmez.";
  if (valid_until && valid_until < today) return `Panel kullanım hakkının süresi ${valid_until} tarihinde doldu; yeni kayıt açılamaz. ${untouched}`;
  const [limit, label] = kind === "accounts" ? [max_accounts, "müşteri hesabı"] : [max_domains, "alan adı"];
  return limit !== null && used[kind] >= limit ? `Panel kullanım hakkı en çok ${limit} ${label} açmaya izin veriyor. ${untouched}` : null;
}
export async function requireRoom(pg: Db, kind: keyof Counts): Promise<string | null> {
  const state = await readState(pg);
  return state.provider === "none" ? null : creationProblem(state, await counts(pg), kind, new Date().toISOString().slice(0, 10));
}

// --- Olay akışı ----------------------------------------------------------------

/** Sağlayıcı yokken olay yazılmaz; kuyruk boş yere büyümez. */
export async function emit(pg: Db, kind: string, userId: number, payload: Record<string, unknown> = {}): Promise<void> {
  const { provider } = await readState(pg);
  if (provider !== "test") return;
  await pg.query("INSERT INTO billing_events (provider, direction, external_id, kind, user_id, payload) VALUES ($1, 'out', $2, $3, $4, $5)", [
    provider, crypto.randomUUID(), kind, userId, JSON.stringify(payload),
  ]);
}

export const INBOUND = {
  "invoice.paid": "Fatura ödendi: abonelik uzatılır",
  "payment.failed": "Ödeme alınamadı: hesaba bildirim yazılır",
  "subscription.canceled": "Abonelik iptal edildi: yenileme tarihinde ne olacağı hesap ayarından okunur, hizmet kesilmez",
} as const;
export const inboundSchema = z.object({
  id: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9._:-]+$/, "Olay kimliği harf, rakam ve . _ : - içerebilir."),
  kind: z.enum(Object.keys(INBOUND) as [keyof typeof INBOUND]),
  user_id: z.number().int().positive(),
  months: z.number().int().min(1).max(120).default(1),
}).strict();

/** Gelen olayı kaydeder ve işler. Aynı kimlikle ikinci kez gelen olay hiçbir şeyi değiştirmez. */
export async function receive(pg: Pool, input: z.infer<typeof inboundSchema>): Promise<{ id: number; duplicate: boolean; status: string; error: string | null }> {
  const { provider } = await readState(pg);
  if (provider !== "test") throw new SubscriptionError(409, "Olay denemek için önce test sağlayıcısını açın.");
  const { rows: account } = await pg.query("SELECT 1 FROM users WHERE id = $1 AND role IN ('customer', 'reseller')", [input.user_id]);
  if (!account[0]) throw new SubscriptionError(404, "Müşteri bulunamadı.");
  const { rows } = await pg.query<{ id: number }>(
    `INSERT INTO billing_events (provider, direction, external_id, kind, user_id, payload) VALUES ($1, 'in', $2, $3, $4, $5)
     ON CONFLICT (provider, direction, external_id) DO NOTHING RETURNING id::int`,
    [provider, input.id, input.kind, input.user_id, JSON.stringify({ months: input.months })],
  );
  if (!rows[0]) {
    const { rows: before } = await pg.query("SELECT id::int, status, error FROM billing_events WHERE provider = $1 AND direction = 'in' AND external_id = $2", [provider, input.id]);
    return { ...before[0], duplicate: true };
  }
  return { ...(await handle(pg, rows[0].id)), id: rows[0].id, duplicate: false };
}

/** Tek olayı işler. Satır kilidi aynı olayın iki turda birden işlenmesini önler. */
export async function handle(pg: Pool, id: number): Promise<{ status: string; error: string | null }> {
  const client = await pg.connect();
  let resumeUser: number | null = null;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<BillingEvent & { direction: "in" | "out"; status: string; error: string | null }>(
      "SELECT id::int, external_id, kind, user_id, payload, direction, status, error FROM billing_events WHERE id = $1 FOR UPDATE", [id],
    );
    const event = rows[0];
    if (!event) throw new SubscriptionError(404, "Olay bulunamadı.");
    if (event.status === "done") {
      await client.query("COMMIT");
      return { status: "done", error: null };
    }
    let error: string | null = null;
    await client.query("SAVEPOINT work");
    try {
      if (event.direction === "out") {
        const provider = providerOf(await readState(client));
        if (!provider) throw new Error("Sağlayıcı kapalı.");
        await provider.publish(event);
      } else resumeUser = await apply(client, event);
    } catch (err) {
      await client.query("ROLLBACK TO SAVEPOINT work");
      resumeUser = null;
      error = (err as Error).message.slice(0, 500);
    }
    await client.query("UPDATE billing_events SET status = $2, error = $3, attempts = attempts + 1, handled_at = NOW() WHERE id = $1", [id, error ? "failed" : "done", error]);
    await client.query("COMMIT");
    if (resumeUser) await resume(pg, resumeUser, "Test sağlayıcısı", { renewed: true });
    return { status: error ? "failed" : "done", error };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Askıdan çıkarılacak hesabın numarasını döner; servisler işlem kaydedildikten sonra açılır. */
async function apply(pg: PoolClient, event: BillingEvent): Promise<number | null> {
  if (!event.user_id) throw new Error("Hesap silinmiş.");
  const sub = await getSubscription(pg, event.user_id);
  const today = new Date().toISOString().slice(0, 10);
  if (event.kind === "invoice.paid") {
    const renews = addMonths(sub.renews_at ?? today, Number(event.payload.months ?? 1));
    await pg.query(
      "INSERT INTO subscriptions (user_id, renews_at) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET renews_at = $2, last_notice = NULL, updated_at = NOW()",
      [event.user_id, renews],
    );
    await addEvent(pg, event.user_id, "Test sağlayıcısı", "renew", { from: sub.renews_at, to: renews, event: event.external_id });
    return sub.suspended_at && sub.suspend_reason === "expired" && renews >= today ? event.user_id : null;
  }
  if (event.kind === "payment.failed") {
    await addNotice(pg, event.user_id, "warning", "Ödeme alınamadı", "Hizmetleriniz çalışmaya devam ediyor. Hosting sağlayıcınızla görüşün.");
    await addEvent(pg, event.user_id, "Test sağlayıcısı", "payment", { state: "failed", event: event.external_id });
    return null;
  }
  await addNotice(pg, event.user_id, "info", "Aboneliğiniz yenilenmeyecek", sub.renews_at ? `Dönem ${sub.renews_at} tarihinde bitiyor.` : "Ayrıntı için hosting sağlayıcınızla görüşün.");
  await addEvent(pg, event.user_id, "Test sağlayıcısı", "cancel", { event: event.external_id });
  return null;
}

const RETRIES = 20;
/** Bekleyen ve başarısız olayları sırayla yeniden dener; hakları yeniler. */
export async function entitlementRound(pg: Pool): Promise<void> {
  const { provider } = await readState(pg);
  if (provider !== "test") return;
  await refresh(pg);
  const { rows } = await pg.query<{ id: number }>("SELECT id::int FROM billing_events WHERE status <> 'done' AND attempts < $1 AND provider = $2 ORDER BY id LIMIT 100", [RETRIES, provider]);
  for (const row of rows) await handle(pg, row.id);
  await pg.query("DELETE FROM billing_events WHERE status = 'done' AND created_at < NOW() - INTERVAL '180 days'");
}
