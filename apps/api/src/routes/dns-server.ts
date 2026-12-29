import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { changeDnssec, dnsServerStatus, dnsZone, joinPrimary, leavePrimary, pairingCode, saveSecondaries } from "../lib/dns-server.js";
import { applyDomainLocalDns } from "../lib/dnsProvision.js";
import { getOwnedDomain, parseIdParam } from "../lib/domain.js";
import { isZoneDeployed } from "../lib/localDns.js";
import { confirmPassword } from "../lib/reauth.js";
import { RootError } from "../lib/root.js";
import { invalidInput } from "../lib/validation.js";
import { env } from "../env.js";

const password = z.string().min(1).max(256);
const secondariesSchema = z.object({ password, secondaries: z.array(z.object({ name: z.string().trim().max(253), ip: z.ipv4("IPv4 adresi girin.") })).max(5) });
const dnssecSchema = z.object({ action: z.enum(["enable", "disable", "rollover"]), password });

/** Sunucunun kendi yetkili DNS'i: DNSSEC ve ikincil sunucular; yalnız yöneticiye açıktır. */
const dnsServerRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

  async function relay(reply: FastifyReply, run: () => Promise<unknown>) {
    try {
      return await run();
    } catch (err) {
      if (!(err instanceof RootError)) throw err;
      reply.code(409);
      return { error: err.message };
    }
  }

  /** Gövdeyi ve parolayı denetler; geçmezse yanıtı gönderip null döner. */
  function confirmed<T extends z.ZodType<{ password: string }>>(schema: T) {
    return async (request: Parameters<typeof confirmPassword>[1], reply: FastifyReply): Promise<z.infer<T> | null> => {
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        reply.code(400).send(invalidInput(parsed.error.issues));
        return null;
      }
      return (await confirmPassword(fastify, request, reply, parsed.data.password)) ? parsed.data : null;
    };
  }

  fastify.get("/api/dns-server", async (_, reply) => relay(reply, async () => ({ ...(await dnsServerStatus()), server_ip: env.SERVER_PUBLIC_IP ?? null })));

  fastify.get("/api/dns-server/zones/:id", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!domain) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    if (!isZoneDeployed(domain.domain_name)) return { domain: domain.domain_name, deployed: false };
    return relay(reply, async () => ({ ...(await dnsZone(domain.domain_name)), deployed: true }));
  });

  fastify.post("/api/dns-server/zones/:id/dnssec", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    const domain = id === null ? null : await getOwnedDomain(fastify.pg, id, request.currentUser!.id, request.currentUser!.role);
    if (!domain) {
      reply.code(404);
      return { error: "Alan adı bulunamadı." };
    }
    const body = await confirmed(dnssecSchema)(request, reply);
    if (!body) return reply;
    return relay(reply, async () => {
      await changeDnssec(body.action, domain.domain_name);
      return { ok: true };
    });
  });

  fastify.put("/api/dns-server/secondaries", async (request, reply) => {
    const body = await confirmed(secondariesSchema)(request, reply);
    if (!body) return reply;
    return relay(reply, async () => {
      await saveSecondaries(body.secondaries);
      return { ok: true };
    });
  });

  // Kod, bölgeleri çekebilen anahtarı taşır; bu yüzden parola ister ve GET değildir.
  fastify.post("/api/dns-server/pairing", async (request, reply) => {
    const body = await confirmed(z.object({ password }))(request, reply);
    if (!body) return reply;
    const ip = env.SERVER_PUBLIC_IP;
    if (!ip) {
      reply.code(409);
      return { error: "Sunucunun genel IP adresi tanımlı değil (SERVER_PUBLIC_IP)." };
    }
    return relay(reply, () => pairingCode(ip));
  });

  fastify.post("/api/dns-server/join", async (request, reply) => {
    const body = await confirmed(z.object({ password, code: z.string().trim().min(20).max(2_000) }))(request, reply);
    if (!body) return reply;
    return relay(reply, async () => {
      await joinPrimary(body.code);
      return { ok: true };
    });
  });

  fastify.post("/api/dns-server/leave", async (request, reply) => {
    const body = await confirmed(z.object({ password }))(request, reply);
    if (!body) return reply;
    return relay(reply, async () => {
      await leavePrimary();
      return { ok: true };
    });
  });

  // Yayındaki bölgeleri paneldeki kayıtlarla yeniden yazar; ikincil eklenince NS kaydı böyle girer.
  fastify.post("/api/dns-server/republish", async () => {
    const { rows } = await fastify.pg.query<{ id: number; domain_name: string }>("SELECT id, domain_name FROM domains ORDER BY id");
    const failed: Array<{ domain: string; error: string }> = [];
    let applied = 0;
    for (const domain of rows.filter((row) => isZoneDeployed(row.domain_name))) {
      const result = await applyDomainLocalDns(fastify.pg, domain.id, domain.domain_name);
      if (result.applied) applied += 1;
      else failed.push({ domain: domain.domain_name, error: result.apply_error ?? "Uygulanamadı." });
    }
    return { applied, failed };
  });
};

export default dnsServerRoutes;
