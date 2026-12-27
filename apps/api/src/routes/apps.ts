import crypto from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AppError,
  appFields,
  appIsLive,
  type AppFields,
  type AppRow,
  dataVolume,
  getApp,
  mergeEnv,
  open,
  publishDomain,
  readEnv,
  releaseDomain,
  repoField,
  seal,
  sourceFields,
  startRelease,
  validSignature,
} from "../lib/apps.js";
import { AppsAgentError, appsModuleEnabled, callAgent } from "../lib/apps-agent.js";
import { parseIdParam } from "../lib/domain.js";
import { invalidInput } from "../lib/validation.js";

const appsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      // Alanın kendi Türkçe açıklaması varsa o gösterilir; zod'un hazır iletileri İngilizcedir.
      const own = error.issues.find((issue) => !/^(Invalid|Too|Unrecognized|Expected)/.test(issue.message));
      return reply.code(400).send(own ? { error: own.message } : invalidInput(error.issues));
    }
    if (error instanceof AppError || error instanceof AppsAgentError) return reply.code(error.status).send({ error: error.message });
    if ((error as { code?: string }).code === "23505") {
      const domain = String((error as { constraint?: string }).constraint).includes("domain");
      return reply.code(409).send({ error: domain ? "Bu alan adı başka bir uygulamaya bağlı." : "Bu adda bir uygulama var." });
    }
    throw error;
  });

  const appOf = async (request: FastifyRequest): Promise<AppRow> => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) throw new AppError(400, "Geçersiz uygulama.");
    const app = await getApp(fastify.pg, id);
    request.auditTarget = app.name;
    return app;
  };

  fastify.get("/api/apps", async () => {
    const { rows } = await fastify.pg.query(
      `SELECT a.id, a.name, a.repo, a.branch, d.domain_name, d.ssl_status,
              (a.webhook_encrypted IS NOT NULL) AS auto_deploy,
              (SELECT row_to_json(r) FROM (
                 SELECT id, status, error, commit_sha, message, kind, trigger, created_at, finished_at
                   FROM app_releases WHERE app_id = a.id ORDER BY id DESC LIMIT 1) r) AS last_release
         FROM apps a LEFT JOIN domains d ON d.id = a.domain_id ORDER BY a.name`,
    );
    return { apps: rows };
  });

  // Depo okunur, hiçbir şey kaydedilmez.
  fastify.post("/api/apps/branches", async (request) => {
    const body = z.object({ repo: repoField, token: z.string().trim().max(500).nullish() }).parse(request.body);
    return callAgent("POST", "/branches", { repo: body.repo, token: body.token || null });
  });
  fastify.post("/api/apps/detect", async (request) => {
    const { repo, branch, root_dir, token } = sourceFields.parse(request.body);
    return callAgent("POST", "/detect", { repo, branch, root: root_dir, token }, 330_000);
  });

  async function checkDomain(domainId: number | null) {
    if (domainId === null) return;
    const { rows } = await fastify.pg.query("SELECT 1 FROM domains WHERE id = $1", [domainId]);
    if (!rows.length) throw new AppError(404, "Alan adı bulunamadı.");
  }
  const columns = (fields: AppFields) => [
    fields.repo, fields.branch, fields.root_dir, fields.build_command, fields.start_command, fields.port,
    fields.health_path, fields.data_path, fields.memory_mb, fields.cpus,
  ];

  fastify.post("/api/apps", async (request, reply) => {
    const fields = appFields.extend({ domain_id: z.number().int().positive().nullable().default(null) }).parse(request.body);
    request.auditTarget = fields.name;
    if (!appsModuleEnabled()) throw new AppError(409, "Uygulamalar modülü kapalı.");
    await checkDomain(fields.domain_id);
    const { rows } = await fastify.pg.query<AppRow>(
      `INSERT INTO apps (repo, branch, root_dir, build_command, start_command, port, health_path, data_path, memory_mb, cpus,
                         name, domain_id, env_encrypted, token_encrypted)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
      [...columns(fields), fields.name, fields.domain_id, seal(JSON.stringify(mergeEnv(fields.env, {}))), fields.token && seal(fields.token)],
    );
    // Kayıt kalır: yayınlama başlamasa da kullanıcı ayarları düzeltip yeniden dener.
    const release = await startRelease(fastify.pg, rows[0], "manual").catch((err: Error) => {
      if (err instanceof AppsAgentError || err instanceof AppError) return null;
      throw err;
    });
    reply.code(201);
    return { id: rows[0].id, release_id: release };
  });

  fastify.get("/api/apps/:id", async (request) => {
    const { env_encrypted, token_encrypted, webhook_encrypted, redeploy: _redeploy, ...app } = await appOf(request);
    const [{ rows: domains }, { rows: releases }, running] = await Promise.all([
      fastify.pg.query("SELECT domain_name, ssl_status, runtime_type FROM domains WHERE id = $1", [app.domain_id]),
      fastify.pg.query(
        `SELECT id, trigger, target_id, status, error, commit_sha, message, kind, created_at, finished_at
           FROM app_releases WHERE app_id = $1 ORDER BY id DESC LIMIT 30`,
        [app.id],
      ),
      callAgent<Array<{ name: string; active: number; releases: number[] }>>("GET", "/apps", undefined, 10_000).catch(() => null),
    ]);
    const state = running?.find((item) => item.name === app.name);
    return {
      ...app,
      cpus: Number(app.cpus),
      env_names: Object.keys(readEnv({ env_encrypted })).sort(),
      has_token: token_encrypted !== null,
      auto_deploy: webhook_encrypted !== null,
      domain: domains[0] ?? null,
      releases,
      /** Uygulama servisi yanıt vermediyse null: sürüm bilgisi bilinmiyor. */
      active_release: running ? (state?.active ?? 0) : null,
      kept_releases: state?.releases ?? [],
    };
  });

  fastify.put("/api/apps/:id", async (request) => {
    const app = await appOf(request);
    const { remove_token, ...body } = z.object({ remove_token: z.boolean().default(false) }).loose().parse(request.body);
    const fields = appFields.parse({ ...body, name: app.name });
    const token = fields.token ? seal(fields.token) : remove_token ? null : app.token_encrypted;
    await fastify.pg.query(
      `UPDATE apps SET repo = $1, branch = $2, root_dir = $3, build_command = $4, start_command = $5, port = $6, health_path = $7,
              data_path = $8, memory_mb = $9, cpus = $10, env_encrypted = $11, token_encrypted = $12 WHERE id = $13`,
      [...columns(fields), seal(JSON.stringify(mergeEnv(fields.env, readEnv(app)))), token, app.id],
    );
    return { ok: true };
  });

  fastify.post("/api/apps/:id/deploy", async (request, reply) => {
    const release = await startRelease(fastify.pg, await appOf(request), "manual");
    reply.code(202);
    return { release_id: release };
  });
  fastify.post("/api/apps/:id/rollback", async (request, reply) => {
    const app = await appOf(request);
    const { release_id } = z.object({ release_id: z.number().int().positive() }).parse(request.body);
    const { rows } = await fastify.pg.query("SELECT 1 FROM app_releases WHERE id = $1 AND app_id = $2", [release_id, app.id]);
    if (!rows.length) throw new AppError(404, "Sürüm bulunamadı.");
    const release = await startRelease(fastify.pg, app, "rollback", { target: release_id });
    reply.code(202);
    return { release_id: release };
  });

  fastify.get("/api/apps/:id/releases/:releaseId/logs", async (request) => {
    const app = await appOf(request);
    const id = parseIdParam((request.params as { releaseId: string }).releaseId);
    const { rows } = await fastify.pg.query("SELECT 1 FROM app_releases WHERE id = $1 AND app_id = $2", [id, app.id]);
    if (!rows.length) throw new AppError(404, "Sürüm bulunamadı.");
    return callAgent("GET", `/releases/${id}/logs`);
  });
  fastify.get("/api/apps/:id/logs", async (request) => {
    const app = await appOf(request);
    const running = await callAgent<Array<{ name: string; container: string | null }>>("GET", "/apps");
    const container = running.find((item) => item.name === app.name)?.container;
    if (!container) throw new AppError(409, "Uygulama henüz yayında değil.");
    return callAgent("GET", `/containers/${container}/logs?tail=500`);
  });

  fastify.put("/api/apps/:id/domain", async (request) => {
    const app = await appOf(request);
    const { domain_id } = z.object({ domain_id: z.number().int().positive().nullable() }).parse(request.body);
    if (domain_id === app.domain_id) return { ok: true };
    await checkDomain(domain_id);
    const live = domain_id !== null && (await appIsLive(app.name));
    await fastify.pg.query("UPDATE apps SET domain_id = $2 WHERE id = $1", [app.id, domain_id]);
    try {
      if (live) await publishDomain(fastify.pg, domain_id);
    } catch (err) {
      await fastify.pg.query("UPDATE apps SET domain_id = $2 WHERE id = $1", [app.id, app.domain_id]);
      throw err;
    }
    if (app.domain_id) await releaseDomain(fastify.pg, app.domain_id);
    return { ok: true };
  });

  fastify.post("/api/apps/:id/webhook", async (request) => {
    const app = await appOf(request);
    const secret = crypto.randomBytes(32).toString("hex");
    await fastify.pg.query("UPDATE apps SET webhook_encrypted = $2 WHERE id = $1", [app.id, seal(secret)]);
    // Sır yalnız bu yanıtta görünür.
    return { path: `/api/webhooks/github/${app.id}`, secret };
  });
  fastify.delete("/api/apps/:id/webhook", async (request) => {
    const app = await appOf(request);
    await fastify.pg.query("UPDATE apps SET webhook_encrypted = NULL, redeploy = FALSE WHERE id = $1", [app.id]);
    return { ok: true };
  });

  fastify.delete("/api/apps/:id", async (request) => {
    const app = await appOf(request);
    const { confirm, delete_data } = z.object({ confirm: z.string(), delete_data: z.boolean().default(false) }).parse(request.body);
    if (confirm !== app.name) throw new AppError(400, "Silmek için uygulamanın adını yazın.");
    // Önce alan adı ayrılır: silinen uygulamaya giden bir site kalmasın.
    if (app.domain_id) await releaseDomain(fastify.pg, app.domain_id);
    await callAgent("DELETE", `/apps/${app.name}`);
    if (delete_data && app.data_path) await callAgent("DELETE", `/volumes/sp-${dataVolume(app.name)}`);
    await fastify.pg.query("DELETE FROM apps WHERE id = $1", [app.id]);
    return { ok: true, data_kept: Boolean(app.data_path) && !delete_data };
  });
};

/**
 * GitHub'ın bildirimi. Oturum yoktur; isteği yalnız uygulamanın gizli
 * anahtarıyla atılmış imza geçerli kılar. İmza ham gövde üzerinden denetlenir.
 */
export const webhookRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.removeAllContentTypeParsers();
  fastify.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));

  fastify.post("/api/webhooks/github/:id", { bodyLimit: 5 * 1024 * 1024 }, async (request: FastifyRequest, reply: FastifyReply) => {
    // Uygulamanın var olup olmadığı da dışarıya söylenmez.
    const denied = () => {
      reply.code(401);
      return { error: "İmza geçersiz." };
    };
    const id = parseIdParam((request.params as { id: string }).id);
    const { rows } = await fastify.pg.query<AppRow>("SELECT * FROM apps WHERE id = $1", [id]);
    const app = rows[0];
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (!app?.webhook_encrypted || !validSignature(open(app.webhook_encrypted), body, request.headers["x-hub-signature-256"])) return denied();

    const event = request.headers["x-github-event"];
    if (event === "ping") return { ok: true };
    if (event !== "push") return { ok: true, ignored: "olay" };
    let push: { ref: string; after: string; deleted: boolean };
    try {
      const text = body.toString("utf8");
      const json = String(request.headers["content-type"]).startsWith("application/x-www-form-urlencoded")
        ? (new URLSearchParams(text).get("payload") ?? "")
        : text;
      push = z
        .object({ ref: z.string(), after: z.string().regex(/^[a-f0-9]{40}$/), deleted: z.boolean().default(false) })
        .parse(JSON.parse(json));
    } catch {
      reply.code(400);
      return { error: "Bildirim okunamadı." };
    }
    if (push.ref !== `refs/heads/${app.branch}` || push.deleted) return { ok: true, ignored: "dal" };

    const delivery = String(request.headers["x-github-delivery"] ?? "").slice(0, 64);
    if (!delivery) {
      reply.code(400);
      return { error: "Bildirim kimliği yok." };
    }
    const { rowCount } = await fastify.pg.query(
      "INSERT INTO app_webhook_deliveries (app_id, delivery_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [app.id, delivery],
    );
    if (!rowCount) return { ok: true, ignored: "yinelenen" };
    try {
      const release = await startRelease(fastify.pg, app, "webhook", { commit: push.after });
      reply.code(202);
      return { ok: true, release_id: release };
    } catch (err) {
      if (!(err instanceof AppError) && !(err instanceof AppsAgentError)) throw err;
      // Süren yayın bitince dalın son hâli bir kez daha yayınlanır.
      await fastify.pg.query("UPDATE apps SET redeploy = TRUE WHERE id = $1", [app.id]);
      reply.code(202);
      return { ok: true, waiting: true };
    }
  });
};

export default appsRoutes;
