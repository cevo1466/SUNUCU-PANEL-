import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { discoverPhpVersions, isReservedPort, readRuntime, validateRuntimeInput, RuntimeError } from "../lib/runtime.js";
import { IsolationError } from "../lib/isolation.js";
import { changeSite, WebHostingError } from "../lib/web-hosting.js";
import { invalidInput } from "../lib/validation.js";

const runtimeBodySchema = z.object({
  runtime_type: z.enum(["static", "php", "proxy"]),
  php_version: z.string().optional().nullable(),
  proxy_port: z.number().int().optional().nullable(),
});

const runtimeRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);

  fastify.get("/api/domains/:id/runtime", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) {
      reply.code(400);
      return { error: "Geçersiz alan adı numarası." };
    }
    const owned = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!owned) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    return {
      runtime: await readRuntime(fastify.pg, id),
      installedPhpVersions: await discoverPhpVersions(),
    };
  });

  fastify.put("/api/domains/:id/runtime", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) {
      reply.code(400);
      return { error: "Geçersiz alan adı numarası." };
    }
    const owned = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!owned) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    const parsed = runtimeBodySchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }

    // Müşteri, panelin kendi iç servislerine (web 3000, API 3001, DB'ler, Adminer)
    // vhost proxy'si kuramaz.
    if (request.currentUser!.role !== "admin" && isReservedPort(parsed.data.proxy_port)) {
      reply.code(403);
      return { error: "Bu port panel iç servisleri için ayrılmış." };
    }

    try {
      const runtime = validateRuntimeInput(parsed.data);
      // Bağlantı buradan koparsa DNS uzak sunucuda kalır ve site kapanırdı.
      const { rows: remote } = await fastify.pg.query<{ name: string }>("SELECT name FROM apps WHERE domain_id = $1 AND server_id IS NOT NULL", [id]);
      if (remote[0]) {
        reply.code(409);
        return { error: `Bu alan adı uzak sunucudaki ${remote[0].name} uygulamasına bağlı. Önce uygulamanın sayfasından ayırın; DNS de geri alınır.` };
      }
      // Yayındaki site hemen yeni türe geçer; kötüleşirse kayıt ve Nginx birlikte geri alınır.
      const result = await changeSite(
        fastify.pg,
        id,
        { runtime: { runtime_type: parsed.data.runtime_type, php_version: runtime.php_version, proxy_port: runtime.proxy_port } },
        { admin: request.currentUser!.role === "admin" },
      );
      return { ok: true, runtime, ...result };
    } catch (err) {
      if (err instanceof RuntimeError || err instanceof IsolationError || err instanceof WebHostingError) {
        reply.code(err.status);
        return { error: err.message };
      }
      throw err;
    }
  });
};

export default runtimeRoutes;
