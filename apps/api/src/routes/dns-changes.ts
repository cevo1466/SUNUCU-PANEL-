import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { applyChanges, DnsChangeError, dnsHistory, listTemplates, planChange, type ChangeRequest } from "../lib/dns-changes.js";
import { revision } from "../lib/dns-plan.js";
import { templateSchema } from "../lib/dns-templates.js";
import { ZoneImportError } from "../lib/dns-zone-import.js";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { hostingRightProblem } from "../lib/hosting-rights.js";
import { renderZoneFile, secondaryNames, type ZoneRecord } from "../lib/localDns.js";
import { invalidInput } from "../lib/validation.js";

const ids = z.array(z.number().int().positive()).min(1).max(2_000);
const singleLine = z.string().trim().min(1).max(4_096).regex(/^[^\u0000-\u001f\u007f]+$/, "Değer tek satır olmalı.");
const changeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ttl"), ids, ttl: z.number().int().min(60).max(86_400) }),
  // Toplu değer değişikliği yalnız adres taşır: "eski IP yerine yeni IP".
  z.object({ kind: z.literal("content"), ids, from: singleLine, to: z.union([z.ipv4(), z.ipv6()], "Yeni değer bir IP adresi olmalı.") }),
  z.object({ kind: z.literal("delete"), ids }),
  z.object({ kind: z.literal("template"), template: z.string().max(40) }),
  z.object({ kind: z.literal("import"), zone: z.string().min(1).max(500_000), replace: z.boolean() }),
  z.object({ kind: z.literal("undo"), id: z.number().int().positive() }),
]);

/** Birden çok DNS kaydını etkileyen işlemler: önce önizlenir, görülen hali tek seferde uygulanır. */
const dnsChangeRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);

  async function ownDomain(request: FastifyRequest, reply: FastifyReply) {
    const id = parseIdParam((request.params as { id: string }).id);
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!domain) {
      reply.code(404).send({ error: "Alan adı bulunamadı." });
      return null;
    }
    const { rows } = await fastify.pg.query<{ user_id: number }>("SELECT user_id FROM domains WHERE id = $1", [domain.id]);
    const denied = await hostingRightProblem(fastify.pg, request.currentUser!, "dns", rows[0]?.user_id);
    if (denied) {
      reply.code(403).send({ error: denied });
      return null;
    }
    return domain;
  }

  async function plan(request: FastifyRequest, reply: FastifyReply) {
    const domain = await ownDomain(request, reply);
    if (!domain) return null;
    const parsed = changeSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400).send(invalidInput(parsed.error.issues));
      return null;
    }
    const change = parsed.data as ChangeRequest;
    if (change.kind === "content" && z.ipv4().safeParse(change.from).success !== z.ipv4().safeParse(change.to).success) {
      reply.code(400).send({ error: "IPv4 adresi yalnız IPv4 ile, IPv6 adresi yalnız IPv6 ile değiştirilebilir." });
      return null;
    }
    try {
      const { changes, warnings } = await planChange(fastify.pg, domain, change);
      return { domain, changes, warnings, revision: revision(changes) };
    } catch (err) {
      if (!(err instanceof DnsChangeError || err instanceof ZoneImportError)) throw err;
      reply.code(409).send({ error: err.message });
      return null;
    }
  }

  fastify.post("/api/domains/:id/dns/changes/preview", async (request, reply) => {
    const found = await plan(request, reply);
    return found ? { changes: found.changes, warnings: found.warnings, revision: found.revision } : reply;
  });

  fastify.post("/api/domains/:id/dns/changes", async (request, reply) => {
    const seen = z.object({ revision: z.string().max(64) }).safeParse(request.body);
    if (!seen.success) {
      reply.code(400);
      return invalidInput(seen.error.issues);
    }
    const found = await plan(request, reply);
    if (!found) return reply;
    if (found.revision !== seen.data.revision) {
      reply.code(409);
      return { error: "Kayıtlar siz önizlemeye bakarken değişti. Yeniden önizleyin." };
    }
    return applyChanges(fastify.pg, found.domain, found.changes, request.log);
  });

  fastify.get("/api/domains/:id/dns/history", async (request, reply) => {
    const domain = await ownDomain(request, reply);
    if (!domain) return reply;
    const { before } = request.query as { before?: string };
    return { entries: await dnsHistory(fastify.pg, domain.id, before ? (parseIdParam(before) ?? undefined) : undefined) };
  });

  fastify.get("/api/domains/:id/dns/export", async (request, reply) => {
    const domain = await ownDomain(request, reply);
    if (!domain) return reply;
    const { rows } = await fastify.pg.query<ZoneRecord>("SELECT record_type, name, content, ttl, priority, weight, port FROM dns_records WHERE domain_id = $1 ORDER BY id", [domain.id]);
    return { name: `${domain.domain_name}.zone`, zone: renderZoneFile(domain.domain_name, rows, await secondaryNames()).content };
  });

  fastify.get("/api/dns/templates", async () => ({ templates: await listTemplates(fastify.pg) }));

  fastify.post("/api/dns/templates", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const parsed = templateSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    await fastify.pg.query("INSERT INTO dns_templates (name, records) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET records = EXCLUDED.records", [parsed.data.name, JSON.stringify(parsed.data.records)]);
    return { ok: true };
  });

  fastify.delete("/api/dns/templates/:id", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const { rowCount } = id === null ? { rowCount: 0 } : await fastify.pg.query("DELETE FROM dns_templates WHERE id = $1", [id]);
    if (!rowCount) {
      reply.code(404);
      return { error: "Şablon bulunamadı." };
    }
    return { ok: true };
  });
};

export default dnsChangeRoutes;
