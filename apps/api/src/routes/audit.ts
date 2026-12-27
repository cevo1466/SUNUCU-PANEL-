import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { auditLabel } from "../lib/audit.js";
import { invalidInput } from "../lib/validation.js";

const querySchema = z.object({
  kind: z.enum(["auth", "change"]).optional(),
  problems: z.enum(["1"]).optional(),
  /** Yedekten eklenen eski kayıtların numarası sıfırın altındadır. */
  before: z.coerce.number().int().optional(),
});
const PAGE_SIZE = 50;

const auditRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/api/audit", { preHandler: fastify.requirePermission("audit.read") }, async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { kind, problems, before } = parsed.data;
    const { rows } = await fastify.pg.query(
      `SELECT id, created_at, kind, actor, action, target, outcome, ip
         FROM audit_events
        WHERE ($1::text IS NULL OR kind = $1)
          AND (NOT $2::boolean OR outcome <> 'ok')
          AND ($3::bigint IS NULL OR id < $3)
        ORDER BY id DESC LIMIT $4`,
      [kind ?? null, problems === "1", before ?? null, PAGE_SIZE + 1],
    );
    return {
      events: rows.slice(0, PAGE_SIZE).map((row) => ({ ...row, id: Number(row.id), label: auditLabel(row.kind, row.action) })),
      has_more: rows.length > PAGE_SIZE,
    };
  });
};

export default auditRoutes;
