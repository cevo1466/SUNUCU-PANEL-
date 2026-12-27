import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { AppsAgentError, appsModuleEnabled, callAgent } from "../lib/apps-agent.js";

/**
 * Docker yönetimi, yalnız yönetici. Buradaki her uç agent'ın tek bir işlemine
 * karşılık gelir; girdiyi agent doğrular (agent/spec.ts). Panelin kendi
 * konteynerleri başka bir Docker'dadır, bu uçlardan hiç ulaşılamaz.
 */
const dockerRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

  fastify.get("/api/docker/status", async () => {
    if (!appsModuleEnabled()) return { enabled: false, info: null, error: null };
    try {
      return { enabled: true, info: await callAgent("GET", "/info", undefined, 10_000), error: null };
    } catch (err) {
      return { enabled: true, info: null, error: (err as Error).message };
    }
  });

  async function forward(request: FastifyRequest, reply: FastifyReply, path: string, ok = 200) {
    try {
      const result = await callAgent(request.method, path, request.body ?? undefined);
      reply.code(ok);
      return result;
    } catch (err) {
      if (!(err instanceof AppsAgentError)) throw err;
      reply.code(err.status);
      return { error: err.message };
    }
  }
  const id = (request: FastifyRequest) => encodeURIComponent((request.params as { id: string }).id);

  for (const list of ["containers", "stats", "images", "pulls", "volumes", "networks"]) {
    fastify.get(`/api/docker/${list}`, (request, reply) => forward(request, reply, `/${list}`));
  }
  fastify.get("/api/docker/containers/:id", (request, reply) => forward(request, reply, `/containers/${id(request)}`));
  fastify.get("/api/docker/containers/:id/logs", (request, reply) =>
    forward(request, reply, `/containers/${id(request)}/logs?tail=500`),
  );

  for (const kind of ["containers", "volumes", "networks"]) {
    fastify.post(`/api/docker/${kind}`, (request, reply) => {
      request.auditTarget = String((request.body as { name?: unknown } | null)?.name ?? "").slice(0, 60) || null;
      return forward(request, reply, `/${kind}`, 201);
    });
  }
  for (const kind of ["containers", "images", "volumes", "networks"]) {
    fastify.delete(`/api/docker/${kind}/:id`, (request, reply) => {
      request.auditTarget = (request.params as { id: string }).id;
      return forward(request, reply, `/${kind}/${id(request)}`);
    });
  }
  for (const action of ["start", "stop", "restart"]) {
    fastify.post(`/api/docker/containers/:id/${action}`, (request, reply) => {
      request.auditTarget = (request.params as { id: string }).id;
      return forward(request, reply, `/containers/${id(request)}/${action}`);
    });
  }
  fastify.put("/api/docker/containers/:id/limits", (request, reply) => {
    request.auditTarget = (request.params as { id: string }).id;
    return forward(request, reply, `/containers/${id(request)}/limits`);
  });
  fastify.post("/api/docker/images/pull", (request, reply) => {
    request.auditTarget = String((request.body as { image?: unknown } | null)?.image ?? "").slice(0, 255) || null;
    return forward(request, reply, "/images/pull", 202);
  });
};

export default dockerRoutes;
