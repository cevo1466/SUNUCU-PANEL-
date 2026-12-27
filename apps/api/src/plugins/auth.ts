import fp from "fastify-plugin";
import cookie from "@fastify/cookie";
import type { FastifyPluginAsync } from "fastify";
import { can, type Permission } from "@studio-panel/shared";
import { env } from "../env.js";
import { resolveSession, SESSION_COOKIE_NAME } from "../lib/session.js";

export interface CurrentUser {
  id: number;
  username: string;
  email: string;
  role: "admin" | "customer";
}

declare module "fastify" {
  interface FastifyRequest {
    currentUser: CurrentUser | null;
    /** Açık oturumun kimliği (çerezdeki değer değildir). */
    sessionId: string | null;
  }
}

const authPlugin: FastifyPluginAsync = async (fastify) => {
  await fastify.register(cookie, {
    secret: env.SESSION_SECRET,
    hook: "onRequest",
  });

  fastify.decorateRequest("currentUser", null);
  fastify.decorateRequest("sessionId", null);

  fastify.addHook("onRequest", async (request) => {
    const token = request.cookies[SESSION_COOKIE_NAME];
    const session = token ? await resolveSession(fastify.pg, token) : null;
    request.currentUser = session?.user ?? null;
    request.sessionId = session?.sessionId ?? null;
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
    requirePermission: (
      permission: Permission,
    ) => (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => Promise<void>;
  }
}

export default fp(authPlugin, { name: "auth", dependencies: ["db"] });
