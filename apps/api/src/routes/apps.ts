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
  readEnv,
  repoField,
  seal,
  sourceFields,
  startRelease,
  UNFINISHED,
  validSignature,
} from "../lib/apps.js";
import { AppsAgentError, appsModuleEnabled, callAgent } from "../lib/apps-agent.js";
import { APP_SCOPE, localTarget } from "../lib/backup-storage.js";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { GitHubAppError, mintTokenForGitHubAppId } from "../lib/github-app.js";
import { callTargetAgent, requireEnabledServer } from "../lib/servers.js";
import { STORE_APPS, storeApp } from "../lib/store.js";
import { publishDomain, PublishError, publishPreview, type RuntimeSelection, switchPublishing } from "../lib/publishing.js";
import { RuntimeError, validateRuntimeInput } from "../lib/runtime.js";
import { hashPassword } from "../lib/password.js";
import { sha512Crypt } from "../lib/crypt.js";
import { checkAppQuota, planned } from "../lib/plans.js";
import { invalidInput } from "../lib/validation.js";
import { installWordPress, WORDPRESS } from "../lib/wordpress.js";

const appsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      // Alanın kendi Türkçe açıklaması varsa o gösterilir; zod'un hazır iletileri İngilizcedir.
      const own = error.issues.find((issue) => !/^(Invalid|Too|Unrecognized|Expected)/.test(issue.message));
      return reply.code(400).send(own ? { error: own.message } : invalidInput(error.issues));
    }
    if (error instanceof AppError || error instanceof AppsAgentError || error instanceof GitHubAppError || error instanceof RuntimeError) {
      return reply.code(error.status).send({ error: error.message });
    }
    if (error instanceof PublishError) return reply.code(error.status).send({ error: error.message, ...(error.code && { code: error.code }) });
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
      `SELECT a.id, a.name, a.repo, a.branch, a.store_id, a.server_id, s.name AS server_name, d.domain_name, d.ssl_status,
              (a.webhook_encrypted IS NOT NULL) AS auto_deploy,
              (SELECT row_to_json(r) FROM (
                 SELECT id, status, error, commit_sha, message, kind, trigger, created_at, finished_at
                   FROM app_releases WHERE app_id = a.id ORDER BY id DESC LIMIT 1) r) AS last_release
         FROM apps a
         LEFT JOIN domains d ON d.id = a.domain_id
         LEFT JOIN managed_servers s ON s.id = a.server_id
        ORDER BY a.name`,
    );
    return { apps: rows };
  });

  /** Mağaza uygulamalarının yönetim ekranı ve şifreleri https ister. */
  async function requireSecureDomain(domainId: number) {
    const { rows } = await fastify.pg.query<{ ssl_status: boolean }>("SELECT ssl_status FROM domains WHERE id = $1", [domainId]);
    if (!rows[0]) throw new AppError(404, "Alan adı bulunamadı.");
    if (!rows[0].ssl_status) throw new AppError(409, "Bu alan adının SSL sertifikası yok. Önce SSL sekmesinden sertifika alın.");
  }

  fastify.get("/api/store", async () => {
    const { rows } = await fastify.pg.query<{ id: number; name: string; store_id: string }>(
      "SELECT id, name, store_id FROM apps WHERE store_id IS NOT NULL ORDER BY name",
    );
    return {
      module_enabled: appsModuleEnabled(),
      wordpress_version: WORDPRESS.version,
      apps: STORE_APPS.map(({ id, name, summary, version, memory_mb, licence, licence_note, website, first_run, database }) => ({
        id, name, summary, version, memory_mb, licence, licence_note, website, first_run,
        database_memory_mb: database?.memory_mb ?? null,
        installed: rows.filter((row) => row.store_id === id).map((row) => ({ id: row.id, name: row.name })),
      })),
    };
  });

  fastify.post("/api/store/:store/install", async (request, reply) => {
    const item = storeApp((request.params as { store: string }).store);
    if (!item) throw new AppError(404, "Uygulama mağazada bulunamadı.");
    const body = z
      .object({
        name: appFields.shape.name,
        domain_id: z.number().int().positive(),
        memory_mb: appFields.shape.memory_mb.default(item.memory_mb),
        server_id: z.number().int().positive().nullable().default(null),
      })
      .parse(request.body);
    request.auditTarget = `${item.name} (${body.name})`;
    if (body.server_id) await requireEnabledServer(fastify.pg, body.server_id);
    else if (!appsModuleEnabled()) throw new AppError(409, "Uygulamalar modülü kapalı.");
    await requireSecureDomain(body.domain_id);
    const quotaError = await checkAppQuota(fastify.pg, body.domain_id, { memory_mb: body.memory_mb, cpus: 1 });
    if (quotaError) throw new AppError(409, quotaError);
    const secret = item.secret && crypto.randomBytes(18).toString("base64url");
    let env: Record<string, string> = {};
    if (item.secret && secret) {
      if (item.secret.basic_auth) {
        const user = item.secret.user ?? "admin";
        env = { [item.secret.env]: `${user}:${await sha512Crypt(secret)}` };
      } else {
        env = { [item.secret.env]: item.secret.hashed ? await hashPassword(secret) : secret };
      }
    }
    const { rows } = await fastify.pg.query<AppRow>(
      `INSERT INTO apps (name, repo, branch, domain_id, port, health_path, data_path, memory_mb, cpus, env_encrypted, store_id, server_id)
       VALUES ($1, '', '', $2, $3, $4, $5, $6, 1, $7, $8, $9) RETURNING *`,
      [body.name, body.domain_id, item.port, item.health_path, item.data_path, body.memory_mb, seal(JSON.stringify(env)), item.id, body.server_id],
    );
    const release = await startRelease(fastify.pg, rows[0], "manual").catch(async (err: Error) => {
      await fastify.pg.query("DELETE FROM apps WHERE id = $1", [rows[0].id]);
      throw err;
    });
    reply.code(201);
    return { id: rows[0].id, release_id: release, secret: item.secret && secret ? { label: item.secret.label, user: item.secret.user, value: secret } : null };
  });

  const storeAppOf = async (request: FastifyRequest): Promise<AppRow> => {
    const app = await appOf(request);
    if (!app.store_id) throw new AppError(409, "Bu işlem yalnız mağazadan kurulan uygulamalar içindir.");
    return app;
  };
  const sourceAppOf = async (request: FastifyRequest): Promise<AppRow> => {
    const app = await appOf(request);
    if (app.store_id) throw new AppError(409, "Mağazadan kurulan uygulamanın GitHub deposu yoktur.");
    return app;
  };
  const backupParam = (request: FastifyRequest) =>
    z.string().regex(/^\d{1,15}$/, "Geçersiz yedek.").parse((request.params as { backupId: string }).backupId);
  fastify.get("/api/apps/:id/backups", async (request) => {
    const app = await storeAppOf(request);
    return { backups: await callTargetAgent(fastify.pg, app.server_id, "GET", `/apps/${app.name}/backups`) };
  });
  fastify.post("/api/apps/:id/backups", async (request, reply) => {
    const app = await storeAppOf(request);
    reply.code(201);
    return callTargetAgent(fastify.pg, app.server_id, "POST", `/apps/${app.name}/backups`, undefined, 1_800_000);
  });
  fastify.delete("/api/apps/:id/backups/:backupId", async (request) => {
    const app = await storeAppOf(request);
    return callTargetAgent(fastify.pg, app.server_id, "DELETE", `/apps/${app.name}/backups/${backupParam(request)}`);
  });
  fastify.post("/api/apps/:id/backups/:backupId/restore", async (request, reply) => {
    const app = await storeAppOf(request);
    const release = await startRelease(fastify.pg, app, "manual", { backup: backupParam(request) });
    reply.code(202);
    return { release_id: release };
  });

  // Depo okunur, hiçbir şey kaydedilmez.
  fastify.post("/api/apps/branches", async (request) => {
    const body = z
      .object({
        repo: repoField,
        token: z.string().trim().max(500).nullish(),
        github_app_id: z.number().int().positive().nullable().optional(),
      })
      .parse(request.body);
    const token = body.github_app_id ? await mintTokenForGitHubAppId(fastify.pg, body.github_app_id) : (body.token || null);
    return callAgent("POST", "/branches", { repo: body.repo, token });
  });
  fastify.post("/api/apps/detect", async (request) => {
    const { repo, branch, root_dir, token, github_app_id } = sourceFields
      .extend({ github_app_id: z.number().int().positive().nullable().optional() })
      .parse(request.body);
    const resolved = github_app_id ? await mintTokenForGitHubAppId(fastify.pg, github_app_id) : token;
    return callAgent("POST", "/detect", { repo, branch, root: root_dir, token: resolved }, 330_000);
  });

  async function checkDomain(domainId: number | null) {
    if (domainId === null) return;
    const { rows } = await fastify.pg.query("SELECT 1 FROM domains WHERE id = $1", [domainId]);
    if (!rows.length) throw new AppError(404, "Alan adı bulunamadı.");
  }
  const columns = (fields: AppFields) => [
    fields.repo, fields.branch, fields.root_dir, fields.build_command, fields.start_command, fields.port,
    fields.health_path, fields.data_path, fields.memory_mb, fields.cpus, fields.compose_service,
  ];

  fastify.post("/api/apps", async (request, reply) => {
    const fields = appFields
      .extend({
        domain_id: z.number().int().positive().nullable().default(null),
        server_id: z.number().int().positive().nullable().default(null),
        github_app_id: z.number().int().positive().nullable().default(null),
      })
      .parse(request.body);
    request.auditTarget = fields.name;
    if (fields.server_id) await requireEnabledServer(fastify.pg, fields.server_id);
    else if (!appsModuleEnabled()) throw new AppError(409, "Uygulamalar modülü kapalı.");
    await checkDomain(fields.domain_id);
    const quotaError = await checkAppQuota(fastify.pg, fields.domain_id, { memory_mb: fields.memory_mb, cpus: fields.cpus });
    if (quotaError) throw new AppError(409, quotaError);
    const { rows } = await fastify.pg.query<AppRow>(
      `INSERT INTO apps (repo, branch, root_dir, build_command, start_command, port, health_path, data_path, memory_mb, cpus,
                         compose_service, name, domain_id, server_id, github_app_id, env_encrypted, token_encrypted)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING *`,
      [
        ...columns(fields),
        fields.name,
        fields.domain_id,
        fields.server_id,
        fields.github_app_id,
        seal(JSON.stringify(mergeEnv(fields.env, {}))),
        fields.token && seal(fields.token),
      ],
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
    const [{ rows: domains }, { rows: releases }, { rows: serverRows }, running] = await Promise.all([
      fastify.pg.query("SELECT domain_name, ssl_status, runtime_type FROM domains WHERE id = $1", [app.domain_id]),
      fastify.pg.query(
        `SELECT id, trigger, target_id, status, error, commit_sha, message, kind, created_at, finished_at
           FROM app_releases WHERE app_id = $1 ORDER BY id DESC LIMIT 30`,
        [app.id],
      ),
      app.server_id
        ? fastify.pg.query<{ name: string }>("SELECT name FROM managed_servers WHERE id = $1", [app.server_id])
        : Promise.resolve({ rows: [] as Array<{ name: string }> }),
      callTargetAgent<Array<{ name: string; active: number; releases: number[]; version: string | null; services?: Array<{ name: string }>; has_volumes?: boolean }>>(
        fastify.pg,
        app.server_id,
        "GET",
        "/apps",
        undefined,
        10_000,
      ).catch(() => null),
    ]);
    const state = running?.find((item) => item.name === app.name);
    const store = storeApp(app.store_id);
    return {
      ...app,
      server_name: serverRows[0]?.name ?? null,
      cpus: Number(app.cpus),
      env_names: Object.keys(readEnv({ env_encrypted })).sort(),
      has_token: token_encrypted !== null,
      auto_deploy: webhook_encrypted !== null,
      domain: domains[0] ?? null,
      releases,
      /** Uygulama servisi yanıt vermediyse null: sürüm bilgisi bilinmiyor. */
      active_release: running ? (state?.active ?? 0) : null,
      kept_releases: state?.releases ?? [],
      /** Compose projesinde web dışındaki servisler. */
      services: (state?.services ?? []).map((service) => service.name),
      has_data: Boolean(app.data_path) || Boolean(state?.has_volumes),
      store: store && {
        id: store.id, name: store.name, latest_version: store.version, installed_version: state?.version ?? null,
        first_run: store.first_run, licence: store.licence, licence_note: store.licence_note, website: store.website,
      },
    };
  });

  fastify.put("/api/apps/:id", async (request) => {
    const app = await appOf(request);
    if (app.store_id) {
      const { memory_mb, cpus } = appFields.pick({ memory_mb: true, cpus: true }).parse(request.body);
      await fastify.pg.query("UPDATE apps SET memory_mb = $2, cpus = $3 WHERE id = $1", [app.id, memory_mb, cpus]);
      return { ok: true };
    }
    const { remove_token, github_app_id, ...body } = z
      .object({
        remove_token: z.boolean().default(false),
        github_app_id: z.number().int().positive().nullable().optional(),
      })
      .loose()
      .parse(request.body);
    const fields = appFields.parse({ ...body, name: app.name });
    const token = fields.token ? seal(fields.token) : remove_token ? null : app.token_encrypted;
    const nextGithubAppId = github_app_id === undefined ? (app.github_app_id ?? null) : github_app_id;
    const quotaError = await checkAppQuota(fastify.pg, app.domain_id, {
      memory_mb: fields.memory_mb,
      cpus: fields.cpus,
      excludeAppId: app.id,
    });
    if (quotaError) throw new AppError(409, quotaError);
    await fastify.pg.query(
      `UPDATE apps SET repo = $1, branch = $2, root_dir = $3, build_command = $4, start_command = $5, port = $6, health_path = $7,
              data_path = $8, memory_mb = $9, cpus = $10, compose_service = $11, env_encrypted = $12, token_encrypted = $13, github_app_id = $14 WHERE id = $15`,
      [...columns(fields), seal(JSON.stringify(mergeEnv(fields.env, readEnv(app)))), token, nextGithubAppId, app.id],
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
    return callTargetAgent(fastify.pg, app.server_id, "GET", `/releases/${id}/logs`);
  });
  fastify.get("/api/apps/:id/logs", async (request) => {
    const app = await appOf(request);
    const { service } = z.object({ service: z.string().max(31).optional() }).parse(request.query);
    const running = await callTargetAgent<Array<{ name: string; container: string | null; services?: Array<{ name: string; container: string }> }>>(fastify.pg, app.server_id, "GET", "/apps");
    const state = running.find((item) => item.name === app.name);
    if (service && !state?.services?.some((item) => item.name === service)) throw new AppError(404, "Servis bulunamadı.");
    const container = service ? state?.services?.find((item) => item.name === service)?.container : state?.container;
    if (!container) throw new AppError(409, "Uygulama henüz yayında değil.");
    return callTargetAgent(fastify.pg, app.server_id, "GET", `/containers/${container}/logs?tail=500`);
  });

  // Bağlamadan veya ayırmadan önce ne olacağını gösterir; hiçbir şeyi değiştirmez.
  fastify.get("/api/domains/:id/publish-preview", async (request) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const preview = id === null ? null : await publishPreview(fastify.pg, id);
    if (!preview) throw new AppError(404, "Alan adı bulunamadı.");
    return { preview };
  });

  /** Önceki yayın ayarı kayıtlı değilken yöneticinin seçtiği ayar. */
  const restoreField = z
    .object({ runtime_type: z.enum(["static", "php", "proxy"]), php_version: z.string().nullish(), proxy_port: z.number().int().nullish() })
    .optional()
    .transform((value) => value && (validateRuntimeInput(value) as RuntimeSelection));

  fastify.put("/api/apps/:id/domain", async (request) => {
    const app = await appOf(request);
    const { domain_id, restore } = z.object({ domain_id: z.number().int().positive().nullable(), restore: restoreField }).parse(request.body);
    if (domain_id === app.domain_id) return { ok: true };
    if (app.store_id && domain_id !== null) await requireSecureDomain(domain_id);
    else await checkDomain(domain_id);
    const live = domain_id !== null && (await appIsLive(fastify.pg, app.name, app.server_id));
    await switchPublishing(fastify.pg, async (db, change) => {
      await db.query("UPDATE apps SET domain_id = $2 WHERE id = $1", [app.id, domain_id]);
      if (live) await change.attach(domain_id);
      if (app.domain_id) await change.detach(app.domain_id, restore);
    });
    // Mağaza uygulaması kendi adresini ortam değişkeninden bilir; yeni adla yeniden açılır.
    if (app.store_id && live) await startRelease(fastify.pg, { ...app, domain_id }, "manual");
    return { ok: true };
  });

  fastify.post("/api/apps/:id/webhook", async (request) => {
    const app = await sourceAppOf(request);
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
    const { confirm, delete_data, restore } = z
      .object({ confirm: z.string(), delete_data: z.boolean().default(false), restore: restoreField })
      .parse(request.body);
    if (confirm !== app.name) throw new AppError(400, "Silmek için uygulamanın adını yazın.");
    const { rowCount: busy } = await fastify.pg.query(`SELECT 1 FROM app_releases WHERE app_id = $1 AND ${UNFINISHED}`, [app.id]);
    if (busy) throw new AppError(409, "Yayınlama sürerken uygulama silinemez.");
    // Uygulama servisi yanıt vermiyorsa siteye hiç dokunulmaz.
    const state = (await callTargetAgent<Array<{ name: string; has_volumes?: boolean }>>(fastify.pg, app.server_id, "GET", "/apps")).find((item) => item.name === app.name);
    const live = state !== undefined;
    // Önce alan adı ayrılır: silinen uygulamaya giden bir site kalmasın.
    const { domain_id } = app;
    if (domain_id) await switchPublishing(fastify.pg, (_db, change) => change.detach(domain_id, restore));
    try {
      // Verisi saklanan mağaza uygulamasının önce son yedeği alınır; büyük veride uzun sürebilir.
      await callTargetAgent(fastify.pg, app.server_id, "DELETE", `/apps/${app.name}?data=${delete_data ? "delete" : "keep"}`, undefined, 1_800_000);
    } catch (err) {
      // Silinemeyen uygulama (ör. son yedeği alınamadı) alan adında kalır.
      if (app.domain_id && live && (await appIsLive(fastify.pg, app.name, app.server_id).catch(() => true))) {
        await publishDomain(fastify.pg, app.domain_id).catch((cause: unknown) => request.log.error(cause, "alan adı uygulamaya geri verilemedi"));
      }
      throw err;
    }
    if (delete_data && app.data_path && !app.store_id) await callTargetAgent(fastify.pg, app.server_id, "DELETE", `/volumes/sp-${dataVolume(app.name)}`);
    if (delete_data && app.store_id) {
      for (const backup of await localTarget.list(APP_SCOPE + app.name)) await localTarget.remove(APP_SCOPE + app.name, backup.name);
    }
    await fastify.pg.query("DELETE FROM apps WHERE id = $1", [app.id]);
    return { ok: true, data_kept: (Boolean(app.data_path) || Boolean(state?.has_volumes)) && !delete_data };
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

/** Klasik hosting işlemi: müşteri de kendi alan adına kurabilir, modül gerekmez. */
export const wordpressRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);
  fastify.post("/api/domains/:id/wordpress", planned(fastify, "databases", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const owned = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!owned) {
      reply.code(404);
      return { error: "Domain bulunamadı." };
    }
    const body = z
      .object({
        title: z.string().trim().min(1).max(100),
        admin_user: z.string().trim().regex(/^[A-Za-z0-9._-]{3,40}$/),
        admin_email: z.email().max(100),
      })
      .safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return invalidInput(body.error.issues);
    }
    const { rows } = await fastify.pg.query<{ ssl_status: boolean }>("SELECT ssl_status FROM domains WHERE id = $1", [owned.id]);
    try {
      const result = await installWordPress(fastify.pg, { ...owned, ssl_status: rows[0].ssl_status }, body.data);
      reply.code(201);
      return result;
    } catch (err) {
      const status = (err as { status?: unknown }).status;
      if (!(err instanceof Error) || typeof status !== "number") throw err;
      reply.code(status);
      return { error: err.message };
    }
  }));
};

export default appsRoutes;
