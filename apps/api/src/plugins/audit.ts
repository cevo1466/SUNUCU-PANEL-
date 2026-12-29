import fp from "fastify-plugin";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { CHANGE_LABELS, recordEvent } from "../lib/audit.js";

declare module "fastify" {
  interface FastifyRequest {
    auditTarget: string | null;
  }
  interface FastifyInstance {
    /** Değişiklik yapan ama adı tanımlanmamış uçlar; self-test boş olmasını bekler. */
    unlabelledChanges: string[];
  }
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Kendi kayıtlarını kendileri yazar (auth, hesap) ya da panel kimliği taşımaz (webmail). */
const SELF_RECORDED = /^\/api\/(auth|account|webmail)(\/|$)/;

function changeAction(request: FastifyRequest): string | null {
  const url = request.routeOptions.url;
  if (!url || READ_METHODS.has(request.method) || !url.startsWith("/api/") || SELF_RECORDED.test(url)) return null;
  const action = `${request.method} ${url}`;
  return CHANGE_LABELS[action] === null ? null : action;
}

/**
 * İşlem kaydı tek noktadan yazılır: değişiklik yapan her istek, ucu kim
 * eklerse eklesin kayda girer. İstek gövdesi kaydedilmez (parola taşıyabilir).
 */
const auditPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.decorateRequest("auditTarget", null);
  fastify.decorate("unlabelledChanges", []);

  fastify.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) {
      const action = `${method} ${route.url}`;
      if (READ_METHODS.has(method) || !route.url.startsWith("/api/") || SELF_RECORDED.test(route.url)) continue;
      if (!(action in CHANGE_LABELS)) fastify.unlabelledChanges.push(action);
    }
  });

  // Domain adı işlemden ÖNCE okunur: silme sonrası kayıt artık yoktur.
  fastify.addHook("preHandler", async (request) => {
    if (!request.currentUser || !changeAction(request)) return;
    const id = Number((request.params as { id?: string }).id);
    if (Number.isInteger(id) && id > 0 && id < 2 ** 31) {
      // Yalnız domain uçlarında `:id` bir domaindir.
      if (!request.routeOptions.url!.startsWith("/api/domains/")) {
        request.auditTarget = `#${id}`;
        return;
      }
      const { rows } = await fastify.pg.query("SELECT domain_name FROM domains WHERE id = $1", [id]);
      request.auditTarget = rows[0]?.domain_name ?? `#${id}`;
    } else {
      const name = (request.body as { domain_name?: unknown } | undefined)?.domain_name;
      if (typeof name === "string") request.auditTarget = name;
    }
  });

  fastify.addHook("onResponse", async (request, reply) => {
    const action = request.currentUser && changeAction(request);
    if (!action) return;
    await recordEvent(fastify, request, {
      kind: "change",
      action,
      actor: request.apiKeyName ? `${request.currentUser!.email} (API: ${request.apiKeyName})` : request.currentUser!.email,
      userId: request.currentUser!.loginId,
      target: request.auditTarget,
      outcome: reply.statusCode < 400 ? "ok" : reply.statusCode === 401 || reply.statusCode === 403 ? "denied" : "error",
    });
  });
};

export default fp(auditPlugin, { name: "audit", dependencies: ["db", "auth"] });
