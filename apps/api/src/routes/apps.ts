import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AppError,
  appFields,
  appFieldsBase,
  appIsLive,
  type AppFields,
  type AppRow,
  archiveIdField,
  dataVolume,
  getApp,
  mergeEnv,
  open,
  projectPathField,
  readEnv,
  refineAppSource,
  repoField,
  seal,
  sourceFields,
  startRelease,
  UNFINISHED,
  validateAppSource,
  validSignature,
  webhookRelease,
} from "../lib/apps.js";
import {
  AppPolicyError, appLockKey, appRights, canManageOwner, checkAppQuota, checkRights, countedLimits, LOCAL_SERVER, ownedName, releaseLimits, requireDiskRoom, requireOwnKeys, requireOwnersDomain, requireOwnersGitHub,
  resolveOwner, VISIBLE_SQL,
} from "../lib/app-access.js";
import { accountRuntimeReady, AppsAgentError, appsModuleEnabled } from "../lib/apps-agent.js";
import { dropOldCopy, moveApp, oldTarget, returnToOld, runtimeFor, targetFor } from "../lib/app-move.js";
import { appArchives, createAppBackup } from "../lib/app-backup.js";
import { BackupError } from "../lib/backup-snapshot.js";
import { queueOffsiteSync } from "../lib/offsite.js";
import { APP_SCOPE, localTarget } from "../lib/backup-storage.js";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { GitHubAppError, mintTokenForGitHubAppId } from "../lib/github-app.js";
import { callTargetAgent, postArchiveToTargetAgent, requireEnabledServer } from "../lib/servers.js";
import { STORE_APPS, storeApp } from "../lib/store.js";
import { nodeDnsPreview, releaseDns, retryCertificate, settleDomain, switchDnsToNode } from "../lib/node-publishing.js";
import { publishDomain, PublishError, publishPreview, type RuntimeSelection, switchPublishing } from "../lib/publishing.js";
import { isReservedPort, RuntimeError, validateRuntimeInput } from "../lib/runtime.js";
import { hashPassword } from "../lib/password.js";
import { sha512Crypt } from "../lib/crypt.js";
import { withAccountLock } from "../lib/databases.js";
import { planned } from "../lib/plans.js";
import { runtimeDisks } from "../lib/quota.js";
import { invalidInput } from "../lib/validation.js";
import { installWordPress, WORDPRESS } from "../lib/wordpress.js";

