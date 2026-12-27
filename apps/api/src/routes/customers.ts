import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { passwordField } from "@studio-panel/shared";
import { env } from "../env.js";
import { generateDbPassword } from "../lib/databases.js";
import { parseIdParam } from "../lib/domain.js";
import { hashPassword } from "../lib/password.js";
import { accountPlan, accountsDisk, limitMessage, PLAN_COLUMNS, planSchema, USAGE_SQL } from "../lib/plans.js";
import { invalidInput } from "../lib/validation.js";

const id = z.number().int().positive();
const customerSchema = z.object({
  username: z.string().trim().min(3).max(100),
  email: z.string().trim().email().max(255),
  password: passwordField.optional(),
  plan_id: id.nullable(),
});
const pgCode = (err: unknown) => (err as { code?: string }).code;

/** Müşteri hesapları ve hosting paketleri. */
const customersRoutes: FastifyPluginAsync = async (fastify) => {
  const admin = { preHandler: [fastify.requireAuth, fastify.requireAdmin] };
  const missing = (reply: FastifyReply, error: string) => {
    reply.code(404);
    return { error };
  };

  fastify.get("/api/plans", admin, async () => {
    const { rows } = await fastify.pg.query(
      `SELECT id, ${PLAN_COLUMNS.join(", ")},
              (SELECT COUNT(*)::int FROM users WHERE plan_id = hosting_plans.id) AS customers
         FROM hosting_plans ORDER BY name`,
    );
    return { plans: rows };
  });

  fastify.post("/api/plans", admin, async (request, reply) => {
    const input = planSchema.safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    request.auditTarget = input.data.name;
    const { rows } = await fastify.pg.query(
      `INSERT INTO hosting_plans (${PLAN_COLUMNS.join(", ")}) VALUES (${PLAN_COLUMNS.map((_, i) => `$${i + 1}`).join(", ")})
       ON CONFLICT (name) DO NOTHING RETURNING id, ${PLAN_COLUMNS.join(", ")}`,
      PLAN_COLUMNS.map((column) => input.data[column]),
    );
    if (!rows[0]) {
      reply.code(409);
      return { error: "Bu adda bir paket zaten var." };
    }
    reply.code(201);
    return { plan: rows[0] };
  });

  fastify.put("/api/plans/:id", admin, async (request, reply) => {
    const planId = parseIdParam((request.params as { id: string }).id);
    const input = planSchema.safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    request.auditTarget = input.data.name;
    try {
      const { rows } = await fastify.pg.query(
        `UPDATE hosting_plans SET ${PLAN_COLUMNS.map((column, i) => `${column} = $${i + 2}`).join(", ")}
          WHERE id = $1 RETURNING id, ${PLAN_COLUMNS.join(", ")}`,
        [planId, ...PLAN_COLUMNS.map((column) => input.data[column])],
      );
      return rows[0] ? { plan: rows[0] } : missing(reply, "Paket bulunamadı.");
    } catch (err) {
      if (pgCode(err) !== "23505") throw err;
      reply.code(409);
      return { error: "Bu adda bir paket zaten var." };
    }
  });

  fastify.delete("/api/plans/:id", admin, async (request, reply) => {
    try {
      const { rows } = await fastify.pg.query<{ name: string }>("DELETE FROM hosting_plans WHERE id = $1 RETURNING name", [
        parseIdParam((request.params as { id: string }).id),
      ]);
      if (!rows[0]) return missing(reply, "Paket bulunamadı.");
      request.auditTarget = rows[0].name;
      return { ok: true };
    } catch (err) {
      if (pgCode(err) !== "23503") throw err;
      reply.code(409);
      return { error: "Bu paketi kullanan müşteriler var. Önce onlara başka paket seçin." };
    }
  });

  fastify.get("/api/customers", admin, async () => {
    const { rows } = await fastify.pg.query(
      `SELECT id, username, email, created_at, plan_id, totp_enabled_at IS NOT NULL AS two_factor, ${USAGE_SQL} AS usage,
              (SELECT COALESCE(json_agg(json_build_object('id', d.id, 'domain_name', d.domain_name) ORDER BY d.domain_name), '[]')
                 FROM domains d WHERE d.user_id = users.id) AS domains
         FROM users WHERE role = 'customer' ORDER BY username`,
    );
    return { customers: rows };
  });

  // Ayrı uç: dizinleri gezmek saniyeler sürebilir, liste onu beklemesin.
  fastify.get("/api/customers/disk", admin, async () => {
    const { rows } = await fastify.pg.query<{ id: number }>("SELECT id FROM users WHERE role = 'customer'");
    const totals = await accountsDisk(fastify.pg, rows.map((row) => row.id));
    return { disk: [...totals].map(([customerId, total]) => ({ id: customerId, ...total })) };
  });

  fastify.post("/api/customers", admin, async (request, reply) => {
    const input = customerSchema.safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    const { username, email, plan_id } = input.data;
    request.auditTarget = email;
    if (email === env.OWNER_EMAIL) {
      reply.code(400);
      return { error: "Bu e-posta yönetici hesabına ait, müşteri hesabında kullanılamaz." };
    }
    const password = input.data.password ?? generateDbPassword();
    try {
      const { rows } = await fastify.pg.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, role, plan_id) VALUES ($1, $2, $3, 'customer', $4) RETURNING id`,
        [username, email, await hashPassword(password), plan_id],
      );
      reply.code(201);
      return { id: rows[0].id, email, password };
    } catch (err) {
      if (pgCode(err) === "23503") return missing(reply, "Paket bulunamadı.");
      if (pgCode(err) !== "23505") throw err;
      reply.code(409);
      return { error: "Bu e-posta veya kullanıcı adı zaten kayıtlı." };
    }
  });

  fastify.put("/api/customers/:id/plan", admin, async (request, reply) => {
    const input = z.object({ plan_id: id.nullable() }).safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    try {
      const { rows } = await fastify.pg.query<{ email: string }>(
        "UPDATE users SET plan_id = $2 WHERE id = $1 AND role = 'customer' RETURNING email",
        [parseIdParam((request.params as { id: string }).id), input.data.plan_id],
      );
      if (!rows[0]) return missing(reply, "Müşteri bulunamadı.");
      request.auditTarget = rows[0].email;
      return { ok: true };
    } catch (err) {
      if (pgCode(err) !== "23503") throw err;
      return missing(reply, "Paket bulunamadı.");
    }
  });

  // Yalnız yöneticinin üzerindeki domain verilir; başka müşterininki alınmaz.
  fastify.post("/api/customers/:id/domains", admin, async (request, reply) => {
    const input = z.object({ domain_id: id }).safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    const client = await fastify.pg.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ id: number; email: string }>(
        "SELECT id, email FROM users WHERE id = $1 AND role = 'customer' FOR UPDATE",
        [parseIdParam((request.params as { id: string }).id)],
      );
      if (!rows[0]) return missing(reply, "Müşteri bulunamadı.");
      request.auditTarget = rows[0].email;
      const { plan, usage } = await accountPlan(client, rows[0].id);
      if (plan && plan.max_domains !== null && usage.domains >= plan.max_domains) {
        reply.code(409);
        return { error: limitMessage(plan, plan.max_domains, "domain") };
      }
      const { rowCount } = await client.query(
        `UPDATE domains SET user_id = $1
          WHERE id = $2 AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = domains.user_id AND u.role = 'customer')`,
        [rows[0].id, input.data.domain_id],
      );
      if (!rowCount) {
        reply.code(409);
        return { error: "Domain bulunamadı veya başka bir müşteriye ait." };
      }
      await client.query("COMMIT");
      return { ok: true };
    } finally {
      // Yarıda dönen yolların tamamı geri alınır; COMMIT sonrasında etkisizdir.
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  fastify.delete("/api/customers/:id/domains/:domainId", admin, async (request, reply) => {
    const params = request.params as { id: string; domainId: string };
    const { rows } = await fastify.pg.query<{ domain_name: string }>(
      `UPDATE domains SET user_id = $1 FROM users u
        WHERE domains.id = $2 AND domains.user_id = $3 AND u.id = $3 AND u.role = 'customer' RETURNING domain_name`,
      [request.currentUser!.id, parseIdParam(params.domainId), parseIdParam(params.id)],
    );
    if (!rows[0]) return missing(reply, "Bu müşteride böyle bir domain yok.");
    request.auditTarget = rows[0].domain_name;
    return { ok: true };
  });

  // Domainler silinmez, yöneticiye geçer (domains.user_id CASCADE'dir).
  fastify.delete("/api/customers/:id", admin, async (request, reply) => {
    const customerId = parseIdParam((request.params as { id: string }).id);
    const client = await fastify.pg.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ email: string }>(
        "SELECT email FROM users WHERE id = $1 AND role = 'customer' FOR UPDATE",
        [customerId],
      );
      if (!rows[0]) return missing(reply, "Müşteri bulunamadı.");
      request.auditTarget = rows[0].email;
      await client.query("UPDATE domains SET user_id = $1 WHERE user_id = $2", [request.currentUser!.id, customerId]);
      await client.query("DELETE FROM users WHERE id = $1", [customerId]);
      await client.query("COMMIT");
      return { ok: true };
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  /** Hesabın kendi paketi ve kullanımı. */
  fastify.get("/api/account/plan", { preHandler: fastify.requireAuth }, async (request) => {
    const userId = request.currentUser!.id;
    const { plan, usage } = await accountPlan(fastify.pg, userId);
    const disk = plan ? (await accountsDisk(fastify.pg, [userId])).get(userId)! : null;
    return { plan, usage, disk };
  });
};

export default customersRoutes;
