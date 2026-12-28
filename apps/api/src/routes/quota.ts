import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { parseIdParam } from "../lib/domain.js";
import { accountUsage, applyState, collectTraffic, measureAccounts, quotaStatus } from "../lib/quota.js";

const quotaRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  const read = async (userId: number, refresh: boolean) => {
    await collectTraffic(fastify.pg).catch(() => {});
    // İlk düzenli ölçümden önce açılan sayfa boş kalmasın.
    if (refresh || !(await fastify.pg.query("SELECT 1 FROM account_usage WHERE user_id = $1 LIMIT 1", [userId])).rowCount) {
      await measureAccounts(fastify.pg, [userId]);
    }
    return accountUsage(fastify.pg, userId);
  };
  const wantsRefresh = (query: unknown) => (query as { refresh?: string }).refresh === "1";

  /** Hesabın kendi kullanımı: bölümler, sınırlar, geçmiş ve aylık trafik. */
  fastify.get("/api/account/usage", { preHandler: fastify.requireAuth }, async (request) =>
    read(request.currentUser!.id, wantsRefresh(request.query)),
  );

  fastify.get("/api/customers/:id/usage", { preHandler: [fastify.requireAuth, fastify.requireAdminOrReseller] }, async (request, reply) => {
    const actor = request.currentUser!;
    const { rows } = await fastify.pg.query<{ id: number }>(
      "SELECT id FROM users WHERE id = $1 AND role IN ('customer', 'reseller') AND ($2 OR reseller_id = $3)",
      [parseIdParam((request.params as { id: string }).id), actor.role === "admin", actor.id],
    );
    if (!rows[0]) {
      reply.code(404);
      return { error: "Müşteri bulunamadı." };
    }
    return read(rows[0].id, wantsRefresh(request.query));
  });

  /** Sunucunun kota durumu: sınırı çekirdek mi uyguluyor, yoksa yalnız ölçülüyor mu? */
  fastify.get("/api/quota", { preHandler: [fastify.requireAuth, fastify.requireAdmin] }, async () => ({
    status: await quotaStatus(),
    ...applyState(),
  }));
};

export default quotaRoutes;
