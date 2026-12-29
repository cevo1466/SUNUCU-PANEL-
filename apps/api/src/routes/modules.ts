import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  getModuleJob,
  listModuleJobs,
  listModules,
  MODULE_BY_ID,
  ModuleError,
  startModuleAction,
} from "../lib/modules.js";
import { confirmPassword } from "../lib/reauth.js";
import { invalidInput } from "../lib/validation.js";

const actionBodySchema = z
  .object({
    action: z.enum(["install", "enable", "disable", "remove", "update", "repair"]),
    server_id: z.number().int().positive().nullable().optional(),
    options: z
      .object({
        with_fail2ban: z.boolean().optional(),
        account_id: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    password: z.string().min(1).max(256).optional(),
    idempotency_key: z.string().regex(/^[a-zA-Z0-9._:-]{8,80}$/).optional(),
  })
  .strict();

/**
 * Aynı köken (CSRF) denetimi: mutasyon yapan modül isteklerinde tarayıcı Origin/Referer
 * başlığı varsa istek Host başlığı ile eşleşmelidir.
 */
function sameOriginOk(request: FastifyRequest): boolean {
  const host = String(request.headers.host ?? "").toLowerCase();
  if (!host) return true;
  const origin = request.headers.origin;
  if (typeof origin === "string" && origin.length > 0) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  const referer = request.headers.referer;
  if (typeof referer === "string" && referer.length > 0) {
    try {
      return new URL(referer).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return true;
}

const modulesRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

  async function relay(reply: FastifyReply, run: () => Promise<unknown>) {
    try {
      const result = await run();
      return reply.sent ? reply : result;
    } catch (err) {
      if (!(err instanceof ModuleError)) throw err;
      reply.code(err.status);
      return { error: err.message };
    }
  }

  fastify.get("/api/modules", async (request, reply) => {
    const rawServer = (request.query as { server_id?: string }).server_id;
    let serverId: number | null = null;
    if (rawServer !== undefined && rawServer !== "" && rawServer !== "local") {
      const n = Number(rawServer);
      if (!Number.isInteger(n) || n <= 0) {
        reply.code(400);
        return { error: "Geçersiz sunucu kimliği." };
      }
      serverId = n;
    }
    return relay(reply, () => listModules(fastify, { serverId }));
  });

  fastify.get<{ Params: { id: string } }>("/api/modules/:id", async (request, reply) =>
    relay(reply, async () => {
      const snapshot = await listModules(fastify, { serverId: null });
      const found = snapshot.modules.find((m) => m.id === request.params.id);
      if (!found) throw new ModuleError("Modül bulunamadı.", 404);
      const jobs = await listModuleJobs(fastify.pg, { moduleId: found.id, limit: 15 });
      return { module: found, runner: snapshot.runner, jobs };
    }),
  );

  fastify.get("/api/modules/jobs", async (request, reply) => {
    const q = request.query as { module_id?: string; limit?: string };
    const limit = q.limit ? Number(q.limit) : 40;
    return relay(reply, async () => ({
      jobs: await listModuleJobs(fastify.pg, {
        moduleId: q.module_id || undefined,
        limit: Number.isFinite(limit) ? limit : 40,
      }),
    }));
  });

  fastify.get<{ Params: { jobId: string } }>("/api/modules/jobs/:jobId", async (request, reply) =>
    relay(reply, async () => {
      const job = await getModuleJob(fastify.pg, request.params.jobId);
      if (!job) throw new ModuleError("Modül işlemi bulunamadı.", 404);
      return { job };
    }),
  );

  fastify.post<{ Params: { id: string } }>("/api/modules/:id/actions", async (request, reply) => {
    if (!sameOriginOk(request)) {
      reply.code(403);
      return { error: "Farklı kökenden gelen modül isteği reddedildi." };
    }
    const parsed = actionBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const def = MODULE_BY_ID.get(request.params.id);
    if (!def) {
      reply.code(404);
      return { error: "Katalogda böyle bir modül yok." };
    }
    if (def.reauth_actions.includes(parsed.data.action)) {
      const ok = await confirmPassword(fastify, request, reply, parsed.data.password ?? "");
      if (!ok) return reply;
    }
    request.auditTarget = `${def.id}:${parsed.data.action}`;
    return relay(reply, async () => {
      const { job, deduplicated } = await startModuleAction(fastify, {
        moduleId: def.id,
        action: parsed.data.action,
        serverId: parsed.data.server_id ?? null,
        options: parsed.data.options,
        idempotencyKey: parsed.data.idempotency_key,
        actor: {
          id: request.currentUser!.loginId,
          email: request.currentUser!.email,
        },
      });
      reply.code(deduplicated ? 200 : 202);
      return { job, deduplicated };
    });
  });
};

export default modulesRoutes;
