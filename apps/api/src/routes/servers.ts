import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { HostMetrics, Role } from "@studio-panel/shared";
import { z } from "zod";
import { AppsAgentError, appsModuleEnabled } from "../lib/apps-agent.js";
import { parseIdParam } from "../lib/domain.js";
import { getLatestHost } from "../lib/metrics-history.js";
import { rootArgs } from "../lib/root.js";
import { readServerHealth } from "../lib/server-health.js";
import { readServerLog, restartService, ServiceRestartError, type LogSource } from "../lib/server-logs.js";
import {
  buildNodeInstallScript,
  callRemoteAgent,
  checkServerHealth,
  generateServerCertBundle,
  getManagedServer,
  hasServerAccess,
  sealSecret,
  serverCreateSchema,
  serverUpdateSchema,
  toPublicServer,
  userServerAccess,
  type ManagedServerRow,
  type ServerAccessLevel,
} from "../lib/servers.js";
import { listServersWithLoad } from "../lib/hosting-platforms.js";
import { invalidInput } from "../lib/validation.js";
import crypto from "node:crypto";

const execFileAsync = promisify(execFile);
const NODE_LOG_SOURCES = ["agent", "docker", "nginx", "system"] as const;
type NodeLogSource = (typeof NODE_LOG_SOURCES)[number];

const permissionSchema = z.object({
  user_id: z.number().int().positive(),
  access_level: z.enum(["viewer", "operator", "deployer"]),
});

/**
 * Çoklu sunucu yönetimi.
 * Tek sunuculu kurulumlarda tablo boştur; yalnız yerel sunucu özetlenir.
 * Uzak sunucular mTLS + Bearer belirteci ile konuşur ve sunucu bazlı yetkiyle
 * (viewer / operator / deployer) paylaşılabilir.
 */
const serversRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("preHandler", fastify.requireAuth);

  fastify.setErrorHandler((err, _request, reply) => {
    if (err instanceof z.ZodError) {
      const own = err.issues.find((issue) => !/^(Invalid|Too|Unrecognized|Expected)/.test(issue.message));
      return reply.code(400).send(own ? { error: own.message } : invalidInput(err.issues));
    }
    if (err instanceof AppsAgentError) {
      return reply.code(err.status).send({ error: err.message });
    }
    if ((err as { code?: string }).code === "23505") {
      return reply.code(409).send({ error: "Bu ad veya kısa adla kayıtlı bir sunucu zaten var." });
    }
    throw err;
  });

  async function requireRemoteServer(
    request: FastifyRequest,
    reply: FastifyReply,
    required: ServerAccessLevel,
  ): Promise<ManagedServerRow | null> {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) {
      reply.code(400).send({ error: "Geçersiz sunucu kimliği." });
      return null;
    }
    const server = await getManagedServer(fastify.pg, id);
    if (!server) {
      reply.code(404).send({ error: "Sunucu bulunamadı." });
      return null;
    }
    const allowed = await hasServerAccess(fastify.pg, request.currentUser!, id, required);
    if (!allowed) {
      reply.code(403).send({ error: "Bu sunucu üzerinde bu işlem için yetkiniz yok." });
      return null;
    }
    request.auditTarget = server.name;
    return server;
  }

  fastify.get("/api/servers", async (request) => {
    const user = request.currentUser!;
    if (user.role === "admin") {
      const [localMetrics, rows, { rows: localCounts }] = await Promise.all([
        getLatestHost().catch(() => null),
        listServersWithLoad(fastify.pg),
        fastify.pg.query<{ count: number }>(
          "SELECT COUNT(*)::int AS count FROM domains WHERE hosting_platform = 'linux' AND linux_server_id IS NULL AND parent_id IS NULL",
        ),
      ]);
      return {
        local: {
          id: "local" as const,
          name: "Bu sunucu (yerel)",
          host: os.hostname(),
          platform: "linux" as const,
          os_info: `${os.type()} ${os.release()} (${os.arch()})`,
          cpu_cores: os.cpus().length,
          memory_total_bytes: os.totalmem(),
          hosted_domains: Number(localCounts[0]?.count ?? 0),
          status: "online" as const,
          maintenance_mode: false,
          accepting_accounts: true,
          apps_module: appsModuleEnabled(),
          metrics: localMetrics,
        },
        servers: rows.map((row) => toPublicServer(row, "admin")),
      };
    }
    const { rows } = await fastify.pg.query<ManagedServerRow & { access_level: ServerAccessLevel }>(
      `SELECT s.*, p.access_level,
              (
                CASE WHEN s.platform = 'windows' THEN (
                  SELECT COUNT(*)::int FROM domains d WHERE d.hosting_platform = 'windows' AND d.windows_server_id = s.id AND d.parent_id IS NULL
                ) ELSE (
                  SELECT COUNT(*)::int FROM domains d WHERE d.hosting_platform = 'linux' AND d.linux_server_id = s.id AND d.parent_id IS NULL
                ) END
              ) AS hosted_domains
         FROM managed_servers s
         JOIN server_permissions p ON p.server_id = s.id
        WHERE p.user_id = $1
        ORDER BY s.name`,
      [user.id],
    );
    return {
      local: null,
      servers: rows.map((row) => toPublicServer(row, row.access_level)),
    };
  });

  fastify.post("/api/servers", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const input = serverCreateSchema.parse(request.body);
    request.auditTarget = input.name;
    const bundle = await generateServerCertBundle(input.host, input.slug);
    const { rows } = await fastify.pg.query<ManagedServerRow>(
      `INSERT INTO managed_servers
         (name, slug, host, port, notes, token_encrypted, ca_cert_pem, client_cert_pem, client_key_encrypted, agent_cert_pem, agent_key_encrypted, public_ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        input.name,
        input.slug,
        input.host,
        input.port,
        input.notes,
        sealSecret(bundle.token),
        bundle.caCertPem,
        bundle.clientCertPem,
        sealSecret(bundle.clientKeyPem),
        bundle.agentCertPem,
        sealSecret(bundle.agentKeyPem),
        input.public_ip,
      ],
    );
    reply.code(201);
    return { server: toPublicServer(rows[0], "admin") };
  });

  fastify.put("/api/servers/:id", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) return reply.code(400).send({ error: "Geçersiz sunucu." });
    const existing = await getManagedServer(fastify.pg, id);
    if (!existing) return reply.code(404).send({ error: "Sunucu bulunamadı." });
    const input = serverUpdateSchema.parse(request.body);
    request.auditTarget = input.name;

    // Host değiştiyse SAN uyumu için mTLS sertifikaları da yeniden üretilir.
    const nextMaintenance = input.maintenance_mode ?? Boolean(existing.maintenance_mode);
    const nextAccepting = input.accepting_accounts ?? existing.accepting_accounts !== false;
    const nextCapacity =
      input.max_domains_capacity !== undefined ? input.max_domains_capacity : (existing.max_domains_capacity ?? null);

    if (input.host !== existing.host) {
      const bundle = await generateServerCertBundle(input.host, existing.slug);
      const { rows } = await fastify.pg.query<ManagedServerRow>(
        `UPDATE managed_servers
            SET name = $2, host = $3, port = $4, enabled = $5, notes = $6,
                ca_cert_pem = $7, client_cert_pem = $8, client_key_encrypted = $9,
                agent_cert_pem = $10, agent_key_encrypted = $11, public_ip = $12,
                maintenance_mode = $13, accepting_accounts = $14, max_domains_capacity = $15,
                status = 'pending', updated_at = NOW()
          WHERE id = $1 RETURNING *`,
        [
          id,
          input.name,
          input.host,
          input.port,
          input.enabled,
          input.notes,
          bundle.caCertPem,
          bundle.clientCertPem,
          sealSecret(bundle.clientKeyPem),
          bundle.agentCertPem,
          sealSecret(bundle.agentKeyPem),
          input.public_ip,
          nextMaintenance,
          nextAccepting,
          nextCapacity,
        ],
      );
      return { server: toPublicServer(rows[0], "admin") };
    }

    const { rows } = await fastify.pg.query<ManagedServerRow>(
      `UPDATE managed_servers
          SET name = $2, host = $3, port = $4, enabled = $5, notes = $6, public_ip = $7,
              maintenance_mode = $8, accepting_accounts = $9, max_domains_capacity = $10, updated_at = NOW()
        WHERE id = $1 RETURNING *`,
      [id, input.name, input.host, input.port, input.enabled, input.notes, input.public_ip, nextMaintenance, nextAccepting, nextCapacity],
    );
    return { server: toPublicServer(rows[0], "admin") };
  });

  fastify.delete("/api/servers/:id", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) return reply.code(400).send({ error: "Geçersiz sunucu." });
    const existing = await getManagedServer(fastify.pg, id);
    if (!existing) return reply.code(404).send({ error: "Sunucu bulunamadı." });
    request.auditTarget = existing.name;
    const { rows: apps } = await fastify.pg.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM apps WHERE server_id = $1",
      [id],
    );
    if ((apps[0]?.count ?? 0) > 0) {
      return reply.code(409).send({ error: "Bu sunucuya bağlı uygulamalar var. Önce uygulamaları kaldırın." });
    }
    await fastify.pg.query("DELETE FROM managed_servers WHERE id = $1", [id]);
    await execFileAsync("sudo", rootArgs("node-transit.sh", "remove", String(id)), { timeout: 20_000 }).catch((err: unknown) =>
      request.log.warn({ err }, "uzak sunucunun bağlantı sertifikası silinemedi"),
    );
    return { ok: true };
  });

  fastify.post("/api/servers/:id/test", async (request, reply) => {
    const server = await requireRemoteServer(request, reply, "viewer");
    if (!server) return;
    const res = await checkServerHealth(fastify.pg, server);
    return {
      ok: res.ok,
      status: res.status,
      latency_ms: res.latency_ms,
      agent_version: res.agent_version,
      docker_version: res.docker_version,
      os_info: res.os_info,
      cpu_cores: res.cpu_cores,
      memory_total_bytes: res.memory_total_bytes,
      error: res.error,
    };
  });

  fastify.post("/api/servers/:id/rotate-token", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) return reply.code(400).send({ error: "Geçersiz sunucu." });
    const existing = await getManagedServer(fastify.pg, id);
    if (!existing) return reply.code(404).send({ error: "Sunucu bulunamadı." });
    request.auditTarget = existing.name;
    const token = crypto.randomBytes(32).toString("hex");
    await fastify.pg.query(
      "UPDATE managed_servers SET token_encrypted = $2, status = 'pending', updated_at = NOW() WHERE id = $1",
      [id, sealSecret(token)],
    );
    return { ok: true };
  });

  fastify.get("/api/servers/:id/install-script", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) return reply.code(400).send({ error: "Geçersiz sunucu." });
    const server = await getManagedServer(fastify.pg, id);
    if (!server) return reply.code(404).send({ error: "Sunucu bulunamadı." });
    return {
      script: await buildNodeInstallScript(server),
      env_summary: { host: server.host, port: server.port, slug: server.slug },
    };
  });

  fastify.get("/api/servers/:id/metrics", async (request, reply) => {
    const rawId = (request.params as { id: string }).id;
    if (rawId === "local") {
      if (request.currentUser!.role !== "admin") return reply.code(403).send({ error: "Yalnız yönetici erişebilir." });
      return { server_id: "local" as const, metrics: await getLatestHost().catch(() => null) };
    }
    const server = await requireRemoteServer(request, reply, "viewer");
    if (!server) return;
    if (!server.enabled) return reply.code(409).send({ error: "Sunucu devre dışı." });
    const metrics = await callRemoteAgent<HostMetrics>(server, "GET", "/host/metrics", undefined, 10_000);
    await fastify.pg
      .query("UPDATE managed_servers SET last_metrics = $2::jsonb, last_seen_at = NOW(), status = 'online' WHERE id = $1", [
        server.id,
        JSON.stringify(metrics),
      ])
      .catch(() => undefined);
    return { server_id: server.id, metrics };
  });

  fastify.get("/api/servers/:id/services", async (request, reply) => {
    const rawId = (request.params as { id: string }).id;
    if (rawId === "local") {
      if (request.currentUser!.role !== "admin") return reply.code(403).send({ error: "Yalnız yönetici erişebilir." });
      const health = await readServerHealth();
      return {
        services: health.services.map((svc) => ({
          name: svc.name,
          label: svc.label,
          running: svc.running,
          role: svc.role,
          restartable: Boolean(svc.restart),
          ...(svc.restart && { restart_note: svc.restart }),
          ...(svc.log && { log: svc.log }),
        })),
      };
    }
    const server = await requireRemoteServer(request, reply, "viewer");
    if (!server) return;
    if (!server.enabled) return reply.code(409).send({ error: "Sunucu devre dışı." });
    return callRemoteAgent<{ services: unknown[] }>(server, "GET", "/host/services", undefined, 10_000);
  });

  fastify.post("/api/servers/:id/services/:name/restart", async (request, reply) => {
    const { id: rawId, name } = request.params as { id: string; name: string };
    if (!/^[a-z0-9-]+$/.test(name)) return reply.code(400).send({ error: "Geçersiz servis adı." });
    if (rawId === "local") {
      if (request.currentUser!.role !== "admin") return reply.code(403).send({ error: "Yalnız yönetici erişebilir." });
      request.auditTarget = `yerel:${name}`;
      try {
        const pending = await restartService(name);
        if (pending) reply.code(202);
        return { ok: true, pending };
      } catch (err) {
        if (err instanceof ServiceRestartError) return reply.code(409).send({ error: err.message });
        throw err;
      }
    }
    const server = await requireRemoteServer(request, reply, "operator");
    if (!server) return;
    if (!server.enabled) return reply.code(409).send({ error: "Sunucu devre dışı." });
    request.auditTarget = `${server.name}:${name}`;
    return callRemoteAgent<{ ok: boolean }>(server, "POST", `/host/services/${encodeURIComponent(name)}/restart`, undefined, 25_000);
  });

  fastify.get("/api/servers/:id/logs/:source", async (request, reply) => {
    const { id: rawId, source } = request.params as { id: string; source: string };
    const known = NODE_LOG_SOURCES.find((item) => item === source);
    if (!known) return reply.code(404).send({ error: "Bilinmeyen günlük kaynağı." });
    if (rawId === "local") {
      if (request.currentUser!.role !== "admin") return reply.code(403).send({ error: "Yalnız yönetici erişebilir." });
      const localMap: Record<NodeLogSource, LogSource> = {
        nginx: "nginx",
        docker: "docker",
        agent: "api",
        system: "watchdog",
      };
      return { lines: await readServerLog(localMap[known]) };
    }
    const server = await requireRemoteServer(request, reply, "viewer");
    if (!server) return;
    if (!server.enabled) return reply.code(409).send({ error: "Sunucu devre dışı." });
    return callRemoteAgent<{ lines: string[] }>(server, "GET", `/host/logs/${known}`, undefined, 10_000);
  });

  fastify.get("/api/servers/:id/permissions", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) return reply.code(400).send({ error: "Geçersiz sunucu." });
    const server = await getManagedServer(fastify.pg, id);
    if (!server) return reply.code(404).send({ error: "Sunucu bulunamadı." });
    const [{ rows: permissions }, { rows: users }] = await Promise.all([
      fastify.pg.query<{ user_id: number; username: string; email: string; role: Role; access_level: ServerAccessLevel }>(
        `SELECT p.user_id, u.username, u.email, u.role, p.access_level
           FROM server_permissions p
           JOIN users u ON u.id = p.user_id
          WHERE p.server_id = $1
          ORDER BY u.email`,
        [id],
      ),
      fastify.pg.query<{ id: number; username: string; email: string; role: Role }>(
        "SELECT id, username, email, role FROM users WHERE role != 'admin' ORDER BY email",
      ),
    ]);
    return { permissions, users };
  });

  fastify.put("/api/servers/:id/permissions", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) return reply.code(400).send({ error: "Geçersiz sunucu." });
    const server = await getManagedServer(fastify.pg, id);
    if (!server) return reply.code(404).send({ error: "Sunucu bulunamadı." });
    const body = permissionSchema.parse(request.body);
    const { rows: targetUser } = await fastify.pg.query<{ id: number; email: string; role: Role }>(
      "SELECT id, email, role FROM users WHERE id = $1",
      [body.user_id],
    );
    if (!targetUser[0]) return reply.code(404).send({ error: "Kullanıcı bulunamadı." });
    if (targetUser[0].role === "admin") {
      return reply.code(409).send({ error: "Yöneticiler zaten bütün sunuculara tam yetkilidir." });
    }
    request.auditTarget = `${server.name} -> ${targetUser[0].email} (${body.access_level})`;
    await fastify.pg.query(
      `INSERT INTO server_permissions (server_id, user_id, access_level)
       VALUES ($1, $2, $3)
       ON CONFLICT (server_id, user_id) DO UPDATE SET access_level = EXCLUDED.access_level`,
      [id, body.user_id, body.access_level],
    );
    return { ok: true };
  });

  fastify.delete("/api/servers/:id/permissions/:userId", { preHandler: fastify.requireAdmin }, async (request, reply) => {
    const { id: rawId, userId: rawUserId } = request.params as { id: string; userId: string };
    const id = parseIdParam(rawId);
    const userId = parseIdParam(rawUserId);
    if (id === null || userId === null) return reply.code(400).send({ error: "Geçersiz kimlik." });
    const server = await getManagedServer(fastify.pg, id);
    if (!server) return reply.code(404).send({ error: "Sunucu bulunamadı." });
    request.auditTarget = `${server.name} (#${userId})`;
    await fastify.pg.query("DELETE FROM server_permissions WHERE server_id = $1 AND user_id = $2", [id, userId]);
    return { ok: true };
  });

  // Yetki sorgulama yardımcı referansı (unused import uyarısını önlemek yerine dışa açık rota)
  fastify.get("/api/servers/:id/access", async (request, reply) => {
    const id = parseIdParam((request.params as { id: string }).id);
    if (id === null) return reply.code(400).send({ error: "Geçersiz sunucu." });
    const level = await userServerAccess(fastify.pg, request.currentUser!, id);
    return { access_level: level };
  });
};

export default serversRoutes;
