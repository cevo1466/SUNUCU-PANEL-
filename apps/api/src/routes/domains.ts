import { recordAuth } from "../lib/audit.js";
import { deleteAllApiKeys } from "../lib/api-keys.js";
import { destroyUserSessions } from "../lib/session.js";
import { disableTwoFactor } from "../lib/two-factor.js";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import type { Role } from "@studio-panel/shared";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createDomainInputSchema, passwordField } from "@studio-panel/shared";
import { rootArgs } from "../lib/root.js";
import {
  InvalidDomainError,
  createDomainDirectory,
  directoryExists,
  domainRootPath,
  getOwnedDomain,
  isConfigGenerated,
  isNginxDeployed,
  isPublishPaused,
  parseIdParam,
} from "../lib/domain.js";
import { renderVhostConfig } from "../lib/nginxTemplate.js";
import { readRuntime, type RuntimeType } from "../lib/runtime.js";
import { applyNginxConfig } from "../lib/nginx-apply.js";
import { ensureIsolatedForPhp, IsolationError, releaseSharedPool, usesSharedPhp } from "../lib/isolation.js";
import { anyIsolated, isIsolated, siteUid, siteUserCtl } from "../lib/site-user.js";
import { env } from "../env.js";
import { generateDbPassword } from "../lib/databases.js";
import { resolveCloudflareForActor } from "../lib/customer-cloudflare.js";
import type { CloudflareClient } from "../lib/cloudflare.js";
import { assertDomainAvailable, DomainGuardError, validateRootDomainName } from "../lib/domain-guard.js";
import {
  checkDomainVerification,
  consumeDomainVerification,
  hasValidDomainVerification,
  isDomainVerificationRequired,
  setDomainVerificationRequired,
  startDomainVerification,
} from "../lib/domain-verification.js";
import { checkFamilyQuota, hostingRightProblem, withFamilyLock } from "../lib/hosting-rights.js";
import {
  provisionWindowsDomainOnAgent,
  resolvePlatformOptions,
  resolveTargetWindowsServer,
  type ServerWithLoad,
  type WindowsSiteKind,
} from "../lib/hosting-platforms.js";
import { accountPlan } from "../lib/plans.js";
import { hashPassword } from "../lib/password.js";
import { applyDomainLocalDns, provisionDefaultDns, pushDomainDnsToCloudflare } from "../lib/dnsProvision.js";
import { deleteDomain } from "../lib/domain-delete.js";
import { domainsDiskUsage } from "../lib/disk-usage.js";
import { localTarget } from "../lib/backup-storage.js";
import { initializeClaudeMemory } from "../lib/claude-mem.js";
import { z } from "zod";
import { requireRoom } from "../lib/entitlements.js";
import { invalidInput } from "../lib/validation.js";
import { syncDomain } from "../lib/node-publishing.js";

const execFileAsync = promisify(execFile);

function serializeDomain(row: {
  id: number;
  domain_name: string;
  directory_path: string;
  ssl_status: boolean;
  ssl_expiry: Date | null;
  dns_provider: string;
  created_at: Date;
  owner_email?: string | null;
  owner_role?: Role | null;
  owner_two_factor?: boolean;
  runtime_type?: RuntimeType;
  php_version?: string | null;
  proxy_port?: number | null;
  hosting_platform?: "linux" | "windows";
  windows_server_id?: number | null;
}) {
  return {
    ...row,
    hosting_platform: row.hosting_platform === "windows" ? "windows" : "linux",
    windows_server_id: row.windows_server_id ?? null,
    directory_exists: directoryExists(row.directory_path),
    config_generated: isConfigGenerated(row.domain_name),
    nginx_deployed: isNginxDeployed(row.domain_name),
    publish_paused: isPublishPaused(row.domain_name),
    isolated: isIsolated(row.domain_name),
    // Bu site hâlâ bütün PHP sitelerinin ortak kullanıcısıyla çalışıyor.
    shared_php: usesSharedPhp(row.domain_name),
    // owner_role "customer" ise bu domain için ayrı bir müşteri girişi var —
    // domainTools/DomainCustomerAccess panelinin göstereceği durum.
    has_customer_account: row.owner_role === "customer",
    customer_two_factor: row.owner_role === "customer" && row.owner_two_factor === true,
    customer_email: row.owner_role === "customer" ? row.owner_email ?? null : null,
    runtime_type: row.runtime_type ?? "static",
    php_version: row.php_version ?? null,
    proxy_port: row.proxy_port ?? null,
  };
}

const domainsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);

  fastify.get("/api/domains", async (request) => {
    // Admin hepsini, bayi kendi + müşterilerinin domainlerini, müşteri yalnız kendininkileri görür.
    const role = request.currentUser!.role;
    const { rows } =
      role === "admin"
        ? await fastify.pg.query(
            `SELECT d.id, d.domain_name, d.directory_path, d.ssl_status, d.ssl_expiry, d.created_at,
                    d.runtime_type, d.php_version, d.proxy_port, d.dns_provider, d.parent_id,
                    d.hosting_platform, d.windows_server_id,
                    u.email AS owner_email, u.role AS owner_role,
                    u.totp_enabled_at IS NOT NULL AS owner_two_factor
               FROM domains d JOIN users u ON u.id = d.user_id
               ORDER BY d.created_at DESC`,
          )
        : role === "reseller"
          ? await fastify.pg.query(
              `SELECT d.id, d.domain_name, d.directory_path, d.ssl_status, d.ssl_expiry, d.created_at,
                      d.runtime_type, d.php_version, d.proxy_port, d.dns_provider, d.parent_id,
                      d.hosting_platform, d.windows_server_id,
                      u.email AS owner_email, u.role AS owner_role,
                      u.totp_enabled_at IS NOT NULL AS owner_two_factor
                 FROM domains d JOIN users u ON u.id = d.user_id
                WHERE d.user_id = $1 OR u.reseller_id = $1
                ORDER BY d.created_at DESC`,
              [request.currentUser!.id],
            )
          : await fastify.pg.query(
              `SELECT id, domain_name, directory_path, ssl_status, ssl_expiry, created_at,
                      runtime_type, php_version, proxy_port, dns_provider, parent_id,
                      hosting_platform, windows_server_id
                 FROM domains WHERE user_id = $1 ORDER BY created_at DESC`,
              [request.currentUser!.id],
            );
    const allowed = request.currentUser!.member?.domains ?? null;
    return { domains: rows.filter((row) => allowed === null || allowed.includes(row.id)).map(serializeDomain), server_ip: env.SERVER_PUBLIC_IP ?? null };
  });

  /**
   * Domain başına disk kullanımı.
   *
   * Yolu `/api/domains/:id`den ÖNCE tanımlı olmasına gerek yok — Fastify'ın
   * yönlendiricisinde sabit segment ("disk-usage") her zaman parametreli
   * segmentten (":id") önce gelir, çakışma olmaz.
   *
   * Kapsam `/api/domains` ile AYNI: admin hepsini, müşteri yalnızca kendi
   * domainlerini ölçer. Ölçüm yetkisi liste yetkisinden geniş olamaz, aksi
   * halde bir müşteri başka müşterinin disk kullanımını okuyabilirdi.
   *
   * `?refresh=1` önbelleği atlar (sayfadaki "Yenile" düğmesi bunu kullanır).
   */
  fastify.get("/api/domains/disk-usage", async (request) => {
    const role = request.currentUser!.role;
    const { rows } =
      role === "admin"
        ? await fastify.pg.query<{ id: number; domain_name: string }>(
            `SELECT id, domain_name FROM domains ORDER BY domain_name`,
          )
        : role === "reseller"
          ? await fastify.pg.query<{ id: number; domain_name: string }>(
              `SELECT d.id, d.domain_name FROM domains d JOIN users u ON u.id = d.user_id
                WHERE d.user_id = $1 OR u.reseller_id = $1 ORDER BY d.domain_name`,
              [request.currentUser!.id],
            )
          : await fastify.pg.query<{ id: number; domain_name: string }>(
              `SELECT id, domain_name FROM domains WHERE user_id = $1 ORDER BY domain_name`,
              [request.currentUser!.id],
            );

    const refresh = (request.query as { refresh?: string } | undefined)?.refresh === "1";
    const allowed = request.currentUser!.member?.domains ?? null;
    const visible = rows.filter((row) => allowed === null || allowed.includes(row.id));
    const usage = await domainsDiskUsage(
      visible.map((row) => row.domain_name),
      { refresh },
    );

    // id'yi geri ekle: istemci domain adına göre değil id'ye göre eşleştirsin.
    const byName = new Map(usage.map((entry) => [entry.domain_name, entry]));
    const items = visible.map((row) => {
      const entry = byName.get(row.domain_name);
      return {
        id: row.id,
        domain_name: row.domain_name,
        bytes: entry?.bytes ?? null,
        missing: entry?.missing ?? false,
        measured_at: entry?.measured_at ?? new Date().toISOString(),
        ...(entry?.error ? { error: entry.error } : {}),
      };
    });

    // Toplam yalnızca ÖLÇÜLEBİLENLERİ kapsar; ölçülemeyen bir domain varsa
    // toplamı olduğundan küçük göstermemek için bu açıkça bildirilir.
    const measured = items.filter((item) => typeof item.bytes === "number");
    return {
      items,
      total_bytes: measured.reduce((sum, item) => sum + (item.bytes ?? 0), 0),
      measured_count: measured.length,
      total_count: items.length,
    };
  });

  /**
   * Tek bir alan adının genel bakış özeti: bu sitenin kendi disk/trafik kullanımı,
   * gerçek hedef sunucu IP'si, sistem kullanıcısı, izinli araç sayıları ve abonelik özeti.
   * Abonelik toplamı ile bu alan adının kendi kullanımı ayrı alanlarda döner; yetkisiz veri gönderilmez.
   */
  fastify.get("/api/domains/:id/overview", async (request, reply) => {
    const actor = request.currentUser!;
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) {
      reply.code(400);
      return { error: "Geçersiz alan adı numarası." };
    }
    const owned = await getOwnedDomain(fastify.pg, id, actor.id, actor.role);
    if (!owned) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    const refresh = (request.query as { refresh?: string } | undefined)?.refresh === "1";

    const { rows: domRows } = await fastify.pg.query<{
      id: number;
      user_id: number;
      domain_name: string;
      directory_path: string;
      hosting_platform: "linux" | "windows";
      windows_server_id: number | null;
      linux_server_id: number | null;
      owner_username: string;
      owner_role: Role;
      plan_name: string | null;
      disk_mb: number | null;
      traffic_gb: number | null;
      suspended_at: string | null;
      renews_at: string | null;
    }>(
      `SELECT d.id, d.user_id, d.domain_name, d.directory_path, d.hosting_platform, d.windows_server_id, d.linux_server_id,
              u.username AS owner_username, u.role AS owner_role,
              p.name AS plan_name, p.disk_mb, p.traffic_gb,
              s.suspended_at, to_char(s.renews_at, 'YYYY-MM-DD') AS renews_at
         FROM domains d
         JOIN users u ON u.id = d.user_id
         LEFT JOIN account_plan(d.user_id) p ON TRUE
         LEFT JOIN subscriptions s ON s.user_id = d.user_id
        WHERE d.id = $1`,
      [id],
    );
    const dom = domRows[0];
    if (!dom) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }

    const isWindows = dom.hosting_platform === "windows";
    const month = new Date().toISOString().slice(0, 7);

    const [diskEntries, trafficRes, countsRes, winRes, remoteSrvRes, acctTotalsRes] = await Promise.all([
      isWindows ? Promise.resolve([]) : domainsDiskUsage([dom.domain_name], { refresh }).catch(() => []),
      fastify.pg.query<{ bytes: string; requests: string }>(
        "SELECT COALESCE(bytes, 0)::text AS bytes, COALESCE(requests, 0)::text AS requests FROM domain_traffic WHERE user_id = $1 AND domain_name = $2 AND month = $3 LIMIT 1",
        [dom.user_id, dom.domain_name, month],
      ),
      fastify.pg.query<{
        dns: number;
        databases: number;
        mssql_databases: number;
        mail: number;
        ftp: number;
        cron: number;
        aliases: number;
        subdomains: number;
        wordpress: number;
        apps: number;
        redis: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM dns_records WHERE domain_id = $1) AS dns,
           (SELECT COUNT(*)::int FROM panel_databases WHERE domain_id = $1) AS databases,
           (SELECT COUNT(*)::int FROM windows_mssql_databases WHERE domain_id = $1) AS mssql_databases,
           (SELECT COUNT(*)::int FROM mail_accounts WHERE domain_id = $1) AS mail,
           (SELECT COUNT(*)::int FROM ftp_accounts WHERE domain_id = $1) AS ftp,
           (SELECT COUNT(*)::int FROM cron_jobs WHERE domain_id = $1) AS cron,
           (SELECT COUNT(*)::int FROM domain_aliases WHERE domain_id = $1) AS aliases,
           (SELECT COUNT(*)::int FROM domains WHERE parent_id = $1) AS subdomains,
           (SELECT COUNT(*)::int FROM wordpress_sites WHERE domain_id = $1) AS wordpress,
           (SELECT COUNT(*)::int FROM apps WHERE domain_id = $1) AS apps,
           (SELECT COUNT(*)::int FROM domain_redis WHERE domain_id = $1) AS redis`,
        [id],
      ),
      isWindows
        ? fastify.pg.query<{ site_name: string; app_pool_name: string; site_kind: string; physical_path: string; status: string }>(
            "SELECT site_name, app_pool_name, site_kind, physical_path, status FROM windows_sites WHERE domain_id = $1 LIMIT 1",
            [id],
          )
        : Promise.resolve({ rows: [] }),
      fastify.pg.query<{ public_ip: string | null; host: string; platform: string }>(
        `SELECT s.public_ip, s.host, s.platform FROM managed_servers s
          WHERE s.id = COALESCE($1, $2, (SELECT server_id FROM apps WHERE domain_id = $3 AND server_id IS NOT NULL LIMIT 1))
          LIMIT 1`,
        [dom.windows_server_id, dom.linux_server_id, id],
      ),
      fastify.pg.query<{ disk_bytes: string | null; traffic_bytes: string | null }>(
        `SELECT
           (SELECT CASE
              WHEN web IS NULL AND mail IS NULL AND mysql IS NULL AND postgres IS NULL AND apps IS NULL AND volumes IS NULL THEN NULL
              ELSE (COALESCE(web, 0) + COALESCE(mail, 0) + COALESCE(mysql, 0) + COALESCE(postgres, 0) + COALESCE(apps, 0) + COALESCE(volumes, 0))::text
            END
            FROM account_usage WHERE user_id = $1 ORDER BY day DESC LIMIT 1) AS disk_bytes,
           (SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE COALESCE(SUM(bytes), 0)::text END
            FROM domain_traffic WHERE user_id = $1 AND month = $2) AS traffic_bytes`,
        [dom.user_id, month],
      ).catch(() => ({ rows: [{ disk_bytes: null, traffic_bytes: null }] })),
    ]);

    const backupsList = await localTarget.list(dom.domain_name).catch(() => null);
    const remoteSrv = remoteSrvRes.rows[0] ?? null;
    // Uzak veya Windows sitede asla merkezi Linux sunucunun IP adresini gösterme!
    const siteIp = remoteSrv
      ? (remoteSrv.public_ip ?? (actor.role === "admin" ? remoteSrv.host : null))
      : isWindows
        ? null
        : (env.SERVER_PUBLIC_IP ?? null);

    const winSite = winRes.rows[0] ?? null;
    const uid = isWindows ? null : siteUid(dom.domain_name);
    const systemUser = isWindows ? (winSite?.app_pool_name ?? null) : uid !== null ? `sp${uid}` : null;

    const rootBase = isWindows ? "" : domainRootPath(dom.domain_name);
    const linuxDocRoot = !isWindows && dom.directory_path.startsWith(`${rootBase}/`)
      ? `/${dom.directory_path.slice(rootBase.length + 1)}`
      : "/";

    const counts = countsRes.rows[0];
    const showSubscription = !actor.member && (actor.role === "admin" || actor.role === "reseller" || actor.id === dom.user_id);

    return {
      domain_id: dom.id,
      hosting_platform: dom.hosting_platform,
      document_root: isWindows ? (winSite?.physical_path ?? "/wwwroot") : linuxDocRoot,
      server_ip: siteIp,
      system_user: systemUser,
      disk_bytes: typeof diskEntries[0]?.bytes === "number" ? diskEntries[0].bytes : null,
      traffic_bytes: trafficRes.rows[0] ? Number(trafficRes.rows[0].bytes) : null,
      traffic_requests: trafficRes.rows[0] ? Number(trafficRes.rows[0].requests) : null,
      measured_at: new Date().toISOString(),
      counts: {
        dns: counts.dns,
        databases: isWindows ? counts.mssql_databases : counts.databases,
        mail: counts.mail,
        ftp: counts.ftp,
        cron: counts.cron,
        aliases: counts.aliases,
        subdomains: counts.subdomains,
        wordpress: counts.wordpress,
        apps: counts.apps,
        redis: counts.redis,
        backups: backupsList ? backupsList.length : null,
      },
      windows: winSite
        ? {
            site_name: winSite.site_name,
            app_pool_name: winSite.app_pool_name,
            site_kind: winSite.site_kind,
            status: winSite.status,
          }
        : null,
      subscription: showSubscription
        ? {
            owner_id: dom.user_id,
            name: dom.domain_name,
            status: dom.suspended_at ? ("suspended" as const) : ("active" as const),
            plan_name: dom.plan_name,
            owner_username: actor.role === "admin" || actor.role === "reseller" || actor.id === dom.user_id ? dom.owner_username : null,
            renews_at: dom.renews_at,
            disk_used_bytes: acctTotalsRes.rows[0]?.disk_bytes != null ? Number(acctTotalsRes.rows[0].disk_bytes) : null,
            disk_limit_mb: dom.disk_mb,
            traffic_used_bytes: acctTotalsRes.rows[0]?.traffic_bytes != null ? Number(acctTotalsRes.rows[0].traffic_bytes) : null,
            traffic_limit_gb: dom.traffic_gb,
          }
        : null,
    };
  });

  /** Dizini, kaydı ve öneri DNS kayıtlarını açar; alt alan adı da aynı yoldan geçer. */
  const openSite = async (
    reply: FastifyReply,
    {
      userId,
      domain_name,
      dns_provider,
      parentId,
      serverIpOverride,
      cloudflareClient,
    }: {
      userId: number;
      domain_name: string;
      dns_provider: string;
      parentId: number | null;
      serverIpOverride?: string | null;
      cloudflareClient?: CloudflareClient;
    },
  ) => {
    let directoryPath: string;
    try {
      // Gerçek dizin oluşturma — devuser /var/www/vhosts'a sahip, izin var.
      // domainDirectoryPath içindeki hostname regex + kök-dışına-çıkma
      // kontrolü path-traversal'ı reddeder (bkz. lib/domain.ts).
      directoryPath = await createDomainDirectory(domain_name);
    } catch (err) {
      if (err instanceof InvalidDomainError) {
        reply.code(400);
        return { error: err.message };
      }
      throw err;
    }

    try {
      const { rows } = await fastify.pg.query(
        `INSERT INTO domains (user_id, domain_name, directory_path, dns_provider, parent_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, domain_name, directory_path, ssl_status, ssl_expiry, dns_provider, created_at`,
        [userId, domain_name, directoryPath, dns_provider, parentId],
      );

      // İzole siteler yeni domainin dosyalarını okuyamasın.
      if (anyIsolated()) await siteUserCtl("gate", domain_name);

      // Claude-mem hafıza dizinini otomatik oluştur
      const memoryInit = await initializeClaudeMemory(domain_name);

      // Alt alan adının kaydı üst alan adının bölgesine yazılır; kendi bölgesi yoktur.
      const dnsResult = parentId ? { warnings: [] } : await provisionDefaultDns(fastify.pg, rows[0].id, domain_name, serverIpOverride);

      // Formda seçilen DNS otoritesine göre öneri kayıtlarını OTOMATİK devreye alır.
      // Hata olursa domain oluşturmayı ENGELLEMEZ, sonuç dns_deployment alanında görünür.
      let dnsDeployment: unknown = null;
      if (dns_provider === "cloudflare" && cloudflareClient) {
        dnsDeployment = await pushDomainDnsToCloudflare(
          fastify.pg,
          cloudflareClient,
          rows[0].id,
          domain_name,
        );
      } else if (dns_provider === "local") {
        dnsDeployment = await applyDomainLocalDns(fastify.pg, rows[0].id, domain_name);
      }

      reply.code(201);
      return {
        domain: serializeDomain(rows[0]),
        dns_warnings: dnsResult.warnings,
        dns_deployment: dnsDeployment,
        claude_mem: { path: memoryInit.path, initialized: memoryInit.created },
      };
    } catch (err) {
      const pgErr = err as { code?: string };
      if (pgErr.code === "23505") {
        // unique_violation — dizini oluşturduk ama DB satırı zaten varmış.
        // Dizini geride bırakmak zararsız (bir sonraki denemede reuse edilir).
        reply.code(409);
        return { error: "Bu alan adı zaten kayıtlı." };
      }
      throw err;
    }
  };

  /** Yeni alan adının sahibini çözer: müşteri yalnız kendisi, bayi kendisi veya müşterisi, admin herkes. */
  async function resolveDomainTargetOwner(
    actor: NonNullable<import("fastify").FastifyRequest["currentUser"]>,
    requestedUserId: number | null | undefined,
  ): Promise<{ ownerId: number } | { status: number; error: string }> {
    if (!requestedUserId || requestedUserId === actor.id) return { ownerId: actor.id };
    if (actor.role === "customer") {
      return { status: 403, error: "Başka bir hesap adına alan adı ekleyemezsiniz." };
    }
    const { rows } = await fastify.pg.query<{ id: number; role: string; reseller_id: number | null }>(
      "SELECT id, role, reseller_id FROM users WHERE id = $1",
      [requestedUserId],
    );
    if (!rows[0] || rows[0].role === "member") {
      return { status: 404, error: "Hedef hesap bulunamadı." };
    }
    if (actor.role === "reseller" && rows[0].reseller_id !== actor.id) {
      return { status: 404, error: "Hedef hesap bulunamadı." };
    }
    return { ownerId: rows[0].id };
  }

  // --- DNS TXT alan adı sahiplik doğrulaması ---
  fastify.get("/api/domains/verify/policy", async () => ({
    required: await isDomainVerificationRequired(fastify.pg),
  }));

  fastify.put("/api/settings/domain-verification", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const parsed = z.object({ required: z.boolean() }).strict().safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const required = await setDomainVerificationRequired(fastify.pg, parsed.data.required);
    return { required };
  });

  fastify.post("/api/domains/verify/start", async (request, reply) => {
    const actor = request.currentUser!;
    if (actor.member) {
      reply.code(403);
      return { error: "Ekip üyeleri ana alan adı ekleyemez." };
    }
    const body = z
      .object({
        domain_name: z.string().trim().min(1).max(255),
        user_id: z.number().int().positive().nullable().optional(),
      })
      .safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return invalidInput(body.error.issues);
    }
    const target = await resolveDomainTargetOwner(actor, body.data.user_id);
    if ("error" in target) {
      reply.code(target.status);
      return { error: target.error };
    }
    const rightError = await hostingRightProblem(fastify.pg, actor, "domain_create", target.ownerId);
    if (rightError) {
      reply.code(403);
      return { error: rightError };
    }
    try {
      const domainName = validateRootDomainName(body.data.domain_name);
      await assertDomainAvailable(fastify.pg, domainName, target.ownerId);
      request.auditTarget = domainName;
      const challenge = await startDomainVerification(fastify.pg, actor.id, domainName);
      return { challenge };
    } catch (err) {
      if (err instanceof DomainGuardError) {
        reply.code(err.status);
        return { error: err.message };
      }
      throw err;
    }
  });

  fastify.post("/api/domains/verify/check", async (request, reply) => {
    const actor = request.currentUser!;
    if (actor.member) {
      reply.code(403);
      return { error: "Ekip üyeleri ana alan adı doğrulayamaz." };
    }
    const body = z.object({ domain_name: z.string().trim().min(1).max(255) }).safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return invalidInput(body.error.issues);
    }
    try {
      const domainName = validateRootDomainName(body.data.domain_name);
      request.auditTarget = domainName;
      const result = await checkDomainVerification(fastify.pg, actor.id, domainName);
      return result;
    } catch (err) {
      if (err instanceof DomainGuardError) {
        reply.code(err.status);
        return { error: err.message };
      }
      throw err;
    }
  });

  fastify.get("/api/hosting/platforms", async (request, reply) => {
    const actor = request.currentUser!;
    const rawUserId = (request.query as { user_id?: string } | undefined)?.user_id;
    const requestedUserId = rawUserId ? parseIdParam(rawUserId) : null;
    if (rawUserId && requestedUserId === null) {
      reply.code(400);
      return { error: "Geçersiz hedef kullanıcı." };
    }
    const target = await resolveDomainTargetOwner(actor, requestedUserId);
    if ("error" in target) {
      reply.code(target.status);
      return { error: target.error };
    }
    return resolvePlatformOptions(fastify.pg, actor, target.ownerId);
  });

  // Ana alan adı oluşturma: yönetici her zaman; bayi ve müşteri paket yetkisi (allow_domain_create),
  // platform yetkisi, otomatik/manuel sunucu seçimi, kota (aile kilidiyle) ve güvenlik/gasp kontrolleriyle açabilir.
  fastify.post("/api/domains", async (request, reply) => {
    const actor = request.currentUser!;
    if (actor.member) {
      reply.code(403);
      return { error: "Ekip üyeleri ana alan adı ekleyemez. Hesap sahibinden isteyin." };
    }
    const parsed = createDomainInputSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const extraParsed = z
      .object({
        hosting_platform: z.enum(["linux", "windows"]).optional(),
        windows_server_id: z.number().int().positive().nullable().optional().default(null),
        windows_site_kind: z.enum(["static", "aspnet_core", "aspnet_framework", "classic_asp"]).optional().default("static"),
        user_id: z.number().int().positive().nullable().optional().default(null),
      })
      .safeParse(request.body ?? {});
    if (!extraParsed.success) {
      reply.code(400);
      return invalidInput(extraParsed.error.issues);
    }
    const extra = extraParsed.data;
    const target = await resolveDomainTargetOwner(actor, extra.user_id);
    if ("error" in target) {
      reply.code(target.status);
      return { error: target.error };
    }
    const ownerId = target.ownerId;
    const ownerPlan = actor.role === "admin" && ownerId === actor.id ? null : (await accountPlan(fastify.pg, ownerId)).plan;
    const chosenPlatform: "linux" | "windows" =
      extra.hosting_platform ?? (ownerPlan?.default_platform === "windows" ? "windows" : "linux");

    // 1. Paket yetkisi (alan adı ekleme + platform yetkisi + sabit platform kontrolü)
    const createDenied = await hostingRightProblem(fastify.pg, actor, "domain_create", ownerId);
    if (createDenied) {
      reply.code(403);
      return { error: createDenied };
    }
    const platformRight = chosenPlatform === "windows" ? "windows_hosting" : "linux_hosting";
    const platformDenied = await hostingRightProblem(fastify.pg, actor, platformRight, ownerId);
    if (platformDenied) {
      reply.code(403);
      return {
        error:
          chosenPlatform === "windows"
            ? "Hosting paketiniz Windows desteği içermiyor."
            : "Hosting paketiniz Linux desteği içermiyor.",
      };
    }
    if (actor.role !== "admin" && ownerPlan && !ownerPlan.allow_platform_choice && chosenPlatform !== ownerPlan.default_platform) {
      reply.code(403);
      return {
        error:
          ownerPlan.default_platform === "windows"
            ? "Hosting paketiniz yalnızca Windows barındırma için sabitlenmiş."
            : "Hosting paketiniz yalnızca Linux barındırma için sabitlenmiş.",
      };
    }

    // Windows teknoloji yetkisi kontrolü (ASP.NET Core / Framework / Classic ASP)
    if (chosenPlatform === "windows" && actor.role !== "admin") {
      const kindRightMap: Partial<Record<WindowsSiteKind, "aspnet_core" | "aspnet_framework" | "classic_asp">> = {
        aspnet_core: "aspnet_core",
        aspnet_framework: "aspnet_framework",
        classic_asp: "classic_asp",
      };
      const reqTech = kindRightMap[extra.windows_site_kind];
      if (reqTech) {
        const techDenied = await hostingRightProblem(fastify.pg, actor, reqTech, ownerId);
        if (techDenied) {
          reply.code(403);
          return { error: techDenied };
        }
      }
    }

    // 2. DNS yönetimi yetkisi ve müşteri Cloudflare izolasyonu
    let domainName: string;
    try {
      domainName = validateRootDomainName(parsed.data.domain_name);
      await assertDomainAvailable(fastify.pg, domainName, ownerId);
    } catch (err) {
      if (err instanceof DomainGuardError) {
        reply.code(err.status);
        return { error: err.message };
      }
      throw err;
    }
    request.auditTarget = domainName;

    if (actor.role !== "admin" && parsed.data.dns_provider !== "none") {
      const dnsDenied = await hostingRightProblem(fastify.pg, actor, "dns", ownerId);
      if (dnsDenied) {
        reply.code(403);
        return { error: "Hosting paketinizde DNS yönetimi kapalı. DNS için 'Başka bir yerde' seçeneğini kullanın." };
      }
    }

    let cloudflareClient: CloudflareClient | undefined;
    if (parsed.data.dns_provider === "cloudflare") {
      const cf = await resolveCloudflareForActor(fastify.pg, actor, domainName);
      if (actor.role !== "admin" && !cf.configured) {
        reply.code(409);
        return { error: cf.reason ?? "Kendi Cloudflare API anahtarınız tanımlı değil." };
      }
      cloudflareClient = cf.client;
    }

    // 3. Windows Hosting sunucu seçimi (otomatik en uygun sunucu veya izinli manuel seçim)
    let selectedWindowsServer: ServerWithLoad | null = null;
    if (chosenPlatform === "windows") {
      const resolved = await resolveTargetWindowsServer(fastify.pg, actor, ownerId, extra.windows_server_id);
      if ("error" in resolved) {
        reply.code(resolved.status);
        return { error: resolved.error };
      }
      selectedWindowsServer = resolved.server;
    }

    // 4. DNS TXT sahiplik doğrulaması (yönetici politikası açıksa müşteri/bayi için zorunlu)
    if (actor.role !== "admin" && (await isDomainVerificationRequired(fastify.pg))) {
      const ok = await hasValidDomainVerification(fastify.pg, actor.id, domainName);
      if (!ok) {
        const challenge = await startDomainVerification(fastify.pg, actor.id, domainName);
        reply.code(412);
        return {
          error: "Bu alan adını eklemek için önce DNS TXT sahiplik doğrulamasını tamamlayın.",
          verification_required: true,
          challenge,
        };
      }
    }

    // 5. Eşzamanlı istek kilidi + paket / üst bayi kotası + lisans hakkı + atomik Windows provisioning
    return withFamilyLock(fastify.pg, ownerId, async () => {
      if (actor.role !== "admin") {
        const quotaError = await checkFamilyQuota(fastify.pg, ownerId, "domains", 1);
        if (quotaError) {
          reply.code(409);
          return { error: quotaError };
        }
        if (chosenPlatform === "windows") {
          const winQuotaError = await checkFamilyQuota(fastify.pg, ownerId, "windows_sites", 1);
          if (winQuotaError) {
            reply.code(409);
            return { error: winQuotaError };
          }
        }
      }
      const full = await requireRoom(fastify.pg, "domains");
      if (full) {
        reply.code(409);
        return { error: full };
      }
      // Kilit içinde son çakışma kontrolü (eşzamanlı aynı ad isteği)
      try {
        await assertDomainAvailable(fastify.pg, domainName, ownerId);
      } catch (err) {
        if (err instanceof DomainGuardError) {
          reply.code(err.status);
          return { error: err.message };
        }
        throw err;
      }

      // Kilit içinde Windows sunucu kapasitesini son kez doğrula
      if (chosenPlatform === "windows") {
        const recheck = await resolveTargetWindowsServer(fastify.pg, actor, ownerId, extra.windows_server_id ?? selectedWindowsServer?.id);
        if ("error" in recheck) {
          reply.code(recheck.status);
          return { error: recheck.error };
        }
        selectedWindowsServer = recheck.server;
      }

      const created = await openSite(reply, {
        userId: ownerId,
        domain_name: domainName,
        dns_provider: parsed.data.dns_provider,
        parentId: null,
        serverIpOverride: selectedWindowsServer?.public_ip,
        cloudflareClient,
      });
      if (reply.statusCode === 201) {
        await consumeDomainVerification(fastify.pg, actor.id, domainName).catch(() => undefined);
      }
      if (
        chosenPlatform === "windows" &&
        selectedWindowsServer &&
        created &&
        typeof created === "object" &&
        "domain" in created &&
        created.domain &&
        typeof created.domain === "object" &&
        "id" in created.domain
      ) {
        const domId = (created.domain as { id: number }).id;
        await fastify.pg.query(
          "UPDATE domains SET hosting_platform = 'windows', windows_server_id = $2 WHERE id = $1",
          [domId, selectedWindowsServer.id],
        );
        try {
          const provisioning = await provisionWindowsDomainOnAgent(fastify.pg, {
            domainId: domId,
            domainName,
            ownerId,
            server: selectedWindowsServer,
            siteKind: extra.windows_site_kind,
            https: false,
          });
          (created.domain as Record<string, unknown>).hosting_platform = "windows";
          (created.domain as Record<string, unknown>).windows_server_id = selectedWindowsServer.id;
          (created as Record<string, unknown>).windows_provisioning = provisioning;
        } catch (provErr) {
          // Atomik geri alma: IIS kurulumu başarısızsa veritabanı, dizin ve DNS kayıtlarını tamamen temizle!
          await deleteDomain(fastify.pg, { id: domId, domain_name: domainName }, request.log).catch((rbErr: unknown) => {
            request.log.error({ err: rbErr, domain: domainName }, "Windows provisioning geri alma hatası");
          });
          const status = (provErr as { status?: number }).status ?? 502;
          reply.code(status >= 400 && status < 600 ? status : 502);
          return {
            error: (provErr as Error).message || "Windows hosting oluşturulamadı; tüm işlemler güvenli biçimde geri alındı.",
            rolled_back: true,
          };
        }
      }
      return created;
    });
  });

  fastify.post("/api/domains/:id/subdomains", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const parent = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!parent) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    const parsed = z.object({ label: z.string().trim().toLowerCase().regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)?$/, "Yalnız harf, rakam ve tire kullanın; örneğin blog.") }).safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const name = `${parsed.data.label}.${parent.domain_name.toLowerCase()}`;
    // Panel bu adları kendisi kullanır; site açılsaydı posta veya webmail kapanırdı.
    if (/^(www|mail|webmail|ftp|autoconfig|autodiscover|ns\d*|mta-sts|_.*)$/.test(parsed.data.label)) {
      reply.code(409);
      return { error: `${name} panelin kendi hizmetleri için ayrılmış. Başka bir ad seçin.` };
    }
    const { rows } = await fastify.pg.query<{ user_id: number; dns_provider: string; parent_id: number | null; hosting_platform: string }>("SELECT user_id, dns_provider, parent_id, hosting_platform FROM domains WHERE id = $1", [parent.id]);
    if (rows[0].hosting_platform === "windows") {
      return reply.code(409).send({ error: "Windows barındırmada alt alan adı oluşturma henüz desteklenmiyor." });
    }
    if (rows[0].parent_id !== null) {
      reply.code(409);
      return { error: "Alt alan adını ana alan adının sayfasından ekleyin." };
    }
    const subDenied = await hostingRightProblem(fastify.pg, request.currentUser!, "subdomains", rows[0].user_id);
    if (subDenied) {
      reply.code(403);
      return { error: subDenied };
    }
    try {
      await assertDomainAvailable(fastify.pg, name, rows[0].user_id, { ownDomain: parent.domain_name });
    } catch (err) {
      if (err instanceof DomainGuardError) {
        reply.code(err.status);
        return { error: err.message };
      }
      throw err;
    }
    return withFamilyLock(fastify.pg, rows[0].user_id, async () => {
      if (request.currentUser!.role !== "admin") {
        const quotaError = await checkFamilyQuota(fastify.pg, rows[0].user_id, "subdomains", 1);
        if (quotaError) {
          reply.code(409);
          return { error: quotaError };
        }
      }
      const opened = await openSite(reply, { userId: rows[0].user_id, domain_name: name, dns_provider: "none", parentId: parent.id });
      if (reply.statusCode !== 201) return opened;
      // Kayıt üst alan adının DNS'ine, o sayfadaki düğmeyle aynı uçtan eklenir (Cloudflare veya bu sunucu).
      let dns: { added: boolean; error?: string } = { added: false, error: "Sunucunun genel IP adresi tanımlı değil." };
      if (env.SERVER_PUBLIC_IP) {
        const { "content-length": _length, "content-type": _type, "transfer-encoding": _encoding, ...headers } = request.headers;
        const response = await fastify.inject({
          method: "POST",
          url: `/api/domains/${parent.id}/dns`,
          headers: headers as Record<string, string>,
          payload: { record_type: "A", name: parsed.data.label, content: env.SERVER_PUBLIC_IP, ttl: 300 },
        });
        dns = response.statusCode < 300 ? { added: true } : { added: false, error: (response.json() as { error?: string }).error ?? "DNS kaydı eklenemedi." };
        if (dns.added && rows[0].dns_provider === "local") await applyDomainLocalDns(fastify.pg, parent.id, parent.domain_name);
      }
      return { ...(opened as object), dns };
    });
  });

  // Silme önizlemesi: silinecek tüm verileri (dosya boyutu, DB, posta, FTP, cron, alt alan adı, alias, yedek, uygulama) döner.
  fastify.get("/api/domains/:id/delete-preview", async (request, reply) => {
    const actor = request.currentUser!;
    if (actor.member) {
      reply.code(403);
      return { error: "Ekip üyeleri alan adı silemez." };
    }
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) {
      reply.code(400);
      return { error: "Geçersiz alan adı numarası." };
    }
    const owned = await getOwnedDomain(fastify.pg, id, actor.id, actor.role);
    if (!owned) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    const { rows: metaRows } = await fastify.pg.query<{ user_id: number; parent_id: number | null }>(
      "SELECT user_id, parent_id FROM domains WHERE id = $1",
      [id],
    );
    const isSubdomain = metaRows[0].parent_id !== null;
    if (actor.role !== "admin") {
      const denied = await hostingRightProblem(
        fastify.pg,
        actor,
        isSubdomain ? "subdomains" : "domain_delete",
        metaRows[0].user_id,
      );
      if (denied) {
        reply.code(403);
        return { error: denied };
      }
    }
    const [{ rows: counts }, usage, backups] = await Promise.all([
      fastify.pg.query<{
        subdomains: number;
        aliases: number;
        databases: number;
        mail: number;
        ftp: number;
        cron: number;
        apps: number;
        windows_sites: number;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM domains WHERE parent_id = $1) AS subdomains,
           (SELECT COUNT(*)::int FROM domain_aliases WHERE domain_id = $1) AS aliases,
           (SELECT COUNT(*)::int FROM panel_databases WHERE domain_id = $1) AS databases,
           (SELECT COUNT(*)::int FROM mail_accounts WHERE domain_id = $1) AS mail,
           (SELECT COUNT(*)::int FROM ftp_accounts WHERE domain_id = $1) AS ftp,
           (SELECT COUNT(*)::int FROM cron_jobs WHERE domain_id = $1) AS cron,
           (SELECT COUNT(*)::int FROM apps WHERE domain_id = $1) AS apps,
           (SELECT COUNT(*)::int FROM windows_sites WHERE domain_id = $1) AS windows_sites`,
        [id],
      ),
      domainsDiskUsage([owned.domain_name], { refresh: false }).catch(() => []),
      localTarget.list(owned.domain_name).catch(() => []),
    ]);
    return {
      domain_name: owned.domain_name,
      is_subdomain: isSubdomain,
      disk_bytes: usage[0]?.bytes ?? null,
      counts: { ...counts[0], backups: backups.length },
    };
  });

  fastify.delete("/api/domains/:id", async (request, reply) => {
    const actor = request.currentUser!;
    if (actor.member) {
      reply.code(403);
      return { error: "Ekip üyeleri alan adı silemez." };
    }
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) {
      reply.code(400);
      return { error: "Geçersiz alan adı numarası." };
    }
    const owned = await getOwnedDomain(fastify.pg, id, actor.id, actor.role);
    if (!owned) {
      reply.code(actor.role === "admin" ? 404 : 403);
      return { error: actor.role === "admin" ? "Alan adı bulunamadı." : "Bu alan adı üzerinde silme yetkiniz yok." };
    }
    const { rows: meta } = await fastify.pg.query<{ user_id: number; parent_id: number | null }>(
      "SELECT user_id, parent_id FROM domains WHERE id = $1",
      [id],
    );
    const isSubdomain = meta[0]?.parent_id !== null;
    if (actor.role !== "admin") {
      const denied = await hostingRightProblem(
        fastify.pg,
        actor,
        isSubdomain ? "subdomains" : "domain_delete",
        meta[0].user_id,
      );
      if (denied) {
        reply.code(403);
        return { error: denied };
      }
      // Yönetici uygulaması bağlıysa müşteri alan adını silemez.
      const { rowCount: adminApps } = await fastify.pg.query(
        "SELECT 1 FROM apps WHERE domain_id = $1 AND user_id IS NULL LIMIT 1",
        [id],
      );
      if (adminApps) {
        reply.code(409);
        return { error: "Bu alan adına yöneticiye ait bir uygulama bağlı; silmek için yöneticinizle görüşün." };
      }
      // Bağlı alt alan adları varken ana alan adını silerek alt alan adlarını öksüz bırakma.
      const { rowCount: children } = await fastify.pg.query("SELECT 1 FROM domains WHERE parent_id = $1 LIMIT 1", [id]);
      if (children) {
        reply.code(409);
        return { error: "Önce bu alan adına bağlı alt alan adlarını silin." };
      }
    }

    const confirmation = (request.body as { confirm?: unknown } | undefined)?.confirm;
    if (typeof confirmation !== "string") {
      reply.code(400);
      return { error: "Silme işlemi için alan adını confirm alanında gönderin." };
    }
    if (confirmation !== owned.domain_name) {
      reply.code(400);
      return { error: "Alan adı doğrulanmadı. Silme işlemi yapılmadı." };
    }

    const { code, ...result } = await deleteDomain(fastify.pg, owned, request.log);
    reply.code(code);
    return result;
  });

  fastify.post("/api/domains/:id/nginx-config", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) {
      reply.code(400);
      return { error: "Geçersiz alan adı numarası." };
    }

    const owned = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!owned) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }

    const { domain_name, directory_path } = owned;
    if (isPublishPaused(domain_name)) {
      reply.code(409);
      return { error: "Yayın durdurulmuş. Önce yayını devam ettirin, sonra config üretin." };
    }
    const runtime = await readRuntime(fastify.pg, id);
    const sharedBefore = usesSharedPhp(domain_name);
    if (runtime.runtime_type === "php") {
      try {
        await ensureIsolatedForPhp(fastify.pg, id, domain_name);
      } catch (err) {
        if (!(err instanceof IsolationError)) throw err;
        reply.code(err.status);
        return { error: err.message };
      }
    }
    // ops/generated/<domain>.conf'a yazar, ardından dar kapsamlı sudo kuralıyla
    // ops/scripts/deploy-vhost.sh'i çalıştırıp /etc/nginx/conf.d'ye uygulamayı
    // dener (nginx -t + reload script içinde). Sudo yapılandırılı değilse veya
    // script başarısız olursa `applied:false` + `apply_error` ile bildirilir;
    // config üretimi yine de tamamlanmış sayılır.
    const { path: confPath, content, https } = await renderVhostConfig(
      domain_name,
      directory_path,
      runtime,
    );
    const apply = await applyNginxConfig(domain_name);
    if (sharedBefore && !usesSharedPhp(domain_name)) {
      await releaseSharedPool().catch((err: Error) => request.log.warn({ err }, "ortak PHP havuzu yenilenemedi"));
    }

    return {
      ok: true,
      generated_path: confPath,
      nginx_deployed: isNginxDeployed(domain_name),
      applied: apply.applied,
      apply_error: apply.error,
      // Sertifikasi olan domainlerde HTTPS blogu KORUNARAK uretildi. Bu alan
      // olmadan arayuz "config yenilendi" der ama HTTPS'in ayakta kalip
      // kalmadigini soyleyemezdi.
      https,
      content,
    };
  });

  // --- Yayını durdur / devam ettir ---
  // Siteyi SİLMEZ: nginx vhost'u 503 "yayın durduruldu" sayfasına çevrilir,
  // dosyalar/DB/posta/DNS/sertifika yerinde kalır (bkz. ops/scripts/pause-vhost.sh).
  // Sahiplik kontrolü diğer /api/domains/:id/* yolları gibi getOwnedDomain ile.
  for (const action of ["pause", "resume"] as const) {
    fastify.post(`/api/domains/:id/publish/${action}`, async (request, reply) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) {
        reply.code(400);
        return { error: "Geçersiz alan adı numarası." };
      }
      const owned = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
      if (!owned) {
        reply.code(404);
        return { error: "Alan adı bulunamadı." };
      }
      const paused = isPublishPaused(owned.domain_name);
      if (action === "pause" && paused) {
        reply.code(409);
        return { error: "Yayın zaten durdurulmuş." };
      }
      if (action === "resume" && !paused) {
        reply.code(409);
        return { error: "Yayın zaten açık." };
      }
      const { rows: held } = await fastify.pg.query("SELECT 1 FROM domains WHERE id = $1 AND (suspend_paused OR account_suspended(user_id, 'web') = 'closed')", [id]);
      if (action === "resume" && held[0]) {
        reply.code(409);
        return { error: "Abonelik askıda olduğu için yayın durduruldu. Yayını açmak için önce hesabın askısını kaldırın." };
      }
      const { rows: limited } = await fastify.pg.query("SELECT 1 FROM domains WHERE id = $1 AND traffic_paused", [id]);
      if (action === "resume" && limited[0]) {
        reply.code(409);
        return { error: "Aylık trafik sınırı dolduğu için yayın durduruldu. Yeni ayda veya paket yükseltilince kendiliğinden açılır." };
      }
      if (action === "pause" && !isNginxDeployed(owned.domain_name)) {
        reply.code(409);
        return { error: "Alan adı şu an Nginx'te yayında değil, durdurulacak bir şey yok." };
      }
      try {
        await execFileAsync("sudo", rootArgs("pause-vhost.sh", owned.domain_name, action), { timeout: 20_000 });
      } catch (err) {
        const message =
          err && typeof err === "object" && "stderr" in err && (err as { stderr?: string }).stderr
            ? (err as { stderr: string }).stderr.trim()
            : (err as Error).message;
        reply.code(500);
        return { error: `İşlem uygulanamadı: ${message}` };
      }
      await syncDomain(fastify.pg, owned.domain_name);
      return { ok: true, publish_paused: isPublishPaused(owned.domain_name) };
    });
  }

  // --- Domain başına müşteri girişi (madde 8) ---
  // Admin bu domain için ayrı, ana panelden bağımsız bir giriş açar/günceller.
  // Domain zaten bir müşteri hesabına bağlıysa o hesap güncellenir (yeni hesap
  // açılmaz) — aksi halde domain'in eski müşteri hesabı öksüz kalırdı.
  const customerAccountSchema = z.object({
    username: z.string().trim().min(3).max(100),
    email: z.string().trim().email().max(255),
    password: passwordField.optional(),
  });

  fastify.post(
    "/api/domains/:id/customer-account",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) {
        reply.code(400);
        return { error: "Geçersiz alan adı numarası." };
      }
      // Admin rolüyle çağrıldığı için domain'in kimin üstünde olduğuna
      // bakılmaksızın bulunur (bkz. getOwnedDomain role="admin" dalı).
      const domain = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, "admin");
      if (!domain) {
        reply.code(404);
        return { error: "Alan adı bulunamadı." };
      }

      const parsed = customerAccountSchema.safeParse(request.body);
      if (!parsed.success) {
        reply.code(400);
        return invalidInput(parsed.error.issues);
      }
      const { username, email } = parsed.data;
      if (email === env.OWNER_EMAIL) {
        reply.code(400);
        return { error: "Bu e-posta yönetici hesabına ait, müşteri hesabında kullanılamaz." };
      }
      const password = parsed.data.password ?? generateDbPassword();
      const passwordHash = await hashPassword(password);

      const { rows: ownerRows } = await fastify.pg.query(
        "SELECT u.id, u.role FROM domains d JOIN users u ON u.id = d.user_id WHERE d.id = $1",
        [id],
      );
      const currentOwner = ownerRows[0] as { id: number; role: Role } | undefined;

      try {
        if (currentOwner && currentOwner.role === "customer") {
          // Domain zaten bir müşteri hesabına bağlı — o hesabı güncelle.
          const conflict = await fastify.pg.query(
            "SELECT id FROM users WHERE (email = $1 OR username = $2) AND id <> $3",
            [email, username, currentOwner.id],
          );
          if (conflict.rows.length > 0) {
            reply.code(409);
            return { error: "Bu e-posta veya kullanıcı adı başka bir hesapta kullanılıyor." };
          }
          await fastify.pg.query(
            "UPDATE users SET username = $1, email = $2, password_hash = $3 WHERE id = $4",
            [username, email, passwordHash, currentOwner.id],
          );
          // Parola değişti: eski parolayla açılmış oturumlar ve anahtarlar da kapanmalı.
          await destroyUserSessions(fastify.pg, currentOwner.id);
          await deleteAllApiKeys(fastify.pg, currentOwner.id);
          reply.code(200);
          return { user: { id: currentOwner.id, username, email, role: "customer" }, password };
        }

        const conflict = await fastify.pg.query(
          "SELECT id FROM users WHERE email = $1 OR username = $2",
          [email, username],
        );
        if (conflict.rows.length > 0) {
          reply.code(409);
          return { error: "Bu e-posta veya kullanıcı adı zaten kayıtlı." };
        }
        const { rows: created } = await fastify.pg.query(
          "INSERT INTO users (username, email, password_hash, role) VALUES ($1, $2, $3, 'customer') RETURNING id",
          [username, email, passwordHash],
        );
        const customerId = created[0].id as number;
        await fastify.pg.query("UPDATE domains SET user_id = $1 WHERE id = $2", [customerId, id]);
        reply.code(201);
        return { user: { id: customerId, username, email, role: "customer" }, password };
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr.code === "23505") {
          reply.code(409);
          return { error: "Bu e-posta veya kullanıcı adı zaten kayıtlı." };
        }
        throw err;
      }
    },
  );

  // Telefonunu ve kurtarma kodlarını kaybeden müşteri için.
  fastify.post(
    "/api/domains/:id/customer-account/reset-two-factor",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      const id = parseIdParam((request.params as { id: string }).id);
      const { rows } = await fastify.pg.query(
        `SELECT u.id, u.email FROM domains d JOIN users u ON u.id = d.user_id
          WHERE d.id = $1 AND u.role = 'customer' AND u.totp_enabled_at IS NOT NULL`,
        [id],
      );
      if (!rows[0]) {
        reply.code(404);
        return { error: "Bu alan adının müşterisinde iki adımlı giriş açık değil." };
      }
      await disableTwoFactor(fastify.pg, rows[0].id);
      await destroyUserSessions(fastify.pg, rows[0].id);
      // Müşterinin kendi hesap geçmişinde de görünsün.
      await recordAuth(fastify, request, "2fa.reset", { actor: request.currentUser!.email, userId: rows[0].id });
      return { ok: true };
    },
  );

  fastify.delete(
    "/api/domains/:id/customer-account",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      const id = parseIdParam((request.params as { id: string }).id);
      if (id === null) {
        reply.code(400);
        return { error: "Geçersiz alan adı numarası." };
      }
      const domain = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, "admin");
      if (!domain) {
        reply.code(404);
        return { error: "Alan adı bulunamadı." };
      }
      const { rows: ownerRows } = await fastify.pg.query(
        "SELECT u.id, u.role FROM domains d JOIN users u ON u.id = d.user_id WHERE d.id = $1",
        [id],
      );
      const currentOwner = ownerRows[0] as { id: number; role: Role } | undefined;
      if (!currentOwner || currentOwner.role !== "customer") {
        reply.code(404);
        return { error: "Bu alan adı için tanımlı bir müşteri hesabı yok." };
      }
      // Önce domain yöneticiye devredilir. Hesap ancak başka domaini kalmadıysa
      // silinir: domains.user_id CASCADE olduğu için diğer domainler de giderdi.
      const client = await fastify.pg.connect();
      try {
        await client.query("BEGIN");
        // Kilit: bu sırada hesaba yeni bir domain bağlanamaz.
        await client.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [currentOwner.id]);
        await client.query("UPDATE domains SET user_id = $1 WHERE id = $2", [request.currentUser!.id, id]);
        const { rowCount } = await client.query(
          "DELETE FROM users WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM domains WHERE user_id = $1)",
          [currentOwner.id],
        );
        await client.query("COMMIT");
        return { ok: true, account_kept: !rowCount };
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
  );
};

export default domainsRoutes;
