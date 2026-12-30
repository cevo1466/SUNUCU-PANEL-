import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError } from "../lib/apps.js";
import { createDatabase, dropDatabase, suggestDbName, type PanelDatabaseRow } from "../lib/databases.js";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { checkFamilyQuota, hostingRightProblem, withFamilyLock } from "../lib/hosting-rights.js";
import { RootError } from "../lib/root.js";
import { discoverPhpVersions, readRuntime } from "../lib/runtime.js";
import { invalidInput } from "../lib/validation.js";
import * as wp from "../lib/wp-center.js";

const slug = z.string().regex(/^[\w.-]{1,200}$/);
const pluginAction = z.object({ slug, action: z.enum(["activate", "deactivate", "delete"]) });
const themeAction = z.object({ slug, action: z.enum(["activate", "delete"]) });
const cloneInput = z.object({ domain_id: z.number().int().positive(), staging: z.boolean().default(true) });
const bulkInput = z.object({ site_ids: z.array(z.number().int().positive()).min(1).max(100), action: z.enum(["refresh", "update", "maintenance_on", "maintenance_off"]) });

const wordpressCenterRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);
  const onError = (err: unknown) => fastify.log.error({ err }, "WordPress işi tamamlanamadı");

  const failed = (reply: FastifyReply, err: unknown) => {
    if (err instanceof z.ZodError) {
      reply.code(400);
      return invalidInput(err.issues);
    }
    if (!(err instanceof AppError) && !(err instanceof RootError)) throw err;
    reply.code(err instanceof AppError ? err.status : 409);
    return { error: err.message };
  };
  const guarded = (handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await handler(request, reply);
    } catch (err) {
      return failed(reply, err);
    }
  };
  const domainOf = async (request: FastifyRequest, id: number | null) => {
    const found = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!found) throw new AppError(404, "Alan adı bulunamadı.");
    const { rows } = await fastify.pg.query<{ user_id: number }>("SELECT user_id FROM domains WHERE id = $1", [found.id]);
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "wordpress", rows[0]?.user_id);
    if (denied) throw new AppError(403, denied);
    return found;
  };
  /** Site yalnız kendi alan adının sahibine görünür; başkasının numarası "bulunamadı" döner. */
  const siteOf = async (request: FastifyRequest, id: number | null = parseIdParam((request.params as { id: string }).id)) => {
    const [site] = id === null ? [] : await wp.wordpressSites(fastify.pg, "w.id = $1", [id]);
    if (!site || !(await getOwnedDomain(fastify.pg, site.domain_id, request.currentUser!.id, request.currentUser!.role))) throw new AppError(404, "WordPress kurulumu bulunamadı.");
    const { rows } = await fastify.pg.query<{ user_id: number }>("SELECT user_id FROM domains WHERE id = $1", [site.domain_id]);
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "wordpress", rows[0]?.user_id);
    if (denied) throw new AppError(403, denied);
    return site;
  };
  const withSite = (handler: (site: wp.WordPressSite, request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => guarded(async (request, reply) => handler(await siteOf(request), request, reply));
  const manageable = (site: wp.WordPressSite) => {
    if (site.unsupported) throw new AppError(409, wp.unsupportedReason(site.unsupported)!);
    return site;
  };
  const view = (site: wp.WordPressSite) => ({ ...site, clone_marks: undefined, cloned_at: site.clone_marks?.at ?? null, unsupported_reason: wp.unsupportedReason(site.unsupported), health: wp.healthOf(site) });
  const started = (reply: FastifyReply, job: string) => {
    reply.code(202);
    return { job };
  };
  const user = (request: FastifyRequest) => request.currentUser!;
  const visible = (request: FastifyRequest): [string, unknown[]] => {
    const { id, role } = user(request);
    if (role === "admin") return ["TRUE", []];
    return role === "reseller" ? ["(d.user_id = $1 OR d.user_id IN (SELECT id FROM users WHERE reseller_id = $1))", [id]] : ["d.user_id = $1", [id]];
  };

  fastify.get("/api/wordpress/sites", guarded(async (request) => {
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "wordpress");
    if (denied) throw new AppError(403, denied);
    const sites = await wp.wordpressSites(fastify.pg, ...visible(request));
    const { rows } = await fastify.pg.query<{ site_id: number; id: string; kind: string }>("SELECT site_id, id, kind FROM wordpress_jobs WHERE state = 'running' AND site_id = ANY($1)", [sites.map((site) => site.id)]);
    return { sites: sites.map((site) => ({ ...view(site), running: rows.find((row) => row.site_id === site.id) ?? null })) };
  }));

  // Alan adı verilmezse hesabın bütün siteleri taranır; tek sitedeki hata ötekileri durdurmaz.
  fastify.post("/api/wordpress/discover", guarded(async (request) => {
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "wordpress");
    if (denied) throw new AppError(403, denied);
    const body = z.object({ domain_id: z.number().int().positive().optional() }).parse(request.body ?? {});
    const [where, params] = visible(request);
    const domains = body.domain_id
      ? [await domainOf(request, body.domain_id)]
      : (await fastify.pg.query<{ id: number; domain_name: string }>(`SELECT d.id, d.domain_name FROM domains d WHERE ${where} AND d.runtime_type = 'php' ORDER BY d.domain_name`, params)).rows;
    const found: wp.WordPressSite[] = [], errors: Array<{ domain: string; error: string }> = [];
    for (const domain of domains) {
      try {
        for (const site of await wp.discover(fastify.pg, domain)) found.push(site.unsupported || site.checked_at ? site : await wp.refresh(fastify.pg, site));
      } catch (err) {
        if (!(err instanceof AppError) && !(err instanceof RootError)) throw err;
        errors.push({ domain: domain.domain_name, error: err.message });
      }
    }
    return { sites: found.map(view), errors };
  }));

  fastify.get("/api/wordpress/sites/:id", withSite(async (site) => {
    const { rows } = await fastify.pg.query<wp.JobRow>(`SELECT ${wp.JOB_COLUMNS} FROM wordpress_jobs WHERE site_id = $1 ORDER BY created_at DESC LIMIT 20`, [site.id]);
    return { site: view(site), jobs: rows };
  }));
  fastify.post("/api/wordpress/sites/:id/refresh", withSite(async (site) => ({ site: view(await wp.refresh(fastify.pg, manageable(site), true)) })));

  fastify.post("/api/wordpress/sites/:id/update", withSite(async (site, request, reply) => {
    const body = wp.updateSchema.extend({ accept_review: z.boolean().default(false) }).parse(request.body);
    const { accept_review: accepted, ...wanted } = body;
    if (!wanted.core && !wanted.plugins.length && !wanted.themes.length) throw new AppError(400, "Güncellenecek bileşen seçin.");
    return started(reply, await wp.startJob(fastify.pg, manageable(site), "update", body, user(request).id, (job) => wp.safeUpdate(fastify.pg, site, wanted, job, accepted), onError));
  }));
  fastify.put("/api/wordpress/sites/:id/auto-update", withSite(async (site, request) => {
    const policy = wp.autoUpdateSchema.parse(request.body);
    await fastify.pg.query("UPDATE wordpress_sites SET auto_update = $2 WHERE id = $1", [manageable(site).id, JSON.stringify(policy)]);
    return { auto_update: policy };
  }));
  fastify.post("/api/wordpress/sites/:id/login", withSite(async (site, request) => wp.loginLink(site, z.object({ admin_id: z.number().int().positive() }).parse(request.body).admin_id)));
  fastify.post("/api/wordpress/sites/:id/maintenance", withSite(async (site, request) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    await wp.setMaintenance(manageable(site), enabled);
    return { site: view(await wp.refresh(fastify.pg, site)) };
  }));
  const idle = async (site: wp.WordPressSite) => {
    const { rowCount } = await fastify.pg.query("SELECT 1 FROM wordpress_jobs WHERE site_id = $1 AND state = 'running'", [site.id]);
    if (rowCount) throw new AppError(409, "Bu sitede başka bir WordPress işi sürüyor.");
  };
  fastify.post("/api/wordpress/sites/:id/plugins", withSite(async (site, request) => {
    const { slug: name, action } = pluginAction.parse(request.body);
    await idle(manageable(site));
    if (action === "delete") await wp.removePlugin(site, name);
    else await wp.togglePlugin(site, name, action === "activate");
    return { site: view(await wp.refresh(fastify.pg, site)) };
  }));
  fastify.post("/api/wordpress/sites/:id/themes", withSite(async (site, request) => {
    const { slug: name, action } = themeAction.parse(request.body);
    await idle(manageable(site));
    await (action === "delete" ? wp.removeTheme(site, name) : wp.activateTheme(site, name));
    return { site: view(await wp.refresh(fastify.pg, site)) };
  }));

  fastify.post("/api/wordpress/sites/:id/clone", withSite(async (site, request, reply) => {
    const body = cloneInput.parse(request.body);
    const target = await domainOf(request, body.domain_id);
    if (target.id === manageable(site).domain_id) throw new AppError(409, "Kopya için başka bir alan adı seçin.");
    const account = user(request);
    if (account.role !== "admin") {
      const { rows: targetOwner } = await fastify.pg.query<{ user_id: number }>("SELECT user_id FROM domains WHERE id = $1", [target.id]);
      const ownerId = targetOwner[0]?.user_id ?? account.id;
      const dbDenied = await hostingRightProblem(fastify.pg, account, "databases", ownerId);
      if (dbDenied) throw new AppError(403, dbDenied);
      const quotaError = await withFamilyLock(fastify.pg, ownerId, () => checkFamilyQuota(fastify.pg, ownerId, "databases", 1));
      if (quotaError) throw new AppError(409, quotaError);
    }
    if ((await fastify.pg.query("SELECT 1 FROM wordpress_sites WHERE domain_id = $1", [target.id])).rowCount) throw new AppError(409, `${target.domain_name} üzerinde zaten bir WordPress var. Kopya yalnız boş bir siteye kurulur.`);
    const runtime = await readRuntime(fastify.pg, target.id);
    if (runtime.runtime_type === "app" || runtime.runtime_type === "proxy") throw new AppError(409, `${target.domain_name} bir uygulamayı gösteriyor; kopya için başka bir alan adı seçin.`);
    const php = (await readRuntime(fastify.pg, site.domain_id)).php_version ?? (await discoverPhpVersions()).at(-1) ?? "8.4";
    await wp.assertEmpty(target.domain_name);
    return started(reply, await wp.startJob(fastify.pg, site, body.staging ? "staging" : "clone", { ...body, target: target.domain_name }, account.id, async (job) => {
      await job.step("Hedef site hazırlanıyor", () => wp.preparePhp(fastify.pg, target, php));
      const name = `${suggestDbName(target.domain_name).slice(0, 20)}_wp${job.id.slice(0, 6)}`;
      const database = await createDatabase(fastify.pg, { domainId: target.id, engine: "mysql", dbName: name, dbUser: name });
      const { rows } = await fastify.pg.query<{ ssl_status: boolean }>("SELECT ssl_status FROM domains WHERE id = $1", [target.id]);
      try {
        return await wp.cloneSite(fastify.pg, site, { ...target, ssl_status: rows[0].ssl_status }, body.staging, job, { name, user: name, password: database.password });
      } catch (err) {
        // Hedef boştu: kurduğumuz dosyalar ve veritabanı kalırsa ikinci deneme "boş değil" diye reddedilirdi.
        await wp.emptyClone(fastify.pg, target.id, target.domain_name).catch(onError);
        const row = (await fastify.pg.query<PanelDatabaseRow>("SELECT * FROM panel_databases WHERE domain_id = $1 AND db_name = $2", [target.id, name])).rows[0];
        if (row) await dropDatabase(fastify.pg, row).catch(onError);
        throw err;
      }
    }, onError));
  }));

  const stagingPair = async (site: wp.WordPressSite, request: FastifyRequest) => {
    if (site.staging_of === null) throw new AppError(409, "Bu kurulum bir staging kopyası değil.");
    return siteOf(request, site.staging_of);
  };
  fastify.get("/api/wordpress/sites/:id/push", withSite(async (site, request) => {
    const live = await stagingPair(manageable(site), request);
    return { live: { id: live.id, domain_name: live.domain_name }, cloned_at: site.clone_marks?.at ?? null, tables: await wp.pushPlan(site, live) };
  }));
  fastify.post("/api/wordpress/sites/:id/push", withSite(async (site, request, reply) => {
    const body = wp.pushSchema.parse(request.body);
    if (!body.files.length && !body.tables.length) throw new AppError(400, "Aktarılacak dosya veya tablo seçin.");
    const live = await stagingPair(manageable(site), request);
    return started(reply, await wp.startJob(fastify.pg, manageable(live), "push", { ...body, from: site.domain_name }, user(request).id, (job) => wp.pushToLive(fastify.pg, site, live, body, job), onError));
  }));

  const jobOf = async (request: FastifyRequest) => {
    const { rows } = await fastify.pg.query<wp.JobRow>(`SELECT ${wp.JOB_COLUMNS} FROM wordpress_jobs WHERE id = $1`, [(request.params as { id: string }).id]);
    if (!rows[0]) throw new AppError(404, "İş bulunamadı.");
    return { job: rows[0], site: await siteOf(request, rows[0].site_id) };
  };
  fastify.get("/api/wordpress/jobs/:id", guarded(async (request) => ({ job: (await jobOf(request)).job })));
  fastify.post("/api/wordpress/jobs/:id/revert", guarded(async (request, reply) => {
    const { database } = z.object({ database: z.boolean().default(false) }).parse(request.body ?? {});
    const { job: previous, site } = await jobOf(request);
    if (!previous.revertible) throw new AppError(409, "Bu işin geri dönüş dosyaları artık yok.");
    const { rows } = await fastify.pg.query("SELECT 1 FROM wordpress_jobs WHERE site_id = $1 AND revertible AND id <> $2 AND created_at > (SELECT created_at FROM wordpress_jobs WHERE id = $2)", [site.id, previous.id]);
    if (rows.length) throw new AppError(409, "Önce bundan sonraki güncellemeyi geri alın; aradaki sürümler karışmasın.");
    return started(reply, await wp.startJob(fastify.pg, site, "revert", { of: previous.id, database }, user(request).id, (job) => wp.revertJob(fastify.pg, site, previous, database, job), onError));
  }));

  /** Toplu işlem: her sitenin sonucu ayrı döner. Güncelleme her sitede kendi kopyasında denenir. */
  fastify.post("/api/wordpress/bulk", guarded(async (request) => {
    const { site_ids, action } = bulkInput.parse(request.body);
    const results: Array<{ site_id: number; domain?: string; job?: string; ok: boolean; error?: string }> = [];
    for (const id of [...new Set(site_ids)]) {
      let domain: string | undefined;
      try {
        const site = manageable(await siteOf(request, id));
        domain = site.domain_name;
        if (action === "refresh") await wp.refresh(fastify.pg, site, true);
        else if (action !== "update") {
          await wp.setMaintenance(site, action === "maintenance_on");
          await wp.refresh(fastify.pg, site);
        } else {
          const all = wp.everyUpdate(site);
          if (!all.core && !all.plugins.length && !all.themes.length) {
            results.push({ site_id: id, domain, ok: true });
            continue;
          }
          results.push({ site_id: id, domain, ok: true, job: await wp.queueUpdate(fastify.pg, site, all, user(request).id, onError) });
          continue;
        }
        results.push({ site_id: id, domain, ok: true });
      } catch (err) {
        if (!(err instanceof AppError) && !(err instanceof RootError)) throw err;
        results.push({ site_id: id, domain, ok: false, error: err.message });
      }
    }
    return { results };
  }));

  // Sunucu çapında, isteğe bağlı: ekran görüntüsü alan tarayıcı.
  fastify.get("/api/wordpress/browser", { preHandler: fastify.requireAdmin }, guarded(async () => wp.browser("browser-status")));
  fastify.post("/api/wordpress/browser", { preHandler: fastify.requireAdmin }, guarded(async () => wp.browser("browser-install")));
  fastify.delete("/api/wordpress/browser", { preHandler: fastify.requireAdmin }, guarded(async () => wp.browser("browser-remove")));
};

export default wordpressCenterRoutes;
