import { randomBytes } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import { env } from "../env.js";
import { clientIp, rateLimitAddress } from "../lib/client-ip.js";
import { getOwnedDomain, parseIdParam, type OwnedDomainRow as DomainRow } from "../lib/domain.js";
import { hostingRightProblem } from "../lib/hosting-rights.js";
import { MailError, applyMailReload, writeDovecotUsers } from "../lib/mail.js";
import { accountRulesSchema, aliasSchema, domainFiltersSchema, parseAccountRules, parseDomainFilters, refuseLoop } from "../lib/mail-rules.js";
import { PROVIDER_LABEL, autoconfigXml, autodiscoverXml, clientSettings, detectMx, mailDnsPreview, setMailRouting } from "../lib/mail-routing.js";
import { hitRateLimit } from "../lib/rate-limit.js";
import { RootError, runRoot } from "../lib/root.js";
import { certificateCovers, servedCertificate } from "../lib/served-cert.js";
import { invalidInput } from "../lib/validation.js";

const importSource = z.object({
  host: z.string().trim().toLowerCase().min(3).max(253),
  port: z.number().int().min(1).max(65535).default(993),
  security: z.enum(["tls", "starttls"]).default("tls"),
  /** Yalnız sertifikası bilerek denetlenmeyecekse false. */
  verify: z.boolean().default(true),
  username: z.string().min(1).max(320),
  password: z.string().min(1).max(1024),
});
const importStart = importSource.extend({
  account_id: z.number().int().positive(),
  folders: z.array(z.object({ source: z.string().min(1).max(500), target: z.string().trim().min(1).max(200) })).min(1).max(500),
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
});
const MAX_ALIASES = 500;

