import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import {
  disableRedis,
  enableRedis,
  parseStats,
  readSiteRedis,
  redisCtl,
  RedisError,
  REDIS_MAX_MB,
  REDIS_MIN_MB,
  rotateRedisPassword,
  setRedisMemory,
  setSharedRedis,
  sharedRedis,
  sharedRedisFiles,
} from "../lib/redis.js";
import { SiteUserError } from "../lib/site-user.js";
import { invalidInput } from "../lib/validation.js";

const memory = z.object({ memory_mb: z.number().int().min(REDIS_MIN_MB).max(REDIS_MAX_MB) });

const redisRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);
  fastify.setErrorHandler((err, request, reply) => {
    if (err instanceof RedisError || err instanceof SiteUserError) {
      request.log.warn({ err }, "Redis işlemi tamamlanmadı");
      return reply.code(err instanceof RedisError ? err.status : 409).send({ error: err.message });
    }
    throw err;
  });

  /** Yalnız oturumun yönetebildiği domain; değilse 404 (varlığı da sızmaz). */
  async function site(request: FastifyRequest, reply: FastifyReply) {
    const user = request.currentUser!;
    const id = parseIdParam((request.params as { id: string }).id);
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, user.id, user.role);
    if (!domain) reply.code(404).send({ error: "Alan adı bulunamadı." });
    return domain;
  }
  const isAdmin = (request: FastifyRequest) => request.currentUser!.role === "admin";
  const answer = async (request: FastifyRequest, domain: { id: number; domain_name: string }) => ({
    redis: await readSiteRedis(fastify.pg, domain, isAdmin(request)),
  });

  fastify.get("/api/domains/:id/redis", async (request, reply) => {
    const domain = await site(request, reply);
    if (!domain) return reply;
    reply.header("Cache-Control", "no-store");
    return answer(request, domain);
  });

  fastify.post("/api/domains/:id/redis", async (request, reply) => {
    const domain = await site(request, reply);
    if (!domain) return reply;
    const body = memory.safeParse(request.body);
    if (!body.success) return reply.code(400).send(invalidInput(body.error.issues));
    await enableRedis(fastify.pg, domain, body.data.memory_mb, isAdmin(request));
    reply.code(201).header("Cache-Control", "no-store");
    return answer(request, domain);
  });

  fastify.put("/api/domains/:id/redis", async (request, reply) => {
    const domain = await site(request, reply);
    if (!domain) return reply;
    const body = memory.safeParse(request.body);
    if (!body.success) return reply.code(400).send(invalidInput(body.error.issues));
    await setRedisMemory(fastify.pg, domain, body.data.memory_mb, isAdmin(request));
    reply.header("Cache-Control", "no-store");
    return answer(request, domain);
  });

  fastify.post("/api/domains/:id/redis/password", async (request, reply) => {
    const domain = await site(request, reply);
    if (!domain) return reply;
    await rotateRedisPassword(fastify.pg, domain);
    reply.header("Cache-Control", "no-store");
    return answer(request, domain);
  });

  fastify.delete("/api/domains/:id/redis", async (request, reply) => {
    const domain = await site(request, reply);
    if (!domain) return reply;
    await disableRedis(fastify.pg, domain);
    return { ok: true };
  });

  // Yönetici: bütün siteler ve v2.0.0'dan kalan parolasız ortak Redis.
  fastify.get("/api/redis", { preHandler: fastify.requireAdmin }, async () => {
    const [{ rows }, shared] = await Promise.all([
      fastify.pg.query<{ id: number; domain_name: string; memory_mb: number | null; php: boolean }>(
        `SELECT d.id, d.domain_name, r.memory_mb, (d.runtime_type = 'php') AS php
           FROM domains d LEFT JOIN domain_redis r ON r.domain_id = d.id ORDER BY d.domain_name`,
      ),
      sharedRedis(),
    ]);
    const enabled = rows.filter((row) => row.memory_mb !== null);
    const stats = enabled.length ? parseStats(await redisCtl(["stats", ...enabled.map((row) => row.domain_name)])) : new Map();
    // Taşınmamış siteler yalnız ortak Redis açıkken aranır: dosya taraması ucuz değil.
    const legacy: Array<{ id: number; domain_name: string; files: string[]; error?: string }> = [];
    if (shared.enabled) {
      for (const row of rows) {
        try {
          const files = await sharedRedisFiles(row.domain_name);
          if (files.length) legacy.push({ id: row.id, domain_name: row.domain_name, files });
        } catch (err) {
          legacy.push({ id: row.id, domain_name: row.domain_name, files: [], error: (err as Error).message });
        }
      }
    }
    return {
      shared,
      legacy,
      sites: enabled.map((row) => ({
        id: row.id,
        domain_name: row.domain_name,
        memory_mb: row.memory_mb,
        running: stats.get(row.domain_name)?.running === "1",
        used_bytes: Number(stats.get(row.domain_name)?.used_memory ?? 0),
        keys: Number(stats.get(row.domain_name)?.keys ?? 0),
      })),
    };
  });

  fastify.put("/api/redis/shared", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const body = z.object({ enabled: z.boolean(), confirm: z.boolean().optional() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send(invalidInput(body.error.issues));
    if (!body.data.enabled && !body.data.confirm) {
      return reply.code(409).send({ error: "Ortak Redis kapanınca içindeki önbellek silinir. Onaylayarak tekrar gönderin." });
    }
    return { shared: await setSharedRedis(body.data.enabled) };
  });
};

export default redisRoutes;
