import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { AppsAgentError } from "../lib/apps-agent.js";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import {
  canUseWindowsServer,
  eligibleWindowsServers,
  hasRealMtlsBundle,
  listServersWithLoad,
} from "../lib/hosting-platforms.js";
import { checkFamilyQuota, effectiveRights, hostingRightProblem, withFamilyLock } from "../lib/hosting-rights.js";
import { getManagedServer, toPublicServer, type ManagedServerRow } from "../lib/servers.js";
import {
  callWindowsAgent as sendToAgent,
  completeWindowsPairing,
  createWindowsPairing,
  MSSQL_EXPRESS_LIMITS,
  WindowsHostingError,
  windowsModuleEnabled,
  type WindowsCompatibilityReport,
} from "../lib/windows.js";
import { invalidInput } from "../lib/validation.js";

function ownerScope(column: string, parameter: string, role: string) {
  if (role === "admin") return "TRUE";
  const own = `${column} = ${parameter}`;
  return role === "reseller"
    ? `(${own} OR ${column} IN (SELECT id FROM users WHERE reseller_id = ${parameter}))`
    : own;
}

const siteCreateSchema = z.object({
  server_id: z.number().int().positive(),
  domain_id: z.number().int().positive().nullable().default(null),
  site_name: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/, "Geçersiz IIS site adı."),
  app_pool_name: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,62}$/, "Geçersiz Application Pool adı."),
  site_kind: z.enum(["static", "aspnet_core", "aspnet_framework", "classic_asp"]).default("static"),
  hostname: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]{1,252}$/, "Geçersiz alan adı."),
  port: z.number().int().min(1).max(65535).default(80),
  https: z.boolean().default(false),
  clr_version: z.enum(["", "v4.0"]).optional(),
  pipeline_mode: z.enum(["Integrated", "Classic"]).default("Integrated"),
  enable_32bit: z.boolean().default(false),
  default_doc: z.string().trim().min(1).max(80).default("index.html"),
});

