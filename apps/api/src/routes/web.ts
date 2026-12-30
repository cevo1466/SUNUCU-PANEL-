import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { domainRootPath, getOwnedDomain, isNginxDeployed, isPublishPaused, parseIdParam } from "../lib/domain.js";
import { IsolationError } from "../lib/isolation.js";
import { applyNginxConfig } from "../lib/nginx-apply.js";
import { httpsIsLive, renderVhostConfig } from "../lib/nginxTemplate.js";
import { assertDomainAvailable, DomainGuardError } from "../lib/domain-guard.js";
import { checkFamilyQuota, hostingRightProblem, withFamilyLock } from "../lib/hosting-rights.js";
import { RootError, runRoot } from "../lib/root.js";
import { discoverPhpVersions, readRuntime } from "../lib/runtime.js";
import { certificateCovers, servedCertificate } from "../lib/served-cert.js";
import { isIsolated, sitePhpVersion, SiteUserError, siteUserCtl } from "../lib/site-user.js";
import { changeSite, defaultPhp, PHP_SUPPORT, phpLimits, phpStatus, readSite, WebHostingError } from "../lib/web-hosting.js";
import { documentRootSchema, parseWebSettings, webSettingsSchema } from "../lib/web-settings.js";
import { invalidInput } from "../lib/validation.js";

const changeSchema = z
  .object({ ...webSettingsSchema.partial().shape, php_version: z.string().regex(/^\d\.\d$/), document_root: documentRootSchema })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, "Değişiklik yok.");
const aliasSchema = z.object({
  name: z.string().trim().toLowerCase().max(253).regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/, "Alan adı ornek.com biçiminde olmalı."),
  kind: z.enum(["alias", "redirect"]).default("alias"),
});

