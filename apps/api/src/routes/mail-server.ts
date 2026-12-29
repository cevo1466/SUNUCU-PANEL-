import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { mailLimits, saveMailLimits } from "../lib/mail-limits.js";
import { parseIdParam } from "../lib/domain.js";
import { domainMailHealth, externalMailHealth, serverMailHealth } from "../lib/mail-health.js";
import { changeQueue, mailDeliveries, mailQueue, mailQueueLog } from "../lib/mail-queue.js";
import { confirmPassword } from "../lib/reauth.js";
import { RootError, runRoot } from "../lib/root.js";
import { installSpam, removeSpam, saveSpam, spamStatus } from "../lib/spam.js";
import { invalidInput } from "../lib/validation.js";

const queueId = z.string().regex(/^[0-9A-Za-z]{6,20}$/);
const actionSchema = z.object({
  action: z.enum(["retry", "hold", "release", "delete"]),
  items: z.array(z.object({ id: queueId, at: z.number().int() })).min(1).max(2_000),
  password: z.string().max(256).optional(),
});

const sendLimit = z.object({ hour: z.number().int().min(0).max(100_000), day: z.number().int().min(0).max(100_000) });
const limitsSchema = z.object({
  enabled: z.boolean(),
  own_domain: z.boolean(),
  account: sendLimit,
  domain: sendLimit,
  overrides: z.record(z.string().max(320), sendLimit),
});

const score = z.number().min(1).max(100);
const senders = z.array(z.string().max(320)).max(2_000);
const spamSchema = z.object({ mark: score, hold: score, lookups: z.boolean(), allow: senders, deny: senders });

const relaySchema = z.object({
  host: z.string().trim().toLowerCase().min(4).max(253),
  port: z.union([z.literal(587), z.literal(2525), z.literal(25)]).default(587),
  username: z.string().min(1).max(200),
  /** Boşsa kayıtlı parola kullanılır. */
  password: z.string().max(1024).default(""),
  domains: z.array(z.string().max(253)).min(1).max(1_000).nullable().default(null),
});

/** Posta sunucusunun bütünü (kuyruk, teslimat, limitler, spam filtresi, sağlık); yalnız yöneticiye açıktır. */
const mailServerRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

  /** Betiğin açıkladığı hatayı olduğu gibi iletir. */
  async function relay(reply: FastifyReply, run: () => Promise<unknown>) {
    try {
      return await run();
    } catch (err) {
      if (!(err instanceof RootError)) throw err;
      reply.code(409);
      return { error: err.message };
    }
  }

  fastify.get("/api/mail/queue", async () => mailQueue());

  fastify.get<{ Params: { id: string } }>("/api/mail/queue/:id/log", async (request, reply) => {
    const id = queueId.safeParse(request.params.id);
    if (!id.success) {
      reply.code(400);
      return invalidInput(id.error.issues);
    }
    return mailQueueLog(id.data);
  });

  fastify.post("/api/mail/queue/actions", async (request, reply) => {
    const parsed = actionSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { action, items, password } = parsed.data;
    request.auditTarget = `${{ retry: "yeniden deneme", hold: "bekletme", release: "bekletmeyi kaldırma", delete: "silme" }[action]}, ${items.length} ileti`;
    // Silme geri alınamaz; toplu işlem de tek tıkla bütün müşterileri etkiler.
    if ((action === "delete" || items.length > 1) && !(await confirmPassword(fastify, request, reply, password ?? ""))) return reply;
    return relay(reply, () => changeQueue(action, items));
  });

  fastify.get("/api/mail/deliveries", async (_request, reply) => relay(reply, mailDeliveries));

  fastify.get("/api/mail/health", async () => serverMailHealth());
  fastify.get("/api/mail/health/external", async () => ({ checks: await externalMailHealth() }));
  fastify.get<{ Params: { id: string } }>("/api/mail/health/domains/:id", async (request, reply) => {
    const id = parseIdParam(request.params.id);
    const { rows } = id === null ? { rows: [] } : await fastify.pg.query<{ domain_name: string }>("SELECT domain_name FROM domains WHERE id = $1", [id]);
    if (!rows[0]) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    return { checks: await domainMailHealth(rows[0].domain_name) };
  });

  fastify.get("/api/mail/limits", async () => mailLimits());
  fastify.put("/api/mail/limits", async (request, reply) => {
    const parsed = limitsSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    return relay(reply, async () => {
      await saveMailLimits(parsed.data);
      return { ok: true };
    });
  });

  // Dış SMTP aktarımı: parola yalnız sunucuda durur, geri okunmaz.
  fastify.get("/api/mail/relay", async (_request, reply) => relay(reply, async () => JSON.parse(await runRoot(["mail-rules.py", "relay-status"]))));
  fastify.post("/api/mail/relay/test", async (request, reply) => {
    const parsed = relaySchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    return relay(reply, async () => JSON.parse(await runRoot(["mail-rules.py", "relay-test"], parsed.data, 60_000)));
  });
  fastify.put("/api/mail/relay", async (request, reply) => {
    const parsed = relaySchema.extend({ confirm_password: z.string().max(256).default("") }).safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { confirm_password: own, ...input } = parsed.data;
    if (!(await confirmPassword(fastify, request, reply, own))) return reply;
    request.auditTarget = `${input.host}:${input.port}`;
    return relay(reply, async () => JSON.parse(await runRoot(["mail-rules.py", "relay"], input, 90_000)));
  });
  fastify.delete<{ Body: { password?: string } | null }>("/api/mail/relay", async (request, reply) => {
    if (!(await confirmPassword(fastify, request, reply, String(request.body?.password ?? "")))) return reply;
    return relay(reply, async () => JSON.parse(await runRoot(["mail-rules.py", "relay"], null, 60_000)));
  });

  fastify.get("/api/mail/spam", async (_request, reply) => relay(reply, spamStatus));
  fastify.post("/api/mail/spam/install", async (request, reply) => {
    const parsed = spamSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    installSpam(parsed.data, (err) => request.log.error({ err }, "spam filtresi kurulamadı"));
    reply.code(202);
    return { ok: true };
  });
  fastify.put("/api/mail/spam", async (request, reply) => {
    const parsed = spamSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    return relay(reply, async () => {
      await saveSpam(parsed.data);
      return { ok: true };
    });
  });
  fastify.post<{ Body: { password?: string } | null }>("/api/mail/spam/remove", async (request, reply) => {
    if (!(await confirmPassword(fastify, request, reply, String(request.body?.password ?? "")))) return reply;
    return relay(reply, async () => {
      await removeSpam();
      return { ok: true };
    });
  });
};

export default mailServerRoutes;