const mailRulesRoutes: FastifyPluginAsync = async (fastify) => {
  type Handler = (request: FastifyRequest, reply: FastifyReply, domain: DomainRow) => Promise<unknown>;

  /** Sahiplik denetimi ve betik/posta hatalarının yanıta çevrilmesi bütün uçlarda aynıdır. */
  const owned = (handler: Handler) => ({
    preHandler: fastify.requireAuth,
    handler: async (request: FastifyRequest, reply: FastifyReply) => {
      const id = parseIdParam((request.params as { id: string }).id);
      const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
      if (!domain) {
        reply.code(404);
        return { error: "Alan adı bulunamadı." };
      }
      const { rows: ownerRows } = await fastify.pg.query<{ user_id: number }>("SELECT user_id FROM domains WHERE id = $1", [domain.id]);
      const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "mail", ownerRows[0]?.user_id);
      if (denied) {
        reply.code(403);
        return { error: denied };
      }
      try {
        return await handler(request, reply, domain);
      } catch (err) {
        if (err instanceof z.ZodError) {
          reply.code(400);
          return invalidInput(err.issues);
        }
        if ((err as { code?: string }).code === "23505") {
          reply.code(409);
          return { error: "Bu ad zaten kullanılıyor." };
        }
        if (!(err instanceof MailError) && !(err instanceof RootError)) throw err;
        reply.code(err instanceof MailError ? err.status : 409);
        return { error: err.message };
      }
    },
  });

  /** Değişikliği, döngü denetimini ve üretilen dosyayı tek işlemde tutar; sonra posta servisine uygular. */
  async function change<T>(work: (client: PoolClient) => Promise<T>): Promise<{ result: T; reload: { applied: boolean; error?: string } }> {
    const client = await fastify.pg.connect();
    let result: T;
    try {
      await client.query("BEGIN");
      result = await work(client);
      await refuseLoop(client);
      await writeDovecotUsers(client, env.VHOSTS_ROOT);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      // Üretilen dosya geri alınan değişikliği taşıyor olabilir.
      await writeDovecotUsers(client, env.VHOSTS_ROOT).catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return { result, reload: await applyMailReload() };
  }

  async function account(domain: DomainRow, raw: unknown): Promise<{ id: number; local_part: string; rules: unknown }> {
    const id = parseIdParam(String(raw));
    const { rows } = id === null ? { rows: [] } : await fastify.pg.query<{ id: number; local_part: string; rules: unknown }>("SELECT id, local_part, rules FROM mail_accounts WHERE id = $1 AND domain_id = $2", [id, domain.id]);
    if (!rows[0]) throw new MailError("E-posta hesabı bulunamadı.", 404);
    return rows[0];
  }

  fastify.get("/api/domains/:id/mail/rules", owned(async (_request, _reply, domain) => {
    const [settings, accounts, aliases] = await Promise.all([
      fastify.pg.query<{ mail_routing: string; mail_filters: unknown }>("SELECT mail_routing, mail_filters FROM domains WHERE id = $1", [domain.id]),
      fastify.pg.query<{ id: number; local_part: string; rules: unknown }>("SELECT id, local_part, rules FROM mail_accounts WHERE domain_id = $1 ORDER BY local_part", [domain.id]),
      fastify.pg.query("SELECT id, local_part, targets, enabled FROM mail_aliases WHERE domain_id = $1 ORDER BY local_part", [domain.id]),
    ]);
    return {
      routing: settings.rows[0].mail_routing,
      filters: parseDomainFilters(settings.rows[0].mail_filters),
      accounts: accounts.rows.map((row) => ({ id: row.id, address: `${row.local_part}@${domain.domain_name}`, rules: parseAccountRules(row.rules) })),
      aliases: aliases.rows,
    };
  }));

  fastify.put<{ Params: { id: string; accountId: string } }>("/api/domains/:id/mail/:accountId/rules", owned(async (request, _reply, domain) => {
    const found = await account(domain, (request.params as { accountId: string }).accountId);
    const rules = accountRulesSchema.parse(request.body);
    request.auditTarget = `${found.local_part}@${domain.domain_name}`;
    const { reload } = await change((client) => client.query("UPDATE mail_accounts SET rules = $1 WHERE id = $2", [JSON.stringify(rules), found.id]));
    return { rules, reload };
  }));

  fastify.put("/api/domains/:id/mail/filters", owned(async (request, _reply, domain) => {
    const filters = domainFiltersSchema.parse(request.body);
    const { reload } = await change((client) => client.query("UPDATE domains SET mail_filters = $1 WHERE id = $2", [JSON.stringify(filters), domain.id]));
    return { filters, reload };
  }));

  // --- takma adlar ---

  async function noMailbox(client: PoolClient, domain: DomainRow, local: string) {
    const { rowCount } = await client.query("SELECT 1 FROM mail_accounts WHERE domain_id = $1 AND local_part = $2", [domain.id, local]);
    if (rowCount) throw new MailError("Bu adreste bir posta kutusu var. Yönlendirmeyi kutunun kendi ayarından yapın.", 409);
  }

  fastify.post("/api/domains/:id/mail/aliases", owned(async (request, reply, domain) => {
    const input = aliasSchema.parse(request.body);
    request.auditTarget = `${input.local_part}@${domain.domain_name}`;
    const { result, reload } = await change(async (client) => {
      await noMailbox(client, domain, input.local_part);
      const { rows: count } = await client.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM mail_aliases WHERE domain_id = $1", [domain.id]);
      if (count[0].n >= MAX_ALIASES) throw new MailError(`Bir alan adında en çok ${MAX_ALIASES} yönlendirme olabilir.`, 409);
      const { rows } = await client.query("INSERT INTO mail_aliases (domain_id, local_part, targets, enabled) VALUES ($1, $2, $3, $4) RETURNING id, local_part, targets, enabled", [domain.id, input.local_part, input.targets, input.enabled]);
      return rows[0];
    });
    reply.code(201);
    return { alias: result, reload };
  }));

  fastify.put<{ Params: { id: string; aliasId: string } }>("/api/domains/:id/mail/aliases/:aliasId", owned(async (request, _reply, domain) => {
    const id = parseIdParam((request.params as { aliasId: string }).aliasId);
    const input = aliasSchema.parse(request.body);
    request.auditTarget = `${input.local_part}@${domain.domain_name}`;
    const { result, reload } = await change(async (client) => {
      await noMailbox(client, domain, input.local_part);
      const { rows } = await client.query("UPDATE mail_aliases SET local_part = $1, targets = $2, enabled = $3 WHERE id = $4 AND domain_id = $5 RETURNING id, local_part, targets, enabled", [input.local_part, input.targets, input.enabled, id, domain.id]);
      if (!rows[0]) throw new MailError("Yönlendirme bulunamadı.", 404);
      return rows[0];
    });
    return { alias: result, reload };
  }));

  fastify.delete<{ Params: { id: string; aliasId: string } }>("/api/domains/:id/mail/aliases/:aliasId", owned(async (request, _reply, domain) => {
    const id = parseIdParam((request.params as { aliasId: string }).aliasId);
    const { reload } = await change(async (client) => {
      const { rows } = await client.query<{ local_part: string }>("DELETE FROM mail_aliases WHERE id = $1 AND domain_id = $2 RETURNING local_part", [id, domain.id]);
      if (!rows[0]) throw new MailError("Yönlendirme bulunamadı.", 404);
      request.auditTarget = `${rows[0].local_part}@${domain.domain_name}`;
    });
    return { ok: true, reload };
  }));

  // --- posta nerede? ---

  fastify.get<{ Querystring: { routing?: string } }>("/api/domains/:id/mail/routing", owned(async (request, _reply, domain) => {
    const { rows } = await fastify.pg.query<{ mail_routing: "local" | "external" }>("SELECT mail_routing FROM domains WHERE id = $1", [domain.id]);
    const routing = rows[0].mail_routing;
    const wanted = (request.query as { routing?: string }).routing;
    const shown = wanted === "local" || wanted === "external" ? wanted : routing;
    const mx = await detectMx(domain.domain_name);
    const outside = ["google", "microsoft", "yandex", "zoho", "other"].includes(mx.provider);
    return {
      routing,
      mx: { ...mx, label: PROVIDER_LABEL[mx.provider] },
      /** Panel ile DNS çelişiyorsa kullanıcıya gösterilecek uyarı. */
      warning: routing === "local" && outside
        ? `Alan adının MX kaydı ${PROVIDER_LABEL[mx.provider]} üzerinde ama bu sunucu da postayı kabul ediyor. Sitenizin formundan bu alan adına giden iletiler oraya ulaşmaz, burada kalır. Posta dışarıdaysa "Dış posta sunucusu" seçin.`
        : routing === "external" && mx.provider === "here" ? "Dış posta sunucusu seçili ama MX kaydı bu sunucuyu gösteriyor. Gelen iletiler geri döner." : null,
      suggested: outside ? "external" : mx.provider === "here" ? "local" : null,
      records: await mailDnsPreview(fastify.pg, domain, shown, mx),
    };
  }));

  fastify.put("/api/domains/:id/mail/routing", owned(async (request, _reply, domain) => {
    const { routing, confirm } = z.object({ routing: z.enum(["local", "external"]), confirm: z.boolean().default(false) }).parse(request.body);
    const mx = await detectMx(domain.domain_name);
    if (routing === "external" && (mx.provider === "here" || mx.provider === "none") && !confirm) {
      throw new MailError(mx.provider === "here" ? "MX kaydı bu sunucuyu gösteriyor. Önce posta sağlayıcınızın MX kaydını yazın; yoksa gelen iletiler geri döner." : "Bu alan adının MX kaydı yok. Dış sunucu seçilirse iletiler hiçbir yere ulaşmaz.", 409);
    }
    request.auditTarget = `${domain.domain_name} → ${routing === "local" ? "bu sunucu" : "dış posta sunucusu"}`;
    return { routing, reload: await setMailRouting(fastify.pg, domain.id, routing) };
  }));

  // --- teslimat izi ---

  fastify.get<{ Querystring: { address?: string } }>("/api/domains/:id/mail/trace", owned(async (request, _reply, domain) => {
    const address = String((request.query as { address?: string }).address ?? "").trim().toLowerCase();
    if (address && !/^[^\s@]{1,64}@[a-z0-9.-]{3,253}$/.test(address)) throw new MailError("Geçerli bir adres yazın.", 400);
    return JSON.parse(await runRoot(["mail-queue.py", "trace", domain.domain_name, ...(address ? [address] : [])]));
  }));

  // --- istemci ayarları ---

  /** Sertifikası bu ada verilmiş sunucu adı: posta programı uyarı göstermez. */
  async function mailHost(domain: string): Promise<string> {
    const own = `mail.${domain}`;
    const served = await servedCertificate(own, "127.0.0.1", 993);
    return served && !certificateCovers(served.names, own) && env.MAIL_HOSTNAME ? env.MAIL_HOSTNAME : own;
  }

  fastify.get("/api/domains/:id/mail/client-settings", owned(async (_request, _reply, domain) => clientSettings(await mailHost(domain.domain_name))));

  /** Alan adı burada barınmıyorsa hiçbir şey söylenmez. */
  async function hosted(domain: string): Promise<boolean> {
    const { rowCount } = await fastify.pg.query("SELECT 1 FROM domains d WHERE d.domain_name = $1 AND d.mail_routing = 'local' AND EXISTS (SELECT 1 FROM mail_accounts m WHERE m.domain_id = d.id)", [domain]);
    return Boolean(rowCount);
  }
  const limited = (request: FastifyRequest) => hitRateLimit(`mail-auto:${rateLimitAddress(clientIp(request))}`, 60, 60_000);

  fastify.get<{ Querystring: { emailaddress?: string } }>("/api/mail/autoconfig", async (request, reply) => {
    const fromHost = String(request.headers["x-forwarded-host"] ?? request.hostname).toLowerCase().replace(/:\d+$/, "").replace(/^autoconfig\./, "");
    const domain = String(request.query.emailaddress ?? "").toLowerCase().split("@")[1] || fromHost;
    if (limited(request) || !(await hosted(domain))) {
      reply.code(404);
      return { error: "Bulunamadı." };
    }
    reply.header("Content-Type", "text/xml; charset=utf-8");
    return autoconfigXml(domain, await mailHost(domain));
  });

  await fastify.register(async (xml) => {
    xml.addContentTypeParser(["text/xml", "application/xml"], { parseAs: "string", bodyLimit: 10_000 }, (_request, body, done) => done(null, body));
    xml.post("/api/mail/autodiscover", async (request, reply) => {
      const address = /<EMailAddress>\s*([^<\s]{3,320})\s*<\/EMailAddress>/i.exec(String(request.body ?? ""))?.[1].toLowerCase() ?? "";
      const domain = address.split("@")[1] ?? "";
      if (limited(request) || !(await hosted(domain))) {
        reply.code(404);
        return { error: "Bulunamadı." };
      }
      reply.header("Content-Type", "text/xml; charset=utf-8");
      return autodiscoverXml(address, await mailHost(domain));
    });
  });

  // --- IMAP ile taşıma ---

  interface ImportRow { id: string; mail_account_id: number; host: string; port: number; security: string; username: string; verify: boolean; since: string | null; folders: unknown; created_at: Date; local_part: string }
  const IMPORTS = `SELECT i.id, i.mail_account_id, i.host, i.port, i.security, i.verify, i.since::text, i.username, i.folders, i.created_at, m.local_part
                     FROM mail_imports i JOIN mail_accounts m ON m.id = i.mail_account_id WHERE i.domain_id = $1`;
  const importStatus = async (id: string) => JSON.parse(await runRoot(["imap-import.py", "status", id]));
  async function importRow(domain: DomainRow, id: string): Promise<ImportRow> {
    const { rows } = await fastify.pg.query<ImportRow>(`${IMPORTS} AND i.id = $2`, [domain.id, id]);
    if (!rows[0]) throw new MailError("Taşıma bulunamadı.", 404);
    return rows[0];
  }
  const startImport = (row: { id: string; host: string; port: number; security: string; verify: boolean; username: string; folders: unknown; since: string | null }, address: string, password: string) =>
    runRoot(["imap-import.py", "start"], { id: row.id, account: address, host: row.host, port: row.port, security: row.security, verify: row.verify, username: row.username, password, folders: row.folders, since: row.since, private: env.MAIL_IMPORT_PRIVATE }, 100_000).then((out) => JSON.parse(out));

  fastify.post("/api/domains/:id/mail/imports/check", owned(async (request) => {
    const input = importSource.parse(request.body);
    if (hitRateLimit(`imap-check:${request.currentUser!.id}`, 10, 60_000)) throw new MailError("Çok sık denendi. Bir dakika sonra yeniden deneyin.", 429);
    return JSON.parse(await runRoot(["imap-import.py", "check"], { ...input, private: env.MAIL_IMPORT_PRIVATE }, 90_000));
  }));

  fastify.get("/api/domains/:id/mail/imports", owned(async (_request, _reply, domain) => {
    const { rows } = await fastify.pg.query<ImportRow>(`${IMPORTS} ORDER BY i.created_at DESC LIMIT 100`, [domain.id]);
    return { imports: await Promise.all(rows.map(async ({ local_part, ...row }) => ({ ...row, address: `${local_part}@${domain.domain_name}`, status: await importStatus(row.id) }))) };
  }));

  fastify.post("/api/domains/:id/mail/imports", owned(async (request, reply, domain) => {
    const { password, account_id, ...input } = importStart.parse(request.body);
    const target = await account(domain, account_id);
    const address = `${target.local_part}@${domain.domain_name}`;
    request.auditTarget = `${input.host} → ${address}`;
    const id = randomBytes(12).toString("hex");
    const status = await startImport({ id, ...input }, address, password);
    await fastify.pg.query("INSERT INTO mail_imports (id, domain_id, mail_account_id, host, port, security, verify, username, folders, since) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [id, domain.id, target.id, input.host, input.port, input.security, input.verify, input.username, JSON.stringify(input.folders), input.since]);
    reply.code(202);
    return { id, status };
  }));

  /** Yarıda kalanı sürdürür; bitmişse yalnız sonradan gelen iletileri alır. */
  fastify.post<{ Params: { id: string; importId: string } }>("/api/domains/:id/mail/imports/:importId/resume", owned(async (request, reply, domain) => {
    const row = await importRow(domain, (request.params as { importId: string }).importId);
    const { password } = z.object({ password: z.string().min(1).max(1024) }).parse(request.body);
    const address = `${row.local_part}@${domain.domain_name}`;
    request.auditTarget = `${row.host} → ${address}`;
    reply.code(202);
    return { id: row.id, status: await startImport(row, address, password) };
  }));

  fastify.post<{ Params: { id: string; importId: string } }>("/api/domains/:id/mail/imports/:importId/stop", owned(async (request, _reply, domain) => {
    const row = await importRow(domain, (request.params as { importId: string }).importId);
    await runRoot(["imap-import.py", "stop", row.id]);
    return { ok: true };
  }));

  /** Yalnız taşıma kaydını siler; aktarılan iletiler kutuda kalır. */
  fastify.delete<{ Params: { id: string; importId: string } }>("/api/domains/:id/mail/imports/:importId", owned(async (request, _reply, domain) => {
    const row = await importRow(domain, (request.params as { importId: string }).importId);
    await runRoot(["imap-import.py", "forget", row.id]);
    await fastify.pg.query("DELETE FROM mail_imports WHERE id = $1", [row.id]);
    return { ok: true };
  }));
};

export default mailRulesRoutes;
