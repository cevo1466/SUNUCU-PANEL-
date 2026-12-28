import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppPolicyError, appRights, resolveOwner } from "../lib/app-access.js";
import { parseIdParam } from "../lib/domain.js";
import {
  clearGitHubTokenCache,
  getGitHubApp,
  githubAppCreateSchema,
  GitHubAppError,
  listInstallationRepos,
  openGitHubSecret,
  sealGitHubSecret,
  toPublicGitHubApp,
  validateRsaPrivateKey,
  type GitHubAppRow,
} from "../lib/github-app.js";
import { invalidInput } from "../lib/validation.js";

/**
 * En az yetkili GitHub App bağlantıları. Herkes yalnız kendisininkini görür ve
 * kullanır: yöneticinin bağlantısı müşteriye, müşterininki bayisine açılmaz.
 * Özel anahtar AES-256-GCM ile şifrelenir ve hiçbir zaman tarayıcıya geri gönderilmez.
 */
const githubAppsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);
  /** Yöneticinin bağlantıları sahipsiz (NULL) kayıtlardır. */
  const ownerOf = (request: FastifyRequest): number | null => (request.currentUser!.role === "admin" ? null : request.currentUser!.id);
  const owned = async (request: FastifyRequest): Promise<GitHubAppRow | null> => {
    const id = parseIdParam((request.params as { id: string }).id);
    const row = id === null ? null : await getGitHubApp(fastify.pg, id);
    return row && row.user_id === ownerOf(request) ? row : null;
  };

  fastify.setErrorHandler((err, _request, reply) => {
    if (err instanceof z.ZodError) {
      const own = err.issues.find((issue) => !/^(Invalid|Too|Unrecognized|Expected)/.test(issue.message));
      return reply.code(400).send(own ? { error: own.message } : invalidInput(err.issues));
    }
    if (err instanceof GitHubAppError || err instanceof AppPolicyError) {
      return reply.code(err.status).send({ error: err.message });
    }
    if ((err as { code?: string }).code === "23505") {
      return reply.code(409).send({ error: "Bu adda bir GitHub App bağlantısı zaten var." });
    }
    throw err;
  });

  fastify.get("/api/github-apps", async (request) => {
    // Yönetici, müşteri uygulamasını düzenlerken onun bağlantılarının adını görebilir (anahtarı hiçbir zaman).
    const { user_id } = z.object({ user_id: z.coerce.number().int().positive().optional() }).parse(request.query);
    // Bayi, müşterisinin uygulama formunu açabilir ama bağlantılarını ne görür ne kullanır.
    if (user_id && request.currentUser!.role !== "admin" && user_id !== request.currentUser!.id) return { apps: [], setup_guide: null };
    const owner = user_id ? await resolveOwner(fastify.pg, request.currentUser!, user_id) : ownerOf(request);
    const { rows } = await fastify.pg.query<GitHubAppRow>("SELECT * FROM github_apps WHERE user_id IS NOT DISTINCT FROM $1::int ORDER BY name", [owner]);
    return {
      apps: rows.map(toPublicGitHubApp),
      setup_guide: {
        create_url: "https://github.com/settings/apps/new",
        permissions: [
          { scope: "Repository contents", level: "Read-only", why: "Kaynak kodu çekmek ve dal listelemek için" },
          { scope: "Repository metadata", level: "Read-only", why: "Kurulu depoları listelemek için (zorunlu)" },
          { scope: "Webhooks", level: "Active (push olayı)", why: "İsteğe bağlı otomatik yayınlama için" },
        ],
      },
    };
  });

  fastify.post("/api/github-apps", async (request, reply) => {
    const input = githubAppCreateSchema.parse(request.body);
    const owner = ownerOf(request);
    if (owner !== null && !(await appRights(fastify.pg, owner)).github) throw new AppPolicyError(403, "Paketinizde GitHub'dan yayınlama kapalı.");
    validateRsaPrivateKey(input.private_key);
    request.auditTarget = input.name;
    const { rows } = await fastify.pg.query<GitHubAppRow>(
      `INSERT INTO github_apps (name, app_id, installation_id, private_key_encrypted, webhook_secret_encrypted, user_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        input.name,
        input.app_id,
        input.installation_id,
        sealGitHubSecret(input.private_key),
        input.webhook_secret ? sealGitHubSecret(input.webhook_secret) : null,
        owner,
      ],
    );
    reply.code(201);
    return { app: toPublicGitHubApp(rows[0]) };
  });

  fastify.delete("/api/github-apps/:id", async (request, reply) => {
    const existing = await owned(request);
    if (!existing) return reply.code(404).send({ error: "GitHub App bağlantısı bulunamadı." });
    request.auditTarget = existing.name;
    await fastify.pg.query("DELETE FROM github_apps WHERE id = $1", [existing.id]);
    clearGitHubTokenCache();
    return { ok: true };
  });

  fastify.post("/api/github-apps/:id/test", async (request, reply) => {
    const row = await owned(request);
    if (!row) return reply.code(404).send({ error: "GitHub App bağlantısı bulunamadı." });
    try {
      const { account_login, repositories } = await listInstallationRepos({
        app_id: row.app_id,
        installation_id: row.installation_id,
        private_key_pem: openGitHubSecret(row.private_key_encrypted),
      });
      if (account_login && account_login !== row.account_login) {
        await fastify.pg.query("UPDATE github_apps SET account_login = $2, updated_at = NOW() WHERE id = $1", [row.id, account_login]);
      }
      return { ok: true, account_login, repo_count: repositories.length, error: null };
    } catch (err) {
      return { ok: false, account_login: row.account_login, repo_count: 0, error: (err as Error).message };
    }
  });

  fastify.get("/api/github-apps/:id/repositories", async (request, reply) => {
    const row = await owned(request);
    if (!row) return reply.code(404).send({ error: "GitHub App bağlantısı bulunamadı." });
    const { account_login, repositories } = await listInstallationRepos({
      app_id: row.app_id,
      installation_id: row.installation_id,
      private_key_pem: openGitHubSecret(row.private_key_encrypted),
    });
    if (account_login && account_login !== row.account_login) {
      await fastify.pg.query("UPDATE github_apps SET account_login = $2, updated_at = NOW() WHERE id = $1", [row.id, account_login]);
    }
    return { account_login, repositories };
  });
};

export default githubAppsRoutes;
