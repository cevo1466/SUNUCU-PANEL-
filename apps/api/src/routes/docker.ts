import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { AppsAgentError, appsModuleEnabled, callAgent } from "../lib/apps-agent.js";
import { rootArgs } from "../lib/root.js";

const execFileAsync = promisify(execFile);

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

  fastify.get("/api/docker/system-containers", async () => {
    try {
      const { stdout } = await execFileAsync("sudo", rootArgs("system-containers"), { timeout: 10_000 });
      return stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [id = "", name = "", image = "", state = "", status = "", created_at = ""] = line.split("\t");
          return { id, name, image, state, status, created_at, protected: true, read_only: true };
        })
        .filter((item) => item.id && item.name);
    } catch {
      return [];
    }
  });

  async function forward(request: FastifyRequest, reply: FastifyReply, path: string, ok = 200, timeoutMs?: number) {
    try {
      const result = await callAgent(request.method, path, request.body ?? undefined, timeoutMs);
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
  fastify.post("/api/docker/containers/:id/update", (request, reply) => {
    request.auditTarget = (request.params as { id: string }).id;
    return forward(request, reply, `/containers/${id(request)}/update`, 200, 600_000);
  });
  fastify.post("/api/docker/containers/:id/rollback", (request, reply) => {
    request.auditTarget = (request.params as { id: string }).id;
    return forward(request, reply, `/containers/${id(request)}/rollback`, 200, 120_000);
  });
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
