import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { AppsAgentError, appsModuleEnabled } from "../lib/apps-agent.js";
import { parseIdParam } from "../lib/domain.js";
import { rootArgs } from "../lib/root.js";
import { callTargetAgent, hasServerAccess, type ServerAccessLevel } from "../lib/servers.js";

const execFileAsync = promisify(execFile);

/**
 * Docker yönetimi. Yerel sunucu yalnız yöneticiye açıktır; ?server_id=<id> ile
 * uzak sunucularda sunucu bazlı yetkiye (viewer: salt okunur, operator/deployer:
 * tam konteyner yönetimi) göre işlem yapılır. Panelin kendi konteynerleri başka
 * bir Docker'dadır ve bu uçlardan hiç ulaşılamaz.
 */
const dockerRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);

  async function resolveServerId(
    request: FastifyRequest,
    reply: FastifyReply,
    required: ServerAccessLevel,
  ): Promise<{ ok: true; serverId: number | null } | { ok: false }> {
    const raw = (request.query as { server_id?: string } | undefined)?.server_id;
    if (!raw || raw === "local") {
      if (request.currentUser!.role !== "admin") {
        reply.code(403).send({ error: "Yerel Docker yönetimi yalnız yöneticiye açıktır." });
        return { ok: false };
      }
      return { ok: true, serverId: null };
    }
    // "-12": bu sunucuda 12 numaralı hesabın kendi çalışma ortamı.
    const account = /^-([1-9]\d{0,8})$/.exec(raw);
    if (account && request.currentUser!.role === "admin") return { ok: true, serverId: -Number(account[1]) };
    const serverId = parseIdParam(raw);
    if (serverId === null) {
      reply.code(400).send({ error: "Geçersiz sunucu kimliği." });
      return { ok: false };
    }
    const allowed = await hasServerAccess(fastify.pg, request.currentUser!, serverId, required);
    if (!allowed) {
      reply.code(403).send({ error: "Bu sunucunun Docker yönetimi için yetkiniz yok." });
      return { ok: false };
    }
    return { ok: true, serverId };
  }

  fastify.get("/api/docker/status", async (request, reply) => {
    const target = await resolveServerId(request, reply, "viewer");
    if (!target.ok) return;
    if (target.serverId === null && !appsModuleEnabled()) {
      return { enabled: false, info: null, error: null };
    }
    try {
      return { enabled: true, info: await callTargetAgent(fastify.pg, target.serverId, "GET", "/info", undefined, 10_000), error: null };
    } catch (err) {
      return { enabled: true, info: null, error: (err as Error).message };
    }
  });

  fastify.get("/api/docker/system-containers", { preHandler: fastify.requireAdmin }, async () => {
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

  async function forward(
    request: FastifyRequest,
    reply: FastifyReply,
    path: string,
    required: ServerAccessLevel,
    ok = 200,
    timeoutMs?: number,
  ) {
    const target = await resolveServerId(request, reply, required);
    if (!target.ok) return;
    try {
      const result = await callTargetAgent(fastify.pg, target.serverId, request.method, path, request.body ?? undefined, timeoutMs);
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
    fastify.get(`/api/docker/${list}`, (request, reply) => forward(request, reply, `/${list}`, "viewer"));
  }
  fastify.get("/api/docker/containers/:id", (request, reply) => forward(request, reply, `/containers/${id(request)}`, "viewer"));
  fastify.get("/api/docker/containers/:id/logs", (request, reply) =>
    forward(request, reply, `/containers/${id(request)}/logs?tail=500`, "viewer"),
  );

  for (const kind of ["containers", "volumes", "networks"]) {
    fastify.post(`/api/docker/${kind}`, (request, reply) => {
      request.auditTarget = String((request.body as { name?: unknown } | null)?.name ?? "").slice(0, 60) || null;
      return forward(request, reply, `/${kind}`, "operator", 201);
    });
  }
  for (const kind of ["containers", "images", "volumes", "networks"]) {
    fastify.delete(`/api/docker/${kind}/:id`, (request, reply) => {
      request.auditTarget = (request.params as { id: string }).id;
      return forward(request, reply, `/${kind}/${id(request)}`, "operator");
    });
  }
  for (const action of ["start", "stop", "restart"]) {
    fastify.post(`/api/docker/containers/:id/${action}`, (request, reply) => {
      request.auditTarget = (request.params as { id: string }).id;
      return forward(request, reply, `/containers/${id(request)}/${action}`, "operator");
    });
  }
  fastify.post("/api/docker/containers/:id/update", (request, reply) => {
    request.auditTarget = (request.params as { id: string }).id;
    return forward(request, reply, `/containers/${id(request)}/update`, "operator", 200, 600_000);
  });
  fastify.post("/api/docker/containers/:id/rollback", (request, reply) => {
    request.auditTarget = (request.params as { id: string }).id;
    return forward(request, reply, `/containers/${id(request)}/rollback`, "operator", 200, 120_000);
  });
  fastify.put("/api/docker/containers/:id/limits", (request, reply) => {
    request.auditTarget = (request.params as { id: string }).id;
    return forward(request, reply, `/containers/${id(request)}/limits`, "operator");
  });
  fastify.post("/api/docker/images/pull", (request, reply) => {
    request.auditTarget = String((request.body as { image?: unknown } | null)?.image ?? "").slice(0, 255) || null;
    return forward(request, reply, "/images/pull", "operator", 202);
  });
};

export default dockerRoutes;
