import type { FastifyPluginAsync, FastifyReply } from "fastify";
import {
  getPanelUpdate,
  installRequestSchema,
  PanelUpdateError,
  requestPanelUpdate,
  requestUpdateCheck,
} from "../lib/panel-update.js";
import { invalidInput } from "../lib/validation.js";

const panelUpdateRoutes: FastifyPluginAsync = async (fastify) => {
  // Sürüm değiştirmek tüm sunucuyu etkiler; müşteri hesabı göremez de.
  fastify.addHook("preHandler", fastify.requireAdmin);

  async function accept(reply: FastifyReply, run: () => Promise<void>) {
    try {
      await run();
      reply.code(202);
      return { ok: true };
    } catch (err) {
      if (!(err instanceof PanelUpdateError)) throw err;
      reply.code(err.status);
      return { error: err.message };
    }
  }

  fastify.get("/api/server/update", async () => getPanelUpdate());

  fastify.post("/api/server/update/check", async (_request, reply) => accept(reply, requestUpdateCheck));

  fastify.post("/api/server/update", async (request, reply) => {
    const parsed = installRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    request.log.info({ version: parsed.data.version, userId: request.currentUser?.id }, "panel update requested");
    return accept(reply, () => requestPanelUpdate(parsed.data.version));
  });
};

export default panelUpdateRoutes;
