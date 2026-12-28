import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { discoverPhpVersions, isReservedPort, readRuntime, validateRuntimeInput, RuntimeError } from "../lib/runtime.js";
import { ensureIsolatedForPhp, IsolationError } from "../lib/isolation.js";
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
      return { error: "Geçersiz domain id." };
    }
    const owned = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!owned) {
      reply.code(404);
      return { error: "Domain bulunamadı." };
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
      return { error: "Geçersiz domain id." };
    }
    const owned = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!owned) {
      reply.code(404);
      return { error: "Domain bulunamadı." };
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
      if (runtime.runtime_type === "php") await ensureIsolatedForPhp(fastify.pg, id, owned.domain_name);
      await fastify.pg.query(
        "UPDATE domains SET runtime_type = $1, php_version = $2, proxy_port = $3, previous_runtime = NULL WHERE id = $4",
        [runtime.runtime_type, runtime.php_version, runtime.proxy_port, id],
      );
      // Başka bir tip seçildi: domain artık uygulamaya ait değil.
      await fastify.pg.query("UPDATE apps SET domain_id = NULL WHERE domain_id = $1", [id]);
      // Ayar kaydedildi ama nginx config'i HENÜZ yeniden üretilmedi — bunu
      // yapmak için istemci POST /api/domains/:id/nginx-config çağırmalı
      // (nginxTemplate.ts render sırasında güncel runtime'ı okur). İki işlemi
      // burada birleştirmemek, kullanıcının önce ayarı görüp sonra bilinçli
      // olarak "Nginx tamamla" ile uygulamasını sağlıyor.
      return { ok: true, runtime };
    } catch (err) {
      if (err instanceof RuntimeError || err instanceof IsolationError) {
        reply.code(err.status);
        return { error: err.message };
      }
      throw err;
    }
  });
};

export default runtimeRoutes;
