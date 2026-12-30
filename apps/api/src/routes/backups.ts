import fs from "node:fs";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { CurrentUser } from "../plugins/auth.js";
import { getOwnedDomain, InvalidDomainError, parseIdParam } from "../lib/domain.js";
import { hostingRightProblem } from "../lib/hosting-rights.js";
import { ChainError, mergedArchive } from "../lib/backup-chain.js";
import { contents, CUSTOMER_ITEMS, itemSchema, previewItems } from "../lib/backup-items.js";
import { accountPlan as accountPlanOf, JOB_COLUMNS, startAccountBackup, startAccountRestore, startRestore } from "../lib/backup-jobs.js";
import { backupOverview, DEFAULT_SCOPE, dependents, keepOf, policyFor, policySchema, readPolicies, takeBackup, writePolicy } from "../lib/backup-policy.js";
import { BackupError } from "../lib/backup-snapshot.js";
import { APP_SCOPE, FULL_SUFFIX, INCREMENTAL_SUFFIX, isIncremental, localTarget, PANEL_SCOPE } from "../lib/backup-storage.js";
import { DatabaseError } from "../lib/databases.js";
import { accountPlan, diskGuard, limitMessage } from "../lib/plans.js";
import { RootError } from "../lib/root.js";
import { queueOffsiteSync } from "../lib/offsite.js";
import { confirmPassword } from "../lib/reauth.js";
import { planRestore, recoverableDomains, recoverDomain, restoreBackup } from "../lib/backup-restore.js";
import { appFields } from "../lib/apps.js";
import { verifyBackup } from "../lib/backup-verify.js";
import { createAppBackup, listAppBackups, recoverableApps, recoverApp } from "../lib/app-backup.js";
import { AppsAgentError } from "../lib/apps-agent.js";
import { inspectSecureState, markRecoveryKeySaved, recoveryKey, recoveryKeyStatus, restoreSecureState } from "../lib/secure-state.js";
import { guardActor } from "../lib/guard.js";
import { createPanelBackup, listPanelBackups, restorePanelBackup } from "../lib/panel-backup.js";
import { getBackupSchedule, setBackupSchedule } from "../lib/backup-schedule.js";

/**
 * Yedekleme uclari.
 *
 * ESKI SOZLESME KORUNDU: GET/POST/DELETE `/api/domains/:id/backups` ve
 * `/backups/download` ayni yollarda duruyor — arayuz ve varsa disaridan
 * kullanan bir sey kirilmasin. Altlari degisti: artik surumlu, manifest'li
 * ve dogrulanabilir anlik goruntuler uretiliyor.
 */
const backupsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);

  // Only the server administrator may change the global cron schedule.
  fastify.get("/api/backups/schedule", { preHandler: fastify.requireAdmin }, () => getBackupSchedule(fastify.pg));
  fastify.put("/api/backups/schedule", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const body = z.object({ enabled: z.boolean(), policy: policySchema.optional() }).safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return { error: "Yedek planı geçersiz: açık/kapalı durumu, sıklık, saat ve sürüm sayısını kontrol edin." };
    }
    if (body.data.policy) await writePolicy(fastify.pg, DEFAULT_SCOPE, body.data.policy);
    return setBackupSchedule(fastify.pg, body.data.enabled);
  });

  async function requireOwnedDomain(request: {
    params: unknown;
    currentUser: CurrentUser | null;
  }) {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) return { error: { status: 400, body: { error: "Geçersiz alan adı numarası." } } };
    const owned = await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!owned) return { error: { status: 404, body: { error: "Alan adı bulunamadı." } } };
    const { rows } = await fastify.pg.query<{ user_id: number }>("SELECT user_id FROM domains WHERE id = $1", [owned.id]);
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "backups", rows[0]?.user_id);
    if (denied) return { error: { status: 403, body: { error: denied } } };
    return { domain: owned };
  }

  function fail(reply: import("fastify").FastifyReply, err: unknown) {
    if (err instanceof BackupError || err instanceof AppsAgentError || err instanceof DatabaseError) {
      reply.code(err.status);
      return { error: err.message };
    }
    if (err instanceof ChainError || err instanceof RootError) {
      reply.code(422);
      return { error: err.message };
    }
    throw err;
  }

  /** Dogrulama durumlarini backup_runs'tan okur ve arsiv adina eslestirir. */
  async function verificationMap(domainName: string) {
    const { rows } = await fastify.pg.query<{
      archive_name: string;
      verify_status: string | null;
      verified_at: Date | null;
      verify_error: string | null;
      manifest: unknown;
      offsite_status: string | null;
    }>(
      `SELECT archive_name, verify_status, verified_at, verify_error, manifest, offsite_status
         FROM backup_runs WHERE domain_name = $1 AND kind = 'domain'`,
      [domainName],
    );
    return new Map(rows.map((r) => [r.archive_name, r]));
  }

  // --- Listeleme ---
  fastify.get("/api/domains/:id/backups", async (request, reply) => {
    const resolved = await requireOwnedDomain(request);
    if (resolved.error) {
      reply.code(resolved.error.status);
      return resolved.error.body;
    }
    const name = resolved.domain.domain_name;
    const [list, runs, policies] = await Promise.all([localTarget.list(name), verificationMap(name), readPolicies(fastify.pg)]);
    const policy = policyFor(policies, name);
    return {
      retention: keepOf(policy),
      policy,
      backups: list.map((b) => {
        const run = runs.get(b.name);
        const manifest = (run?.manifest ?? null) as {
          databases?: Array<{ engine: string; name: string }>;
          parts?: Array<{ note: string }>;
          complete?: boolean;
          warnings?: string[];
          file_count?: number;
          incremental?: { base: string; changed_files: number; changed_bytes: number };
        } | null;
        return {
          name: b.name,
          size_bytes: b.sizeBytes,
          created_at: new Date(b.createdAtMs).toISOString(),
          mode: isIncremental(b.name) ? "incremental" : "full",
          base: manifest?.incremental?.base ?? null,
          changed_files: manifest?.incremental?.changed_files ?? null,
          file_count: manifest?.file_count ?? null,
          databases: manifest?.databases ?? [],
          complete: manifest?.complete ?? null,
          warnings: manifest?.warnings ?? [],
          // NULL = hic dogrulanmadi. Arayuz bunu YESIL GOSTERMEZ:
          // denenmemis yedek, calisir yedek degildir.
          verify_status: run?.verify_status ?? null,
          verified_at: run?.verified_at ?? null,
          verify_error: run?.verify_error ?? null,
          offsite_status: run?.offsite_status ?? null,
        };
      }),
    };
  });

  // --- Yedek al ---
  fastify.post("/api/domains/:id/backups", async (request, reply) => {
    const resolved = await requireOwnedDomain(request);
    if (resolved.error) {
      reply.code(resolved.error.status);
      return resolved.error.body;
    }
    const name = resolved.domain.domain_name;
    const body = z.object({ mode: policySchema.shape.mode.optional() }).safeParse(request.body ?? {});
    if (!body.success) {
      reply.code(400);
      return { error: "Yedek türü full veya incremental olmalı." };
    }
    try {
      const { stored, manifest, removed } = await takeBackup(fastify.pg, name, body.data.mode);
      queueOffsiteSync(fastify.pg, [name], fastify.log);

      reply.code(201);
      return {
        name: stored.name,
        size_bytes: stored.sizeBytes,
        created_at: new Date(stored.createdAtMs).toISOString(),
        complete: manifest.complete,
        warnings: manifest.warnings,
        databases: manifest.databases.map((d) => ({ engine: d.engine, name: d.name })),
        rotated_out: removed,
        mode: manifest.incremental ? "incremental" : "full",
        changed_files: manifest.incremental?.changed_files ?? null,
      };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // --- Indirme ---
  fastify.get("/api/domains/:id/backups/download", async (request, reply) => {
    const resolved = await requireOwnedDomain(request);
    if (resolved.error) {
      reply.code(resolved.error.status);
      return resolved.error.body;
    }
    const q = z.object({ name: z.string().max(128).optional() }).safeParse(request.query);
    const name = resolved.domain.domain_name;
    const list = await localTarget.list(name);
    // Ad verilmediyse EN YENI yedek — eski sozlesmenin davranisi.
    const target = q.success && q.data.name ? await localTarget.resolve(name, q.data.name) : list[0];
    if (!target) {
      reply.code(404);
      return { error: "Yedek bulunamadı — önce oluşturun." };
    }
    if (isIncremental(target.name)) {
      // Artımlı arşiv tek başına işe yaramaz: indirilen dosya zincirden birleştirilmiş tam yedektir.
      try {
        const merged = await mergedArchive(name, target);
        reply.header("Content-Disposition", `attachment; filename="${name}-${target.name.replace(INCREMENTAL_SUFFIX, FULL_SUFFIX)}"`).type("application/gzip");
        return await reply.send(merged);
      } catch (err) {
        return fail(reply, err);
      }
    }
    reply
      .header("Content-Disposition", `attachment; filename="${name}-${target.name}"`)
      .header("Content-Length", String(target.sizeBytes))
      .type("application/gzip");
    return reply.send(fs.createReadStream(target.absolutePath));
  });

  // --- Silme ---
  fastify.delete("/api/domains/:id/backups", async (request, reply) => {
    const resolved = await requireOwnedDomain(request);
    if (resolved.error) {
      reply.code(resolved.error.status);
      return resolved.error.body;
    }
    const q = z.object({ name: z.string().max(128) }).safeParse(request.query);
    if (!q.success) {
      reply.code(400);
      return { error: "Silinecek yedeğin adı (name) gerekli." };
    }
    const name = resolved.domain.domain_name;
    const target = await localTarget.resolve(name, q.data.name);
    if (!target) {
      reply.code(404);
      return { error: "Yedek bulunamadı." };
    }
    const needed = await dependents(name, q.data.name);
    if (needed.length) {
      reply.code(409);
      return { error: `Bu yedek silinemez: ${needed.length} artımlı yedek ona dayanıyor (en yenisi ${needed[0]}). Önce onları silin.` };
    }
    await localTarget.remove(name, q.data.name);
    return { ok: true };
  });

  // --- Dogrulama (elle tetikleme) ---
  fastify.post("/api/domains/:id/backups/verify", async (request, reply) => {
    const resolved = await requireOwnedDomain(request);
    if (resolved.error) {
      reply.code(resolved.error.status);
      return resolved.error.body;
    }
    const body = z.object({ name: z.string().max(128).optional() }).safeParse(request.body ?? {});
    const name = resolved.domain.domain_name;
    const list = await localTarget.list(name);
    const target = body.success && body.data.name ? await localTarget.resolve(name, body.data.name) : list[0];
    if (!target) {
      reply.code(404);
      return { error: "Doğrulanacak yedek yok." };
    }
    const result = await verifyBackup(target);
    await fastify.pg.query(
      `UPDATE backup_runs SET verified_at=NOW(), verify_status=$1, verify_error=$2, verify_detail=$3
        WHERE domain_name=$4 AND archive_name=$5`,
      [result.ok ? "ok" : "failed", result.error ?? null, JSON.stringify(result.detail), name, target.name],
    );
    return { name: target.name, ...result };
  });

  // --- Geri yukleme plani (KURU CALISTIRMA) ---
  fastify.post("/api/domains/:id/backups/restore-plan", async (request, reply) => {
    const resolved = await requireOwnedDomain(request);
    if (resolved.error) {
      reply.code(resolved.error.status);
      return resolved.error.body;
    }
    const body = z.object({ name: z.string().min(1).max(128) }).safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return { error: "Yedek adı (name) gerekli." };
    }
    try {
      return await planRestore(resolved.domain.domain_name, body.data.name);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // --- Geri yukleme (GERCEK — eski tam uzerine yazma ucu, yalniz yonetici) ---
  // Musteri/bayi kendi dosyasini, veritabanini ve posta kutusunu parca parca
  // guvenli geri yukleme ucu (`/backups/restore-items`) ile geri yukler (allow_backups ile denetlenir).
  fastify.post(
    "/api/domains/:id/backups/restore",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      const resolved = await requireOwnedDomain(request);
      if (resolved.error) {
        reply.code(resolved.error.status);
        return resolved.error.body;
      }
      const body = z
        .object({
          name: z.string().min(1).max(128),
          /** Domain adinin tekrar yazilmasi — silme akisiyla ayni desen. */
          confirm_domain: z.string().min(1).max(255),
          restore_databases: z.boolean().optional().default(false),
          restore_settings: z.boolean().optional().default(false),
        })
        .safeParse(request.body);
      if (!body.success) {
        reply.code(400);
        return { error: "Yedek adı ve onay için alan adı gerekli." };
      }
      if (body.data.confirm_domain !== resolved.domain.domain_name) {
        reply.code(400);
        return { error: "Onay için alan adını birebir yazın." };
      }
      try {
        return await restoreBackup(fastify.pg, resolved.domain.domain_name, body.data.name, {
          restoreDatabases: body.data.restore_databases,
          restoreSettings: body.data.restore_settings,
        });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // --- Parca parca geri yukleme ---
  // Musteri kendi dosyasini, veritabanini ve posta kutusunu geri yukleyebilir; DNS, sertifika ve hesap ayarlari yoneticinindir.
  type Owned = { id: number; domain_name: string; directory_path: string; user_id: number };
  const owned = (handler: (request: FastifyRequest, reply: FastifyReply, domain: Owned) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => {
    const resolved = await requireOwnedDomain(request);
    if (resolved.error) {
      reply.code(resolved.error.status);
      return resolved.error.body;
    }
    const { rows } = await fastify.pg.query<Owned>("SELECT id, domain_name, directory_path, user_id FROM domains WHERE id = $1", [resolved.domain.id]);
    try {
      return await handler(request, reply, rows[0]);
    } catch (err) {
      return fail(reply, err);
    }
  };
  const archiveName = z.string().min(1).max(64);
  const itemsBody = z.object({ name: archiveName, items: z.array(itemSchema).min(1).max(20) });
  const parseItems = (request: FastifyRequest, shape: z.ZodTypeAny = itemsBody) => {
    const body = shape.safeParse(request.body);
    if (!body.success) throw new BackupError(body.error.issues[0]?.message ?? "Seçim geçersiz.", 400);
    const data = body.data as z.infer<typeof itemsBody> & { confirm_domain?: string; safety?: boolean };
    if (request.currentUser!.role !== "admin" && data.items.some((item) => !CUSTOMER_ITEMS.has(item.kind))) throw new BackupError("DNS, sertifika ve hesap ayarlarını yalnız yönetici geri yükler.", 403);
    return data;
  };

  fastify.get("/api/domains/:id/backups/contents", owned(async (request, _reply, domain) => {
    const q = z.object({ name: archiveName, path: z.string().max(1000).default("") }).safeParse(request.query);
    if (!q.success) throw new BackupError("Yedek adı gerekli.", 400);
    return contents(domain.domain_name, q.data.name, q.data.path.replace(/^\/+|\/+$/g, ""));
  }));
  fastify.post("/api/domains/:id/backups/preview", owned(async (request, _reply, domain) => {
    const { name, items } = parseItems(request);
    return previewItems(fastify.pg, domain, name, items);
  }));
  fastify.post("/api/domains/:id/backups/restore-items", { preHandler: diskGuard(fastify) }, owned(async (request, reply, domain) => {
    const data = parseItems(request, itemsBody.extend({ confirm_domain: z.string().max(255), safety: z.boolean().default(true) }));
    if (data.confirm_domain !== domain.domain_name) throw new BackupError("Onay için alan adını birebir yazın.", 400);
    const admin = request.currentUser!.role === "admin";
    if (!admin) {
      const { plan, usage } = await accountPlan(fastify.pg, domain.user_id);
      const added = data.items.filter((item) => item.kind === "database" && item.as).length;
      if (plan?.max_databases != null && added && usage.databases + added > plan.max_databases) throw new BackupError(limitMessage(plan, plan.max_databases, "veritabanı"), 409);
      // Silinmiş hesap ve veritabanını yedekten geri açmak paket sınırını aşabilir; müşteri önce kendisi açar.
      for (const item of data.items) {
        if (item.kind === "mailbox" && !(await fastify.pg.query("SELECT 1 FROM mail_accounts WHERE domain_id = $1 AND local_part = $2", [domain.id, item.local_part])).rowCount) throw new BackupError(`${item.local_part} hesabı panelde yok; önce aynı adla hesap açın, sonra iletileri geri yükleyin.`, 409);
        if (item.kind === "database" && !item.as && !(await fastify.pg.query("SELECT 1 FROM panel_databases WHERE domain_id = $1 AND engine = $2 AND db_name = $3", [domain.id, item.engine, item.name])).rowCount) throw new BackupError(`${item.name} veritabanı panelde yok; önce aynı adla açın.`, 409);
      }
    }
    const id = await startRestore(fastify.pg, domain, data.name, data.items, { safety: admin ? (data.safety ?? true) : true, actor: request.currentUser!.email });
    reply.code(202);
    return { job_id: id };
  }));
  fastify.get("/api/domains/:id/backups/jobs", owned(async (_request, _reply, domain) => ({
    jobs: (await fastify.pg.query(`SELECT ${JOB_COLUMNS} FROM backup_jobs WHERE domain_id = $1 ORDER BY backup_jobs.id DESC LIMIT 20`, [domain.id])).rows,
  })));
  fastify.post("/api/domains/:id/backups/jobs/:job/cancel", owned(async (request, _reply, domain) => {
    const job = parseIdParam((request.params as { job: string }).job);
    const { rowCount } = await fastify.pg.query("UPDATE backup_jobs SET cancel = TRUE WHERE id = $1 AND domain_id = $2 AND status = 'running'", [job, domain.id]);
    if (!rowCount) throw new BackupError("Durdurulacak iş yok.", 404);
    return { ok: true, message: "Sürmekte olan adım tamamlanınca iş duracak." };
  }));
  fastify.put("/api/domains/:id/backups/policy", { preHandler: fastify.requireAdmin }, owned(async (request, _reply, domain) => {
    const body = z.object({ policy: policySchema.nullable() }).safeParse(request.body);
    if (!body.success) throw new BackupError("Yedek planı geçersiz.", 400);
    await writePolicy(fastify.pg, domain.domain_name, body.data.policy);
    return policyFor(await readPolicies(fastify.pg), domain.domain_name);
  }));

  // --- Genel durum ve tam hesap ---
  fastify.get("/api/backups/overview", { preHandler: fastify.requireAdmin }, () => backupOverview(fastify.pg));
  fastify.get("/api/backups/jobs", { preHandler: fastify.requireAdmin }, async () => ({ jobs: (await fastify.pg.query(`SELECT ${JOB_COLUMNS} FROM backup_jobs ORDER BY backup_jobs.id DESC LIMIT 50`)).rows }));
  const account = async (request: FastifyRequest) => {
    const { rows } = await fastify.pg.query<{ id: number; email: string }>("SELECT id, email FROM users WHERE id = $1", [parseIdParam((request.params as { user: string }).user)]);
    if (!rows[0]) throw new BackupError("Hesap bulunamadı.", 404);
    request.auditTarget = rows[0].email;
    return rows[0];
  };
  const admin = (handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (request: FastifyRequest, reply: FastifyReply) => handler(request, reply).catch((err: unknown) => fail(reply, err));
  const planOf = async (request: FastifyRequest, before: string | undefined) => {
    const target = await account(request);
    return { target, plan: await accountPlanOf(fastify.pg, target, before ? new Date(before) : null, (await recoverableDomains(fastify.pg)).map((item) => item.domain_name)) };
  };
  const when = z.object({ before: z.iso.datetime().optional() });
  fastify.post("/api/backups/accounts/:user/backup", { preHandler: fastify.requireAdmin }, admin(async (request, reply) => {
    const id = await startAccountBackup(fastify.pg, await account(request), request.currentUser!.email);
    reply.code(202);
    return { job_id: id };
  }));
  fastify.post("/api/backups/accounts/:user/plan", { preHandler: fastify.requireAdmin }, admin(async (request) => {
    const body = when.safeParse(request.body ?? {});
    if (!body.success) throw new BackupError("Tarih geçersiz.", 400);
    return { sites: (await planOf(request, body.data.before)).plan };
  }));
  fastify.post("/api/backups/accounts/:user/restore", { preHandler: fastify.requireAdmin }, admin(async (request, reply) => {
    const body = when.extend({ confirm_email: z.string().max(255) }).safeParse(request.body);
    if (!body.success) throw new BackupError("Onay için hesabın e-postası gerekli.", 400);
    const { target, plan } = await planOf(request, body.data.before);
    if (body.data.confirm_email.toLowerCase() !== target.email.toLowerCase()) throw new BackupError("Onay için hesabın e-postasını birebir yazın.", 400);
    const id = await startAccountRestore(fastify.pg, target, plan, request.currentUser!.email, request.currentUser!.id);
    reply.code(202);
    return { job_id: id };
  }));

  // --- Panelin kendi hesaplari ve ayarlari ---
  fastify.get("/api/backups/panel", { preHandler: fastify.requireAdmin }, async () => ({
    backups: await listPanelBackups(fastify.pg),
  }));

  fastify.post("/api/backups/panel", { preHandler: fastify.requireAdmin }, async (_request, reply) => {
    const { stored } = await createPanelBackup(fastify.pg);
    queueOffsiteSync(fastify.pg, [PANEL_SCOPE], fastify.log);
    reply.code(201);
    return { name: stored.name, size_bytes: stored.sizeBytes };
  });

  fastify.post("/api/backups/panel/restore", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const body = z.object({ name: z.string().min(1).max(128) }).safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return { error: "Yedek adı (name) gerekli." };
    }
    try {
      return await restorePanelBackup(fastify.pg, body.data.name);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Şifreli bölüm: DNSSEC anahtarları ve güvenlik kuralları. Hesaplardan ayrı yüklenir, çünkü
  // çalışan bir sunucunun DNS zincirini ve erişimini değiştirebilir.
  const secureBody = z.object({ name: z.string().min(1).max(128), key: z.string().max(200).nullish(), password: z.string().max(200).optional() });

  fastify.get("/api/backups/recovery-key", { preHandler: fastify.requireAdmin }, async (_request, reply) => {
    try {
      return await recoveryKeyStatus();
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/backups/recovery-key", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const body = z.object({ password: z.string().max(200) }).safeParse(request.body);
    if (!(await confirmPassword(fastify, request, reply, body.data?.password ?? ""))) return reply;
    try {
      return await recoveryKey();
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/backups/recovery-key/saved", { preHandler: fastify.requireAdmin }, async (_request, reply) => {
    try {
      return await markRecoveryKeySaved();
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/backups/panel/inspect", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const body = secureBody.safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return { error: "Yedek adı (name) gerekli." };
    }
    try {
      return await inspectSecureState(body.data.name, body.data.key ?? null);
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/backups/panel/restore-security", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const body = secureBody.safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return { error: "Yedek adı (name) gerekli." };
    }
    if (!(await confirmPassword(fastify, request, reply, body.data.password ?? ""))) return reply;
    try {
      return await restoreSecureState(body.data.name, body.data.key ?? null, guardActor(request));
    } catch (err) {
      return fail(reply, err);
    }
  });

  // --- Panelde olmayan domaini yedeginden acma ---
  fastify.get("/api/backups/recoverable", { preHandler: fastify.requireAdmin }, async () => ({
    domains: await recoverableDomains(fastify.pg),
    apps: await recoverableApps(fastify.pg),
  }));

  // --- Uygulamalar ---
  fastify.get("/api/backups/apps", { preHandler: fastify.requireAdmin }, async () => ({ apps: await listAppBackups(fastify.pg) }));

  fastify.post("/api/backups/apps/:id", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const { rows } = await fastify.pg.query<{ name: string }>("SELECT name FROM apps WHERE id = $1", [id]);
    if (!rows[0]) {
      reply.code(404);
      return { error: "Uygulama bulunamadı." };
    }
    request.auditTarget = rows[0].name;
    try {
      const { stored } = await createAppBackup(fastify.pg, rows[0].name);
      queueOffsiteSync(fastify.pg, [APP_SCOPE + rows[0].name], fastify.log);
      reply.code(201);
      return { name: stored.name, size_bytes: stored.sizeBytes };
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/backups/apps/recover", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const body = z.object({ app: appFields.shape.name, name: z.string().min(1).max(128) }).safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return { error: "Uygulama adı ve yedek adı gerekli." };
    }
    request.auditTarget = body.data.app;
    try {
      const result = await recoverApp(fastify.pg, body.data.app, body.data.name);
      reply.code(201);
      return result;
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/backups/recover", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const body = z
      .object({ domain_name: z.string().min(1).max(255), name: z.string().min(1).max(128) })
      .safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return { error: "Alan adı ve yedek adı gerekli." };
    }
    try {
      reply.code(201);
      return await recoverDomain(fastify.pg, request.currentUser!.id, body.data.domain_name, body.data.name);
    } catch (err) {
      if (err instanceof InvalidDomainError) {
        reply.code(400);
        return { error: err.message };
      }
      return fail(reply, err);
    }
  });
};

export default backupsRoutes;
