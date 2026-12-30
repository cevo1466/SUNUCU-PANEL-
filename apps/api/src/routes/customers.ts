import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { passwordField } from "@studio-panel/shared";
import { env } from "../env.js";
import { generateDbPassword } from "../lib/databases.js";
import { parseIdParam } from "../lib/domain.js";
import { hashPassword } from "../lib/password.js";
import { accountPlan, accountsDisk, accountsTraffic, limitMessage, PLAN_COLUMNS, planSchema, USAGE_SQL } from "../lib/plans.js";
import { checkFamilyQuota, effectiveRights, withFamilyLock } from "../lib/hosting-rights.js";
import { addEvent, getSubscription, resume } from "../lib/subscriptions.js";
import { emit, requireRoom } from "../lib/entitlements.js";
import { invalidInput } from "../lib/validation.js";

const id = z.number().int().positive();
const customerSchema = z.object({
  username: z.string().trim().min(3).max(100),
  email: z.string().trim().email().max(255),
  password: passwordField.optional(),
  plan_id: id.nullable(),
  role: z.enum(["customer", "reseller"]).optional().default("customer"),
});
/** Listede görünen abonelik özeti; kaydı olmayan hesapta hepsi boştur. */
const TERM_SQL = `(SELECT to_char(s.renews_at, 'YYYY-MM-DD') FROM subscriptions s WHERE s.user_id = users.id) AS renews_at,
                  (SELECT s.suspended_at FROM subscriptions s WHERE s.user_id = users.id) AS suspended_at,
                  (SELECT s.overrides <> '{}' FROM subscriptions s WHERE s.user_id = users.id) IS TRUE AS custom_limits`;
const pgCode = (err: unknown) => (err as { code?: string }).code;

