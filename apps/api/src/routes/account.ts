import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { passwordField, secondFactorCodeSchema } from "@studio-panel/shared";
import { createApiKey, deleteApiKey, listApiKeys, MAX_KEYS_PER_USER } from "../lib/api-keys.js";
import { auditLabel, recordAuth } from "../lib/audit.js";
import { parseIdParam } from "../lib/domain.js";
import {
  customerCloudflareInputSchema,
  deleteCustomerCloudflare,
  getCustomerCloudflareMeta,
  saveCustomerCloudflare,
} from "../lib/customer-cloudflare.js";
import { hostingRightProblem } from "../lib/hosting-rights.js";
import { hashPassword } from "../lib/password.js";
import { confirmPassword } from "../lib/reauth.js";
import { destroyUserSessions } from "../lib/session.js";
import {
  beginSetup,
  disableTwoFactor,
  renewRecoveryCodes,
  secondFactorLimited,
  verifySecondFactor,
  verifyTotp,
} from "../lib/two-factor.js";
import { invalidInput } from "../lib/validation.js";

const passwordSchema = z.object({ password: z.string().min(1).max(256) });
const codeSchema = z.object({ code: secondFactorCodeSchema });
const confirmSchema = passwordSchema.extend(codeSchema.shape);
const apiKeySchema = passwordSchema.extend({
  name: z.string().trim().min(1).max(60),
  read_only: z.boolean(),
  /** null = süresiz. */
  days: z.number().int().min(1).max(3650).nullable(),
});
const newPasswordSchema = passwordSchema.extend({ new_password: passwordField });

