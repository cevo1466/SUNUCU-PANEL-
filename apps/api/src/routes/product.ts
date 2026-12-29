import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { env } from "../env.js";
import { automaticBackups } from "../lib/backup-schedule.js";
import { parseIdParam } from "../lib/domain.js";
import {
  counts, creationProblem, entitlementsSchema, handle, INBOUND, inboundSchema, PROVIDERS, readState, receive, refresh, saveState, type ProviderName,
} from "../lib/entitlements.js";
import { accountsReport } from "../lib/quota.js";
import { getSubscription, SubscriptionError, termOf } from "../lib/subscriptions.js";
import { invalidInput } from "../lib/validation.js";

/** Ürün geneli ekranlar: ilk kurulum adımları, hesap raporu ve isteğe bağlı lisans sağlayıcısı. */
const today = () => new Date().toISOString().slice(0, 10);

/** Tablo programı =, +, - veya @ ile başlayan hücreyi formül sayar; başına kesme konur. */
export function csv(rows: unknown[][]): string {
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    return `"${(typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
  };
  // Excel'in Türkçe harfleri tanıması için BOM ve noktalı virgül.
  return `\uFEFF${rows.map((row) => row.map(cell).join(";")).join("\r\n")}\r\n`;
}

const productRoutes: FastifyPluginAsync = async (fastify) => {
  const pg = fastify.pg;
  const admin = { preHandler: [fastify.requireAuth, fastify.requireAdmin] };
  const manager = { preHandler: [fastify.requireAuth, fastify.requireAdminOrReseller] };

  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof SubscriptionError) return reply.code(error.status).send({ error: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send(invalidInput(error.issues));
    throw error;
  });

  // --- İlk kurulum -----------------------------------------------------------

  const STEPS = ["panel_domain", "two_factor", "backups", "offsite", "plan", "site", "customer"] as const;
  /** Adımın bitip bitmediği kayıttan değil gerçek durumdan okunur; "atla" yalnız gizler. */
  fastify.get("/api/onboarding", admin, async (request) => {
    const { rows } = await pg.query<{ two_factor: boolean; offsite: boolean; plan: boolean; site: boolean; customer: boolean; skipped: string[] | null }>(
      `SELECT (SELECT totp_enabled_at IS NOT NULL FROM users WHERE id = $1) AS two_factor,
              EXISTS (SELECT 1 FROM backup_offsite) AS offsite,
              EXISTS (SELECT 1 FROM hosting_plans) AS plan,
              EXISTS (SELECT 1 FROM domains) AS site,
              EXISTS (SELECT 1 FROM users WHERE role = 'customer') AS customer,
              (SELECT value FROM panel_flags WHERE key = 'onboarding_skipped') AS skipped`,
      [request.currentUser!.loginId],
    );
    const { skipped: stored, ...found } = rows[0];
    const done: Record<string, boolean> = { ...found, panel_domain: Boolean(env.PANEL_HOSTNAME), backups: await automaticBackups() };
    const skipped = stored ?? [];
    const steps = STEPS.map((key) => ({ key, done: done[key], skipped: !done[key] && skipped.includes(key) }));
    return { steps, complete: steps.every((step) => step.done || step.skipped) };
  });

  fastify.put("/api/onboarding/:step", admin, async (request) => {
    const step = z.enum(STEPS).parse((request.params as { step: string }).step);
    const { skipped } = z.object({ skipped: z.boolean() }).strict().parse(request.body);
    const { rows } = await pg.query<{ value: string[] }>("SELECT value FROM panel_flags WHERE key = 'onboarding_skipped'");
    const next = new Set(rows[0]?.value ?? []);
    if (skipped) next.add(step);
    else next.delete(step);
    await pg.query("INSERT INTO panel_flags (key, value) VALUES ('onboarding_skipped', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()", [JSON.stringify([...next])]);
    return { ok: true };
  });

  // --- Hesap raporu ------------------------------------------------------------

  fastify.get("/api/reports/accounts", manager, async (request, reply) => {
    const actor = request.currentUser!;
    const { rows } = await pg.query<{ id: number; username: string; email: string; role: string; reseller: string | null; plan: string | null; domains: number; created_at: string }>(
      `SELECT u.id, u.username, u.email, u.role, r.username AS reseller, p.name AS plan, u.created_at,
              (SELECT COUNT(*)::int FROM domains d WHERE d.user_id = u.id) AS domains
         FROM users u LEFT JOIN users r ON r.id = u.reseller_id LEFT JOIN hosting_plans p ON p.id = u.plan_id
        WHERE u.role IN ('customer', 'reseller') AND ($1 OR u.reseller_id = $2) ORDER BY u.username`,
      [actor.role === "admin", actor.id],
    );
    const usage = await accountsReport(pg);
    const accounts = await Promise.all(rows.map(async (row) => {
      const sub = await getSubscription(pg, row.id);
      return { ...row, usage: usage.get(row.id) ?? null, term: termOf(sub, today()), renews_at: sub.renews_at, suspended_at: sub.suspended_at, suspend_reason: sub.suspend_reason };
    }));
    if ((request.query as { format?: string }).format === "csv") {
      const mb = (bytes: number | null | undefined) => (bytes === null || bytes === undefined ? null : Math.round(bytes / 1048576));
      reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="hesaplar-${today()}.csv"`);
      return csv([
        ["Hesap", "E-posta", "Rol", "Bayi", "Paket", "Site", "Disk (MB)", "Disk sınırı (MB)", "Trafik (MB)", "Trafik sınırı (MB)", "Yenileme", "Durum"],
        ...accounts.map((item) => [
          item.username, item.email, item.role === "reseller" ? "Bayi" : "Müşteri", item.reseller, item.plan, item.domains, mb(item.usage?.bytes), mb(item.usage?.disk_limit),
          mb(item.usage?.traffic), mb(item.usage?.traffic_limit), item.renews_at, item.suspended_at ? "Askıda" : "Açık",
        ]),
      ]);
    }
    const count = (test: (item: (typeof accounts)[number]) => boolean) => accounts.filter(test).length;
    return {
      accounts,
      summary: {
        total: accounts.length,
        suspended: count((item) => item.suspended_at !== null),
        renewing: count((item) => item.term.state === "soon"),
        overdue: count((item) => item.term.state === "grace" || item.term.state === "over"),
        near_limit: count((item) => [item.usage?.disk_level, item.usage?.traffic_level].some((level) => level && level !== "ok")),
        domains: accounts.reduce((sum, item) => sum + item.domains, 0),
        bytes: accounts.filter((item) => item.role === "customer" || actor.role !== "admin").reduce((sum, item) => sum + (item.usage?.bytes ?? 0), 0),
      },
    };
  });

  // --- Lisans sağlayıcısı --------------------------------------------------------

  const view = async () => {
    const state = await readState(pg);
    const used = await counts(pg);
    const { rows: events } = await pg.query(
      `SELECT e.id::int, e.direction, e.external_id, e.kind, e.payload, e.status, e.attempts, e.error, e.created_at, e.handled_at, u.username
         FROM billing_events e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.id DESC LIMIT 100`,
    );
    const { remote, down, ...rest } = state.settings as { remote?: unknown; down?: boolean };
    return {
      ...state, settings: rest, providers: PROVIDERS, used, events, inbound: INBOUND,
      test: state.provider === "test" ? { down: Boolean(down), remote: entitlementsSchema.parse(remote ?? {}) } : null,
      problems: { accounts: creationProblem(state, used, "accounts", today()), domains: creationProblem(state, used, "domains", today()) },
    };
  };
  fastify.get("/api/entitlements", admin, view);

  fastify.put("/api/entitlements", admin, async (request) => {
    const input = z.object({ provider: z.enum(Object.keys(PROVIDERS) as [ProviderName]), entitlements: entitlementsSchema.optional() }).strict().parse(request.body);
    // Kapatınca haklar da silinir; yeniden açılan sağlayıcı eski sınırla başlamaz.
    const entitlements = input.provider === "local" ? (input.entitlements ?? entitlementsSchema.parse({})) : entitlementsSchema.parse({});
    await saveState(pg, input.provider, entitlements, {});
    if (input.provider === "test") await refresh(pg);
    return view();
  });

  fastify.post("/api/entitlements/check", admin, async () => {
    await refresh(pg);
    return view();
  });

  const testOnly = async () => {
    const state = await readState(pg);
    if (state.provider !== "test") throw new SubscriptionError(409, "Önce test sağlayıcısını açın.");
    return state;
  };
  /** Test sağlayıcısının verdiği haklar ve kesinti denemesi. */
  fastify.put("/api/entitlements/test", admin, async (request) => {
    const input = z.object({ remote: entitlementsSchema, down: z.boolean() }).strict().parse(request.body);
    await testOnly();
    await pg.query("UPDATE entitlement_state SET settings = $1, updated_at = NOW() WHERE id = 1", [JSON.stringify(input)]);
    await refresh(pg);
    return view();
  });
  fastify.post("/api/entitlements/test/events", admin, async (request) => {
    const input = inboundSchema.parse(request.body);
    await testOnly();
    return receive(pg, input);
  });
  fastify.post("/api/entitlements/events/:id/retry", admin, async (request) => handle(pg, parseIdParam((request.params as { id: string }).id) ?? 0));
};

export default productRoutes;