/** Müşteri/bayi hesapları ve hosting paketleri. */
const customersRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.setErrorHandler((error, _request, reply) => {
    // Veritabanındaki sahiplik koruması: alan adı, eski sahibinin uygulamasına bağlıyken el değiştiremez.
    if (pgCode(error) === "23514" && error instanceof Error && error.message.startsWith("app_owner_guard")) {
      return reply.code(409).send({ error: "Bu alan adı, şimdiki sahibinin uygulamasına bağlı. Önce uygulamayı alan adından ayırın." });
    }
    throw error;
  });
  const admin = { preHandler: [fastify.requireAuth, fastify.requireAdmin] };
  const adminOrReseller = { preHandler: [fastify.requireAuth, fastify.requireAdminOrReseller] };
  const missing = (reply: FastifyReply, error: string) => {
    reply.code(404);
    return { error };
  };

  // Bayiler paket listesini salt okunur görebilir; oluşturma/düzenleme/silme yalnız yönetici.
  fastify.get("/api/plans", adminOrReseller, async () => {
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

  fastify.get("/api/customers", adminOrReseller, async (request) => {
    const isAdmin = request.currentUser!.role === "admin";
    const { rows } = isAdmin
      ? await fastify.pg.query(
          `SELECT id, username, email, role, reseller_id,
                  (SELECT r.username FROM users r WHERE r.id = users.reseller_id) AS reseller_username,
                  created_at, plan_id, ${TERM_SQL}, totp_enabled_at IS NOT NULL AS two_factor, ${USAGE_SQL} AS usage,
                  (SELECT COALESCE(json_agg(json_build_object('id', d.id, 'domain_name', d.domain_name) ORDER BY d.domain_name), '[]')
                     FROM domains d WHERE d.user_id = users.id) AS domains
             FROM users WHERE role IN ('customer', 'reseller') ORDER BY role DESC, username`,
        )
      : await fastify.pg.query(
          `SELECT id, username, email, role, reseller_id, NULL::text AS reseller_username,
                  created_at, plan_id, ${TERM_SQL}, totp_enabled_at IS NOT NULL AS two_factor, ${USAGE_SQL} AS usage,
                  (SELECT COALESCE(json_agg(json_build_object('id', d.id, 'domain_name', d.domain_name) ORDER BY d.domain_name), '[]')
                     FROM domains d WHERE d.user_id = users.id) AS domains
             FROM users WHERE role = 'customer' AND reseller_id = $1 ORDER BY username`,
          [request.currentUser!.id],
        );
    return { customers: rows };
  });

  // Ayrı uç: dizinleri gezmek saniyeler sürebilir, liste onu beklemesin.
  fastify.get("/api/customers/disk", adminOrReseller, async (request) => {
    const isAdmin = request.currentUser!.role === "admin";
    const { rows } = isAdmin
      ? await fastify.pg.query<{ id: number }>("SELECT id FROM users WHERE role IN ('customer', 'reseller')")
      : await fastify.pg.query<{ id: number }>("SELECT id FROM users WHERE role = 'customer' AND reseller_id = $1", [
          request.currentUser!.id,
        ]);
    const totals = await accountsDisk(fastify.pg, rows.map((row) => row.id));
    return { disk: [...totals].map(([customerId, total]) => ({ id: customerId, ...total })) };
  });

  fastify.get("/api/customers/traffic", adminOrReseller, async (request) => {
    const isAdmin = request.currentUser!.role === "admin";
    const { rows } = isAdmin
      ? await fastify.pg.query<{ id: number }>("SELECT id FROM users WHERE role IN ('customer', 'reseller')")
      : await fastify.pg.query<{ id: number }>("SELECT id FROM users WHERE role = 'customer' AND reseller_id = $1", [
          request.currentUser!.id,
        ]);
    const totals = await accountsTraffic(fastify.pg, rows.map((row) => row.id));
    return { traffic: [...totals].map(([customerId, total]) => ({ id: customerId, ...total })) };
  });

  fastify.post("/api/customers", adminOrReseller, async (request, reply) => {
    const input = customerSchema.safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    const actor = request.currentUser!;
    const isAdmin = actor.role === "admin";
    const { username, email, plan_id } = input.data;
    const role = isAdmin ? input.data.role : "customer";
    if (!isAdmin && input.data.role === "reseller") {
      reply.code(403);
      return { error: "Bayi hesabı yalnızca yönetici tarafından açılabilir." };
    }
    request.auditTarget = email;
    if (email === env.OWNER_EMAIL) {
      reply.code(400);
      return { error: "Bu e-posta yönetici hesabına ait, müşteri hesabında kullanılamaz." };
    }
    if (!isAdmin) {
      const { plan, usage } = await accountPlan(fastify.pg, actor.id);
      if (plan && plan.max_customers !== null && usage.customers >= plan.max_customers) {
        reply.code(409);
        return { error: limitMessage(plan, plan.max_customers, "müşteri") };
      }
    }
    const full = await requireRoom(fastify.pg, "accounts");
    if (full) {
      reply.code(409);
      return { error: full };
    }
    const password = input.data.password ?? generateDbPassword();
    try {
      const { rows } = await fastify.pg.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, role, plan_id, reseller_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [username, email, await hashPassword(password), role, plan_id, isAdmin ? null : actor.id],
      );
      await emit(fastify.pg, "account.created", rows[0].id, { role, plan_id });
      reply.code(201);
      return { id: rows[0].id, email, role, password };
    } catch (err) {
      if (pgCode(err) === "23503") return missing(reply, "Paket bulunamadı.");
      if (pgCode(err) !== "23505") throw err;
      reply.code(409);
      return { error: "Bu e-posta veya kullanıcı adı zaten kayıtlı." };
    }
  });

  fastify.put("/api/customers/:id/plan", adminOrReseller, async (request, reply) => {
    const input = z.object({ plan_id: id.nullable() }).safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    const actor = request.currentUser!;
    const isAdmin = actor.role === "admin";
    try {
      const { rows } = isAdmin
        ? await fastify.pg.query<{ email: string }>(
            "UPDATE users SET plan_id = $2 WHERE id = $1 AND role IN ('customer', 'reseller') RETURNING email",
            [parseIdParam((request.params as { id: string }).id), input.data.plan_id],
          )
        : await fastify.pg.query<{ email: string }>(
            "UPDATE users SET plan_id = $2 WHERE id = $1 AND role = 'customer' AND reseller_id = $3 RETURNING email",
            [parseIdParam((request.params as { id: string }).id), input.data.plan_id, actor.id],
          );
      if (!rows[0]) return missing(reply, "Müşteri bulunamadı.");
      request.auditTarget = rows[0].email;
      const customerId = parseIdParam((request.params as { id: string }).id)!;
      const { rows: named } = await fastify.pg.query<{ name: string }>("SELECT name FROM hosting_plans WHERE id = $1", [input.data.plan_id]);
      await addEvent(fastify.pg, customerId, actor.email, "plan", { plan: named[0]?.name ?? null });
      return { ok: true };
    } catch (err) {
      if (pgCode(err) !== "23503") throw err;
      return missing(reply, "Paket bulunamadı.");
    }
  });

  // Yönetici kendi/yönetici domainini her hesaba; bayi yalnız kendi üzerindeki domaini kendi müşterisine verebilir.
  fastify.post("/api/customers/:id/domains", adminOrReseller, async (request, reply) => {
    const input = z.object({ domain_id: id }).safeParse(request.body);
    if (!input.success) {
      reply.code(400);
      return invalidInput(input.error.issues);
    }
    const actor = request.currentUser!;
    const isAdmin = actor.role === "admin";
    const targetCustomerId = parseIdParam((request.params as { id: string }).id);
    if (targetCustomerId === null) return missing(reply, "Müşteri bulunamadı.");
    return withFamilyLock(fastify.pg, targetCustomerId, async () => {
      const client = await fastify.pg.connect();
      try {
        await client.query("BEGIN");
        const { rows } = isAdmin
          ? await client.query<{ id: number; email: string }>(
              "SELECT id, email FROM users WHERE id = $1 AND role IN ('customer', 'reseller') FOR UPDATE",
              [targetCustomerId],
            )
          : await client.query<{ id: number; email: string }>(
              "SELECT id, email FROM users WHERE id = $1 AND role = 'customer' AND reseller_id = $2 FOR UPDATE",
              [targetCustomerId, actor.id],
            );
        if (!rows[0]) return missing(reply, "Müşteri bulunamadı.");
        request.auditTarget = rows[0].email;
        // Yönetici atamasında müşterinin kendi sınırı denetlenir; bayi atamasında bayinin kendi üzerindeki domain zaten aile toplamındadır.
        const { plan, usage } = await accountPlan(client, rows[0].id);
        if (plan && plan.max_domains !== null && usage.domains >= plan.max_domains) {
          reply.code(409);
          return { error: limitMessage(plan, plan.max_domains, "domain") };
        }
        if (isAdmin) {
          const familyProblem = await checkFamilyQuota(client, rows[0].id, "domains", 1);
          if (familyProblem) {
            reply.code(409);
            return { error: familyProblem };
          }
        }
        const { rowCount } = isAdmin
          ? await client.query(
              `UPDATE domains SET user_id = $1
                WHERE id = $2 AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = domains.user_id AND u.role IN ('customer', 'reseller'))`,
              [rows[0].id, input.data.domain_id],
            )
          : await client.query(
              `UPDATE domains SET user_id = $1 WHERE id = $2 AND user_id = $3`,
              [rows[0].id, input.data.domain_id, actor.id],
            );
        if (!rowCount) {
          reply.code(409);
          return { error: "Alan adı bulunamadı veya başka bir hesaba ait." };
        }
        await client.query("COMMIT");
        return { ok: true };
      } finally {
        // Yarıda dönen yolların tamamı geri alınır; COMMIT sonrasında etkisizdir.
        await client.query("ROLLBACK").catch(() => {});
        client.release();
      }
    });
  });

  fastify.delete("/api/customers/:id/domains/:domainId", adminOrReseller, async (request, reply) => {
    const params = request.params as { id: string; domainId: string };
    const actor = request.currentUser!;
    const isAdmin = actor.role === "admin";
    const { rows } = isAdmin
      ? await fastify.pg.query<{ domain_name: string }>(
          `UPDATE domains SET user_id = $1 FROM users u
            WHERE domains.id = $2 AND domains.user_id = $3 AND u.id = $3 AND u.role IN ('customer', 'reseller') RETURNING domain_name`,
          [actor.id, parseIdParam(params.domainId), parseIdParam(params.id)],
        )
      : await fastify.pg.query<{ domain_name: string }>(
          `UPDATE domains SET user_id = $1 FROM users u
            WHERE domains.id = $2 AND domains.user_id = $3 AND u.id = $3 AND u.role = 'customer' AND u.reseller_id = $1 RETURNING domain_name`,
          [actor.id, parseIdParam(params.domainId), parseIdParam(params.id)],
        );
    if (!rows[0]) return missing(reply, "Bu müşteride böyle bir alan adı yok.");
    request.auditTarget = rows[0].domain_name;
    return { ok: true };
  });

  // Domainler silinmez, işlemi yapan yöneticiye veya bayiye geri döner (domains.user_id CASCADE'dir).
  fastify.delete("/api/customers/:id", adminOrReseller, async (request, reply) => {
    const customerId = parseIdParam((request.params as { id: string }).id);
    const actor = request.currentUser!;
    const isAdmin = actor.role === "admin";
    // Silinen hesabın alan adları işlemi yapana geçer; askının kapattıkları açık olarak devredilir.
    const { rowCount: mine } = await fastify.pg.query(
      "SELECT 1 FROM users WHERE id = $1 AND role IN ('customer', 'reseller') AND ($2 OR (role = 'customer' AND reseller_id = $3))", [customerId, isAdmin, actor.id],
    );
    const held = mine && customerId ? await getSubscription(fastify.pg, customerId) : null;
    if (held?.suspended_at) {
      if (held.suspended_by_admin && !isAdmin) {
        reply.code(409);
        return { error: "Bu hesabı yönetici askıya aldı; silmek için yöneticinize başvurun." };
      }
      await resume(fastify.pg, customerId!, actor.email, { deleting: true });
    }
    const client = await fastify.pg.connect();
    try {
      await client.query("BEGIN");
      const { rows } = isAdmin
        ? await client.query<{ email: string }>(
            "SELECT email FROM users WHERE id = $1 AND role IN ('customer', 'reseller') FOR UPDATE",
            [customerId],
          )
        : await client.query<{ email: string }>(
            "SELECT email FROM users WHERE id = $1 AND role = 'customer' AND reseller_id = $2 FOR UPDATE",
            [customerId, actor.id],
          );
      if (!rows[0]) return missing(reply, "Müşteri bulunamadı.");
      request.auditTarget = rows[0].email;
      if (!isAdmin) {
        // Yöneticiye geçen uygulama hiçbir paketten sayılmaz; bayi hesap silerek
        // sınırlarının dışında uygulama bırakamaz.
        const { rowCount: apps } = await client.query("SELECT 1 FROM apps WHERE user_id = $1 LIMIT 1", [customerId]);
        if (apps) {
          reply.code(409);
          return { error: "Bu müşterinin uygulamaları var. Önce uygulamaları silin, sonra hesabı." };
        }
      }
      // Günlük yayınlama hakkı hesap silip açarak tazelenmesin.
      await client.query(
        `INSERT INTO app_deploy_days AS d (user_id, day, deploys)
         SELECT u.reseller_id, x.day, x.deploys FROM app_deploy_days x JOIN users u ON u.id = x.user_id
          WHERE x.user_id = $1 AND x.day = CURRENT_DATE AND u.reseller_id IS NOT NULL
         ON CONFLICT (user_id, day) DO UPDATE SET deploys = d.deploys + EXCLUDED.deploys`,
        [customerId],
      );
      // Çalışan uygulamalar kapanmaz, yöneticiye geçer; müşterinin GitHub anahtarları silinir.
      await client.query(
        "UPDATE apps SET user_id = NULL, github_app_id = NULL, token_encrypted = NULL, webhook_encrypted = NULL, redeploy = FALSE WHERE user_id = $1",
        [customerId],
      );
      await client.query("UPDATE windows_sites SET user_id = $1 WHERE user_id = $2", [actor.id, customerId]);
      await client.query("UPDATE windows_mssql_databases SET user_id = $1 WHERE user_id = $2", [actor.id, customerId]);
      await client.query("UPDATE domains SET user_id = $1 WHERE user_id = $2", [actor.id, customerId]);
      await client.query("DELETE FROM users WHERE id = $1", [customerId]);
      await client.query("COMMIT");
      return { ok: true };
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  /** Hesabın kendi paketi, etkin yetkileri, kullanımı, diski ve aylık trafiği. */
  fastify.get("/api/account/plan", { preHandler: fastify.requireAuth }, async (request) => {
    const userId = request.currentUser!.id;
    const [{ plan, usage }, rights] = await Promise.all([
      accountPlan(fastify.pg, userId),
      effectiveRights(fastify.pg, request.currentUser!),
    ]);
    const [disk, traffic] = plan
      ? await Promise.all([
          accountsDisk(fastify.pg, [userId]).then((m) => m.get(userId)!),
          accountsTraffic(fastify.pg, [userId]).then((m) => m.get(userId)!),
        ])
      : [null, null];
    return { plan, rights, usage, disk, traffic };
  });

  /** Müşteri bazlı isteğe bağlı sunucu kısıtlamaları (paket izinlerini daraltmak için). */
  fastify.get("/api/customers/:id/server-restrictions", admin, async (request, reply) => {
    const customerId = parseIdParam((request.params as { id: string }).id);
    if (customerId === null) return missing(reply, "Müşteri bulunamadı.");
    const { rows: userRows } = await fastify.pg.query<{ id: number }>(
      "SELECT id FROM users WHERE id = $1 AND role IN ('customer', 'reseller')",
      [customerId],
    );
    if (!userRows[0]) return missing(reply, "Müşteri bulunamadı.");
    const { rows } = await fastify.pg.query<{
      server_id: number;
      mode: "allow" | "deny";
      server_name: string;
      platform: "linux" | "windows";
    }>(
      `SELECT r.server_id, r.mode, s.name AS server_name, s.platform
         FROM customer_server_restrictions r
         JOIN managed_servers s ON s.id = r.server_id
        WHERE r.user_id = $1
        ORDER BY s.name`,
      [customerId],
    );
    return { restrictions: rows };
  });

  fastify.put("/api/customers/:id/server-restrictions", admin, async (request, reply) => {
    const customerId = parseIdParam((request.params as { id: string }).id);
    if (customerId === null) return missing(reply, "Müşteri bulunamadı.");
    const parsed = z
      .object({
        restrictions: z
          .array(z.object({ server_id: id, mode: z.enum(["allow", "deny"]) }))
          .max(200),
      })
      .safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { rows: userRows } = await fastify.pg.query<{ email: string }>(
      "SELECT email FROM users WHERE id = $1 AND role IN ('customer', 'reseller')",
      [customerId],
    );
    if (!userRows[0]) return missing(reply, "Müşteri bulunamadı.");
    request.auditTarget = userRows[0].email;

    const client = await fastify.pg.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM customer_server_restrictions WHERE user_id = $1", [customerId]);
      for (const item of parsed.data.restrictions) {
        await client.query(
          `INSERT INTO customer_server_restrictions (user_id, server_id, mode)
           VALUES ($1, $2, $3)
           ON CONFLICT (user_id, server_id) DO UPDATE SET mode = EXCLUDED.mode`,
          [customerId, item.server_id, item.mode],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (pgCode(err) === "23503") {
        reply.code(404);
        return { error: "Seçilen sunuculardan biri bulunamadı." };
      }
      throw err;
    } finally {
      client.release();
    }
    return { ok: true, count: parsed.data.restrictions.length };
  });
};

export default customersRoutes;
