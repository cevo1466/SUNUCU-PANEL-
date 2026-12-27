import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { passwordField, secondFactorCodeSchema } from "@studio-panel/shared";
import { auditLabel, recordAuth } from "../lib/audit.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { hitRateLimit } from "../lib/rate-limit.js";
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
const newPasswordSchema = passwordSchema.extend({ new_password: passwordField });

/** Kullanıcının KENDİ hesabı: iki adımlı giriş, oturumlar, parola. */
const accountRoutes: FastifyPluginAsync = async (fastify) => {
  const guard = { preHandler: fastify.requireAuth };

  /** Açık bir oturum yetmez: hassas değişiklikte parola yeniden sorulur. */
  async function passwordOk(request: FastifyRequest, reply: FastifyReply, password: string): Promise<boolean> {
    const userId = request.currentUser!.id;
    if (hitRateLimit(`reauth:${userId}`, 8, 60_000)) {
      reply.code(429).send({ error: "Çok fazla deneme. Bir dakika sonra tekrar deneyin." });
      return false;
    }
    const { rows } = await fastify.pg.query("SELECT password_hash FROM users WHERE id = $1", [userId]);
    if (rows[0] && (await verifyPassword(password, rows[0].password_hash))) return true;
    await recordAuth(fastify, request, "login.failed", { outcome: "denied" });
    // 401 değil: oturum geçerli, istemci girişe yönlendirmemeli.
    reply.code(403).send({ error: "Parola hatalı." });
    return false;
  }

  async function secondFactorOk(request: FastifyRequest, reply: FastifyReply, code: string): Promise<boolean> {
    const userId = request.currentUser!.id;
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
    const userId = request.currentUser!.id;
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
    const setup = await beginSetup(fastify.pg, request.currentUser!);
    if (!setup) return reply.code(409).send({ error: "İki adımlı giriş zaten açık." });
    return setup;
  });

  fastify.post("/api/account/two-factor/enable", guard, async (request, reply) => {
    const parsed = codeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    const userId = request.currentUser!.id;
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
    await disableTwoFactor(fastify.pg, request.currentUser!.id);
    await recordAuth(fastify, request, "2fa.disabled");
    return { ok: true };
  });

  fastify.post("/api/account/two-factor/recovery-codes", guard, async (request, reply) => {
    const parsed = confirmSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    if (!(await passwordOk(request, reply, parsed.data.password))) return reply;
    if (!(await secondFactorOk(request, reply, parsed.data.code))) return reply;
    const recoveryCodes = await renewRecoveryCodes(fastify.pg, request.currentUser!.id);
    await recordAuth(fastify, request, "2fa.codes");
    return { recovery_codes: recoveryCodes };
  });

  fastify.post("/api/account/password", guard, async (request, reply) => {
    const parsed = newPasswordSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(invalidInput(parsed.error.issues));
    if (!(await passwordOk(request, reply, parsed.data.password))) return reply;
    await fastify.pg.query("UPDATE users SET password_hash = $1 WHERE id = $2", [
      await hashPassword(parsed.data.new_password),
      request.currentUser!.id,
    ]);
    const closed = await destroyUserSessions(fastify.pg, request.currentUser!.id, request.sessionId);
    await recordAuth(fastify, request, "password.changed");
    return { ok: true, closed_sessions: closed };
  });

  fastify.delete("/api/account/sessions", guard, async (request) => {
    const closed = await destroyUserSessions(fastify.pg, request.currentUser!.id, request.sessionId);
    if (closed > 0) await recordAuth(fastify, request, "session.closed");
    return { ok: true, closed_sessions: closed };
  });

  fastify.delete("/api/account/sessions/:sessionId", guard, async (request, reply) => {
    const parsed = z.uuid().safeParse((request.params as { sessionId: string }).sessionId);
    const { rowCount } = parsed.success
      ? await fastify.pg.query("DELETE FROM sessions WHERE id = $1 AND user_id = $2", [parsed.data, request.currentUser!.id])
      : { rowCount: 0 };
    if (!rowCount) return reply.code(404).send({ error: "Oturum bulunamadı; süresi dolmuş olabilir." });
    await recordAuth(fastify, request, "session.closed");
    return { ok: true };
  });
};

export default accountRoutes;
