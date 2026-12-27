import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { BackupError } from "../lib/backup-snapshot.js";
import { PANEL_SCOPE } from "../lib/backup-storage.js";
import { InvalidDomainError } from "../lib/domain.js";
import {
  connectOffsite,
  disconnectOffsite,
  fetchOffsite,
  listOffsite,
  offsiteRecoveryKey,
  offsiteStatus,
  queueOffsiteSync,
} from "../lib/offsite.js";
import { confirmPassword } from "../lib/reauth.js";
import { invalidInput } from "../lib/validation.js";

function isEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

const connectSchema = z.object({
  endpoint: z.string().trim().max(255).refine(isEndpoint, "Adres https:// ile başlayan bir S3 uç noktası olmalı."),
  region: z.string().trim().regex(/^[a-z0-9-]{1,64}$/i, "Bölge adı geçersiz (ör. eu-central-1 veya auto)."),
  bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "Depo (bucket) adı geçersiz."),
  prefix: z
    .string()
    .trim()
    .max(100)
    .regex(/^[A-Za-z0-9._/-]*$/, "Klasör adında yalnız harf, rakam, nokta, tire ve / olabilir.")
    .refine((value) => !/\.\.|\/\/|(^|\/)\.(\/|$)/.test(value), "Klasör adı geçersiz.")
    .default(""),
  access_key: z.string().trim().min(1, "Erişim anahtarı gerekli.").max(256),
  secret_key: z.string().trim().max(256).optional(),
  keep: z.number().int().min(1, "En az 1 sürüm saklanmalı.").max(365),
  recovery_key: z.string().trim().max(128).optional(),
});

/** Şifreli dış yedek deposu. Bütün uçlar yalnız yöneticiye açıktır. */
const offsiteRoutes: FastifyPluginAsync = async (fastify) => {
  const guard = { preHandler: fastify.requireAdmin };

  function fail(reply: FastifyReply, err: unknown) {
    if (err instanceof BackupError || err instanceof InvalidDomainError) {
      reply.code(err instanceof BackupError ? err.status : 400);
      return { error: err.message };
    }
    throw err;
  }

  async function syncAll(): Promise<void> {
    const { rows } = await fastify.pg.query<{ domain_name: string }>("SELECT domain_name FROM domains ORDER BY 1");
    queueOffsiteSync(fastify.pg, [...rows.map((row) => row.domain_name), PANEL_SCOPE], fastify.log);
  }

  fastify.get("/api/backups/offsite", guard, () => offsiteStatus(fastify.pg));

  fastify.put("/api/backups/offsite", guard, async (request, reply) => {
    const body = connectSchema.safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return invalidInput(body.error.issues);
    }
    try {
      const result = await connectOffsite(fastify.pg, body.data);
      await syncAll();
      return result;
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.delete("/api/backups/offsite", guard, async () => {
    await disconnectOffsite(fastify.pg);
    return { ok: true };
  });

  fastify.post("/api/backups/offsite/recovery-key", guard, async (request, reply) => {
    const body = z.object({ password: z.string().min(1).max(256) }).safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return invalidInput(body.error.issues);
    }
    if (!(await confirmPassword(fastify, request, reply, body.data.password))) return reply;
    try {
      return { recovery_key: await offsiteRecoveryKey(fastify.pg) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/backups/offsite/sync", guard, async (_request, reply) => {
    await syncAll();
    reply.code(202);
    return { ok: true };
  });

  fastify.get("/api/backups/offsite/archives", guard, async (_request, reply) => {
    try {
      return { archives: await listOffsite(fastify.pg) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/backups/offsite/fetch", guard, async (request, reply) => {
    const body = z
      .object({ domain_name: z.string().min(1).max(255), name: z.string().min(1).max(128) })
      .safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return { error: "Domain adı ve yedek adı gerekli." };
    }
    try {
      const stored = await fetchOffsite(fastify.pg, body.data.domain_name, body.data.name);
      return { name: stored.name, size_bytes: stored.sizeBytes };
    } catch (err) {
      return fail(reply, err);
    }
  });
};

export default offsiteRoutes;