/** Kullanıcının KENDİ hesabı: iki adımlı giriş, oturumlar, parola. */
const accountRoutes: FastifyPluginAsync = async (fastify) => {
  const guard = { preHandler: fastify.requireAuth };

  const passwordOk = (request: FastifyRequest, reply: FastifyReply, password: string) =>
    confirmPassword(fastify, request, reply, password);

  async function secondFactorOk(request: FastifyRequest, reply: FastifyReply, code: string): Promise<boolean> {
    const userId = request.currentUser!.loginId;
    if (secondFactorLimited(userId)) {
      reply.code(429).send({ error: "Çok fazla hatalı kod. On dakika sonra yeniden deneyin." });
      return false;
    }
    if (await verifySecondFactor(fastify.pg, userId, code)) return true;
    await recordAuth(fastify, request, "login.code_failed", { outcome: "denied" });
    reply.code(403).send({ error: "Kod geçersiz veya daha önce kullanılmış." });
    return false;
  }

  fastify.get("/api/account/security", guard, async (request) => {
    const userId = request.currentUser!.loginId;
    const [account, codes, sessions, events] = await Promise.all([
      fastify.pg.query("SELECT totp_enabled_at FROM users WHERE id = $1", [userId]),
      fastify.pg.query(
        "SELECT COUNT(*)::int AS left FROM user_recovery_codes WHERE user_id = $1 AND used_at IS NULL",
        [userId],
      ),
      fastify.pg.query(
        `SELECT id, ip, user_agent, created_at AT TIME ZONE current_setting('TimeZone') AS created_at, last_seen_at
           FROM sessions WHERE user_id = $1 AND expires_at > NOW()
          ORDER BY last_seen_at DESC NULLS LAST`,
        [userId],
      ),
      fastify.pg.query(
        `SELECT id, created_at, action, outcome, ip FROM audit_events
          WHERE user_id = $1 AND kind = 'auth' ORDER BY id DESC LIMIT 15`,
        [userId],
      ),
    ]);
    return {
      two_factor: {
        enabled: account.rows[0]?.totp_enabled_at != null,
        enabled_at: account.rows[0]?.totp_enabled_at ?? null,
        recovery_codes_left: codes.rows[0].left,
      },
      sessions: sessions.rows.map((row) => ({ ...row, current: row.id === request.sessionId })),
      events: events.rows.map((row) => ({ ...row, id: Number(row.id), label: auditLabel("auth", row.action) })),
    };
  });

  fastify.post("/api/account/two-factor/setup", guard, async (request, reply) => {
    const parsed = passwordSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    if (!(await passwordOk(request, reply, parsed.data.password))) return reply;
    const setup = await beginSetup(fastify.pg, { id: request.currentUser!.loginId, email: request.currentUser!.email });
    if (!setup) return reply.code(409).send({ error: "İki adımlı giriş zaten açık." });
    return setup;
  });

  fastify.post("/api/account/two-factor/enable", guard, async (request, reply) => {
    const parsed = codeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    const userId = request.currentUser!.loginId;
    if (secondFactorLimited(userId)) {
      return reply.code(429).send({ error: "Çok fazla hatalı kod. On dakika sonra yeniden deneyin." });
    }
    const { rows } = await fastify.pg.query("SELECT totp_enabled_at FROM users WHERE id = $1", [userId]);
    if (rows[0]?.totp_enabled_at) return reply.code(409).send({ error: "İki adımlı giriş zaten açık." });
    if (!(await verifyTotp(fastify.pg, userId, parsed.data.code.replace(/\s/g, "")))) {
      return reply.code(403).send({ error: "Kod eşleşmedi. Telefonunuzun saatinin doğru olduğunu kontrol edin." });
    }
    const recoveryCodes = await renewRecoveryCodes(fastify.pg, userId, true);
    await destroyUserSessions(fastify.pg, userId, request.sessionId);
    await recordAuth(fastify, request, "2fa.enabled");
    return { recovery_codes: recoveryCodes };
  });

  fastify.post("/api/account/two-factor/disable", guard, async (request, reply) => {
    const parsed = confirmSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    if (!(await passwordOk(request, reply, parsed.data.password))) return reply;
    if (!(await secondFactorOk(request, reply, parsed.data.code))) return reply;
    await disableTwoFactor(fastify.pg, request.currentUser!.loginId);
    await recordAuth(fastify, request, "2fa.disabled");
    return { ok: true };
  });

  fastify.post("/api/account/two-factor/recovery-codes", guard, async (request, reply) => {
    const parsed = confirmSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    if (!(await passwordOk(request, reply, parsed.data.password))) return reply;
    if (!(await secondFactorOk(request, reply, parsed.data.code))) return reply;
    const recoveryCodes = await renewRecoveryCodes(fastify.pg, request.currentUser!.loginId);
    await recordAuth(fastify, request, "2fa.codes");
    return { recovery_codes: recoveryCodes };
  });

  fastify.post("/api/account/password", guard, async (request, reply) => {
    const parsed = newPasswordSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    if (!(await passwordOk(request, reply, parsed.data.password))) return reply;
    await fastify.pg.query("UPDATE users SET password_hash = $1 WHERE id = $2", [
      await hashPassword(parsed.data.new_password),
      request.currentUser!.loginId,
    ]);
    const closed = await destroyUserSessions(fastify.pg, request.currentUser!.loginId, request.sessionId);
    await recordAuth(fastify, request, "password.changed");
    return { ok: true, closed_sessions: closed };
  });

  fastify.get("/api/account/api-keys", guard, async (request) => ({
    keys: await listApiKeys(fastify.pg, request.currentUser!.loginId),
  }));

  fastify.post("/api/account/api-keys", guard, async (request, reply) => {
    const parsed = apiKeySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    const { password, ...input } = parsed.data;
    if (!(await passwordOk(request, reply, password))) return reply;
    const created = await createApiKey(fastify.pg, request.currentUser!.loginId, input);
    if (!created) return reply.code(409).send({ error: `Bir hesapta en çok ${MAX_KEYS_PER_USER} API anahtarı olabilir.` });
    await recordAuth(fastify, request, "apikey.created", { target: input.name });
    return reply.code(201).send(created);
  });

  fastify.delete("/api/account/api-keys/:id", guard, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (!(await deleteApiKey(fastify.pg, request.currentUser!.loginId, id))) {
      return reply.code(404).send({ error: "API anahtarı bulunamadı." });
    }
    await recordAuth(fastify, request, "apikey.deleted");
    return { ok: true };
  });

  fastify.delete("/api/account/sessions", guard, async (request) => {
    const closed = await destroyUserSessions(fastify.pg, request.currentUser!.loginId, request.sessionId);
    if (closed > 0) await recordAuth(fastify, request, "session.closed");
    return { ok: true, closed_sessions: closed };
  });

  fastify.delete("/api/account/sessions/:sessionId", guard, async (request, reply) => {
    const parsed = z.uuid().safeParse((request.params as { sessionId: string }).sessionId);
    const { rowCount } = parsed.success
      ? await fastify.pg.query("DELETE FROM sessions WHERE id = $1 AND user_id = $2", [parsed.data, request.currentUser!.loginId])
      : { rowCount: 0 };
    if (!rowCount) return reply.code(404).send({ error: "Oturum bulunamadı; süresi dolmuş olabilir." });
    await recordAuth(fastify, request, "session.closed");
    return { ok: true };
  });

  // --- Hesap bazlı Cloudflare API anahtarı (müşteri/bayi kendi hesabı için) ---
  fastify.get("/api/account/cloudflare", guard, async (request, reply) => {
    if (request.currentUser!.member) {
      return reply.code(403).send({ error: "Ekip üyeleri Cloudflare anahtarını yönetemez." });
    }
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "dns");
    if (denied) return reply.code(403).send({ error: denied });
    return { cloudflare: await getCustomerCloudflareMeta(fastify.pg, request.currentUser!.id) };
  });

  fastify.put("/api/account/cloudflare", guard, async (request, reply) => {
    if (request.currentUser!.member) {
      return reply.code(403).send({ error: "Ekip üyeleri Cloudflare anahtarını yönetemez." });
    }
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "dns");
    if (denied) return reply.code(403).send({ error: denied });
    const parsed = customerCloudflareInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    const saved = await saveCustomerCloudflare(fastify.pg, request.currentUser!.id, parsed.data);
    await recordAuth(fastify, request, "cloudflare.saved", { target: parsed.data.label || "Cloudflare" });
    return { cloudflare: saved };
  });

  fastify.delete("/api/account/cloudflare", guard, async (request, reply) => {
    if (request.currentUser!.member) {
      return reply.code(403).send({ error: "Ekip üyeleri Cloudflare anahtarını yönetemez." });
    }
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "dns");
    if (denied) return reply.code(403).send({ error: denied });
    const removed = await deleteCustomerCloudflare(fastify.pg, request.currentUser!.id);
    if (removed) await recordAuth(fastify, request, "cloudflare.deleted");
    return { ok: true, removed };
  });
};

export default accountRoutes;
