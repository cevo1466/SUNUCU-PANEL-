import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { getOwnedDomain, isNginxDeployed, parseIdParam } from "../lib/domain.js";
import { choicesSchema } from "../lib/migration-plan.js";
import { close, cutover, enqueue, inboxFiles, listMigrations, MigrationError, readMigration, receiveChunk, removeInboxFile, revert, review, saveChoices, startAnalysis, startDelta, stop } from "../lib/migration.js";
import { confirmPassword } from "../lib/reauth.js";
import { RootError } from "../lib/root.js";
import { fetchPreview, openPreview, previewDomain } from "../lib/site-preview.js";
import { invalidInput } from "../lib/validation.js";

/** Tek parçanın en büyük boyutu; istemci dosyayı böler ve kopunca kaldığı yerden sürdürür. */
const CHUNK = 64 * 1024 * 1024;
const files = z.array(z.string().max(200)).min(1, "En az bir dosya seçin.").max(20);
const password = z.string().min(1, "Parolanızı yazın.").max(200);

const migrationsRoutes: FastifyPluginAsync = async (fastify) => {
  const guarded = (handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await handler(request, reply);
    } catch (err) {
      if (err instanceof z.ZodError) {
        reply.code(400);
        return invalidInput(err.issues);
      }
      if (!(err instanceof MigrationError) && !(err instanceof RootError)) throw err;
      reply.code(err instanceof MigrationError ? err.status : 409);
      return { error: err.message, ...("have" in err ? { bytes: err.have } : {}) };
    }
  };
  const rowOf = async (request: FastifyRequest) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) throw new MigrationError("Taşıma işi bulunamadı.", 404);
    return readMigration(fastify.pg, id);
  };

  // Taşıma sunucunun bütününü ilgilendirir: hesap seçer, site açar, DNS'i çevirir. Yalnız yönetici.
  await fastify.register(async (admin) => {
    admin.addHook("preHandler", fastify.requireAdmin);
    admin.addContentTypeParser("application/octet-stream", { bodyLimit: CHUNK + 1024 }, (_request, payload, done) => done(null, payload));

    admin.get("/api/migrations", guarded(async () => ({ migrations: await listMigrations(fastify.pg), inbox: await inboxFiles(), chunk_bytes: CHUNK })));
    admin.put("/api/migrations/files/:name", { bodyLimit: CHUNK + 1024 }, guarded(async (request) => {
      const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(request.query);
      if (request.headers["content-type"] !== "application/octet-stream") throw new MigrationError("Dosya parçası application/octet-stream olarak gönderilmeli.", 415);
      return receiveChunk((request.params as { name: string }).name, offset, request.body as NodeJS.ReadableStream);
    }));
    admin.delete("/api/migrations/files/:name", guarded(async (request) => {
      await removeInboxFile(fastify.pg, (request.params as { name: string }).name);
      return { ok: true };
    }));
    admin.post("/api/migrations", guarded(async (request, reply) => {
      const input = z.object({
        files,
        domain: z.string().trim().toLowerCase().max(253).optional(),
        sha256: z.string().trim().regex(/^[0-9a-fA-F]{64}$/, "SHA-256 özeti 64 haneli olmalı.").optional(),
      }).parse(request.body);
      const user = request.currentUser!;
      reply.code(202);
      return { id: await startAnalysis(fastify.pg, { ...input, actor: user.email, ownerId: user.id }) };
    }));
    admin.get("/api/migrations/:id", guarded(async (request) => {
      const row = await rowOf(request);
      const check = row.status === "ready" && row.choices ? await review(fastify.pg, row, row.choices).catch(() => null) : null;
      return { migration: row, review: check };
    }));
    admin.put("/api/migrations/:id/choices", guarded(async (request) => saveChoices(fastify.pg, await rowOf(request), choicesSchema.parse(request.body))));
    admin.post("/api/migrations/:id/start", guarded(async (request, reply) => {
      await enqueue(fastify.pg, await rowOf(request), request.log);
      reply.code(202);
      return { ok: true };
    }));
    admin.post("/api/migrations/:id/stop", guarded(async (request) => {
      await stop(fastify.pg, await rowOf(request));
      return { ok: true };
    }));
    admin.post("/api/migrations/:id/delta", guarded(async (request, reply) => {
      await startDelta(fastify.pg, await rowOf(request), z.object({ files }).parse(request.body).files, request.log);
      reply.code(202);
      return { ok: true };
    }));
    admin.post("/api/migrations/:id/revert", guarded(async (request, reply) => {
      const row = await rowOf(request);
      const input = z.object({ password }).parse(request.body);
      if (!(await confirmPassword(fastify, request, reply, input.password))) return reply;
      await revert(fastify.pg, row, request.log);
      return { ok: true };
    }));
    admin.post("/api/migrations/:id/close", guarded(async (request) => {
      await close(fastify.pg, await rowOf(request), z.object({ delete_archives: z.boolean().default(false) }).parse(request.body ?? {}).delete_archives);
      return { ok: true };
    }));
    admin.post("/api/migrations/:id/cutover", guarded(async (request, reply) => {
      const row = await rowOf(request);
      const input = z.object({ domain: z.string().max(253), provider: z.enum(["local", "cloudflare", "none"]), password }).parse(request.body);
      if (!(await confirmPassword(fastify, request, reply, input.password))) return reply;
      return cutover(fastify.pg, row, input.domain, input.provider, request.log);
    }));
  });

  fastify.post("/api/domains/:id/onizleme", { preHandler: fastify.requireAuth }, guarded(async (request) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!domain) throw new MigrationError("Alan adı bulunamadı.", 404);
    if (!isNginxDeployed(domain.domain_name)) throw new MigrationError("Site henüz yayında değil; önce yayınlayın.");
    return openPreview(domain.domain_name);
  }));
  // Oturum istemez: sayfanın kendisi çerezsiz çalışır, yetki adresteki bir saatlik anahtardır.
  fastify.get("/api/onizleme/:token/*", async (request, reply) => {
    const { token, "*": rest } = request.params as { token: string; "*": string };
    const domain = previewDomain(token);
    if (!domain) {
      reply.code(410).type("text/plain; charset=utf-8");
      return "Önizleme bağlantısının süresi doldu. Panelden yeniden açın.";
    }
    const base = `/api/onizleme/${token}/`, query = request.url.indexOf("?");
    void rest;
    const target = `/${request.url.slice(base.length, query < 0 ? undefined : query)}${query < 0 ? "" : request.url.slice(query)}`;
    try {
      const answer = await fetchPreview(domain, target, base);
      return await reply.code(answer.status).headers(answer.headers).send(answer.body);
    } catch (err) {
      reply.code(502).type("text/plain; charset=utf-8");
      return `Site önizlenemedi: ${(err as Error).message}`;
    }
  });
};

export default migrationsRoutes;
