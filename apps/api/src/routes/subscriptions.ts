import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { passwordField } from "@studio-panel/shared";
import { env } from "../env.js";
import { generateDbPassword } from "../lib/databases.js";
import { recordAuth } from "../lib/audit.js";
import { parseIdParam } from "../lib/domain.js";
import { AREAS, memberScopeSchema } from "../lib/members.js";
import { hashPassword } from "../lib/password.js";
import { accountPlan, PLAN_COLUMNS, planSchema, type Plan, type PlanInput, type Usage } from "../lib/plans.js";
import { quotaChanged } from "../lib/quota.js";
import { confirmPassword } from "../lib/reauth.js";
import { destroyUserSessions } from "../lib/session.js";
import { limitStatus } from "../lib/site-limits.js";
import { disableTwoFactor } from "../lib/two-factor.js";
import {
  addEvent, addMonths, DEFAULT_EFFECTS, EFFECT_TEXTS, effectsSchema, getSubscription, resume, SubscriptionError, suspend, suspensionPreview, termOf,
} from "../lib/subscriptions.js";
import { invalidInput } from "../lib/validation.js";

/** Hesaba özel verilebilen sınırlar: paketin yalnız sayı alanları. Yetkiler (uygulama, GitHub, alan adı, servis izinleri) paketten gelir. */
const OVERRIDABLE = PLAN_COLUMNS.filter(
  (key) =>
    ![
      "name",
      "traffic_policy",
      "apps_enabled",
      "allow_github",
      "allow_auto_deploy",
      "allow_store",
      "allow_compose",
      "app_servers",
      "php_version",
      "allow_domain_create",
      "allow_domain_delete",
      "allow_subdomains",
      "allow_aliases",
      "allow_dns",
      "allow_ssl",
      "allow_mail",
      "allow_ftp",
      "allow_databases",
      "allow_wordpress",
      "allow_backups",
      "allow_linux_hosting",
      "allow_windows_hosting",
      "default_platform",
      "allow_platform_choice",
      "server_assignment_mode",
      "linux_servers",
      "windows_servers",
      "allow_php",
      "allow_aspnet_core",
      "allow_aspnet_framework",
      "allow_classic_asp",
      "allow_mysql",
      "allow_mssql",
    ].includes(key),
);
const day = z.iso.date();
const subscriptionSchema = z.object({
  overrides: z.record(z.string(), z.number().nullable()).optional(),
  renews_at: day.nullable(),
  period_months: z.number().int().min(1).max(120).nullable(),
  grace_days: z.number().int().min(0).max(365),
  notice_days: z.number().int().min(0).max(180),
  on_expiry: z.enum(["notify", "suspend"]),
  note: z.string().trim().max(2000),
}).strict();
const memberSchema = z.object({
  username: z.string().trim().min(3).max(100),
  email: z.string().trim().email().max(255),
  password: passwordField.optional(),
  scope: memberScopeSchema,
}).strict();
const MAX_MEMBERS = 50;
const today = () => new Date().toISOString().slice(0, 10);
const pgCode = (err: unknown) => (err as { code?: string }).code;

/** Paketin kullanımın altında kalan sınırları: paket değişince hiçbir şey silinmez, yalnız yenisi açılamaz. */
export function overLimits(plan: Plan | null, usage: Usage): string[] {
  if (!plan) return [];
  const pairs: Array<[number | null, number, string]> = [
    [plan.max_domains, usage.domains, "alan adı"], [plan.max_subdomains, usage.subdomains, "alt alan adı"], [plan.max_aliases, usage.aliases, "ek alan adı"],
    [plan.max_databases, usage.databases, "veritabanı"], [plan.max_mail_accounts, usage.mail, "e-posta hesabı"], [plan.max_ftp_accounts, usage.ftp, "FTP hesabı"],
    [plan.max_cron_jobs, usage.cron, "zamanlanmış görev"], [plan.max_apps, usage.apps, "uygulama"], [plan.max_customers, usage.customers, "müşteri"],
    [plan.redis_mb, usage.redis_mb, "MB Redis belleği"], [plan.max_memory_mb, usage.memory_mb, "MB uygulama belleği"],
  ];
  return pairs.filter(([limit, used]) => limit !== null && used > limit).map(([limit, used, label]) => `${used} ${label} var, sınır ${limit} olacak. Var olanlar çalışmaya devam eder; yenisi açılamaz.`);
}

