import type { FastifyPluginAsync } from "fastify";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { SERVICES } from "../lib/server-health.js";
import { LOG_SOURCES, readServerLog, readSiteLog, restartService, ServiceRestartError } from "../lib/server-logs.js";

/** Günlük okuma ve servis yeniden başlatma. Site günlüğünü domainin sahibi de görür. */
const serverLogsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/api/server/logs/:source", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const { source } = request.params as { source: string };
    const known = LOG_SOURCES.find((item) => item === source);
    if (!known) {
      reply.code(404);
      return { error: "Böyle bir günlük yok." };
    }
    return { lines: await readServerLog(known) };
  });

  fastify.post("/api/server/services/:name/restart", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const { name } = request.params as { name: string };
    const service = SERVICES.find((item) => item.name === name);
    request.auditTarget = service?.label ?? null;
    try {
      const pending = await restartService(name);
      if (pending) reply.code(202);
      return { ok: true, pending };
    } catch (err) {
      if (!(err instanceof ServiceRestartError)) throw err;
      request.log.warn({ err, service: name }, "servis yeniden başlatılamadı");
      reply.code(409);
      return { error: err.message };
    }
  });

  fastify.get("/api/domains/:id/logs", { preHandler: fastify.requireAuth }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const { id: userId, role } = request.currentUser!;
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, userId, role);
    if (!domain) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    const type = (request.query as { type?: string }).type ?? "access";
    if (type !== "access" && type !== "error") {
      reply.code(400);
      return { error: "Geçersiz günlük türü." };
    }
    return { lines: await readSiteLog(domain.domain_name, type) };
  });
};

export default serverLogsRoutes;
