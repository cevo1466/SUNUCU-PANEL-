import fp from "fastify-plugin";
import cookie from "@fastify/cookie";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { can, type Permission, type Role } from "@studio-panel/shared";
import { env } from "../env.js";
import { bearerToken, KEY_REQUESTS_PER_MINUTE, keyProblem, resolveApiKey } from "../lib/api-keys.js";
import { clientIp, rateLimitAddress } from "../lib/client-ip.js";
import { memberProblem, type MemberScope, suspendedProblem } from "../lib/members.js";
import { hitRateLimit } from "../lib/rate-limit.js";
import { resolveSession, SESSION_COOKIE_NAME } from "../lib/session.js";

export interface CurrentUser {
  /** Verilerin sahibi olan hesap. Ekip üyesinde hesap sahibinin numarasıdır. */
  id: number;
  /** Girişin kendi numarası: parola, iki adımlı giriş ve oturumlar bununla aranır. */
  loginId: number;
  username: string;
  email: string;
  role: Role;
  /** Doluysa bu giriş sınırlı bir ekip üyesidir (lib/members.ts). */
  member: MemberScope | null;
  /** Askıdaki hesabın panel erişimi; null = askıda değil. */
  suspended: "readonly" | "closed" | null;
}

declare module "fastify" {
  interface FastifyRequest {
    currentUser: CurrentUser | null;
    /** Açık oturumun kimliği (çerezdeki değer değildir). */
    sessionId: string | null;
    /** İstek API anahtarıyla geldiyse anahtarın adı. */
    apiKeyName: string | null;
  }
}

/** Ekip üyesinin yetkisi ve askı, uçlardan önce tek noktada denetlenir. */
function accountProblem(user: CurrentUser, request: FastifyRequest): string | null {
  const route = request.routeOptions.url;
  if (user.suspended) {
    const problem = suspendedProblem(user.suspended, request.method, route);
    if (problem) return problem;
  }
  return user.member && memberProblem(user.member, request.method, route, request.params as Record<string, string>);
}

const authPlugin: FastifyPluginAsync = async (fastify) => {
  await fastify.register(cookie, {
    secret: env.SESSION_SECRET,
    hook: "onRequest",
  });

  fastify.decorateRequest("currentUser", null);
  fastify.decorateRequest("sessionId", null);
  fastify.decorateRequest("apiKeyName", null);

  fastify.addHook("onRequest", async (request, reply) => {
    // Anahtar verilmişse çerez okunmaz: istek yalnız anahtarın yetkisiyle çalışır.
    const bearer = bearerToken(request.headers.authorization);
    if (bearer) {
      if (hitRateLimit(`key-ip:${rateLimitAddress(clientIp(request))}`, KEY_REQUESTS_PER_MINUTE * 5, 60_000)) {
        return reply.code(429).send({ error: "Çok fazla istek. Bir dakika sonra yeniden deneyin." });
      }
      const resolved = await resolveApiKey(fastify.pg, bearer);
      if (!resolved) return reply.code(401).send({ error: "API anahtarı geçersiz veya süresi dolmuş." });
      if (hitRateLimit(`key:${resolved.key.id}`, KEY_REQUESTS_PER_MINUTE, 60_000)) {
        return reply.code(429).send({ error: `Bir API anahtarı dakikada en çok ${KEY_REQUESTS_PER_MINUTE} istek yapabilir.` });
      }
      // Reddedilen istek de işlem geçmişinde sahibiyle görünsün.
      request.currentUser = resolved.user;
      request.apiKeyName = resolved.key.name;
      const problem = keyProblem(resolved.key.readOnly, request.method, request.routeOptions.url) ?? accountProblem(resolved.user, request);
      return problem ? reply.code(403).send({ error: problem }) : undefined;
    }
    const token = request.cookies[SESSION_COOKIE_NAME];
    const session = token ? await resolveSession(fastify.pg, token) : null;
    if (token !== undefined && !session) reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    request.currentUser = session?.user ?? null;
    request.sessionId = session?.sessionId ?? null;
    const problem = session && accountProblem(session.user, request);
    if (problem) return reply.code(403).send({ error: problem });
  });

  fastify.decorate(
    "requireAuth",
    async (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
      if (!request.currentUser) {
        reply.code(401).send({ error: "Yetkisiz — giriş yapmalısınız." });
      }
    },
  );

  // Domain başına müşteri girişleri eklendiği için bazı işlemler (domain
  // oluşturma/silme, müşteri hesabı yönetimi) yalnızca admin'e açık kalmalı —
  // aksi halde bir müşteri kendi domainini silebilir veya yeni domain açabilirdi.
  fastify.decorate(
    "requireAdmin",
    async (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
      if (!request.currentUser) {
        reply.code(401).send({ error: "Yetkisiz — giriş yapmalısınız." });
        return;
      }
      if (request.currentUser.role !== "admin") {
        reply.code(403).send({ error: "Bu işlem yalnızca yönetici hesabına açık." });
      }
    },
  );

  fastify.decorate(
    "requireAdminOrReseller",
    async (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
      if (!request.currentUser) {
        reply.code(401).send({ error: "Yetkisiz — giriş yapmalısınız." });
        return;
      }
      if (request.currentUser.role !== "admin" && request.currentUser.role !== "reseller") {
        reply.code(403).send({ error: "Bu işlem yalnızca yönetici veya bayi hesabına açık." });
      }
    },
  );

  fastify.decorate(
    "requirePermission",
    (permission: Permission) =>
      async (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
        if (!request.currentUser) {
          reply.code(401).send({ error: "Yetkisiz — giriş yapmalısınız." });
        } else if (!can(request.currentUser.role, permission)) {
          reply.code(403).send({ error: "Hesabınızın bu işlem için yetkisi yok." });
        }
      },
  );
};

declare module "fastify" {
  interface FastifyInstance {
    requireAuth: (
      request: import("fastify").FastifyRequest,
      reply: import("fastify").FastifyReply,
    ) => Promise<void>;
    requireAdmin: (
      request: import("fastify").FastifyRequest,
      reply: import("fastify").FastifyReply,
    ) => Promise<void>;
    requireAdminOrReseller: (
      request: import("fastify").FastifyRequest,
      reply: import("fastify").FastifyReply,
    ) => Promise<void>;
    requirePermission: (
      permission: Permission,
    ) => (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => Promise<void>;
  }
}

export default fp(authPlugin, { name: "auth", dependencies: ["db"] });
