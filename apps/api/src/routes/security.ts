import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { recordAuth } from "../lib/audit.js";
import { addressSource } from "../lib/client-ip.js";
import { askGuard, guardActor, GuardError } from "../lib/guard.js";
import { inspectGuardState } from "../lib/modules.js";
import { confirmPassword } from "../lib/reauth.js";
import { RootError } from "../lib/root.js";
import {
  cancelScan,
  purgeFile,
  quarantineFile,
  removeScanner,
  restoreFile,
  saveScanSchedule,
  scanReport,
  scanStatus,
  startScan,
  startSignatureUpdate,
} from "../lib/scan.js";
import { changeSecurityEvent, collectSecurityEvents, listSecurityEvents, saveNotifyLevel } from "../lib/security-events.js";
import { secondFactorLimited, verifyTotp } from "../lib/two-factor.js";
import { accessStats, accessStatus, prepareCountries, setPanelAccess, setSiteAccess, testAccess, updateCountries } from "../lib/access.js";
import { clientIp } from "../lib/client-ip.js";
import { invalidInput } from "../lib/validation.js";
import { removeWaf, saveWafSite, startWafInstall, undoWafSite, wafStatus } from "../lib/waf.js";

const password = z.string().min(1).max(256);
const address = z.string().trim().min(2).max(64);
const country = z.string().regex(/^[A-Z]{2}$/, "Ülke kodu iki harfli olmalı.");
const note = z.string().max(200).optional();
const id = z.string().regex(/^[0-9a-f]{12}$/);
const minutes = z.number().int().min(1).max(525_600).nullable().optional();

const changeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("enable") }),
  z.object({ kind: z.literal("disable") }),
  z.object({ kind: z.literal("strict"), data: z.object({ on: z.boolean() }) }),
  z.object({ kind: z.literal("block_add"), data: z.object({ address, note, minutes }) }),
  z.object({ kind: z.literal("block_remove"), data: z.object({ id }) }),
  z.object({ kind: z.literal("trust_add"), data: z.object({ address, note }) }),
  z.object({ kind: z.literal("trust_remove"), data: z.object({ id }) }),
  z.object({
    kind: z.literal("port_set"),
    data: z.object({
      protocol: z.enum(["tcp", "udp"]),
      port: z.string().max(11),
      access: z.enum(["open", "limited", "closed"]),
      sources: z.array(address).max(200).optional(),
      countries: z.array(country).max(20).optional(),
      note,
    }),
  }),
  z.object({ kind: z.literal("port_remove"), data: z.object({ id }) }),
  z.object({ kind: z.literal("import"), data: z.object({ rules: z.record(z.string(), z.unknown()) }) }),
  z.object({ kind: z.literal("revert"), data: z.object({ revision: z.number().int().min(0) }) }),
]);
const applySchema = z.object({ change: changeSchema, revision: z.number().int().min(0), password: password.optional() });
const tokenSchema = z.object({ token: z.string().min(8).max(100) });

const jail = z.enum(["ssh", "mail", "ftp", "panel", "wordpress", "web"]);
const jailSchema = z.object({
  enabled: z.boolean(),
  maxretry: z.number().int(),
  findtime: z.number().int(),
  bantime: z.number().int(),
});
const banSchema = z.object({ name: jail, address });
// Sunucuda önceden var olan jail'lerin engeli de kaldırılabilir.
const unbanSchema = z.object({ name: z.string().regex(/^[\w.-]{1,64}$/), address });

const user = z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/);
const keySchema = z.object({ user, key: z.string().min(20).max(4000), label: z.string().max(80).optional(), password });
const keyRemoveSchema = z.object({ user, fingerprint: z.string().max(100), password });

const wafSiteSchema = z.object({
  mode: z.enum(["off", "monitor", "block"]),
  exceptions: z.array(z.object({ rule: z.string().max(10), path: z.string().max(201) })).max(50),
});

const entryId = z.string().regex(/^[0-9a-f]{16}$/, "Geçersiz kayıt.");
const scanSchema = z.object({ domain: z.string().max(253).nullable(), path: z.string().max(1000).optional() });
const scheduleSchema = z.object({ every: z.enum(["off", "daily", "weekly"]), hour: z.number().int().min(0).max(23) });
const accessSchema = z.object({
  countries: z.enum(["any", "only", "except"]),
  codes: z.array(country).max(60),
  allow: z.array(address).max(1000),
  deny: z.array(address).max(1000),
});
const domainName = z.string().max(253);
const terminalId = z.string().regex(/^[0-9a-f]{32}$/);
const size = z.number().int().min(5).max(400);
const terminalSchema = z.object({ password, code: z.string().trim().regex(/^\d{6}$/, "Uygulamadaki 6 haneli kodu yazın."), cols: size, rows: size });
const quarantineSchema = z.object({ report: entryId, index: z.number().int().min(0) });