const windowsRoutes: FastifyPluginAsync<{ agent?: typeof sendToAgent }> = async (fastify, options) => {
  const callWindowsAgent = options.agent ?? sendToAgent;
  fastify.setErrorHandler((err, _request, reply) => {
    if (err instanceof z.ZodError) {
      const own = err.issues.find((i) => !/^(Invalid|Too|Unrecognized|Expected)/.test(i.message));
      return reply.code(400).send(own ? { error: own.message } : invalidInput(err.issues));
    }
    if (err instanceof WindowsHostingError || err instanceof AppsAgentError) {
      return reply.code(err.status).send({ error: err.message });
    }
    if ((err as { code?: string }).code === "23505") {
      return reply.code(409).send({ error: "Bu adla kayıtlı bir Windows kaynağı zaten var." });
    }
    throw err;
  });

  /**
   * Tek kullanımlık eşleştirme kodu değişimi (Windows kurucusu çağırır; oturum yerine
   * kısa süreli tek kullanımlık pairing_code doğrulanır ve anında tüketilir).
   */
  fastify.post("/api/windows/pair/complete", async (request) => {
    const body = z
      .object({
        pairing_code: z.string().trim().min(16).max(128),
        machine_name: z.string().trim().max(120).optional(),
        listen_port: z.number().int().min(1024).max(65534).optional(),
      })
      .parse(request.body);
    return completeWindowsPairing(fastify.pg, body.pairing_code, body.machine_name, body.listen_port);
  });

  // Aşağıdaki tüm uçlar kimlik doğrulaması gerektirir.
  fastify.register(async (authed) => {
    authed.addHook("preHandler", fastify.requireAuth);

    const requireWindowsServer = async (
      id: number,
      user: NonNullable<import("fastify").FastifyRequest["currentUser"]>,
      ownerId?: number,
    ): Promise<ManagedServerRow> => {
      const server = await getManagedServer(fastify.pg, id);
      if (!server || server.platform !== "windows") throw new WindowsHostingError(404, "Windows sunucusu bulunamadı.");
      if (!(await canUseWindowsServer(fastify.pg, user, id, ownerId))) {
        throw new WindowsHostingError(403, "Bu Windows sunucusu için yetkiniz yok.");
      }
      return server;
    };

    const requireSiteTechRight = async (
      user: NonNullable<import("fastify").FastifyRequest["currentUser"]>,
      siteKind: "static" | "aspnet_core" | "aspnet_framework" | "classic_asp",
      ownerId?: number,
    ): Promise<void> => {
      if (user.role === "admin") return;
      const map: Partial<Record<typeof siteKind, "aspnet_core" | "aspnet_framework" | "classic_asp">> = {
        aspnet_core: "aspnet_core",
        aspnet_framework: "aspnet_framework",
        classic_asp: "classic_asp",
      };
      const reqKey = map[siteKind];
      if (!reqKey) return;
      const denied = await hostingRightProblem(fastify.pg, user, reqKey, ownerId);
      if (denied) throw new WindowsHostingError(403, denied);
    };

    authed.get("/api/windows/status", async (request) => {
      const enabled = await windowsModuleEnabled(fastify.pg);
      const user = request.currentUser!;
      if (user.role !== "admin") {
        const denied = await hostingRightProblem(fastify.pg, user, "windows_hosting");
        if (denied) {
          return { enabled: false, servers: [], mssql_express_limits: MSSQL_EXPRESS_LIMITS };
        }
      }
      const rows =
        user.role === "admin"
          ? await listServersWithLoad(fastify.pg, "windows")
          : (await eligibleWindowsServers(fastify.pg, user.id)).servers;
      return {
        enabled,
        servers: rows.map((row) => ({
          ...toPublicServer(row, user.role === "admin" ? "admin" : "viewer"),
          offline_cached: row.status !== "online",
        })),
        mssql_express_limits: MSSQL_EXPRESS_LIMITS,
      };
    });

    /** 1-2. adım: Yeni Windows Server bağlantısı + tek kullanımlık eşleştirme kodu oluştur. */
    authed.post("/api/windows/servers/pair", { preHandler: fastify.requireAdmin }, async (request, reply) => {
      const body = z
        .object({
          name: z.string().trim().min(2, "Sunucu adı en az 2 karakter olmalı.").max(60),
          slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,38}$/, "Kısa ad geçersiz."),
          host: z.string().trim().min(1).max(255),
          port: z.number().int().min(1024).max(65534).default(9445),
          public_ip: z.string().trim().nullish().transform((v) => v || null),
          notes: z.string().trim().max(500).nullish().transform((v) => v || null),
        })
        .parse(request.body);
      request.auditTarget = body.name;
      const result = await createWindowsPairing(fastify.pg, body);
      reply.code(201);
      return {
        server: toPublicServer(result.server, "admin"),
        pairing_code: result.pairing_code,
        expires_at: result.expires_at,
        installer_package: "studio-panel-windows-installer-3.3.0-win-x64.zip",
      };
    });

    /** 3. adım: Salt okunur uyumluluk taraması (eski IIS sitelerine dokunmaz). */
    authed.post("/api/windows/servers/:id/compatibility", { preHandler: fastify.requireAdmin }, async (request) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) throw new WindowsHostingError(400, "Geçersiz sunucu.");
      const server = await requireWindowsServer(id, request.currentUser!);
      request.auditTarget = server.name;
      try {
        const report = await callWindowsAgent<WindowsCompatibilityReport>(server, "GET", "/windows/compatibility", undefined, 45_000);
        await fastify.pg.query(
          `UPDATE managed_servers
              SET status = 'online', last_seen_at = NOW(), last_error = NULL,
                  os_info = COALESCE($2, os_info),
                  cpu_cores = COALESCE($3, cpu_cores),
                  memory_total_bytes = COALESCE($4, memory_total_bytes),
                  capabilities = COALESCE($5::jsonb, capabilities),
                  last_compatibility = $6::jsonb,
                  updated_at = NOW()
            WHERE id = $1`,
          [
            server.id,
            report.os_caption ?? null,
            report.cpu_cores ?? null,
            report.memory_total_bytes ?? null,
            report.capabilities ? JSON.stringify(report.capabilities) : null,
            JSON.stringify(report),
          ],
        );
        return { online: true, report };
      } catch (err) {
        const msg = (err as Error).message;
        await fastify.pg.query("UPDATE managed_servers SET status = 'offline', last_error = $2, updated_at = NOW() WHERE id = $1", [server.id, msg]);
        return {
          online: false,
          offline_cached: true,
          last_seen_at: server.last_seen_at,
          error: msg,
          report: server.last_compatibility ?? null,
        };
      }
    });

    /** 4. adım: Yalnız seçilen Windows/IIS yeteneklerini kur ("Yalnız seçtiğimi kur"). */
    authed.post("/api/windows/servers/:id/features", { preHandler: fastify.requireAdmin }, async (request) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) throw new WindowsHostingError(400, "Geçersiz sunucu.");
      const server = await requireWindowsServer(id, request.currentUser!);
      const body = z
        .object({
          iis_static: z.boolean().default(true),
          aspnet_core_bundle: z.boolean().default(false),
          aspnet_framework_4x: z.boolean().default(false),
          classic_asp: z.boolean().default(false),
          url_rewrite: z.boolean().default(false),
          mssql_express: z.boolean().default(false),
          license_accepted: z.boolean().default(false),
        })
        .parse(request.body);
      request.auditTarget = server.name;
      const result = await callWindowsAgent<Record<string, unknown>>(
        server,
        "POST",
        "/windows/features",
        {
          iisStatic: body.iis_static,
          aspnetCoreBundle: body.aspnet_core_bundle,
          aspnetFramework4x: body.aspnet_framework_4x,
          classicAsp: body.classic_asp,
          urlRewrite: body.url_rewrite,
          mssqlExpress: body.mssql_express,
          licenseAccepted: body.license_accepted,
        },
        300_000,
      );
      const pending = [
        ...(body.aspnet_core_bundle ? ["aspnet_core_bundle"] : []),
        ...(body.url_rewrite ? ["url_rewrite"] : []),
        ...(body.mssql_express ? ["mssql_express"] : []),
      ];
      if (pending.length || result.ok !== true || (Array.isArray(result.pending_manual) && result.pending_manual.length)) {
        return { ...result, ok: false, pending_manual: pending.length ? pending : result.pending_manual };
      }
      await fastify.pg.query(
        `INSERT INTO module_states (module_id, target_key, server_id, last_verified_state, installed_version, last_checked_at, updated_at)
         VALUES ('windows-hosting', 'windows-' || $1::text, $1, 'installed_running', '3.3.0', NOW(), NOW())
         ON CONFLICT (module_id, target_key) DO UPDATE
           SET last_verified_state = 'installed_running', installed_version = '3.3.0', last_checked_at = NOW(), updated_at = NOW()`,
        [server.id],
      );
      return result;
    });

    /** 10. adım: Windows sunucusunu seçilen hosting paketlerine tanımla. */
    authed.post("/api/windows/servers/:id/assign-plans", { preHandler: fastify.requireAdmin }, async (request) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) throw new WindowsHostingError(400, "Geçersiz sunucu.");
      const server = await requireWindowsServer(id, request.currentUser!);
      const body = z
        .object({
          plan_ids: z.array(z.number().int().positive()).max(200),
          enable_windows_hosting: z.boolean().default(true),
          enable_aspnet_core: z.boolean().optional(),
          enable_aspnet_framework: z.boolean().optional(),
          enable_classic_asp: z.boolean().optional(),
          enable_mssql: z.boolean().optional(),
        })
        .parse(request.body);
      request.auditTarget = `${server.name} (${body.plan_ids.length} paket)`;
      const updated: number[] = [];
      for (const planId of body.plan_ids) {
        const { rows } = await fastify.pg.query<{ id: number; windows_servers: number[] | null }>(
          "SELECT id, windows_servers FROM hosting_plans WHERE id = $1",
          [planId],
        );
        if (!rows[0]) continue;
        const nextServers = [...new Set([...(rows[0].windows_servers ?? []), server.id])];
        await fastify.pg.query(
          `UPDATE hosting_plans
              SET windows_servers = $2,
                  allow_windows_hosting = CASE WHEN $3 THEN TRUE ELSE allow_windows_hosting END,
                  allow_platform_choice = CASE WHEN $3 AND allow_linux_hosting THEN TRUE ELSE allow_platform_choice END,
                  allow_aspnet_core = COALESCE($4, allow_aspnet_core),
                  allow_aspnet_framework = COALESCE($5, allow_aspnet_framework),
                  allow_classic_asp = COALESCE($6, allow_classic_asp),
                  allow_mssql = COALESCE($7, allow_mssql)
            WHERE id = $1`,
          [
            planId,
            nextServers,
            body.enable_windows_hosting,
            body.enable_aspnet_core ?? null,
            body.enable_aspnet_framework ?? null,
            body.enable_classic_asp ?? null,
            body.enable_mssql ?? null,
          ],
        );
        updated.push(planId);
      }
      return { ok: true, server_id: server.id, updated_plan_ids: updated };
    });

    /** Yönetim bağlantısını veri/site silmeden güvenli ayırma. */
    authed.post("/api/windows/servers/:id/detach", { preHandler: fastify.requireAdmin }, async (request) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) throw new WindowsHostingError(400, "Geçersiz sunucu.");
      const server = await requireWindowsServer(id, request.currentUser!);
      request.auditTarget = server.name;
      await fastify.pg.query("UPDATE managed_servers SET enabled = FALSE, cert_revoked_at = NOW(), updated_at = NOW() WHERE id = $1", [server.id]);
      await fastify.pg.query("DELETE FROM module_states WHERE module_id = 'windows-hosting' AND server_id = $1", [server.id]);
      return {
        ok: true,
        detached: true,
        note: "Yönetim bağlantısı kesildi. Mevcut Windows IIS siteleri, SQL verileri ve Linux hosting hizmetleri korundu.",
      };
    });

    // --- IIS Siteleri ve Application Pool yönetimi ---
    authed.get("/api/windows/sites", async (request) => {
      const user = request.currentUser!;
      const { rows } =
        user.role === "admin"
          ? await fastify.pg.query(
              `SELECT w.*, s.name AS server_name, s.status AS server_status, d.domain_name
                 FROM windows_sites w
                 JOIN managed_servers s ON s.id = w.server_id
                 LEFT JOIN domains d ON d.id = w.domain_id
                ORDER BY w.site_name`,
            )
          : await fastify.pg.query(
              `SELECT w.*, s.name AS server_name, s.status AS server_status, d.domain_name
                 FROM windows_sites w
                 JOIN managed_servers s ON s.id = w.server_id
                 LEFT JOIN domains d ON d.id = w.domain_id
                WHERE ${ownerScope("w.user_id", "$1", user.role)}
                ORDER BY w.site_name`,
              [user.id],
            );
      return { sites: rows };
    });

    authed.post("/api/windows/sites", async (request, reply) => {
      const actor = request.currentUser!;
      const winDenied = await hostingRightProblem(fastify.pg, actor, "windows_hosting");
      if (winDenied) throw new WindowsHostingError(403, winDenied);
      const body = siteCreateSchema.parse(request.body);
      await requireSiteTechRight(actor, body.site_kind);
      const server = await requireWindowsServer(body.server_id, actor);
      request.auditTarget = `${body.site_name} (${server.name})`;
      return withFamilyLock(fastify.pg, actor.id, async () => {
        if (actor.role !== "admin") {
          const quotaErr = await checkFamilyQuota(fastify.pg, actor.id, "windows_sites", 1);
          if (quotaErr) throw new WindowsHostingError(409, quotaErr);
        }
        const domain = body.domain_id === null ? null : await getOwnedDomain(fastify.pg, body.domain_id, actor.id, actor.role);
        if (body.domain_id !== null && !domain) throw new WindowsHostingError(404, "Seçilen alan adı bulunamadı.");
        if (actor.role !== "admin") {
          const host = body.hostname.toLowerCase();
          // En yakın alan adını önce seç. Başkasına devredilmiş alt alanı üstüne göre yetkilendirme.
          const { rows } = await fastify.pg.query(
            `SELECT 1 FROM (
               SELECT user_id FROM domains
                WHERE LOWER(domain_name) = $1 OR $1 LIKE '%.' || LOWER(domain_name)
                ORDER BY length(domain_name) DESC LIMIT 1
             ) closest WHERE ${ownerScope("user_id", "$2", actor.role)}`,
            [host, actor.id],
          );
          const base = domain?.domain_name.toLowerCase();
          if (!rows.length || (base && host !== base && !host.endsWith("." + base))) {
            throw new WindowsHostingError(403, "Bu alan adını kullanma yetkiniz yok.");
          }
        }
        const conflict = await fastify.pg.query(
          `SELECT 1 FROM windows_sites WHERE server_id = $1 AND
            (LOWER(site_name) = LOWER($2) OR LOWER(app_pool_name) = LOWER($3)
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(bindings) b WHERE LOWER(b->>'host') = LOWER($4))) LIMIT 1`,
          [server.id, body.site_name, body.app_pool_name, body.hostname],
        );
        if (conflict.rows.length) throw new WindowsHostingError(409, "Site, uygulama havuzu veya alan adı zaten kullanımda.");
        const created = await callWindowsAgent<{ physical_path: string; clr_version: string; pipeline_mode: string; binding: string }>(
          server,
          "POST",
          "/windows/iis/sites",
          {
            siteName: body.site_name,
            appPoolName: body.app_pool_name,
            siteKind: body.site_kind,
            hostname: body.hostname,
            port: body.port,
            https: body.https,
            clrVersion: body.clr_version ?? null,
            pipelineMode: body.pipeline_mode,
            enable32Bit: body.enable_32bit,
            defaultDocument: body.default_doc,
          },
          60_000,
        );
        try {
          const { rows } = await fastify.pg.query(
            `INSERT INTO windows_sites
               (domain_id, server_id, user_id, site_name, app_pool_name, site_kind, physical_path, clr_version, pipeline_mode, enable_32bit, bindings, default_doc, last_synced_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, NOW())
             RETURNING *`,
            [
              body.domain_id,
              server.id,
              actor.id,
              body.site_name,
              body.app_pool_name,
              body.site_kind,
              created.physical_path,
              created.clr_version,
              created.pipeline_mode,
              body.enable_32bit,
              JSON.stringify([{ protocol: body.https ? "https" : "http", host: body.hostname, port: body.port }]),
              body.default_doc,
            ],
          );
          reply.code(201);
          return { site: rows[0] };
        } catch (error) {
          try {
            await callWindowsAgent(server, "DELETE", `/windows/iis/sites/${encodeURIComponent(body.site_name)}?purge=true`);
          } catch (cleanupError) {
            request.log.error({ err: cleanupError, serverId: server.id, target: request.auditTarget }, "Windows kaynağı geri alınamadı");
            throw new WindowsHostingError(502, "Kayıt başarısız oldu ve uzak kaynak temizlenemedi. Sunucu yöneticisine başvurun.");
          }
          throw error;
        }
      });
    });

    authed.post("/api/windows/sites/import", { preHandler: fastify.requireAdmin }, async (request, reply) => {
      const body = z
        .object({
          server_id: z.number().int().positive(),
          site_name: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/),
          app_pool_name: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,62}$/),
          physical_path: z.string().trim().min(3).max(260),
          site_kind: z.enum(["static", "aspnet_core", "aspnet_framework", "classic_asp"]).default("aspnet_framework"),
        })
        .parse(request.body);
      const server = await requireWindowsServer(body.server_id, request.currentUser!);
      request.auditTarget = `${body.site_name} (içe aktar)`;
      const { rows } = await fastify.pg.query(
        `INSERT INTO windows_sites
           (server_id, user_id, site_name, app_pool_name, site_kind, physical_path, imported_existing, last_synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE, NOW())
         RETURNING *`,
        [server.id, request.currentUser!.id, body.site_name, body.app_pool_name, body.site_kind, body.physical_path],
      );
      reply.code(201);
      return { site: rows[0] };
    });

    authed.post("/api/windows/sites/:id/:action", async (request) => {
      const id = parseIdParam((request.params as { id: string }).id);
      const action = (request.params as { action: string }).action;
      if (id === null || !["start", "stop", "recycle"].includes(action)) throw new WindowsHostingError(400, "Geçersiz işlem.");
      const { rows } = await fastify.pg.query<{ id: number; server_id: number; user_id: number | null; site_name: string; app_pool_name: string }>(
        `SELECT id, server_id, user_id, site_name, app_pool_name FROM windows_sites WHERE id = $1 AND ${ownerScope("user_id", "$2", request.currentUser!.role)}`,
        request.currentUser!.role === "admin" ? [id] : [id, request.currentUser!.id],
      );
      const site = rows[0];
      if (!site) {
        throw new WindowsHostingError(404, "Windows sitesi bulunamadı.");
      }
      const server = await requireWindowsServer(site.server_id, request.currentUser!, site.user_id ?? undefined);
      request.auditTarget = `${site.site_name} (${action})`;
      if (action === "recycle") {
        return callWindowsAgent(server, "POST", `/windows/iis/apppools/${encodeURIComponent(site.app_pool_name)}/recycle`);
      }
      const res = await callWindowsAgent(server, "POST", `/windows/iis/sites/${encodeURIComponent(site.site_name)}/${action}`);
      await fastify.pg.query("UPDATE windows_sites SET status = $2, updated_at = NOW() WHERE id = $1", [site.id, action === "stop" ? "stopped" : "active"]);
      return res;
    });

    /** Yönetimden ayırma: varsayılan olarak IIS sitesini ve dosyalarını silmez. */
    authed.delete("/api/windows/sites/:id", async (request) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) throw new WindowsHostingError(400, "Geçersiz site.");
      const { rows } = await fastify.pg.query<{ id: number; user_id: number | null; site_name: string }>(
        `SELECT id, user_id, site_name FROM windows_sites WHERE id = $1 AND ${ownerScope("user_id", "$2", request.currentUser!.role)}`,
        request.currentUser!.role === "admin" ? [id] : [id, request.currentUser!.id],
      );
      const site = rows[0];
      if (!site) {
        throw new WindowsHostingError(404, "Windows sitesi bulunamadı.");
      }
      request.auditTarget = site.site_name;
      await fastify.pg.query("DELETE FROM windows_sites WHERE id = $1", [site.id]);
      return { ok: true, note: "Site panel yönetiminden ayrıldı; IIS üzerindeki dosyalar ve ayarlar silinmedi." };
    });

    // --- İsteğe bağlı Microsoft SQL Server yönetimi ---
    authed.get("/api/windows/mssql/instances", async (request) => {
      const user = request.currentUser!;
      if (user.role === "admin") {
        const { rows } = await fastify.pg.query(
          `SELECT i.*, s.name AS server_name
             FROM windows_mssql_instances i JOIN managed_servers s ON s.id = i.server_id
            ORDER BY s.name, i.instance_name`,
        );
        return { instances: rows, express_limits: MSSQL_EXPRESS_LIMITS };
      }
      const mssqlDenied = await hostingRightProblem(fastify.pg, user, "mssql");
      if (mssqlDenied) return { instances: [], express_limits: MSSQL_EXPRESS_LIMITS };
      const { servers } = await eligibleWindowsServers(fastify.pg, user.id);
      const serverIds = servers.map((s) => s.id);
      if (serverIds.length === 0) return { instances: [], express_limits: MSSQL_EXPRESS_LIMITS };
      const { rows } = await fastify.pg.query(
        `SELECT i.id, i.server_id, i.instance_name, i.edition, i.version, i.max_db_size_gb, s.name AS server_name
           FROM windows_mssql_instances i JOIN managed_servers s ON s.id = i.server_id
          WHERE i.server_id = ANY($1)
          ORDER BY s.name, i.instance_name`,
        [serverIds],
      );
      return { instances: rows, express_limits: MSSQL_EXPRESS_LIMITS };
    });

    authed.post("/api/windows/mssql/instances/attach", { preHandler: fastify.requireAdmin }, async (request, reply) => {
      const body = z
        .object({
          server_id: z.number().int().positive(),
          instance_name: z.string().trim().min(1).max(120),
          trust_server_certificate: z.boolean().default(false),
        })
        .parse(request.body);
      const server = await requireWindowsServer(body.server_id, request.currentUser!);
      request.auditTarget = `${server.name}\\${body.instance_name}`;
      const info = await callWindowsAgent<{ version: string; edition: string; max_db_size_gb: number | null }>(
        server,
        "POST",
        "/windows/mssql/check",
        { serverInstance: body.instance_name, trustServerCertificate: body.trust_server_certificate },
        30_000,
      );
      const { rows } = await fastify.pg.query(
        `INSERT INTO windows_mssql_instances (server_id, instance_name, edition, version, tls_verified, attached_existing, max_db_size_gb, last_checked_at)
         VALUES ($1, $2, $3, $4, $5, TRUE, $6, NOW())
         ON CONFLICT (server_id, instance_name) DO UPDATE
           SET edition = EXCLUDED.edition, version = EXCLUDED.version, max_db_size_gb = EXCLUDED.max_db_size_gb, last_checked_at = NOW()
         RETURNING *`,
        [server.id, body.instance_name, info.edition, info.version, !body.trust_server_certificate, info.max_db_size_gb],
      );
      reply.code(201);
      return { instance: rows[0] };
    });

    authed.get("/api/windows/mssql/databases", async (request) => {
      const user = request.currentUser!;
      const { rows } =
        user.role === "admin"
          ? await fastify.pg.query(
              `SELECT db.*, db.db_collation AS collation, i.instance_name, i.edition, s.name AS server_name
                 FROM windows_mssql_databases db
                 JOIN windows_mssql_instances i ON i.id = db.instance_id
                 JOIN managed_servers s ON s.id = db.server_id
                ORDER BY db.db_name`,
            )
          : await fastify.pg.query(
              `SELECT db.*, db.db_collation AS collation, i.instance_name, i.edition, s.name AS server_name
                 FROM windows_mssql_databases db
                 JOIN windows_mssql_instances i ON i.id = db.instance_id
                 JOIN managed_servers s ON s.id = db.server_id
                WHERE ${ownerScope("db.user_id", "$1", user.role)}
                ORDER BY db.db_name`,
              [user.id],
            );
      return { databases: rows };
    });

    authed.post("/api/windows/mssql/databases", async (request, reply) => {
      const actor = request.currentUser!;
      if (actor.role !== "admin") {
        const mssqlDenied = await hostingRightProblem(fastify.pg, actor, "mssql");
        if (mssqlDenied) throw new WindowsHostingError(403, mssqlDenied);
      }
      const body = z
        .object({
          instance_id: z.number().int().positive(),
          db_name: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,62}$/, "Geçersiz veritabanı adı."),
          login_name: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,62}$/, "Geçersiz SQL kullanıcı adı."),
          password: z.string().min(12, "Parola en az 12 karakter olmalı.").max(128),
          collation: z.string().trim().regex(/^[A-Za-z0-9_]+$/).default("Turkish_CI_AS"),
          quota_mb: z.number().int().positive().nullable().default(null),
          domain_id: z.number().int().positive().nullable().default(null),
        })
        .parse(request.body);
      if (body.domain_id !== null) {
        const ownedDom = await getOwnedDomain(fastify.pg, body.domain_id, actor.id, actor.role);
        if (!ownedDom) throw new WindowsHostingError(404, "Seçilen alan adı bulunamadı.");
      }
      const { rows: instRows } = await fastify.pg.query<{ id: number; server_id: number; instance_name: string; tls_verified: boolean }>(
        "SELECT id, server_id, instance_name, tls_verified FROM windows_mssql_instances WHERE id = $1",
        [body.instance_id],
      );
      const inst = instRows[0];
      if (!inst) throw new WindowsHostingError(404, "SQL Server örneği bulunamadı.");
      const server = await requireWindowsServer(inst.server_id, actor);
      request.auditTarget = body.db_name;
      return withFamilyLock(fastify.pg, actor.id, async () => {
        if (actor.role !== "admin") {
          const quotaErr = await checkFamilyQuota(fastify.pg, actor.id, "windows_mssql_dbs", 1);
          if (quotaErr) throw new WindowsHostingError(409, quotaErr);
        }
        const collision = await fastify.pg.query(
          `SELECT 1 FROM windows_mssql_databases WHERE instance_id = $1
            AND (LOWER(db_name) = LOWER($2) OR LOWER(login_name) = LOWER($3)) LIMIT 1`,
          [inst.id, body.db_name, body.login_name],
        );
        if (collision.rows.length) throw new WindowsHostingError(409, "Veritabanı veya SQL kullanıcı adı zaten kullanımda.");
        const created = await callWindowsAgent<{ database_guid: string; login_sid: string }>(
          server,
          "POST",
          "/windows/mssql/databases",
          {
            serverInstance: inst.instance_name,
            databaseName: body.db_name,
            loginName: body.login_name,
            password: body.password,
            collation: body.collation,
            trustServerCertificate: !inst.tls_verified,
          },
          45_000,
        );
        try {
          const { rows } = await fastify.pg.query(
            `INSERT INTO windows_mssql_databases (instance_id, server_id, user_id, domain_id, db_name, login_name, db_collation, quota_mb, database_guid, login_sid)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *, db_collation AS collation`,
            [inst.id, server.id, actor.id, body.domain_id, body.db_name, body.login_name, body.collation, body.quota_mb, created.database_guid, created.login_sid],
          );
          reply.code(201);
          return { database: rows[0] };
        } catch (error) {
          try {
            await callWindowsAgent(server, "POST", "/windows/mssql/databases/drop", {
              serverInstance: inst.instance_name, databaseName: body.db_name, loginName: body.login_name,
              trustServerCertificate: !inst.tls_verified, databaseGuid: created.database_guid, loginSid: created.login_sid,
            });
          } catch (cleanupError) {
            request.log.error({ err: cleanupError, serverId: server.id, target: request.auditTarget }, "Windows kaynağı geri alınamadı");
            throw new WindowsHostingError(502, "Kayıt başarısız oldu ve uzak kaynak temizlenemedi. Sunucu yöneticisine başvurun.");
          }
          throw error;
        }
      });
    });

    authed.post("/api/windows/mssql/databases/:id/backup", async (request, reply) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) throw new WindowsHostingError(400, "Geçersiz veritabanı.");
      const { rows } = await fastify.pg.query<{ id: number; server_id: number; user_id: number | null; db_name: string; instance_name: string; tls_verified: boolean }>(
        `SELECT db.id, db.server_id, db.user_id, db.db_name, i.instance_name, i.tls_verified
           FROM windows_mssql_databases db JOIN windows_mssql_instances i ON i.id = db.instance_id WHERE db.id = $1 AND ${ownerScope("db.user_id", "$2", request.currentUser!.role)}`,
        request.currentUser!.role === "admin" ? [id] : [id, request.currentUser!.id],
      );
      const db = rows[0];
      if (!db) {
        throw new WindowsHostingError(404, "Veritabanı bulunamadı.");
      }
      const server = await requireWindowsServer(db.server_id, request.currentUser!, db.user_id ?? undefined);
      request.auditTarget = db.db_name;
      const bak = await callWindowsAgent<{ backup_file: string; size_bytes: number; sha256: string; header: unknown }>(
        server,
        "POST",
        "/windows/mssql/backups",
        { serverInstance: db.instance_name, databaseName: db.db_name, trustServerCertificate: !db.tls_verified },
        300_000,
      );
      const { rows: saved } = await fastify.pg.query(
        `INSERT INTO windows_mssql_backups (database_id, server_id, backup_file, size_bytes, sha256, header_info)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING *`,
        [db.id, server.id, bak.backup_file, bak.size_bytes, bak.sha256, JSON.stringify(bak.header ?? null)],
      );
      reply.code(201);
      return { backup: saved[0] };
    });

    authed.post("/api/windows/mssql/backups/:backupId/restore-verify", async (request) => {
      const backupId = parseIdParam((request.params as { backupId: string }).backupId);
      if (backupId === null) throw new WindowsHostingError(400, "Geçersiz yedek.");
      const body = z
        .object({
          target_db_name: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,62}$/, "Geçersiz hedef veritabanı adı."),
          keep_restored: z.boolean().default(false),
          verify_table: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,62}$/).optional(),
        })
        .parse(request.body);
      if (body.keep_restored && request.currentUser!.role !== "admin") {
        throw new WindowsHostingError(403, "Kalıcı geri yüklemeyi yalnızca yönetici yapabilir.");
      }
      const { rows } = await fastify.pg.query<{
        id: number;
        server_id: number;
        backup_file: string;
        db_name: string;
        user_id: number | null;
        instance_name: string;
        tls_verified: boolean;
      }>(
        `SELECT b.id, b.server_id, b.backup_file, db.db_name, db.user_id, i.instance_name, i.tls_verified
           FROM windows_mssql_backups b
           JOIN windows_mssql_databases db ON db.id = b.database_id
           JOIN windows_mssql_instances i ON i.id = db.instance_id
          WHERE b.id = $1 AND ${ownerScope("db.user_id", "$2", request.currentUser!.role)}`,
        request.currentUser!.role === "admin" ? [backupId] : [backupId, request.currentUser!.id],
      );
      const item = rows[0];
      if (!item) {
        throw new WindowsHostingError(404, "Yedek bulunamadı.");
      }
      if (body.target_db_name.toLowerCase() === item.db_name.toLowerCase()) {
        throw new WindowsHostingError(409, "Güvenlik nedeniyle var olan veritabanının üzerine yazılmaz; farklı bir hedef veritabanı adı girin.");
      }
      const server = await requireWindowsServer(item.server_id, request.currentUser!, item.user_id ?? undefined);
      request.auditTarget = `${item.backup_file} → ${body.target_db_name}`;
      const verified = await callWindowsAgent<{ restored_database: string; table_count: number; sample_row_count: number | null }>(
        server,
        "POST",
        "/windows/mssql/restore-verify",
        {
          serverInstance: item.instance_name,
          backupFileName: item.backup_file,
          targetDatabaseName: body.target_db_name,
          keepRestored: body.keep_restored,
          verifyTable: body.verify_table ?? null,
          trustServerCertificate: !item.tls_verified,
        },
        300_000,
      );
      await fastify.pg.query(
        `UPDATE windows_mssql_backups
            SET verified_restore_db = $2, verified_row_count = $3, verified_at = NOW()
          WHERE id = $1`,
        [item.id, verified.restored_database, verified.sample_row_count ?? verified.table_count],
      );
      return { ok: true, ...verified };
    });

    // --- Alan adı bazlı Windows Hosting çalışma alanı uçları ---
    const loadOwnedWindowsDomain = async (
      rawDomainId: string,
      actor: NonNullable<import("fastify").FastifyRequest["currentUser"]>,
    ) => {
      const domainId = parseIdParam(rawDomainId);
      if (domainId === null) throw new WindowsHostingError(400, "Geçersiz alan adı.");
      const owned = await getOwnedDomain(fastify.pg, domainId, actor.id, actor.role);
      if (!owned) throw new WindowsHostingError(404, "Alan adı bulunamadı.");
      const { rows: domRows } = await fastify.pg.query<{
        id: number;
        user_id: number;
        domain_name: string;
        hosting_platform: string;
        windows_server_id: number | null;
      }>("SELECT id, user_id, domain_name, hosting_platform, windows_server_id FROM domains WHERE id = $1", [domainId]);
      const dom = domRows[0];
      if (!dom || dom.hosting_platform !== "windows") {
        throw new WindowsHostingError(409, "Bu alan adı Linux barındırma kullanıyor; Windows IIS ayarları geçerli değil.");
      }
      if (actor.role !== "admin") {
        const denied = await hostingRightProblem(fastify.pg, actor, "windows_hosting", dom.user_id);
        if (denied) throw new WindowsHostingError(403, denied);
      }
      const { rows: siteRows } = await fastify.pg.query<{
        id: number;
        domain_id: number | null;
        server_id: number;
        user_id: number | null;
        site_name: string;
        app_pool_name: string;
        site_kind: "static" | "aspnet_core" | "aspnet_framework" | "classic_asp";
        physical_path: string;
        clr_version: string;
        pipeline_mode: "Integrated" | "Classic";
        enable_32bit: boolean;
        bindings: unknown;
        default_doc: string;
        status: string;
        https_redirect: boolean;
        custom_error_pages: Record<string, string>;
        ssl_thumbprint: string | null;
        ssl_subject: string | null;
        ssl_expires_at: string | null;
        ftp_enabled: boolean;
        idle_timeout_minutes: number;
        recycle_minutes: number;
      }>("SELECT * FROM windows_sites WHERE domain_id = $1 LIMIT 1", [domainId]);
      const serverId = siteRows[0]?.server_id ?? dom.windows_server_id;
      const server = serverId ? await getManagedServer(fastify.pg, serverId) : null;
      return { domain: dom, site: siteRows[0] ?? null, server };
    };

    authed.get("/api/domains/:id/windows", async (request) => {
      const actor = request.currentUser!;
      const { domain, site, server } = await loadOwnedWindowsDomain((request.params as { id: string }).id, actor);
      const rights = await effectiveRights(fastify.pg, actor);
      const [{ rows: databases }, { rows: instances }] = await Promise.all([
        fastify.pg.query(
          `SELECT db.*, db.db_collation AS collation, i.instance_name, i.edition
             FROM windows_mssql_databases db
             JOIN windows_mssql_instances i ON i.id = db.instance_id
            WHERE db.domain_id = $1
            ORDER BY db.db_name`,
          [domain.id],
        ),
        server && (actor.role === "admin" || rights.mssql)
          ? fastify.pg.query(
              `SELECT id, server_id, instance_name, edition, version, max_db_size_gb
                 FROM windows_mssql_instances WHERE server_id = $1 ORDER BY instance_name`,
              [server.id],
            )
          : Promise.resolve({ rows: [] }),
      ]);

      let liveStatus: Record<string, unknown> | null = null;
      if (site && server && server.enabled && hasRealMtlsBundle(server)) {
        liveStatus = await callWindowsAgent<Record<string, unknown>>(
          server,
          "GET",
          `/windows/iis/sites/${encodeURIComponent(site.site_name)}/diagnose`,
          undefined,
          8_000,
        ).catch(() => null);
      }

      return {
        domain: { id: domain.id, domain_name: domain.domain_name, hosting_platform: "windows" as const },
        site,
        server: server
          ? actor.role === "admin"
            ? { id: server.id, name: server.name, status: server.status, os_info: server.os_info, capabilities: server.capabilities }
            : { status: server.status, capabilities: server.capabilities }
          : null,
        databases,
        mssql_instances: instances,
        allowed_technologies: {
          aspnet_core: actor.role === "admin" || rights.aspnet_core,
          aspnet_framework: actor.role === "admin" || rights.aspnet_framework,
          classic_asp: actor.role === "admin" || rights.classic_asp,
          mssql: actor.role === "admin" || rights.mssql,
        },
        live: liveStatus,
      };
    });

    authed.put("/api/domains/:id/windows/apppool", async (request) => {
      const actor = request.currentUser!;
      const { domain, site, server } = await loadOwnedWindowsDomain((request.params as { id: string }).id, actor);
      if (!site || !server) throw new WindowsHostingError(409, "Bu alan adına bağlı bir IIS sitesi henüz oluşturulmamış.");
      const body = z
        .object({
          site_kind: z.enum(["static", "aspnet_core", "aspnet_framework", "classic_asp"]).optional(),
          clr_version: z.enum(["", "v4.0"]).optional(),
          pipeline_mode: z.enum(["Integrated", "Classic"]).optional(),
          enable_32bit: z.boolean().optional(),
          idle_timeout_minutes: z.number().int().min(1).max(1440).optional(),
          recycle_minutes: z.number().int().min(0).max(43200).optional(),
        })
        .parse(request.body);
      const nextKind = body.site_kind ?? site.site_kind;
      await requireSiteTechRight(actor, nextKind, domain.user_id);
      const nextClr = body.clr_version ?? (nextKind === "aspnet_framework" ? "v4.0" : "");
      const nextPipeline = body.pipeline_mode ?? site.pipeline_mode;
      const next32 = body.enable_32bit ?? site.enable_32bit;
      const nextIdle = body.idle_timeout_minutes ?? site.idle_timeout_minutes;
      const nextRecycle = body.recycle_minutes ?? site.recycle_minutes;

      request.auditTarget = `${domain.domain_name} (${nextKind}, ${nextPipeline})`;
      if (hasRealMtlsBundle(server)) {
        await callWindowsAgent(
          server,
          "PUT",
          `/windows/iis/sites/${encodeURIComponent(site.site_name)}/settings`,
          {
            siteKind: nextKind,
            clrVersion: nextClr,
            pipelineMode: nextPipeline,
            enable32Bit: next32,
            idleTimeoutMinutes: nextIdle,
            recycleMinutes: nextRecycle,
          },
          30_000,
        );
      }
      const { rows } = await fastify.pg.query(
        `UPDATE windows_sites
            SET site_kind = $2, clr_version = $3, pipeline_mode = $4, enable_32bit = $5,
                idle_timeout_minutes = $6, recycle_minutes = $7, updated_at = NOW()
          WHERE id = $1 RETURNING *`,
        [site.id, nextKind, nextClr, nextPipeline, next32, nextIdle, nextRecycle],
      );
      return { site: rows[0] };
    });

    authed.put("/api/domains/:id/windows/settings", async (request) => {
      const actor = request.currentUser!;
      const { domain, site, server } = await loadOwnedWindowsDomain((request.params as { id: string }).id, actor);
      if (!site || !server) throw new WindowsHostingError(409, "Bu alan adına bağlı bir IIS sitesi henüz oluşturulmamış.");
      const body = z
        .object({
          https_redirect: z.boolean().optional(),
          default_doc: z.string().trim().min(1).max(80).regex(/^[a-zA-Z0-9._-]+$/).optional(),
          ftp_enabled: z.boolean().optional(),
          custom_error_pages: z.record(z.string().regex(/^[45]\d\d$/), z.string().trim().min(1).max(200)).optional(),
        })
        .parse(request.body);
      const nextHttps = body.https_redirect ?? site.https_redirect;
      const nextDoc = body.default_doc ?? site.default_doc;
      const nextFtp = body.ftp_enabled ?? site.ftp_enabled;
      const nextErrors = body.custom_error_pages ?? site.custom_error_pages ?? {};

      request.auditTarget = domain.domain_name;
      if (hasRealMtlsBundle(server)) {
        await callWindowsAgent(
          server,
          "PUT",
          `/windows/iis/sites/${encodeURIComponent(site.site_name)}/settings`,
          {
            httpsRedirect: nextHttps,
            defaultDocument: nextDoc,
            customErrorPages: nextErrors,
          },
          30_000,
        );
      }
      const { rows } = await fastify.pg.query(
        `UPDATE windows_sites
            SET https_redirect = $2, default_doc = $3, ftp_enabled = $4, custom_error_pages = $5::jsonb, updated_at = NOW()
          WHERE id = $1 RETURNING *`,
        [site.id, nextHttps, nextDoc, nextFtp, JSON.stringify(nextErrors)],
      );
      return { site: rows[0] };
    });

    authed.get("/api/domains/:id/windows/web-config", async (request) => {
      const { site, server } = await loadOwnedWindowsDomain((request.params as { id: string }).id, request.currentUser!);
      if (!site || !server) throw new WindowsHostingError(409, "Bu alan adına bağlı bir IIS sitesi bulunmuyor.");
      if (!hasRealMtlsBundle(server)) {
        return { exists: false, content: "", valid: true, note: "Windows sunucusu henüz ajanla eşleştirilmedi." };
      }
      return callWindowsAgent(server, "GET", `/windows/iis/sites/${encodeURIComponent(site.site_name)}/web-config`, undefined, 15_000);
    });

    authed.put("/api/domains/:id/windows/web-config", async (request) => {
      const { domain, site, server } = await loadOwnedWindowsDomain((request.params as { id: string }).id, request.currentUser!);
      if (!site || !server) throw new WindowsHostingError(409, "Bu alan adına bağlı bir IIS sitesi bulunmuyor.");
      const body = z.object({ content: z.string().min(10).max(512_000) }).parse(request.body);
      if (!body.content.includes("<configuration") || !body.content.includes("</configuration>")) {
        throw new WindowsHostingError(400, "Geçerli bir web.config <configuration> kök etiketi içermelidir.");
      }
      request.auditTarget = `${domain.domain_name}/web.config`;
      if (!hasRealMtlsBundle(server)) {
        throw new WindowsHostingError(503, "Windows sunucu ajanı bağlı değil.");
      }
      return callWindowsAgent(
        server,
        "PUT",
        `/windows/iis/sites/${encodeURIComponent(site.site_name)}/web-config`,
        { content: body.content },
        20_000,
      );
    });

    authed.get("/api/domains/:id/windows/logs", async (request) => {
      const { site, server } = await loadOwnedWindowsDomain((request.params as { id: string }).id, request.currentUser!);
      if (!site || !server) throw new WindowsHostingError(409, "Bu alan adına bağlı bir IIS sitesi bulunmuyor.");
      if (!hasRealMtlsBundle(server)) return { access_lines: [], error_lines: [], stdout_lines: [] };
      return callWindowsAgent(server, "GET", `/windows/iis/sites/${encodeURIComponent(site.site_name)}/logs`, undefined, 15_000);
    });

    authed.get("/api/domains/:id/windows/files", async (request) => {
      const { site, server } = await loadOwnedWindowsDomain((request.params as { id: string }).id, request.currentUser!);
      if (!site || !server) throw new WindowsHostingError(409, "Bu alan adına bağlı bir IIS sitesi bulunmuyor.");
      const subPath = ((request.query as { path?: string } | undefined)?.path ?? "").trim();
      if (subPath.includes("..") || subPath.startsWith("/") || subPath.startsWith("\\") || subPath.includes(":")) {
        throw new WindowsHostingError(400, "Geçersiz alt yol.");
      }
      if (!hasRealMtlsBundle(server)) return { entries: [], ntfs_ok: true };
      const qs = subPath ? `?path=${encodeURIComponent(subPath)}` : "";
      return callWindowsAgent(server, "GET", `/windows/iis/sites/${encodeURIComponent(site.site_name)}/files${qs}`, undefined, 15_000);
    });
  });
};

export default windowsRoutes;