const subscriptionsRoutes: FastifyPluginAsync = async (fastify) => {
  const pg = fastify.pg;
  const manager = { preHandler: [fastify.requireAuth, fastify.requireAdminOrReseller] };
  const self = { preHandler: fastify.requireAuth };

  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof SubscriptionError) return reply.code(error.status).send({ error: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send(invalidInput(error.issues));
    throw error;
  });

  /** Yönetici her müşteriyi ve bayiyi, bayi yalnız kendi müşterisini yönetir. */
  async function customerOf(request: FastifyRequest): Promise<{ id: number; email: string; username: string; role: string }> {
    const actor = request.currentUser!;
    const { rows } = await pg.query<{ id: number; email: string; username: string; role: string }>(
      "SELECT id, email, username, role FROM users WHERE id = $1 AND role IN ('customer', 'reseller') AND ($2 OR (role = 'customer' AND reseller_id = $3))",
      [parseIdParam((request.params as { id: string }).id), actor.role === "admin", actor.id],
    );
    if (!rows[0]) throw new SubscriptionError(404, "Müşteri bulunamadı.");
    request.auditTarget = rows[0].email;
    return rows[0];
  }

  // --- Yönetim ---

  fastify.get("/api/customers/:id/subscription", manager, async (request) => {
    const customer = await customerOf(request);
    const [subscription, { plan, usage }, { rows: events }, { rows: base }] = await Promise.all([
      getSubscription(pg, customer.id),
      accountPlan(pg, customer.id),
      pg.query("SELECT id::int, at, actor, kind, detail FROM subscription_events WHERE user_id = $1 ORDER BY id DESC LIMIT 100", [customer.id]),
      pg.query<{ plan: Plan | null }>("SELECT (SELECT to_jsonb(p) - 'created_at' FROM hosting_plans p WHERE p.id = u.plan_id) AS plan FROM users u WHERE u.id = $1", [customer.id]),
    ]);
    return { customer, subscription, term: termOf(subscription, today()), plan, base_plan: base[0].plan, usage, over: overLimits(plan, usage), events, overridable: OVERRIDABLE, effects: EFFECT_TEXTS };
  });

  fastify.put("/api/customers/:id/subscription", manager, async (request) => {
    const customer = await customerOf(request);
    const actor = request.currentUser!;
    const input = subscriptionSchema.parse(request.body);
    const before = await getSubscription(pg, customer.id);
    let overrides = before.overrides;
    if (input.overrides) {
      const wanted: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(input.overrides)) {
        if (!OVERRIDABLE.includes(key as keyof PlanInput)) throw new SubscriptionError(400, `Bu sınır hesaba özel verilemez: ${key}`);
        const parsed = (planSchema.shape as Record<string, z.ZodType>)[key].safeParse(value);
        if (!parsed.success) throw new SubscriptionError(400, `Özel limit geçersiz (${key}): ${parsed.error.issues[0].message}`);
        wanted[key] = parsed.data;
      }
      const same = JSON.stringify(Object.entries(wanted).sort()) === JSON.stringify(Object.entries(before.overrides).sort());
      if (!same && actor.role !== "admin") throw new SubscriptionError(403, "Özel limitleri yalnız yönetici değiştirebilir.");
      if (Object.keys(wanted).length) {
        const { rows } = await pg.query<{ plan: Plan }>("SELECT to_jsonb(p) - 'id' - 'created_at' AS plan FROM hosting_plans p JOIN users u ON u.plan_id = p.id WHERE u.id = $1", [customer.id]);
        if (!rows[0]) throw new SubscriptionError(409, "Özel limit için önce bir hosting paketi seçin.");
        // Paketin kendi kuralları (uygulama açıkken disk sınırsız olamaz gibi) özel limitle aşılamaz.
        const merged = planSchema.safeParse(Object.fromEntries(PLAN_COLUMNS.map((key) => [key, key in wanted ? wanted[key] : rows[0].plan[key]])));
        if (!merged.success) throw new SubscriptionError(400, `Özel limit bu paketle uyuşmuyor: ${merged.error.issues[0].message}`);
      }
      overrides = wanted;
    }
    await pg.query(
      `INSERT INTO subscriptions (user_id, overrides, renews_at, period_months, grace_days, notice_days, on_expiry, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (user_id) DO UPDATE SET overrides = $2, renews_at = $3, period_months = $4, grace_days = $5, notice_days = $6, on_expiry = $7, note = $8, updated_at = NOW()`,
      [customer.id, JSON.stringify(overrides), input.renews_at, input.period_months, input.grace_days, input.notice_days, input.on_expiry, input.note],
    );
    await addEvent(pg, customer.id, actor.email, "settings", { renews_at: input.renews_at, grace_days: input.grace_days, on_expiry: input.on_expiry, overrides });
    quotaChanged();
    return { ok: true };
  });

  fastify.post("/api/customers/:id/subscription/renew", manager, async (request) => {
    const customer = await customerOf(request);
    const { months } = z.object({ months: z.number().int().min(1).max(120) }).strict().parse(request.body);
    const before = await getSubscription(pg, customer.id);
    // Süresi geçmiş abonelik eski tarihten uzatılır; arada kullanılan süre bedavaya gelmez.
    const renews = addMonths(before.renews_at ?? today(), months);
    await pg.query(
      `INSERT INTO subscriptions (user_id, renews_at, period_months) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET renews_at = $2, period_months = COALESCE(subscriptions.period_months, $3), last_notice = NULL, updated_at = NOW()`,
      [customer.id, renews, months],
    );
    await addEvent(pg, customer.id, request.currentUser!.email, "renew", { months, from: before.renews_at, to: renews });
    // Yalnız süre dolduğu için alınmış askı yenilemeyle kalkar; elle alınan askı elle kalkar.
    const expired = before.suspended_at !== null && before.suspend_reason === "expired" && renews >= today();
    const problems = expired ? await resume(pg, customer.id, request.currentUser!.email, { renewed: true }) : [];
    return { ok: true, renews_at: renews, resumed: expired, problems };
  });

  /** Paket değişmeden önce neyin sınırı aşacağını gösterir. */
  fastify.get("/api/customers/:id/plan/preview", manager, async (request) => {
    const customer = await customerOf(request);
    const { plan_id } = z.object({ plan_id: z.coerce.number().int().positive().optional() }).parse(request.query);
    const { rows } = await pg.query<{ plan: Plan }>("SELECT to_jsonb(p) - 'created_at' AS plan FROM hosting_plans p WHERE id = $1", [plan_id ?? null]);
    if (plan_id && !rows[0]) throw new SubscriptionError(404, "Paket bulunamadı.");
    const [{ usage }, { overrides }] = await Promise.all([accountPlan(pg, customer.id), getSubscription(pg, customer.id)]);
    return { over: overLimits(rows[0] ? ({ ...rows[0].plan, ...overrides } as Plan) : null, usage), overrides: Object.keys(overrides) };
  });

  fastify.post("/api/customers/:id/suspension/preview", manager, async (request) => {
    const customer = await customerOf(request);
    return suspensionPreview(pg, customer.id, effectsSchema.parse((request.body as { effects?: unknown } | undefined)?.effects ?? DEFAULT_EFFECTS));
  });

  fastify.post("/api/customers/:id/suspension", manager, async (request) => {
    const customer = await customerOf(request);
    const input = z.object({ effects: effectsSchema.default(DEFAULT_EFFECTS), note: z.string().trim().max(1000).default("") }).strict().parse(request.body ?? {});
    const actor = request.currentUser!;
    const problems = await suspend(pg, customer.id, { ...input, reason: "manual", actor: actor.email, byAdmin: actor.role === "admin" });
    return { ok: true, problems };
  });

  fastify.delete("/api/customers/:id/suspension", manager, async (request) => {
    const customer = await customerOf(request);
    const actor = request.currentUser!;
    const before = await getSubscription(pg, customer.id);
    if (before.suspended_by_admin && actor.role !== "admin") throw new SubscriptionError(403, "Bu hesabı yönetici askıya aldı; yalnız yönetici açabilir.");
    return { ok: true, problems: await resume(pg, customer.id, actor.email) };
  });

  /** Sunucunun sınırları gerçekten zorlayıp zorlamadığı ve hesapların anlık kullanımı. */
  fastify.get("/api/limits", { preHandler: [fastify.requireAuth, fastify.requireAdmin] }, async () => limitStatus());

  // --- Hesabın kendisi ---

  fastify.get("/api/account/subscription", self, async (request) => {
    const { id, member } = request.currentUser!;
    const { renews_at, grace_days, suspended_at, suspend_note, effects } = await getSubscription(pg, id);
    const subscription = { renews_at, grace_days, suspended_at, suspend_note, effects };
    const status = member ? null : await limitStatus().catch(() => null);
    return {
      subscription,
      term: termOf(await getSubscription(pg, id), today()),
      member: member && { areas: member.areas, all_domains: member.domains === null },
      effects: EFFECT_TEXTS,
      limits: status && status.limits[id] ? { enforced: status.enforced, reason: status.reason, io_enforced: status.io_enforced, limit: status.limits[id], usage: status.accounts[id] ?? null } : null,
    };
  });

  fastify.get("/api/account/notices", self, async (request) => {
    const { rows } = await pg.query("SELECT id::int, at, level, title, body, read_at FROM account_notices WHERE user_id = $1 ORDER BY id DESC LIMIT 50", [request.currentUser!.id]);
    return { notices: rows, unread: rows.filter((row) => !row.read_at).length };
  });
  fastify.post("/api/account/notices/read", self, async (request) => {
    // Ekip üyesinin okuması hesap sahibinin bildirimini kapatmaz.
    if (!request.currentUser!.member) await pg.query("UPDATE account_notices SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL", [request.currentUser!.id]);
    return { ok: true };
  });

  // --- Ekip ---

  const member = async (request: FastifyRequest) => {
    const { rows } = await pg.query<{ id: number; email: string }>("SELECT id, email FROM users WHERE id = $1 AND owner_id = $2 AND role = 'member'", [
      parseIdParam((request.params as { id: string }).id), request.currentUser!.id,
    ]);
    if (!rows[0]) throw new SubscriptionError(404, "Ekip üyesi bulunamadı.");
    return rows[0];
  };
  /** Verilen alan adları hesabın kendisinin olmalı. */
  async function checkDomains(userId: number, domains: number[] | null): Promise<void> {
    if (!domains) return;
    if (!domains.length) throw new SubscriptionError(400, "En az bir alan adı seçin veya bütün alan adlarını verin.");
    const { rows } = await pg.query<{ found: number }>("SELECT COUNT(*)::int AS found FROM domains WHERE user_id = $1 AND id = ANY($2)", [userId, domains]);
    if (rows[0].found !== new Set(domains).size) throw new SubscriptionError(404, "Seçilen alan adlarından biri bu hesapta yok.");
  }

  fastify.get("/api/account/members", self, async (request) => {
    const { rows } = await pg.query(
      `SELECT id, username, email, member_scope AS scope, created_at, totp_enabled_at IS NOT NULL AS two_factor,
              (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = users.id) AS last_seen_at
         FROM users WHERE owner_id = $1 ORDER BY username`,
      [request.currentUser!.id],
    );
    const { rows: domains } = await pg.query("SELECT id, domain_name FROM domains WHERE user_id = $1 ORDER BY domain_name", [request.currentUser!.id]);
    return { members: rows, areas: AREAS, domains };
  });

  fastify.post("/api/account/members", self, async (request, reply) => {
    const input = memberSchema.extend({ confirm_password: z.string().min(1).max(256) }).parse(request.body);
    const owner = request.currentUser!;
    if (!(await confirmPassword(fastify, request, reply, input.confirm_password))) return reply;
    if (input.email === env.OWNER_EMAIL) throw new SubscriptionError(400, "Bu e-posta yönetici hesabına ait.");
    await checkDomains(owner.id, input.scope.domains);
    const { rows: counted } = await pg.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM users WHERE owner_id = $1", [owner.id]);
    if (counted[0].count >= MAX_MEMBERS) throw new SubscriptionError(409, `Bir hesapta en çok ${MAX_MEMBERS} ekip üyesi olabilir.`);
    const password = input.password ?? generateDbPassword();
    try {
      const { rows } = await pg.query<{ id: number }>(
        "INSERT INTO users (username, email, password_hash, role, owner_id, member_scope) VALUES ($1, $2, $3, 'member', $4, $5) RETURNING id",
        [input.username, input.email, await hashPassword(password), owner.id, JSON.stringify(input.scope)],
      );
      await recordAuth(fastify, request, "member.added", { target: input.email });
      return reply.code(201).send({ id: rows[0].id, email: input.email, password });
    } catch (err) {
      if (pgCode(err) !== "23505") throw err;
      throw new SubscriptionError(409, "Bu e-posta veya kullanıcı adı zaten kayıtlı.");
    }
  });

  fastify.put("/api/account/members/:id", self, async (request) => {
    const { scope } = z.object({ scope: memberScopeSchema }).strict().parse(request.body);
    const found = await member(request);
    await checkDomains(request.currentUser!.id, scope.domains);
    // Açık oturumlar kapanmaz: yetki her istekte yeniden okunur, değişiklik hemen geçerlidir.
    await pg.query("UPDATE users SET member_scope = $2 WHERE id = $1", [found.id, JSON.stringify(scope)]);
    await recordAuth(fastify, request, "member.changed", { target: found.email });
    return { ok: true };
  });

  fastify.post("/api/account/members/:id/reset", self, async (request, reply) => {
    const { confirm_password } = z.object({ confirm_password: z.string().min(1).max(256) }).strict().parse(request.body);
    const found = await member(request);
    if (!(await confirmPassword(fastify, request, reply, confirm_password))) return reply;
    const password = generateDbPassword();
    await pg.query("UPDATE users SET password_hash = $2 WHERE id = $1", [found.id, await hashPassword(password)]);
    await disableTwoFactor(pg, found.id);
    await destroyUserSessions(pg, found.id);
    await recordAuth(fastify, request, "member.reset", { target: found.email });
    return { email: found.email, password };
  });

  fastify.delete("/api/account/members/:id", self, async (request) => {
    const found = await member(request);
    await pg.query("DELETE FROM users WHERE id = $1 AND role = 'member'", [found.id]);
    await recordAuth(fastify, request, "member.removed", { target: found.email });
    return { ok: true };
  });
};

export default subscriptionsRoutes;
