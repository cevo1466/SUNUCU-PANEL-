import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { changeQueue, mailQueue, mailQueueLog } from "../lib/mail-queue.js";
import { confirmPassword } from "../lib/reauth.js";
import { RootError } from "../lib/root.js";
import { invalidInput } from "../lib/validation.js";

const queueId = z.string().regex(/^[0-9A-Za-z]{6,20}$/);
const actionSchema = z.object({
  action: z.enum(["retry", "hold", "release", "delete"]),
  items: z.array(z.object({ id: queueId, at: z.number().int() })).min(1).max(2_000),
  password: z.string().max(256).optional(),
});

/** Kuyruk bütün müşterilerin postasını taşır; yalnız yöneticiye açıktır. */
const mailQueueRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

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
    try {
      return await changeQueue(action, items);
    } catch (err) {
      if (!(err instanceof RootError)) throw err;
      reply.code(409);
      return { error: err.message };
    }
  });
};

export default mailQueueRoutes;
