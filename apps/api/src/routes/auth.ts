import crypto from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { Role } from "@studio-panel/shared";
import { z } from "zod";
import { panelLoginAllowed } from "../lib/access.js";
import { clientIp, rateLimitAddress } from "../lib/client-ip.js";
import { hitRateLimit } from "../lib/rate-limit.js";
import { registerInputSchema, loginInputSchema, secondFactorCodeSchema } from "@studio-panel/shared";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { createSession, destroySession, SESSION_COOKIE_NAME } from "../lib/session.js";
import {
  createChallenge,
  dropChallenge,
  secondFactorLimited,
  takeChallenge,
  verifySecondFactor,
} from "../lib/two-factor.js";
import { reportFailedLogin } from "../lib/guard.js";
import { recordAuth } from "../lib/audit.js";
import { env } from "../env.js";
import { effectiveRights } from "../lib/hosting-rights.js";
import { invalidInput } from "../lib/validation.js";

const COOKIE_OPTS = {
  path: "/",
  httpOnly: true,
  sameSite: "lax" as const,
  // Token zaten kriptografik olarak rastgele (32 byte) ve DB'de hash'lenerek
  // doğrulanıyor; ayrıca imzalamaya gerek yok (imzalı olsaydı okuma tarafında
  // unsignCookie kullanmak gerekirdi — basitlik için opaque token tercih edildi).
};

/**
 * Oturum çerezinin `secure` bayrağı İSTEĞİN ŞEMASINA göre belirlenir.
 *
 * NEDEN SABİT DEĞİL: panel 2026-09-03'e kadar yalnızca HTTP'deydi ve çerez
 * korumasız taşınıyordu. Artık `panel.ornek.test` HTTPS'te — ama IP
 * üzerinden HTTP erişimi de bilerek duruyor (yönetici kendini dışarıda
 * bırakmasın diye). Çerezi koşulsuz `secure` yapmak o yoldan girişi
 * sessizce imkânsız kılardı: tarayıcı çerezi hiç saklamaz, kullanıcı
 * "giriş çalışmıyor" der ve sebebi hiçbir yerde görünmez.
 *
 * `X-Forwarded-Proto`'yu nginx yazıyor (bkz. studio-panel-ssl.conf).
 * Başlık taklit edilse bile yön güvenli: en kötü ihtimalle HTTP
 * istemcisine `secure` çerez verilir, tarayıcı onu saklamaz ve giriş
 * BAŞARISIZ olur — açık bırakmaz, kapatır.
 */
export function cookieOptsFor(request: { headers: Record<string, unknown> }) {
  const proto = request.headers["x-forwarded-proto"];
  const isHttps = typeof proto === "string" && proto.split(",")[0].trim() === "https";
  return { ...COOKIE_OPTS, secure: isHttps };
}

// Kayıtlı olmayan adreste de aynı süre harcanır; yanıt süresi adresin
// kayıtlı olup olmadığını ele vermez.
const absentUserHash = hashPassword(crypto.randomBytes(16).toString("hex"));

const verifyInputSchema = z.object({
  challenge: z.string().length(64),
  code: secondFactorCodeSchema,
});

interface LoginUser {
  id: number;
  username: string;
  email: string;
  role: Role;
  suspended?: string | null;
}

