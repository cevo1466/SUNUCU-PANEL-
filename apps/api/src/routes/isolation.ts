import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { checkIsolation, IsolationError, repairPermissions, setIsolation, usesSharedPhp } from "../lib/isolation.js";
import { isIsolated, SiteUserError } from "../lib/site-user.js";
import { invalidInput } from "../lib/validation.js";

/** Yayındaki PHP sitelerinin kendi kullanıcısına geçirilmesi — yalnız yönetici. */
const isolationRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

  fastify.get("/api/domains/:id/isolation", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, "admin");
    if (!domain) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    return {
      isolated: isIsolated(domain.domain_name),
      shared_php: usesSharedPhp(domain.domain_name),
      check: await checkIsolation(domain.domain_name).catch((err: Error) => ({ error: err.message })),
    };
  });

  fastify.post("/api/domains/:id/isolation", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, "admin");
    if (!domain) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    const body = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return invalidInput(body.error.issues);
    }
    try {
      return { ok: true, ...(await setIsolation(fastify.pg, domain, body.data.enabled)) };
    } catch (err) {
      if (!(err instanceof IsolationError) && !(err instanceof SiteUserError)) throw err;
      request.log.warn({ domain: domain.domain_name, err }, "site izolasyonu değişmedi");
      reply.code(err instanceof IsolationError ? err.status : 409);
      return { error: err.message };
    }
  });

  // Eski sürümde panelden açılan dosyalar yalnız sahibine okunurdu; Nginx
  // onları sunamıyordu. İzinler kendiliğinden değil, yönetici isteyince açılır.
  fastify.post("/api/domains/:id/isolation/repair", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, "admin");
    if (!domain) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    try {
      return { ok: true, check: await repairPermissions(fastify.pg, domain) };
    } catch (err) {
      if (!(err instanceof IsolationError) && !(err instanceof SiteUserError)) throw err;
      reply.code(err instanceof IsolationError ? err.status : 409);
      return { error: err.message };
    }
  });
};

export default isolationRoutes;