/** Güvenlik Merkezi. Sunucunun bütününü etkilediği için yalnız yöneticiye açıktır. */
const securityRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAdmin);

  /** Gövdeyi doğrular, işi yapar; servisin açıklamalı hatasını olduğu gibi iletir. */
  async function handle<T>(request: FastifyRequest, reply: FastifyReply, schema: z.ZodType<T>, run: (input: T) => Promise<unknown>) {
    const parsed = schema.safeParse(request.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return invalidInput(parsed.error.issues);
    }
    return relay(reply, () => run(parsed.data));
  }

  async function relay(reply: FastifyReply, run: () => Promise<unknown>) {
    try {
      const result = await run();
      return reply.sent ? reply : (result ?? { ok: true });
    } catch (err) {
      if (!(err instanceof GuardError || err instanceof RootError)) throw err;
      reply.code(err instanceof GuardError ? err.status : 409);
      return { error: err.message };
    }
  }

  const ask = (request: FastifyRequest, op: string, args: Record<string, unknown> = {}) => {
    // İşlem geçmişinde neyin değiştiği görünsün: adres, servis ya da kullanıcı.
    const target = args.address ?? args.name ?? args.user;
    if (typeof target === "string") request.auditTarget = target;
    return askGuard(op, args, guardActor(request));
  };
  /** Servisin yazdığı özet ("203.0.113.5 engellendi") işlem geçmişine de geçer. */
  const change = async (request: FastifyRequest, op: string, args: Record<string, unknown>) => {
    const result = (await ask(request, op, args)) as { summary?: string };
    request.auditTarget = result.summary ?? null;
    return result;
  };
  const passwordOk = (request: FastifyRequest, reply: FastifyReply, value: string | undefined) => confirmPassword(fastify, request, reply, value ?? "");
  const anything = z.object({});

  fastify.get("/api/security/overview", async (request, reply) =>
    relay(reply, async () => {
      try {
        return { installed: true, state: "installed_running", ...(await ask(request, "overview") as object) };
      } catch (err) {
        if (err instanceof GuardError && err.status === 503) {
          const real = await inspectGuardState();
          return {
            installed: false,
            state: real.state,
            detail: real.detail,
            runner_available: real.runner_available,
          };
        }
        throw err;
      }
    }),
  );

  fastify.get("/api/security/firewall", async (request, reply) => relay(reply, () => ask(request, "firewall.status")));
  fastify.get("/api/security/firewall/export", async (request, reply) => relay(reply, () => ask(request, "firewall.export")));
  fastify.post("/api/security/firewall/preview", async (request, reply) =>
    handle(request, reply, z.object({ change: changeSchema }), async ({ change: wanted }) => {
      if (wanted.kind === "port_set" && wanted.data.countries?.length) await prepareCountries(wanted.data.countries);
      return ask(request, "firewall.preview", wanted);
    }),
  );
  fastify.post("/api/security/firewall/apply", async (request, reply) =>
    handle(request, reply, applySchema, async ({ change: wanted, revision, password: typed }) => {
      // Korumayı kaldırmak açık kalmış bir oturumla yapılamasın.
      if (wanted.kind === "disable" && !(await passwordOk(request, reply, typed))) return undefined;
      return change(request, "firewall.apply", { ...wanted, revision });
    }),
  );
  fastify.post("/api/security/firewall/confirm", async (request, reply) =>
    handle(request, reply, tokenSchema, (input) => change(request, "firewall.confirm", input)),
  );
  fastify.post("/api/security/firewall/rollback", async (request, reply) =>
    handle(request, reply, anything, () => ask(request, "firewall.rollback")),
  );

  fastify.get("/api/security/fail2ban", async (request, reply) => relay(reply, () => ask(request, "fail2ban.status")));
  fastify.post("/api/security/fail2ban/install", async (request, reply) =>
    handle(request, reply, anything, () => ask(request, "fail2ban.install")),
  );
  fastify.put<{ Params: { name: string } }>("/api/security/fail2ban/jails/:name", async (request, reply) => {
    const name = jail.safeParse(request.params.name);
    if (!name.success) {
      reply.code(404);
      return { error: "Böyle bir koruma yok." };
    }
    return handle(request, reply, jailSchema, (input) => ask(request, "fail2ban.save", { ...input, name: name.data }));
  });
  fastify.post("/api/security/fail2ban/ban", async (request, reply) =>
    handle(request, reply, banSchema, (input) => ask(request, "fail2ban.ban", input)),
  );
  fastify.post("/api/security/fail2ban/unban", async (request, reply) =>
    handle(request, reply, unbanSchema, (input) => ask(request, "fail2ban.unban", input)),
  );

  fastify.get("/api/security/ssh", async (request, reply) => relay(reply, () => ask(request, "ssh.status")));
  fastify.post("/api/security/ssh/keys", async (request, reply) =>
    handle(request, reply, keySchema, async ({ password: typed, ...input }) =>
      (await passwordOk(request, reply, typed)) ? ask(request, "ssh.key_add", input) : undefined,
    ),
  );
  fastify.post("/api/security/ssh/keys/remove", async (request, reply) =>
    handle(request, reply, keyRemoveSchema, async ({ password: typed, ...input }) =>
      (await passwordOk(request, reply, typed)) ? ask(request, "ssh.key_remove", input) : undefined,
    ),
  );
  fastify.post("/api/security/ssh/sessions/close", async (request, reply) =>
    handle(request, reply, z.object({ id: z.string().regex(/^[\w-]{1,32}$/) }), (input) => ask(request, "ssh.session_close", input)),
  );

  fastify.get("/api/security/waf", async (_request, reply) => relay(reply, () => wafStatus(fastify)));
  fastify.post("/api/security/waf/install", async (request, reply) =>
    handle(request, reply, anything, async () => {
      startWafInstall((err) => request.log.warn({ err }, "WAF kurulamadı"));
      reply.code(202);
    }),
  );
  fastify.post("/api/security/waf/remove", async (request, reply) =>
    handle(request, reply, z.object({ password }), async (input) => {
      if (await passwordOk(request, reply, input.password)) await removeWaf();
    }),
  );
  /** Yalnız paneldeki bir alan adı; adı veritabanındaki yazımıyla döner. */
  const site = async (request: FastifyRequest, reply: FastifyReply, name: string) => {
    const { rows } = await fastify.pg.query<{ domain_name: string }>("SELECT domain_name FROM domains WHERE lower(domain_name) = lower($1)", [name]);
    if (!rows[0]) reply.code(404).send({ error: "Alan adı bulunamadı." });
    request.auditTarget = rows[0]?.domain_name ?? null;
    return rows[0]?.domain_name;
  };
  fastify.put<{ Params: { domain: string } }>("/api/security/waf/sites/:domain", async (request, reply) =>
    handle(request, reply, wafSiteSchema, async (input) => {
      const domain = await site(request, reply, request.params.domain);
      if (domain) await saveWafSite(domain, input.mode, input.exceptions);
    }),
  );
  fastify.post<{ Params: { domain: string } }>("/api/security/waf/sites/:domain/undo", async (request, reply) =>
    handle(request, reply, anything, async () => {
      const domain = await site(request, reply, request.params.domain);
      if (domain) await undoWafSite(domain);
    }),
  );

  fastify.get("/api/security/scan", async (_request, reply) => relay(reply, scanStatus));
  fastify.get<{ Params: { id: string } }>("/api/security/scan/reports/:id", async (request, reply) => relay(reply, () => scanReport(request.params.id)));
  fastify.post("/api/security/scan/start", async (request, reply) =>
    handle(request, reply, scanSchema, async ({ domain, path }) => {
      const name = domain === null ? null : await site(request, reply, domain);
      if (name === undefined) return;
      startScan({ domain: name, path: path ?? "" }, (err) => request.log.warn({ err }, "Tarama tamamlanamadı"));
      reply.code(202);
    }),
  );
  fastify.post("/api/security/scan/cancel", async (request, reply) => handle(request, reply, anything, async () => void (await cancelScan())));
  fastify.post("/api/security/scan/signatures", async (request, reply) =>
    handle(request, reply, anything, async () => {
      startSignatureUpdate((err) => request.log.warn({ err }, "İmzalar güncellenemedi"));
      reply.code(202);
    }),
  );
  fastify.put("/api/security/scan/schedule", async (request, reply) =>
    handle(request, reply, scheduleSchema, async ({ every, hour }) => void (await saveScanSchedule(every, hour))),
  );
  fastify.post("/api/security/scan/remove", async (request, reply) => handle(request, reply, anything, async () => void (await removeScanner())));
  fastify.post("/api/security/scan/quarantine", async (request, reply) =>
    handle(request, reply, quarantineSchema, async ({ report, index }) => void (await quarantineFile(report, index))),
  );
  fastify.post("/api/security/scan/restore", async (request, reply) =>
    handle(request, reply, z.object({ id: entryId }), async (input) => {
      request.auditTarget = await restoreFile(input.id);
    }),
  );
  fastify.get("/api/security/addresses", async () => addressSource());
  fastify.get("/api/security/access", async (_request, reply) => relay(reply, () => accessStatus(fastify)));
  fastify.get("/api/security/access/stats", async (_request, reply) => relay(reply, accessStats));
  fastify.post("/api/security/access/test", async (request, reply) =>
    handle(request, reply, z.object({ policy: accessSchema, ip: address }), ({ policy, ip }) => testAccess(policy, ip)),
  );
  fastify.post("/api/security/access/site", async (request, reply) =>
    handle(request, reply, z.object({ domain: domainName, policy: accessSchema.nullable() }), async ({ domain, policy }) => {
      request.auditTarget = domain;
      await setSiteAccess(domain, policy);
    }),
  );
  fastify.post("/api/security/access/panel", async (request, reply) =>
    handle(request, reply, z.object({ policy: accessSchema.nullable(), password }), async (input) => {
      if (await passwordOk(request, reply, input.password)) await setPanelAccess(input.policy, clientIp(request));
    }),
  );
  fastify.post("/api/security/access/update", async (request, reply) => handle(request, reply, anything, updateCountries));

  fastify.get("/api/security/events", async () => listSecurityEvents(fastify.pg));
  fastify.post("/api/security/events/refresh", async (request, reply) =>
    handle(request, reply, anything, () => collectSecurityEvents(fastify.pg, (err) => request.log.warn({ err }, "güvenlik olayı kaynağı okunamadı"), true)),
  );
  fastify.post("/api/security/events/change", async (request, reply) =>
    handle(request, reply, z.object({ id: z.number().int().positive(), action: z.enum(["seen", "close"]) }), async (input) => {
      const detail = await changeSecurityEvent(fastify.pg, input.id, input.action, request.currentUser!.email);
      if (!detail) throw new GuardError("Olay kapanmış veya hâlâ sürüyor. Sayfayı yenileyin.", 409);
      request.auditTarget = detail.slice(0, 200);
    }),
  );
  fastify.put("/api/security/events/settings", async (request, reply) =>
    handle(request, reply, z.object({ notify_level: z.number().int().min(0).max(4).nullable() }), async (input) => {
      await saveNotifyLevel(fastify.pg, input.notify_level);
    }),
  );

  /** Tuş vuruşları yalnız şifreli yolda gider: HTTPS veya SSH tüneli (tarayıcı kendi makinesine bağlanır). */
  function safeTransport(request: FastifyRequest): boolean {
    if (String(request.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() === "https") return true;
    return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(request.headers.host ?? "");
  }
  fastify.get("/api/security/terminal", async (request, reply) =>
    relay(reply, async () => {
      const { rows } = await fastify.pg.query("SELECT totp_enabled_at FROM users WHERE id = $1", [request.currentUser!.loginId]);
      return { ...((await ask(request, "terminal.status")) as object), two_factor: rows[0]?.totp_enabled_at != null, secure: safeTransport(request) };
    }),
  );
  fastify.post("/api/security/terminal/start", async (request, reply) =>
    handle(request, reply, terminalSchema, async ({ password: typed, code, cols, rows }) => {
      if (!safeTransport(request)) throw new GuardError("Web terminali yalnız HTTPS veya SSH tüneliyle açılır.", 403);
      if (!(await passwordOk(request, reply, typed))) return undefined;
      const userId = request.currentUser!.loginId;
      if (secondFactorLimited(userId)) throw new GuardError("Çok fazla deneme. On dakika sonra yeniden deneyin.", 429);
      // Kod istenmeyen hesap terminal açamaz: çalınan tek bir parola sunucuda kabuk vermesin.
      if (!(await verifyTotp(fastify.pg, userId, code))) {
        await recordAuth(fastify, request, "login.failed", { outcome: "denied" });
        throw new GuardError("Doğrulama kodu hatalı veya daha önce kullanılmış. Yeni kodu bekleyin.", 403);
      }
      return ask(request, "terminal.start", { cols, rows });
    }),
  );
  fastify.get("/api/security/terminal/output", async (request, reply) => {
    const { id: session, after } = request.query as { id?: string; after?: string };
    return relay(reply, () => ask(request, "terminal.read", { id: session, after }));
  });
  fastify.post("/api/security/terminal/input", async (request, reply) =>
    handle(request, reply, z.object({ id: terminalId, data: z.base64().max(200_000) }), (input) => ask(request, "terminal.write", input)),
  );
  fastify.post("/api/security/terminal/resize", async (request, reply) =>
    handle(request, reply, z.object({ id: terminalId, cols: size, rows: size }), (input) => ask(request, "terminal.resize", input)),
  );
  fastify.post("/api/security/terminal/stop", async (request, reply) => handle(request, reply, anything, () => ask(request, "terminal.stop")));

  fastify.post("/api/security/scan/purge", async (request, reply) =>
    handle(request, reply, z.object({ id: entryId, password }), async (input) => {
      if (await passwordOk(request, reply, input.password)) request.auditTarget = await purgeFile(input.id);
    }),
  );
};

export default securityRoutes;