const authRoutes: FastifyPluginAsync = async (fastify) => {
  async function openSession(request: FastifyRequest, reply: FastifyReply, user: LoginUser) {
    const { token, expiresAt } = await createSession(fastify.pg, user.id, {
      ip: clientIp(request),
      userAgent: request.headers["user-agent"],
    });
    reply.setCookie(SESSION_COOKIE_NAME, token, { ...cookieOptsFor(request), expires: expiresAt });
    return { user: { id: user.id, username: user.username, email: user.email, role: user.role } };
  }

  fastify.post("/api/auth/register", async (request, reply) => {
    if (!env.ALLOW_PUBLIC_REGISTRATION) {
      reply.code(404);
      return { error: "Kayıt kapalı. Bu panel tek yönetici için ayrılmıştır." };
    }
    const parsed = registerInputSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { username, email, password } = parsed.data;

    const existing = await fastify.pg.query(
      "SELECT id FROM users WHERE email = $1 OR username = $2",
      [email, username],
    );
    if (existing.rows.length > 0) {
      reply.code(409);
      return { error: "Bu e-posta veya kullanıcı adı zaten kayıtlı." };
    }

    const passwordHash = await hashPassword(password);
    const { rows } = await fastify.pg.query(
      "INSERT INTO users (username, email, password_hash) VALUES ($1,$2,$3) RETURNING id, username, email, role, created_at",
      [username, email, passwordHash],
    );
    const user = rows[0];

    await openSession(request, reply, user);
    reply.code(201);
    return { user };
  });

  fastify.post("/api/auth/login", async (request, reply) => {
    const parsed = loginInputSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { email, password } = parsed.data;

    const ip = clientIp(request);
    if (hitRateLimit(`login:ip:${rateLimitAddress(ip)}`, 20, 60_000) || hitRateLimit(`login:email:${email}`, 8, 60_000)) {
      // Sınır aşıldıktan sonra dakikada bir satır yeter; kayıt saldırıyla şişmesin.
      if (!hitRateLimit(`login:log:${rateLimitAddress(ip)}`, 1, 60_000)) {
        await recordAuth(fastify, request, "login.blocked", { actor: email, outcome: "denied" });
      }
      reply.code(429);
      return { error: "Çok fazla deneme. Bir dakika sonra tekrar deneyin." };
    }

    // Panel üç tür girişe açık: tek yönetici hesabı (OWNER_EMAIL), bayi hesapları
    // (role=reseller) ve müşteri hesapları (role=customer). Bayi ve müşteri
    // hesaplarını yönetici (bayi yalnız kendi müşterilerini) açabilir.
    const { rows } = await fastify.pg.query(
      `SELECT id, username, email, password_hash, role, totp_enabled_at, account_suspended(COALESCE(owner_id, id), 'panel') AS suspended
         FROM users WHERE email = $1 AND (role IN ('customer', 'reseller', 'member') OR email = $2)`,
      [email, env.OWNER_EMAIL],
    );
    const user = rows[0];
    const passwordOk = await verifyPassword(password, user?.password_hash ?? (await absentUserHash));
    if (!user || !passwordOk) {
      await recordAuth(fastify, request, "login.failed", { actor: email, userId: user?.id, outcome: "denied" });
      reportFailedLogin(request);
      reply.code(401);
      return { error: "E-posta veya parola hatalı." };
    }
    if (!(await allowedHere(request, reply, user))) return reply;
    if (user.suspended === "closed") {
      await recordAuth(fastify, request, "login.refused", { actor: user.email, userId: user.id, outcome: "denied" });
      return reply.code(403).send({ error: "Aboneliğiniz askıda ve panel girişi kapalı. Hosting sağlayıcınızla görüşün." });
    }
    if (user.totp_enabled_at) {
      return { two_factor_required: true, challenge: createChallenge(user.id) };
    }
    await recordAuth(fastify, request, "login.ok", { actor: user.email, userId: user.id });
    return openSession(request, reply, user);
  });

  /** IP ve ülke kuralı parola doğrulandıktan sonra denetlenir; yabancı biri kuralın varlığını öğrenemez. */
  async function allowedHere(request: FastifyRequest, reply: FastifyReply, user: { id: number; email: string }): Promise<boolean> {
    const ip = clientIp(request);
    if (await panelLoginAllowed(ip)) return true;
    await recordAuth(fastify, request, "login.refused", { actor: user.email, userId: user.id, outcome: "denied" });
    reply.code(403).send({ error: `Bu adresten (${ip}) panele giriş kapalı. Sunucu yöneticinize başvurun.` });
    return false;
  }

  // İkinci adım: parola doğrulanmış, oturum henüz açılmamıştır.
  fastify.post("/api/auth/login/verify", async (request, reply) => {
    const parsed = verifyInputSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { challenge, code } = parsed.data;
    const userId = takeChallenge(challenge);
    if (userId === null) {
      reply.code(410);
      return { error: "Doğrulama süresi doldu. Parolanızla yeniden giriş yapın." };
    }
    const { rows } = await fastify.pg.query("SELECT id, username, email, role, account_suspended(COALESCE(owner_id, id), 'panel') AS suspended FROM users WHERE id = $1", [userId]);
    const user = rows[0] as LoginUser | undefined;
    if (!user) {
      reply.code(410);
      return { error: "Doğrulama süresi doldu. Parolanızla yeniden giriş yapın." };
    }
    if (user.suspended === "closed") {
      dropChallenge(challenge);
      await recordAuth(fastify, request, "login.refused", { actor: user.email, userId, outcome: "denied" });
      return reply.code(403).send({ error: "Aboneliğiniz askıda ve panel girişi kapalı. Hosting sağlayıcınızla görüşün." });
    }
    if (secondFactorLimited(userId)) {
      reply.code(429);
      return { error: "Çok fazla hatalı kod. On dakika sonra yeniden deneyin." };
    }
    const method = await verifySecondFactor(fastify.pg, userId, code);
    if (!method) {
      await recordAuth(fastify, request, "login.code_failed", { actor: user.email, userId, outcome: "denied" });
      reportFailedLogin(request);
      reply.code(401);
      return { error: "Kod geçersiz veya daha önce kullanılmış." };
    }
    dropChallenge(challenge);
    if (!(await allowedHere(request, reply, user))) return reply;
    await recordAuth(fastify, request, method === "recovery" ? "login.recovery" : "login.ok", {
      actor: user.email,
      userId,
    });
    return openSession(request, reply, user);
  });

  fastify.post("/api/auth/logout", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE_NAME];
    if (token) {
      await destroySession(fastify.pg, token);
      if (request.currentUser) await recordAuth(fastify, request, "logout");
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    return { ok: true };
  });

  fastify.get("/api/auth/me", async (request, reply) => {
    if (!request.currentUser) {
      if (request.cookies[SESSION_COOKIE_NAME] !== undefined) reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
      reply.code(401);
      return { error: "Yetkisiz" };
    }
    const rights = await effectiveRights(fastify.pg, request.currentUser);
    return { user: { ...request.currentUser, rights } };
  });
};

export default authRoutes;