const appsRoutes: FastifyPluginAsync = async (fastify) => {
  // Rol değil sahiplik ayırır: her uç aşağıdaki denetimlerden (appOf, resolveOwner,
  // ownerRights) geçer; yalnız yöneticiye ait olanlar ayrıca işaretlidir.
  fastify.addHook("preHandler", fastify.requireAuth);

  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      // Alanın kendi Türkçe açıklaması varsa o gösterilir; zod'un hazır iletileri İngilizcedir.
      const own = error.issues.find((issue) => !/^(Invalid|Too|Unrecognized|Expected)/.test(issue.message));
      return reply.code(400).send(own ? { error: own.message } : invalidInput(error.issues));
    }
    if (error instanceof AppsAgentError) {
      return reply.code(error.status).send({
        error: error.message,
        ...(error.details && typeof error.details === "object" ? (error.details as Record<string, unknown>) : {}),
      });
    }
    if (error instanceof AppPolicyError || error instanceof AppError || error instanceof GitHubAppError || error instanceof RuntimeError) {
      return reply.code(error.status).send({ error: error.message });
    }
    if (error instanceof PublishError) return reply.code(error.status).send({ error: error.message, ...(error.code && { code: error.code }) });
    // Veritabanındaki sahiplik koruması (app_owner_guard).
    if ((error as { code?: string }).code === "23514" && error instanceof Error && error.message.startsWith("app_owner_guard")) {
      return reply.code(409).send({ error: "Alan adı veya GitHub bağlantısı uygulamanın sahibine ait değil." });
    }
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
    // Başkasının uygulaması yokmuş gibi yanıtlanır.
    if (!(await canManageOwner(fastify.pg, request.currentUser!, app.user_id))) throw new AppError(404, "Uygulama bulunamadı.");
    request.auditTarget = app.name;
    return app;
  };
  const requireSettled = (app: AppRow) => {
    if (app.move_pending) throw new AppError(409, "Uygulama başka çalışma ortamına taşınıyor. Bitince yeniden deneyin.");
  };
  /** Yöneticinin uygulamasında paket sınırı yoktur. */
  const ownerRights = async (ownerId: number | null) => (ownerId === null ? null : appRights(fastify.pg, ownerId));
  /** Aynı hesabın eşzamanlı istekleri paket sınırını birlikte aşamasın. */
  const locked = async <T>(ownerId: number | null, run: () => Promise<T>): Promise<T> =>
    ownerId === null ? run() : withAccountLock(await appLockKey(fastify.pg, ownerId), run);

  /** Arayüz neyi göstereceğini buradan bilir; asıl denetim her uçta yeniden yapılır. */
  fastify.get("/api/apps/rights", async (request) => {
    const user = request.currentUser!;
    const module_enabled = appsModuleEnabled();
    const { rows: servers } = await fastify.pg.query<{ id: number; name: string }>("SELECT id, name FROM managed_servers WHERE enabled ORDER BY name");
    const all = [...(module_enabled ? [{ id: LOCAL_SERVER, name: "Bu sunucu" }] : []), ...servers];
    if (user.role === "admin") return { admin: true, module_enabled, servers: all, rights: null };
    const rights = await appRights(fastify.pg, user.id);
    return { admin: false, module_enabled, servers: all.filter((server) => rights.servers.includes(server.id)), rights };
  });

  /** Müşterilerin ayrı çalışma ortamları. Ortamı sunucuda root açar; panel yalnız gösterir ve uygulamaları taşır. */
  fastify.get("/api/apps/runtimes", { preHandler: fastify.requireAdmin }, async () => {
    const { rows } = await fastify.pg.query<{ id: number; username: string; disk_mb: number | null; apps: number; isolated: number }>(
      `SELECT u.id, u.username, p.disk_mb, COUNT(a.id)::int AS apps, COUNT(a.id) FILTER (WHERE a.runtime = u.id)::int AS isolated
         FROM users u LEFT JOIN LATERAL account_plan(u.id) p ON TRUE LEFT JOIN apps a ON a.user_id = u.id AND a.server_id IS NULL
        WHERE u.role IN ('customer', 'reseller') GROUP BY u.id, p.disk_mb ORDER BY u.username`,
    );
    const disks = await runtimeDisks();
    return {
      module_enabled: appsModuleEnabled(),
      accounts: await Promise.all(
        rows.map(async (row) => {
          const ready = accountRuntimeReady(row.id);
          const running = ready && (await callTargetAgent(fastify.pg, -row.id, "GET", "/info", undefined, 5_000).then(() => true, () => false));
          return { ...row, state: !ready ? ("off" as const) : running ? ("on" as const) : ("unreachable" as const), disk: ready ? (disks.get(row.id) ?? { quota: null, limit_mb: null, bytes: null, error: null }) : null };
        }),
      ),
    };
  });

  fastify.get("/api/apps", async (request) => {
    const { rows } = await fastify.pg.query(
      `SELECT a.id, a.name, a.source_type, a.repo, a.branch, a.project_path, a.store_id, a.server_id, a.runtime, a.user_id, (SELECT username FROM users WHERE id = a.user_id) AS owner_name, s.name AS server_name, d.domain_name, d.ssl_status,
              (a.webhook_encrypted IS NOT NULL) AS auto_deploy,
              (SELECT row_to_json(r) FROM (
                 SELECT id, status, error, commit_sha, message, kind, trigger, created_at, finished_at
                   FROM app_releases WHERE app_id = a.id ORDER BY id DESC LIMIT 1) r) AS last_release
         FROM apps a
         LEFT JOIN domains d ON d.id = a.domain_id
         LEFT JOIN managed_servers s ON s.id = a.server_id
        WHERE ${VISIBLE_SQL("$1::text", "$2::int")}
        ORDER BY a.name`,
      [request.currentUser!.role, request.currentUser!.id],
    );
    return { apps: rows };
  });

  /** Mağaza uygulamalarının yönetim ekranı ve şifreleri https ister. */
  async function requireSecureDomain(ownerId: number | null, domainId: number) {
    await requireOwnersDomain(fastify.pg, ownerId, domainId);
    const { rows } = await fastify.pg.query<{ ssl_status: boolean }>("SELECT ssl_status FROM domains WHERE id = $1", [domainId]);
    if (!rows[0]) throw new AppError(404, "Alan adı bulunamadı.");
    if (!rows[0].ssl_status) throw new AppError(409, "Bu alan adının SSL sertifikası yok. Önce SSL sekmesinden sertifika alın.");
  }

  fastify.get("/api/store", async (request) => {
    const { rows } = await fastify.pg.query<{ id: number; name: string; store_id: string }>(
      `SELECT a.id, a.name, a.store_id FROM apps a WHERE a.store_id IS NOT NULL AND ${VISIBLE_SQL("$1::text", "$2::int")} ORDER BY a.name`,
      [request.currentUser!.role, request.currentUser!.id],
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

  /** Müşteri uygulamasının adı hesabının önekini taşır; öneki kendisi yazdıysa yinelenmez. */
  const nameFor = (ownerId: number | null, name: string) => {
    const full = ownerId !== null && name.startsWith(ownedName(ownerId, "")) ? name : ownedName(ownerId, name);
    if (full.length > 31) throw new AppError(400, `Uygulama adı en çok ${31 - (full.length - name.length)} karakter olabilir.`);
    return full;
  };

  fastify.post("/api/store/:store/install", async (request, reply) => {
    const item = storeApp((request.params as { store: string }).store);
    if (!item) throw new AppError(404, "Uygulama mağazada bulunamadı.");
    const body = z
      .object({
        name: appFields.shape.name,
        domain_id: z.number().int().positive(),
        memory_mb: appFields.shape.memory_mb.default(item.memory_mb),
        server_id: z.number().int().positive().nullable().default(null),
        user_id: z.number().int().positive().nullable().default(null),
      })
      .parse(request.body);
    const owner = await resolveOwner(fastify.pg, request.currentUser!, body.user_id);
    const name = nameFor(owner, body.name);
    request.auditTarget = `${item.name} (${name})`;
    const rights = await ownerRights(owner);
    if (rights) checkRights(rights, { server_id: body.server_id, store: true });
    if (body.server_id) await requireEnabledServer(fastify.pg, body.server_id);
    else if (!appsModuleEnabled()) throw new AppError(409, "Uygulamalar modülü kapalı.");
    await requireSecureDomain(owner, body.domain_id);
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
    const { rows } = await locked(owner, async () => {
      const quotaError = await checkAppQuota(fastify.pg, { ownerId: owner, domainId: body.domain_id }, releaseLimits({ store_id: item.id, memory_mb: body.memory_mb, cpus: 1 }));
      if (quotaError) throw new AppError(409, quotaError);
      return fastify.pg.query<AppRow>(
        `INSERT INTO apps (name, repo, branch, domain_id, port, health_path, data_path, memory_mb, cpus, env_encrypted, store_id, server_id, user_id, runtime)
         VALUES ($1, '', '', $2, $3, $4, $5, $6, 1, $7, $8, $9, $10, $11) RETURNING *`,
        [name, body.domain_id, item.port, item.health_path, item.data_path, body.memory_mb, seal(JSON.stringify(env)), item.id, body.server_id, owner, runtimeFor(owner, body.server_id)],
      );
    });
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
    return { backups: await callTargetAgent(fastify.pg, app.agent_target, "GET", `/apps/${app.name}/backups`) };
  });
  fastify.post("/api/apps/:id/backups", async (request, reply) => {
    const app = await storeAppOf(request);
    reply.code(201);
    return callTargetAgent(fastify.pg, app.agent_target, "POST", `/apps/${app.name}/backups`, undefined, 1_800_000);
  });
  fastify.delete("/api/apps/:id/backups/:backupId", async (request) => {
    const app = await storeAppOf(request);
    return callTargetAgent(fastify.pg, app.agent_target, "DELETE", `/apps/${app.name}/backups/${backupParam(request)}`);
  });
  fastify.post("/api/apps/:id/backups/:backupId/restore", async (request, reply) => {
    const app = await storeAppOf(request);
    const release = await startRelease(fastify.pg, app, "manual", { backup: backupParam(request) });
    reply.code(202);
    return { release_id: release };
  });

  // Tam yedek (ayarlar ve veri): her uygulamada alınır. Arşivden yeniden kurmak yöneticinin işidir.
  fastify.get("/api/apps/:id/archives", async (request) => ({ archives: await appArchives(fastify.pg, await appOf(request)) }));
  fastify.post("/api/apps/:id/archives", async (request, reply) => {
    const app = await appOf(request);
    await requireDiskRoom(fastify.pg, app.user_id);
    try {
      const { stored } = await locked(app.user_id, () => createAppBackup(fastify.pg, app.name));
      queueOffsiteSync(fastify.pg, [APP_SCOPE + app.name], fastify.log);
      reply.code(201);
      return { name: stored.name, size_bytes: stored.sizeBytes };
    } catch (err) {
      if (err instanceof BackupError) throw new AppError(err.status, err.message);
      throw err;
    }
  });

  /** Depoyu okumak da sunucuyu çalıştırır; yayınlama izniyle aynı kurala bağlıdır. */
  async function requireSourceAccess(request: FastifyRequest, body: { user_id: number | null; server_id: number | null; github_app_id?: number | null }) {
    const owner = await resolveOwner(fastify.pg, request.currentUser!, body.user_id);
    const rights = await ownerRights(owner);
    if (rights) checkRights(rights, { server_id: body.server_id });
    await requireOwnersGitHub(fastify.pg, request.currentUser!, owner, body.github_app_id);
    return owner;
  }
  // Depo okunur, hiçbir şey kaydedilmez.
  fastify.post("/api/apps/branches", async (request) => {
    const body = z
      .object({
        repo: repoField,
        token: z.string().trim().max(500).nullish(),
        github_app_id: z.number().int().positive().nullable().optional(),
        server_id: z.number().int().positive().nullable().default(null),
        user_id: z.number().int().positive().nullable().default(null),
      })
      .parse(request.body);
    const owner = await requireSourceAccess(request, body);
    const token = body.github_app_id ? await mintTokenForGitHubAppId(fastify.pg, body.github_app_id) : (body.token || null);
    return callTargetAgent(fastify.pg, targetFor(owner, body.server_id), "POST", "/branches", { repo: body.repo, token });
  });
  fastify.post("/api/apps/detect", async (request) => {
    const raw = (request.body ?? {}) as Record<string, unknown>;
    if (typeof raw.archive_id === "string" && raw.archive_id.trim()) {
      const body = z
        .object({
          archive_id: archiveIdField,
          root_dir: z.string().trim().max(200).default("").transform((v) => v.replace(/^\/+|\/+$/g, "")),
          project_path: projectPathField.optional().default(null),
          server_id: z.number().int().positive().nullable().default(null),
          user_id: z.number().int().positive().nullable().default(null),
        })
        .parse(raw);
      if (!body.archive_id) throw new AppError(400, "Geçersiz arşiv kimliği.");
      const owner = await requireSourceAccess(request, body);
      return callTargetAgent(
        fastify.pg,
        targetFor(owner, body.server_id),
        "POST",
        `/archives/${body.archive_id}/detect`,
        { root: body.root_dir, project_path: body.project_path },
        120_000,
      );
    }
    const body = sourceFields
      .extend({
        github_app_id: z.number().int().positive().nullable().optional(),
        server_id: z.number().int().positive().nullable().default(null),
        user_id: z.number().int().positive().nullable().default(null),
      })
      .parse(request.body);
    const { repo, branch, root_dir, token, github_app_id, server_id, project_path } = body;
    const owner = await requireSourceAccess(request, body);
    const read = async () => {
      const resolved = github_app_id ? await mintTokenForGitHubAppId(fastify.pg, github_app_id) : token;
      return callTargetAgent(
        fastify.pg,
        targetFor(owner, server_id),
        "POST",
        "/detect",
        { repo, branch, root: root_dir, token: resolved, project_path, ...(owner !== null && { limited: true }) },
        330_000,
      );
    };
    // Aynı hesap art arda depo indirterek sunucuyu dolduramasın.
    return owner === null ? read() : withAccountLock(`detect:${owner}`, read);
  });

  /** ZIP veya hazır `dotnet publish` paketini hedef uygulama ortamına güvenli biçimde yükler ve türünü algılar. */
  fastify.post("/api/apps/upload-archive", async (request, reply) => {
    const query = z
      .object({
        server_id: z.coerce.number().int().positive().nullable().optional().default(null),
        user_id: z.coerce.number().int().positive().nullable().optional().default(null),
        root_dir: z.string().trim().max(200).optional().default("").transform((v) => v.replace(/^\/+|\/+$/g, "")),
        project_path: projectPathField.optional().default(null),
      })
      .parse(request.query ?? {});
    const owner = await requireSourceAccess(request, { user_id: query.user_id, server_id: query.server_id });
    if (query.server_id) await requireEnabledServer(fastify.pg, query.server_id);
    else if (!appsModuleEnabled()) throw new AppError(409, "Uygulamalar modülü kapalı.");
    const part = await request.file({ limits: { fileSize: 200 * 1024 * 1024, files: 1 } });
    if (!part) throw new AppError(400, "Yüklenecek bir ZIP dosyası seçin.");
    if (!part.filename.toLowerCase().endsWith(".zip")) {
      part.file.resume();
      throw new AppError(400, "Yalnız .zip uzantılı arşiv dosyaları yüklenebilir.");
    }
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "sp-zip-up-"));
    const tmpFile = path.join(tmpDir, "package.zip");
    try {
      await pipeline(part.file, fs.createWriteStream(tmpFile, { mode: 0o600 }));
      if (part.file.truncated) throw new AppError(413, "ZIP dosyası izin verilen boyut sınırını aşıyor.");
      const qs = new URLSearchParams();
      if (query.root_dir) qs.set("root", query.root_dir);
      if (query.project_path) qs.set("project_path", query.project_path);
      if (owner !== null) qs.set("limited", "1");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const result = await postArchiveToTargetAgent<{
        archive_id: string;
        size_bytes: number;
        sha256: string;
        plan: unknown;
        detect_error?: string;
      }>(fastify.pg, targetFor(owner, query.server_id), `/archives${suffix}`, tmpFile);
      reply.code(201);
      return result;
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  fastify.post("/api/apps/:id/upload-archive", async (request, reply) => {
    const app = await appOf(request);
    if (app.store_id) throw new AppError(409, "Mağaza uygulamasına ZIP paketi yüklenemez.");
    requireSettled(app);
    const query = z
      .object({
        deploy: z.enum(["0", "1"]).optional().default("0"),
        source_type: z.enum(["zip", "publish"]).optional(),
      })
      .parse(request.query ?? {});
    const part = await request.file({ limits: { fileSize: 200 * 1024 * 1024, files: 1 } });
    if (!part) throw new AppError(400, "Yüklenecek bir ZIP dosyası seçin.");
    if (!part.filename.toLowerCase().endsWith(".zip")) {
      part.file.resume();
      throw new AppError(400, "Yalnız .zip uzantılı arşiv dosyaları yüklenebilir.");
    }
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "sp-zip-app-"));
    const tmpFile = path.join(tmpDir, "package.zip");
    try {
      await pipeline(part.file, fs.createWriteStream(tmpFile, { mode: 0o600 }));
      if (part.file.truncated) throw new AppError(413, "ZIP dosyası izin verilen boyut sınırını aşıyor.");
      const qs = new URLSearchParams();
      if (app.root_dir) qs.set("root", app.root_dir);
      if (app.project_path) qs.set("project_path", app.project_path);
      if (app.user_id !== null) qs.set("limited", "1");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const result = await postArchiveToTargetAgent<{
        archive_id: string;
        size_bytes: number;
        sha256: string;
        plan: { kind?: string } | null;
        detect_error?: string;
      }>(fastify.pg, app.agent_target, `/archives${suffix}`, tmpFile);
      const nextSourceType = query.source_type ?? (result.plan?.kind === "dotnet-publish" ? "publish" : "zip");
      await fastify.pg.query(
        "UPDATE apps SET source_type = $2, source_archive_id = $3 WHERE id = $1",
        [app.id, nextSourceType, result.archive_id],
      );
      let release_id: number | null = null;
      if (query.deploy === "1" && !result.detect_error) {
        release_id = await startRelease(fastify.pg, { ...app, source_type: nextSourceType, source_archive_id: result.archive_id }, "manual");
      }
      reply.code(201);
      return { ...result, source_type: nextSourceType, release_id };
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  /**
   * EF Core migration önizleme ve onaylı uygulama akışı.
   * Müşterinin veritabanı şeması yayın sırasında asla izinsiz değiştirilmez;
   * her şema geçişi ayrı önizleme, yedek doğrulaması ve açık yetkili onayı gerektirir.
   */
  fastify.get("/api/apps/:id/ef-migrations", async (request) => {
    const app = await appOf(request);
    const { rows } = await fastify.pg.query(
      `SELECT m.id, m.database_engine, m.migration_name, m.preview_sql, m.backup_ref, m.status,
              m.created_at, m.approved_at, m.applied_at, m.output,
              (SELECT username FROM users WHERE id = m.created_by) AS created_by_name,
              (SELECT username FROM users WHERE id = m.approved_by) AS approved_by_name
         FROM app_ef_migrations m
        WHERE m.app_id = $1
        ORDER BY m.id DESC LIMIT 30`,
      [app.id],
    );
    return { migrations: rows };
  });

  fastify.post("/api/apps/:id/ef-migrations/preview", async (request, reply) => {
    const app = await appOf(request);
    const body = z
      .object({
        database_engine: z.enum(["postgresql", "mariadb", "mssql"]),
        migration_name: z.string().trim().min(1, "Geçiş adı gerekli.").max(120),
        preview_sql: z.string().trim().min(1, "Önizleme SQL betiği gerekli.").max(200_000),
        backup_ref: z.string().trim().max(255).nullish().transform((v) => v || null),
      })
      .parse(request.body);
    const { rows } = await fastify.pg.query(
      `INSERT INTO app_ef_migrations (app_id, database_engine, migration_name, preview_sql, backup_ref, status, created_by)
       VALUES ($1, $2, $3, $4, $5, 'previewed', $6)
       RETURNING id, database_engine, migration_name, preview_sql, backup_ref, status, created_at`,
      [app.id, body.database_engine, body.migration_name, body.preview_sql, body.backup_ref, request.currentUser!.id],
    );
    reply.code(201);
    return { migration: rows[0] };
  });

  fastify.post("/api/apps/:id/ef-migrations/:migrationId/approve", async (request) => {
    const app = await appOf(request);
    const migrationId = parseIdParam((request.params as { migrationId: string }).migrationId);
    if (migrationId === null) throw new AppError(400, "Geçersiz geçiş kaydı.");
    const body = z
      .object({
        confirm: z.literal(true, { message: "Onay kutusunu işaretlemeden şema geçişi onaylanamaz." }),
        backup_ref: z.string().trim().min(1, "Onaydan önce alınmış bir veritabanı yedeği referansı girin.").max(255),
        note: z.string().trim().max(500).optional(),
      })
      .parse(request.body);
    const { rows } = await fastify.pg.query(
      `UPDATE app_ef_migrations
          SET status = 'approved', backup_ref = $3, approved_by = $4, approved_at = NOW(),
              output = COALESCE($5, 'Yedek doğrulandı ve yetkili tarafından onaylandı.')
        WHERE id = $1 AND app_id = $2 AND status = 'previewed'
      RETURNING id, database_engine, migration_name, backup_ref, status, approved_at, output`,
      [migrationId, app.id, body.backup_ref, request.currentUser!.id, body.note ?? null],
    );
    if (!rows[0]) throw new AppError(404, "Onaylanacak bekleyen EF Core şema geçişi bulunamadı.");
    return { migration: rows[0] };
  });

  const columns = (fields: AppFields) => [
    fields.source_type, fields.repo, fields.branch, fields.root_dir, fields.project_path, fields.run_tests, fields.source_archive_id,
    fields.build_command, fields.start_command, fields.port, fields.health_path, fields.data_path, fields.memory_mb, fields.cpus, fields.compose_service,
  ];

  fastify.post("/api/apps", async (request, reply) => {
    const fields = appFieldsBase
      .extend({
        domain_id: z.number().int().positive().nullable().default(null),
        server_id: z.number().int().positive().nullable().default(null),
        github_app_id: z.number().int().positive().nullable().default(null),
        user_id: z.number().int().positive().nullable().default(null),
      })
      .superRefine(refineAppSource)
      .parse(request.body);
    validateAppSource(fields);
    const owner = await resolveOwner(fastify.pg, request.currentUser!, fields.user_id);
    const name = nameFor(owner, fields.name);
    request.auditTarget = name;
    const rights = await ownerRights(owner);
    if (rights) checkRights(rights, { server_id: fields.server_id, compose: fields.compose_service !== null });
    if (fields.server_id) await requireEnabledServer(fastify.pg, fields.server_id);
    else if (!appsModuleEnabled()) throw new AppError(409, "Uygulamalar modülü kapalı.");
    await requireOwnersDomain(fastify.pg, owner, fields.domain_id);
    await requireOwnersGitHub(fastify.pg, request.currentUser!, owner, fields.github_app_id);
    const { rows } = await locked(owner, async () => {
      const quotaError = await checkAppQuota(fastify.pg, { ownerId: owner, domainId: fields.domain_id }, { memory_mb: fields.memory_mb, cpus: fields.cpus });
      if (quotaError) throw new AppError(409, quotaError);
      return fastify.pg.query<AppRow>(
        `INSERT INTO apps (source_type, repo, branch, root_dir, project_path, run_tests, source_archive_id, build_command, start_command, port, health_path, data_path, memory_mb, cpus,
                           compose_service, name, domain_id, server_id, github_app_id, env_encrypted, token_encrypted, nuget_config_encrypted, user_id, runtime)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24) RETURNING *`,
        [
          ...columns(fields),
          name,
          fields.domain_id,
          fields.server_id,
          fields.github_app_id,
          seal(JSON.stringify(mergeEnv(fields.env, {}))),
          fields.token && seal(fields.token),
          fields.nuget_config && seal(fields.nuget_config),
          owner,
          runtimeFor(owner, fields.server_id),
        ],
      );
    });
    // Kayıt kalır: yayınlama başlamasa da kullanıcı ayarları düzeltip yeniden dener.
    const release = await startRelease(fastify.pg, rows[0], "manual").catch((err: Error) => {
      if (err instanceof AppsAgentError || err instanceof AppError || err instanceof AppPolicyError) return null;
      throw err;
    });
    reply.code(201);
    return { id: rows[0].id, release_id: release };
  });

  fastify.get("/api/apps/:id", async (request) => {
    const { env_encrypted, token_encrypted, webhook_encrypted, nuget_config_encrypted, redeploy: _redeploy, ...app } = await appOf(request);
    const [{ rows: ownerRows }, { rows: domains }, { rows: releases }, { rows: serverRows }, running] = await Promise.all([
      fastify.pg.query<{ username: string }>("SELECT username FROM users WHERE id = $1", [app.user_id]),
      fastify.pg.query("SELECT domain_name, ssl_status, runtime_type FROM domains WHERE id = $1", [app.domain_id]),
      fastify.pg.query(
        `SELECT id, trigger, target_id, status, error, commit_sha, message, kind, created_at, finished_at
           FROM app_releases WHERE app_id = $1 ORDER BY id DESC LIMIT 30`,
        [app.id],
      ),
      app.server_id
        ? fastify.pg.query<{ name: string }>("SELECT name FROM managed_servers WHERE id = $1", [app.server_id])
        : Promise.resolve({ rows: [] as Array<{ name: string }> }),
      callTargetAgent<Array<{ name: string; active: number; releases: number[]; version: string | null; services?: Array<{ name: string }>; has_volumes?: boolean; halted?: string | null }>>(
        fastify.pg,
        app.agent_target,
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
      owner_name: ownerRows[0]?.username ?? null,
      /** Sınırı aştığı için durdurulduysa nedeni. */
      halted: state?.halted ?? null,
      server_name: serverRows[0]?.name ?? null,
      cpus: Number(app.cpus),
      env_names: Object.keys(readEnv({ env_encrypted })).sort(),
      has_token: token_encrypted !== null,
      has_nuget_config: Boolean(nuget_config_encrypted),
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
      const { memory_mb, cpus } = appFieldsBase.pick({ memory_mb: true, cpus: true }).parse(request.body);
      await locked(app.user_id, async () => {
        const quotaError = await checkAppQuota(fastify.pg, { ownerId: app.user_id, domainId: app.domain_id }, { ...releaseLimits({ ...app, memory_mb, cpus }), excludeAppId: app.id });
        if (quotaError) throw new AppError(409, quotaError);
        await fastify.pg.query("UPDATE apps SET memory_mb = $2, cpus = $3 WHERE id = $1", [app.id, memory_mb, cpus]);
      });
      return { ok: true };
    }
    const { remove_token, remove_nuget_config, github_app_id, ...body } = z
      .object({
        remove_token: z.boolean().default(false),
        remove_nuget_config: z.boolean().default(false),
        github_app_id: z.number().int().positive().nullable().optional(),
      })
      .loose()
      .parse(request.body);
    const fields = appFields.parse({
      source_type: app.source_type ?? "git",
      source_archive_id: app.source_archive_id ?? null,
      ...body,
      name: app.name,
    });
    validateAppSource(fields);
    const token = fields.token ? seal(fields.token) : remove_token ? null : app.token_encrypted;
    const nugetConfig = fields.nuget_config ? seal(fields.nuget_config) : remove_nuget_config ? null : (app.nuget_config_encrypted ?? null);
    const nextGithubAppId = github_app_id === undefined ? (app.github_app_id ?? null) : github_app_id;
    const rights = await ownerRights(app.user_id);
    if (rights && fields.compose_service && !rights.compose) throw new AppPolicyError(403, "Paketinizde Docker Compose projeleri kapalı.");
    // Bayi, müşterisinin kayıtlı erişimiyle çalışan uygulamanın öteki ayarlarını
    // değiştirebilir; o erişimi başka bir depoya çeviremez.
    if (nextGithubAppId !== app.github_app_id) await requireOwnersGitHub(fastify.pg, request.currentUser!, app.user_id, nextGithubAppId);
    if (fields.repo !== app.repo && (nextGithubAppId || (token && token === app.token_encrypted))) requireOwnKeys(request.currentUser!, app.user_id);
    await locked(app.user_id, async () => {
      const quotaError = await checkAppQuota(fastify.pg, { ownerId: app.user_id, domainId: app.domain_id }, { memory_mb: fields.memory_mb, cpus: fields.cpus, excludeAppId: app.id });
      if (quotaError) throw new AppError(409, quotaError);
      await fastify.pg.query(
        `UPDATE apps SET source_type = $1, repo = $2, branch = $3, root_dir = $4, project_path = $5, run_tests = $6, source_archive_id = $7,
                build_command = $8, start_command = $9, port = $10, health_path = $11, data_path = $12, memory_mb = $13, cpus = $14, compose_service = $15,
                env_encrypted = $16, token_encrypted = $17, nuget_config_encrypted = $18, github_app_id = $19 WHERE id = $20`,
        [...columns(fields), seal(JSON.stringify(mergeEnv(fields.env, readEnv(app)))), token, nugetConfig, nextGithubAppId, app.id],
      );
    });
    return { ok: true };
  });

  /** Uygulamayı müşteriye verir ya da yöneticiye geri alır. Yalnız yönetici; hiçbir şey kendiliğinden devredilmez. */
  fastify.put("/api/apps/:id/owner", { preHandler: fastify.requireAdmin }, async (request) => {
    const app = await appOf(request);
    const { user_id } = z.object({ user_id: z.number().int().positive().nullable() }).parse(request.body);
    const owner = await resolveOwner(fastify.pg, request.currentUser!, user_id);
    if (owner === app.user_id) return { ok: true };
    requireSettled(app);
    if (owner !== null && app.runtime !== null && app.runtime !== owner) throw new AppError(409, "Uygulama eski sahibinin ayrı ortamında çalışıyor. Önce Çalışma ortamı bölümünden ortak ortama taşıyın.");
    if (app.moved_from !== null) throw new AppError(409, "Uygulamanın taşımadan kalan eski kopyası duruyor. Önce onu silin.");
    if (app.github_app_id) throw new AppError(409, "Uygulama eski sahibinin GitHub bağlantısını kullanıyor. Önce ayarlarından bağlantıyı kaldırın.");
    if (app.token_encrypted) throw new AppError(409, "Uygulamada eski sahibinin GitHub anahtarı kayıtlı. Önce ayarlarından anahtarı silin.");
    await requireOwnersDomain(fastify.pg, owner, app.domain_id).catch(() => {
      throw new AppError(409, "Uygulamanın alan adı bu hesaba ait değil. Önce alan adını hesaba verin veya uygulamadan ayırın.");
    });
    const { rowCount: busy } = await fastify.pg.query(`SELECT 1 FROM app_releases WHERE app_id = $1 AND ${UNFINISHED}`, [app.id]);
    if (busy) throw new AppError(409, "Yayınlama sürerken uygulama devredilemez.");
    await locked(owner, async () => {
      if (owner !== null) {
        const quotaError = await checkAppQuota(fastify.pg, { ownerId: owner, domainId: null }, { ...(await countedLimits(fastify.pg, app.id)), excludeAppId: app.id });
        if (quotaError) throw new AppError(409, quotaError);
      }
      // Bildirim adresini eski sahibi biliyor; yenisi kendi sırrını üretir.
      await fastify.pg.query("UPDATE apps SET user_id = $2, webhook_encrypted = NULL, redeploy = FALSE WHERE id = $1", [app.id, owner]);
    });
    // Yalıtım ve sınırlar yeni sahibin paketine göre bir sonraki yayında uygulanır.
    return { ok: true };
  });

  /** Uygulamayı ortak ortam ile müşterinin kendi ortamı arasında taşır. Yalnız yönetici; hiçbir uygulama kendiliğinden taşınmaz. */
  fastify.post("/api/apps/:id/move", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const app = await appOf(request);
    const { to } = z.object({ to: z.enum(["account", "shared"]) }).strict().parse(request.body);
    const release = await moveApp(fastify.pg, app, to);
    reply.code(202);
    return { release_id: release };
  });
  fastify.post("/api/apps/:id/move/undo", { preHandler: fastify.requireAdmin }, async (request) => {
    const app = await appOf(request);
    const { rowCount: busy } = await fastify.pg.query(`SELECT 1 FROM app_releases WHERE app_id = $1 AND ${UNFINISHED}`, [app.id]);
    if (busy) throw new AppError(409, "Yayınlama sürerken eski kopyaya dönülemez.");
    await returnToOld(fastify.pg, app);
    return { ok: true };
  });
  fastify.delete("/api/apps/:id/move/old", { preHandler: fastify.requireAdmin }, async (request) => {
    const app = await appOf(request);
    const { confirm } = z.object({ confirm: z.string() }).strict().parse(request.body);
    if (confirm !== app.name) throw new AppError(400, "Silmek için uygulamanın adını yazın.");
    await dropOldCopy(fastify.pg, app);
    return { ok: true };
  });

  /** Sınırı aştığı için durdurulan uygulamayı, yer açıldıysa yeniden başlatır. */
  fastify.post("/api/apps/:id/start", async (request) => {
    const app = await appOf(request);
    const rights = await ownerRights(app.user_id);
    if (rights && !rights.enabled) throw new AppPolicyError(403, rights.reason ?? "Uygulama yayınlama kapalı.");
    await callTargetAgent(fastify.pg, app.agent_target, "POST", `/apps/${app.name}/start`, rights ? { disk_mb: rights.disk_mb } : {}, 180_000);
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
    return callTargetAgent(fastify.pg, app.agent_target, "GET", `/releases/${id}/logs`);
  });
  fastify.get("/api/apps/:id/logs", async (request) => {
    const app = await appOf(request);
    const { service } = z.object({ service: z.string().max(31).optional() }).parse(request.query);
    const running = await callTargetAgent<Array<{ name: string; container: string | null; services?: Array<{ name: string; container: string }> }>>(fastify.pg, app.agent_target, "GET", "/apps");
    const state = running.find((item) => item.name === app.name);
    if (service && !state?.services?.some((item) => item.name === service)) throw new AppError(404, "Servis bulunamadı.");
    const container = service ? state?.services?.find((item) => item.name === service)?.container : state?.container;
    if (!container) throw new AppError(409, "Uygulama henüz yayında değil.");
    return callTargetAgent(fastify.pg, app.agent_target, "GET", `/containers/${container}/logs?tail=500`);
  });

  const domainParam = async (request: FastifyRequest) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) throw new AppError(400, "Geçersiz alan adı numarası.");
    if (!(await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role))) throw new AppError(404, "Alan adı bulunamadı.");
    return id;
  };
  // Bağlamadan veya ayırmadan önce ne olacağını gösterir; hiçbir şeyi değiştirmez.
  fastify.get("/api/domains/:id/publish-preview", async (request) => {
    const id = await domainParam(request);
    const preview = await publishPreview(fastify.pg, id);
    if (!preview) throw new AppError(404, "Alan adı bulunamadı.");
    return { preview };
  });

  // Uzak sunucudaki uygulamanın alan adı: DNS'i oraya çevirmek ayrı ve açık bir adımdır.
  fastify.get("/api/domains/:id/node-dns", async (request) => ({ preview: await nodeDnsPreview(fastify.pg, await domainParam(request)) }));
  fastify.post("/api/domains/:id/node-dns", async (request) => {
    const id = await domainParam(request);
    const { action } = z.object({ action: z.enum(["switch", "restore"]) }).parse(request.body);
    if (action === "switch") await switchDnsToNode(fastify.pg, id);
    else await releaseDns(fastify.pg, id, true);
    return { preview: await nodeDnsPreview(fastify.pg, id) };
  });
  fastify.post("/api/domains/:id/node-certificate", async (request) => {
    const id = await domainParam(request);
    await retryCertificate(fastify.pg, id);
    return { preview: await nodeDnsPreview(fastify.pg, id) };
  });

  /** Önceki yayın ayarı kayıtlı değilken yöneticinin seçtiği ayar. */
  const restoreField = z
    .object({ runtime_type: z.enum(["static", "php", "proxy"]), php_version: z.string().nullish(), proxy_port: z.number().int().nullish() })
    .optional()
    .transform((value) => value && (validateRuntimeInput(value) as RuntimeSelection));
  // Müşteri panelin iç servislerine vekil kuramaz (routes/runtime.ts ile aynı kural).
  const checkRestore = (request: FastifyRequest, restore: RuntimeSelection | undefined) => {
    if (request.currentUser!.role !== "admin" && restore && isReservedPort(restore.proxy_port)) throw new AppError(403, "Bu port panel iç servisleri için ayrılmış.");
    return restore;
  };

  fastify.put("/api/apps/:id/domain", async (request) => {
    const app = await appOf(request);
    const { domain_id, restore } = z.object({ domain_id: z.number().int().positive().nullable(), restore: restoreField }).parse(request.body);
    checkRestore(request, restore);
    if (domain_id === app.domain_id) return { ok: true };
    requireSettled(app);
    let left: number | null = null;
    if (app.store_id && domain_id !== null) await requireSecureDomain(app.user_id, domain_id);
    else await requireOwnersDomain(fastify.pg, app.user_id, domain_id);
    const live = domain_id !== null && (await appIsLive(fastify.pg, app.name, app.agent_target));
    await switchPublishing(fastify.pg, async (db, change) => {
      // Aynı anda gelen iki değişiklikte ikincisi, birincinin bağladığı adı ayırmalı.
      const { rows } = await db.query<{ domain_id: number | null }>("SELECT domain_id FROM apps WHERE id = $1 FOR UPDATE", [app.id]);
      left = rows[0]?.domain_id === domain_id ? null : (rows[0]?.domain_id ?? null);
      await db.query("UPDATE apps SET domain_id = $2 WHERE id = $1", [app.id, domain_id]);
      if (live) await change.attach(domain_id);
      if (left) await change.detach(left, restore);
    });
    const dnsWarning = left ? await settleDomain(fastify.pg, left, [app.server_id]) : null;
    // Mağaza uygulaması kendi adresini ortam değişkeninden bilir; yeni adla yeniden açılır.
    if (app.store_id && live) await startRelease(fastify.pg, { ...app, domain_id }, "manual");
    return { ok: true, warning: dnsWarning };
  });

  fastify.post("/api/apps/:id/webhook", async (request) => {
    const app = await sourceAppOf(request);
    const rights = await ownerRights(app.user_id);
    if (rights) checkRights(rights, { server_id: app.server_id, auto_deploy: true });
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
    checkRestore(request, restore);
    if (confirm !== app.name) throw new AppError(400, "Silmek için uygulamanın adını yazın.");
    requireSettled(app);
    // Sahipsiz kalan veri kimsenin kotasında görünmezdi.
    if (app.user_id !== null && request.currentUser!.role !== "admin" && !delete_data) {
      throw new AppError(400, "Uygulama verisiyle birlikte silinir. Saklamak istediğiniz veri varsa önce yedeğini alın, sonra veriyi silmeyi onaylayın.");
    }
    const { rowCount: busy } = await fastify.pg.query(`SELECT 1 FROM app_releases WHERE app_id = $1 AND ${UNFINISHED}`, [app.id]);
    if (busy) throw new AppError(409, "Yayınlama sürerken uygulama silinemez.");
    // Uygulama servisi yanıt vermiyorsa siteye hiç dokunulmaz.
    const state = (await callTargetAgent<Array<{ name: string; has_volumes?: boolean }>>(fastify.pg, app.agent_target, "GET", "/apps")).find((item) => item.name === app.name);
    const live = state !== undefined;
    // Önce alan adı ayrılır: silinen uygulamaya giden bir site kalmasın.
    const { domain_id } = app;
    if (domain_id) {
      await switchPublishing(fastify.pg, (_db, change) => change.detach(domain_id, restore));
      // DNS, silme bitmeden döner; son yedek uzun sürebilir. Hata olursa settleDomain aşağıda yeniden dener ve bildirir.
      await releaseDns(fastify.pg, domain_id, true).catch(() => undefined);
    }
    try {
      // Verisi saklanan mağaza uygulamasının önce son yedeği alınır; büyük veride uzun sürebilir.
      await callTargetAgent(fastify.pg, app.agent_target, "DELETE", `/apps/${app.name}?data=${delete_data ? "delete" : "keep"}`, undefined, 1_800_000);
    } catch (err) {
      // Silinemeyen uygulama (ör. son yedeği alınamadı) alan adında kalır.
      if (app.domain_id && live && (await appIsLive(fastify.pg, app.name, app.agent_target).catch(() => true))) {
        await publishDomain(fastify.pg, app.domain_id).catch((cause: unknown) => request.log.error(cause, "alan adı uygulamaya geri verilemedi"));
      }
      throw err;
    }
    if (delete_data && app.data_path && !app.store_id) await callTargetAgent(fastify.pg, app.agent_target, "DELETE", `/volumes/sp-${dataVolume(app.name)}`);
    if (delete_data && app.store_id) {
      for (const backup of await localTarget.list(APP_SCOPE + app.name)) await localTarget.remove(APP_SCOPE + app.name, backup.name);
    }
    // Taşımadan kalan eski kopya da uygulamayla gider; verisi saklanıyorsa onunki de saklanır.
    if (app.moved_from !== null) {
      await callTargetAgent(fastify.pg, oldTarget(app.moved_from), "DELETE", `/apps/${app.name}?data=${delete_data ? "delete" : "keep"}`, undefined, 1_800_000).catch((err: unknown) =>
        request.log.error(err, "uygulamanın eski kopyası silinemedi"),
      );
    }
    await fastify.pg.query("DELETE FROM apps WHERE id = $1", [app.id]);
    const warning = domain_id ? await settleDomain(fastify.pg, domain_id, [app.server_id]) : null;
    return { ok: true, warning, data_kept: (Boolean(app.data_path) || Boolean(state?.has_volumes)) && !delete_data };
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
      const release = await webhookRelease(fastify.pg, app, push.after);
      reply.code(202);
      return release === null ? { ok: true, waiting: true } : { ok: true, release_id: release };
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
      return { error: "Alan adı bulunamadı." };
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