/** Site ayarları: PHP, Apache, yönlendirme, ek adlar, hata sayfaları ve site klasörü. */
const webRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);

  const owned = async (request: FastifyRequest) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) throw new WebHostingError("Geçersiz alan adı numarası.", 400);
    const domain = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!domain) throw new WebHostingError("Alan adı bulunamadı.", 404);
    return domain;
  };
  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof WebHostingError || error instanceof IsolationError) return reply.code(error.status).send({ error: error.message });
    if (error instanceof SiteUserError || error instanceof RootError) return reply.code(409).send({ error: error.message });
    throw error;
  });

  fastify.get("/api/domains/:id/web", async (request) => {
    const domain = await owned(request);
    const site = await readSite(fastify.pg, domain.id);
    const [installed, limits, cert, { rows: aliases }, { rows: subdomains }] = await Promise.all([
      discoverPhpVersions(),
      phpLimits(fastify.pg, site.user_id),
      httpsIsLive(domain.domain_name) ? servedCertificate(domain.domain_name) : null,
      fastify.pg.query<{ id: number; name: string; kind: string; created_at: Date }>("SELECT id, name, kind, created_at FROM domain_aliases WHERE domain_id = $1 ORDER BY name", [domain.id]),
      fastify.pg.query<{ id: number; domain_name: string }>("SELECT id, domain_name FROM domains WHERE parent_id = $1 ORDER BY domain_name", [domain.id]),
    ]);
    const root = domainRootPath(domain.domain_name);
    return {
      domain: domain.domain_name,
      runtime_type: site.runtime_type,
      settings: parseWebSettings(site.web_settings),
      document_root: site.directory_path.startsWith(`${root}/`) ? site.directory_path.slice(root.length + 1) : "",
      published: isNginxDeployed(domain.domain_name),
      paused: isPublishPaused(domain.domain_name),
      https: httpsIsLive(domain.domain_name),
      isolated: isIsolated(domain.domain_name),
      php: {
        // Kayıtlı sürüm ile gerçekte çalışan sürüm ayrı gösterilir: v2 kurulumlarında farklı olabilir.
        recorded: site.php_version,
        actual: site.runtime_type === "php" ? sitePhpVersion(domain.domain_name) : null,
        plan_default: await defaultPhp(fastify.pg, site.user_id),
        limits,
        versions: installed.map((name) => ({ name, ...PHP_SUPPORT[name], eol: PHP_SUPPORT[name] ? new Date(`${PHP_SUPPORT[name].security}T23:59:59Z`) < new Date() : null })),
      },
      certificate: cert,
      aliases: aliases.map((alias) => ({ ...alias, https: cert ? certificateCovers(cert.names, alias.name) : false })),
      www_covered: cert ? certificateCovers(cert.names, `www.${domain.domain_name}`) : false,
      subdomains,
    };
  });

  fastify.put("/api/domains/:id/web", async (request, reply) => {
    const domain = await owned(request);
    const parsed = changeSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { php_version, document_root, ...web } = parsed.data;
    const site = await readSite(fastify.pg, domain.id);
    if (php_version && site.runtime_type !== "php") throw new WebHostingError("Bu site PHP ile çalışmıyor. Önce yayın türünü PHP yapın.");
    if (web.canonical === "www" && httpsIsLive(domain.domain_name)) {
      const cert = await servedCertificate(domain.domain_name);
      if (!cert || !certificateCovers(cert.names, `www.${domain.domain_name}`)) {
        throw new WebHostingError(`Yayındaki sertifika www.${domain.domain_name} adını kapsamıyor. Önce www için DNS kaydını ekleyip sertifikayı yenileyin.`);
      }
    }
    const result = await changeSite(
      fastify.pg,
      domain.id,
      {
        // Şema varsayılanları yalnız gerçekten gönderilen alanlar için geçerlidir.
        web: Object.fromEntries(Object.entries(web).filter(([key]) => key in (request.body as object))),
        ...(document_root !== undefined && { document_root }),
        ...(php_version && { runtime: { runtime_type: "php" as const, php_version, proxy_port: null } }),
      },
      { admin: request.currentUser!.role === "admin" },
    );
    return { ok: true, ...result };
  });

  /** Havuzun içinden okunan gerçek sürüm ve ayarlar; kayıtla karşılaştırmak için. */
  fastify.get("/api/domains/:id/php/actual", async (request) => {
    const domain = await owned(request);
    const site = await readSite(fastify.pg, domain.id);
    if (site.runtime_type !== "php") throw new WebHostingError("Bu site PHP ile çalışmıyor.");
    if (!isIsolated(domain.domain_name)) throw new WebHostingError("Site ortak PHP kullanıcısıyla çalıştığı için ayarları ayrı okunamıyor.");
    const text = await siteUserCtl("php-probe", domain.domain_name);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new WebHostingError("PHP havuzu ayarları bildirmedi.");
    }
  });

  const republish = async (id: number, name: string, directory: string): Promise<string | null> => {
    if (!isNginxDeployed(name) || isPublishPaused(name)) return null;
    await renderVhostConfig(name, directory, await readRuntime(fastify.pg, id));
    const result = await applyNginxConfig(name);
    return result.applied ? null : (result.error ?? "Nginx ayarı uygulanamadı.");
  };

  fastify.post("/api/domains/:id/aliases", async (request, reply) => {
    const domain = await owned(request);
    const parsed = aliasSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    const { name, kind } = parsed.data;
    const site = await readSite(fastify.pg, domain.id);
    const aliasDenied = await hostingRightProblem(fastify.pg, request.currentUser!, "aliases", site.user_id);
    if (aliasDenied) throw new WebHostingError(aliasDenied, 403);
    if (name === domain.domain_name || name === `www.${domain.domain_name}`) {
      throw new WebHostingError(`${name} bu sunucuda zaten kullanılıyor.`);
    }
    try {
      await assertDomainAvailable(fastify.pg, name, site.user_id, { ownDomain: domain.domain_name });
    } catch (err) {
      if (err instanceof DomainGuardError) throw new WebHostingError(err.message, err.status);
      throw err;
    }
    return withFamilyLock(fastify.pg, site.user_id, async () => {
      if (request.currentUser!.role !== "admin") {
        const quotaError = await checkFamilyQuota(fastify.pg, site.user_id, "aliases", 1);
        if (quotaError) throw new WebHostingError(quotaError, 409);
      }
      const { rows } = await fastify.pg
        .query<{ id: number }>("INSERT INTO domain_aliases (domain_id, name, kind) VALUES ($1, $2, $3) RETURNING id, name, kind", [domain.id, name, kind])
        .catch((err: { code?: string }) => {
          if (err.code === "23505") throw new WebHostingError(`${name} bu sunucuda zaten kullanılıyor.`);
          throw err;
        });
      const error = await republish(domain.id, domain.domain_name, domain.directory_path);
      if (error) {
        await fastify.pg.query("DELETE FROM domain_aliases WHERE id = $1", [rows[0].id]);
        await republish(domain.id, domain.domain_name, domain.directory_path);
        throw new WebHostingError(`Ek ad yayına alınamadı, geri alındı: ${error}`, 500);
      }
      reply.code(201);
      return { alias: rows[0], dns_hint: `${name} için A kaydını bu sunucuya yönlendirin. HTTPS, sertifika yenilenince açılır.` };
    });
  });

  fastify.delete("/api/domains/:id/aliases/:aliasId", async (request) => {
    const domain = await owned(request);
    const site = await readSite(fastify.pg, domain.id);
    const aliasDenied = await hostingRightProblem(fastify.pg, request.currentUser!, "aliases", site.user_id);
    if (aliasDenied) throw new WebHostingError(aliasDenied, 403);
    const aliasId = parseIdParam((request.params as { aliasId: string }).aliasId);
    const { rows } = await fastify.pg.query<{ name: string; kind: string }>("DELETE FROM domain_aliases WHERE id = $1 AND domain_id = $2 RETURNING name, kind", [aliasId, domain.id]);
    if (!rows[0]) throw new WebHostingError("Ek ad bulunamadı.", 404);
    const error = await republish(domain.id, domain.domain_name, domain.directory_path);
    if (error) {
      await fastify.pg.query("INSERT INTO domain_aliases (domain_id, name, kind) VALUES ($1, $2, $3)", [domain.id, rows[0].name, rows[0].kind]);
      throw new WebHostingError(`Ek ad kaldırılamadı: ${error}`, 500);
    }
    return { ok: true };
  });

  // --- Sunucu genelinde PHP (yönetici) ---
  fastify.get("/api/php", { preHandler: fastify.requireAdmin }, async () => {
    const status = await phpStatus();
    return { ...status, versions: status.versions.map((version) => ({ ...version, support: PHP_SUPPORT[version.name] ?? null })) };
  });
  const versionParam = (request: FastifyRequest) => {
    const { version } = request.params as { version: string };
    if (!/^\d\.\d$/.test(version)) throw new WebHostingError("Geçersiz PHP sürümü.", 400);
    return version.replace(".", "");
  };
  const toggle = z.object({ enabled: z.boolean() });
  fastify.put("/api/php/:version", { preHandler: fastify.requireAdmin }, async (request) => {
    const { enabled } = toggle.parse(request.body);
    return JSON.parse(await runRoot(["php-ctl.py", "version", versionParam(request), enabled ? "on" : "off"])) as unknown;
  });
  fastify.put("/api/php/:version/extensions/:name", { preHandler: fastify.requireAdmin }, async (request) => {
    const { name } = request.params as { name: string };
    if (!/^[a-z0-9_]{1,30}$/.test(name)) throw new WebHostingError("Geçersiz eklenti adı.", 400);
    const { enabled } = toggle.parse(request.body);
    return JSON.parse(await runRoot(["php-ctl.py", "extension", versionParam(request), name, enabled ? "on" : "off"], undefined, 600_000)) as unknown;
  });
};

export default webRoutes;
