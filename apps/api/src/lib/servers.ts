import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { Pool } from "pg";
import type { HostMetrics, Role } from "@studio-panel/shared";
import { z } from "zod";
import { env, PROJECT_ROOT } from "../env.js";
import { AppsAgentError, callAgent, downloadFromAgent, postArchiveToAgent, uploadToAgent } from "./apps-agent.js";
import { panelName } from "./branding.js";
import { secretBox } from "./secret-box.js";
import { formatAlertCard, sendTelegramMessage } from "./telegram.js";

const execFileAsync = promisify(execFile);
const box = secretBox("panel-secret.key");
const MAX_BODY = 16 * 1024 * 1024;

export type ServerStatus = "pending" | "online" | "offline" | "error";
export type ServerAccessLevel = "viewer" | "operator" | "deployer";
const ACCESS_RANK: Record<ServerAccessLevel, number> = { viewer: 1, operator: 2, deployer: 3 };

export interface ManagedServerRow {
  id: number;
  name: string;
  slug: string;
  host: string;
  port: number;
  enabled: boolean;
  notes: string | null;
  token_encrypted: string;
  ca_cert_pem: string;
  client_cert_pem: string;
  client_key_encrypted: string;
  agent_cert_pem: string;
  agent_key_encrypted: string;
  status: ServerStatus;
  last_seen_at: string | null;
  last_error: string | null;
  latency_ms: number | null;
  agent_version: string | null;
  docker_version: string | null;
  os_info: string | null;
  cpu_cores: number | null;
  memory_total_bytes: number | null;
  last_metrics: HostMetrics | null;
  public_ip: string | null;
  web_status: ServerWebStatus | null;
  platform?: "linux" | "windows";
  capabilities?: Record<string, unknown> | null;
  last_compatibility?: Record<string, unknown> | null;
  maintenance_mode?: boolean;
  accepting_accounts?: boolean;
  max_domains_capacity?: number | null;
  hosted_domains?: number;
  created_at: string;
  updated_at: string;
}

/** Uzak sunucudaki Nginx'in son bildirdiği durum (bkz. lib/node-publishing.ts). */
export interface ServerWebStatus {
  running?: boolean;
  sites?: Array<{ domain: string; app: string; published: boolean; https: { expires_at: string } | null; certificate_error: string | null }>;
  error: string | null;
  checked_at: string;
}

export interface PublicManagedServer {
  id: number;
  name: string;
  slug: string;
  host: string;
  port: number;
  enabled: boolean;
  notes: string | null;
  status: ServerStatus;
  last_seen_at: string | null;
  last_error: string | null;
  latency_ms: number | null;
  agent_version: string | null;
  docker_version: string | null;
  os_info: string | null;
  cpu_cores: number | null;
  memory_total_bytes: number | null;
  last_metrics: HostMetrics | null;
  public_ip: string | null;
  web_status: ServerWebStatus | null;
  platform: "linux" | "windows";
  capabilities: Record<string, unknown>;
  last_compatibility: Record<string, unknown> | null;
  maintenance_mode: boolean;
  accepting_accounts: boolean;
  max_domains_capacity: number | null;
  hosted_domains: number;
  available_capacity: number | null;
  access_level: ServerAccessLevel | "admin";
  created_at: string;
  updated_at: string;
}

/** Kayıtlı host bir alan adı veya özel ağ adresiyse ziyaretçinin gideceği genel adres. */
const publicIpField = z
  .string()
  .trim()
  .refine((value) => value === "" || net.isIPv4(value), "Genel adres bir IPv4 adresi olmalı.")
  .nullish()
  .transform((value) => value || null);

export const serverCreateSchema = z.object({
  name: z.string().trim().min(2, "Sunucu adı en az 2 karakter olmalı.").max(60),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,38}$/, "Kısa ad küçük harf, rakam ve - içerebilir (2-39 karakter)."),
  host: z
    .string()
    .trim()
    .min(1, "Sunucu adresi (IP veya alan adı) gerekli.")
    .max(255)
    .refine((value) => isValidHost(value), "Geçerli bir IP adresi veya alan adı yazın."),
  port: z.number().int().min(1).max(65_534).default(9443),
  public_ip: publicIpField,
  notes: z.string().trim().max(500).nullish().transform((v) => v || null),
});

export const serverUpdateSchema = z.object({
  name: z.string().trim().min(2, "Sunucu adı en az 2 karakter olmalı.").max(60),
  host: z
    .string()
    .trim()
    .min(1, "Sunucu adresi (IP veya alan adı) gerekli.")
    .max(255)
    .refine((value) => isValidHost(value), "Geçerli bir IP adresi veya alan adı yazın."),
  port: z.number().int().min(1).max(65_534),
  public_ip: publicIpField,
  enabled: z.boolean(),
  maintenance_mode: z.boolean().optional(),
  accepting_accounts: z.boolean().optional(),
  max_domains_capacity: z.number().int().min(0).max(100_000).nullable().optional(),
  notes: z.string().trim().max(500).nullish().transform((v) => v || null),
});

export function isValidHost(value: string): boolean {
  if (net.isIP(value) !== 0) return true;
  if (value === "localhost") return true;
  return /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(value);
}

export function toPublicServer(row: ManagedServerRow, accessLevel: ServerAccessLevel | "admin"): PublicManagedServer {
  const hostedDomains = Number(row.hosted_domains ?? 0);
  const maxCapacity = row.max_domains_capacity !== undefined && row.max_domains_capacity !== null ? Number(row.max_domains_capacity) : null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    host: row.host,
    port: row.port,
    enabled: row.enabled,
    notes: row.notes,
    status: row.status,
    last_seen_at: row.last_seen_at,
    last_error: row.last_error,
    latency_ms: row.latency_ms,
    agent_version: row.agent_version,
    docker_version: row.docker_version,
    os_info: row.os_info,
    cpu_cores: row.cpu_cores,
    memory_total_bytes: row.memory_total_bytes !== null ? Number(row.memory_total_bytes) : null,
    last_metrics: row.last_metrics,
    public_ip: row.public_ip,
    web_status: row.web_status,
    platform: row.platform === "windows" ? "windows" : "linux",
    capabilities: (row.capabilities && typeof row.capabilities === "object" ? row.capabilities : {}) as Record<string, unknown>,
    last_compatibility: (row.last_compatibility && typeof row.last_compatibility === "object" ? row.last_compatibility : null) as Record<string, unknown> | null,
    maintenance_mode: Boolean(row.maintenance_mode),
    accepting_accounts: row.accepting_accounts !== false,
    max_domains_capacity: maxCapacity,
    hosted_domains: hostedDomains,
    available_capacity: maxCapacity !== null ? Math.max(0, maxCapacity - hostedDomains) : null,
    access_level: accessLevel,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface ServerCertBundle {
  caCertPem: string;
  clientCertPem: string;
  clientKeyPem: string;
  agentCertPem: string;
  agentKeyPem: string;
  token: string;
}

/**
 * Her uzak sunucu için izole ECDSA P-256 mTLS sertifika demeti ve yüksek entropili
 * Bearer belirteci üretir. Sunucu sertifikasında host (IP veya DNS) SAN bulunur;
 * istemci bağlantısı sertifika doğrulamasını asla gevşetmez (rejectUnauthorized: true).
 */
export async function generateServerCertBundle(host: string, slug: string): Promise<ServerCertBundle> {
  if (!isValidHost(host)) throw new AppsAgentError(400, "Geçersiz sunucu adresi.");
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sp-mtls-"));
  try {
    const caKey = path.join(dir, "ca.key");
    const caCert = path.join(dir, "ca.crt");
    const agentKey = path.join(dir, "agent.key");
    const agentCsr = path.join(dir, "agent.csr");
    const agentCert = path.join(dir, "agent.crt");
    const agentExt = path.join(dir, "agent.ext");
    const clientKey = path.join(dir, "client.key");
    const clientCsr = path.join(dir, "client.csr");
    const clientCert = path.join(dir, "client.crt");
    const clientExt = path.join(dir, "client.ext");

    const sanEntry = net.isIP(host) !== 0 ? `IP:${host}` : `DNS:${host}`;
    await fsp.writeFile(
      agentExt,
      `basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${sanEntry}\n`,
    );
    await fsp.writeFile(
      clientExt,
      "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=clientAuth\n",
    );

    const run = (args: string[]) => execFileAsync("openssl", args, { timeout: 15_000 });
    await run(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", caKey]);
    await run(["req", "-x509", "-new", "-key", caKey, "-sha256", "-days", "3650", "-subj", `/CN=StudioPanel-CA-${slug}`, "-out", caCert]);

    await run(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", agentKey]);
    await run(["req", "-new", "-key", agentKey, "-subj", `/CN=${host}`, "-out", agentCsr]);
    await run(["x509", "-req", "-in", agentCsr, "-CA", caCert, "-CAkey", caKey, "-CAcreateserial", "-out", agentCert, "-days", "1825", "-sha256", "-extfile", agentExt]);

    await run(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", clientKey]);
    await run(["req", "-new", "-key", clientKey, "-subj", `/CN=StudioPanel-Central-${slug}`, "-out", clientCsr]);
    await run(["x509", "-req", "-in", clientCsr, "-CA", caCert, "-CAkey", caKey, "-CAcreateserial", "-out", clientCert, "-days", "1825", "-sha256", "-extfile", clientExt]);

    const [caCertPem, clientCertPem, clientKeyPem, agentCertPem, agentKeyPem] = await Promise.all([
      fsp.readFile(caCert, "utf8"),
      fsp.readFile(clientCert, "utf8"),
      fsp.readFile(clientKey, "utf8"),
      fsp.readFile(agentCert, "utf8"),
      fsp.readFile(agentKey, "utf8"),
    ]);
    return {
      caCertPem,
      clientCertPem,
      clientKeyPem,
      agentCertPem,
      agentKeyPem,
      token: crypto.randomBytes(32).toString("hex"),
    };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

export const sealSecret = (value: string): string => box.encrypt(value);
export const openSecret = (value: string): string => box.decrypt(value);

async function readHttpsJson<T>(response: NodeJS.ReadableStream & { statusCode?: number }): Promise<T> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of response as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY) throw new AppsAgentError(502, "Uzak sunucu yanıtı çok büyük.");
    parts.push(part);
  }
  const status = response.statusCode ?? 500;
  let data: unknown = null;
  try {
    data = JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    /* aşağıda hata üretilir */
  }
  if (status < 400 && data !== null) return data as T;
  const obj = data as { error?: string; plan?: unknown } | null;
  throw new AppsAgentError(
    status < 400 ? 502 : status,
    obj?.error ?? "Uzak sunucu agent'ı hata verdi.",
    obj?.plan !== undefined ? { plan: obj.plan } : undefined,
  );
}

const remoteUnreachable = (serverName: string, err: Error) =>
  err instanceof AppsAgentError ? err : new AppsAgentError(503, `Uzak sunucuya (${serverName}) ulaşılamadı: ${err.message}`);

export function callRemoteAgent<T>(
  server: Pick<ManagedServerRow, "name" | "host" | "port" | "ca_cert_pem" | "client_cert_pem" | "client_key_encrypted" | "token_encrypted">,
  method: string,
  reqPath: string,
  body?: unknown,
  timeoutMs = 30_000,
): Promise<T> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const token = openSecret(server.token_encrypted);
  const clientKey = openSecret(server.client_key_encrypted);
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: server.host,
        port: server.port,
        method,
        path: `/v1${reqPath}`,
        ca: server.ca_cert_pem,
        cert: server.client_cert_pem,
        key: clientKey,
        rejectUnauthorized: true,
        ...(net.isIP(server.host) === 0 ? { servername: server.host } : {}),
        headers: {
          authorization: `Bearer ${token}`,
          ...(payload && { "content-type": "application/json", "content-length": payload.length }),
        },
      },
      (response) => readHttpsJson<T>(response).then(resolve, reject),
    );
    const timer = setTimeout(() => request.destroy(new Error("zaman aşımı")), timeoutMs);
    request.on("close", () => clearTimeout(timer));
    request.on("error", (err) => reject(remoteUnreachable(server.name, err)));
    request.end(payload);
  });
}

function transferRemote(
  server: Pick<ManagedServerRow, "name" | "host" | "port" | "ca_cert_pem" | "client_cert_pem" | "client_key_encrypted" | "token_encrypted">,
  method: "GET" | "PUT" | "POST",
  reqPath: string,
  file?: string,
  contentType = "application/gzip",
): Promise<NodeJS.ReadableStream & { statusCode?: number }> {
  const token = openSecret(server.token_encrypted);
  const clientKey = openSecret(server.client_key_encrypted);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {
      authorization: `Bearer ${token}`,
      ...(file && { "content-type": contentType, "content-length": fs.statSync(file).size }),
    };
    const request = https.request(
      {
        host: server.host,
        port: server.port,
        method,
        path: `/v1${reqPath}`,
        ca: server.ca_cert_pem,
        cert: server.client_cert_pem,
        key: clientKey,
        rejectUnauthorized: true,
        ...(net.isIP(server.host) === 0 ? { servername: server.host } : {}),
        headers,
        timeout: 300_000,
      },
      resolve,
    );
    request.on("timeout", () => request.destroy(new Error("zaman aşımı")));
    request.on("error", (err) => reject(remoteUnreachable(server.name, err)));
    if (file) pipeline(fs.createReadStream(file), request).catch((err: Error) => reject(remoteUnreachable(server.name, err)));
    else request.end();
  });
}

export async function getManagedServer(pg: Pool, id: number): Promise<ManagedServerRow | null> {
  const { rows } = await pg.query<ManagedServerRow>("SELECT * FROM managed_servers WHERE id = $1", [id]);
  return rows[0] ?? null;
}

export async function requireEnabledServer(pg: Pool, serverId: number): Promise<ManagedServerRow> {
  const server = await getManagedServer(pg, serverId);
  if (!server) throw new AppsAgentError(404, "Sunucu bulunamadı.");
  if (!server.enabled) throw new AppsAgentError(409, "Bu sunucu devre dışı bırakılmış.");
  return server;
}

/**
 * Uygulamanın çalıştığı yer (apps.agent_target): null bu sunucunun ortak ortamı,
 * artı sayı uzak sunucu, eksi sayı bu sunucuda o hesabın kendi ortamı.
 */
export type AgentTarget = number | null | undefined;
const localAccount = (target: AgentTarget) => (target ? -target : null);
const isRemote = (target: AgentTarget): target is number => !!target && target > 0;

/** Tek yönlendirici: yerel ortama Unix soketinden, uzak sunucuya mTLS HTTPS ile gider. */
export async function callTargetAgent<T>(
  pg: Pool,
  target: AgentTarget,
  method: string,
  reqPath: string,
  body?: unknown,
  timeoutMs = 70_000,
): Promise<T> {
  if (!isRemote(target)) return callAgent<T>(localAccount(target), method, reqPath, body, timeoutMs);
  const server = await requireEnabledServer(pg, target);
  return callRemoteAgent<T>(server, method, reqPath, body, timeoutMs);
}

export async function downloadFromTargetAgent(pg: Pool, target: AgentTarget, reqPath: string, file: string): Promise<void> {
  if (!isRemote(target)) return downloadFromAgent(localAccount(target), reqPath, file);
  const server = await requireEnabledServer(pg, target);
  const response = await transferRemote(server, "GET", reqPath);
  if (response.statusCode !== 200) await readHttpsJson(response);
  await pipeline(response, fs.createWriteStream(file, { mode: 0o600 })).catch((err: Error) => {
    throw remoteUnreachable(server.name, err);
  });
}

export async function uploadToTargetAgent(pg: Pool, target: AgentTarget, reqPath: string, file: string): Promise<void> {
  if (!isRemote(target)) return uploadToAgent(localAccount(target), reqPath, file);
  const server = await requireEnabledServer(pg, target);
  await readHttpsJson(await transferRemote(server, "PUT", reqPath, file));
}

export async function postArchiveToTargetAgent<T>(pg: Pool, target: AgentTarget, reqPath: string, file: string): Promise<T> {
  if (!isRemote(target)) return postArchiveToAgent<T>(localAccount(target), reqPath, file);
  const server = await requireEnabledServer(pg, target);
  return readHttpsJson<T>(await transferRemote(server, "POST", reqPath, file, "application/zip"));
}

export async function userServerAccess(
  pg: Pool,
  user: { id: number; role: Role },
  serverId: number,
): Promise<ServerAccessLevel | "admin" | null> {
  if (user.role === "admin") return "admin";
  const { rows } = await pg.query<{ access_level: ServerAccessLevel }>(
    "SELECT access_level FROM server_permissions WHERE server_id = $1 AND user_id = $2",
    [serverId, user.id],
  );
  return rows[0]?.access_level ?? null;
}

export async function hasServerAccess(
  pg: Pool,
  user: { id: number; role: Role },
  serverId: number,
  required: ServerAccessLevel,
): Promise<boolean> {
  const level = await userServerAccess(pg, user, serverId);
  if (!level) return false;
  if (level === "admin") return true;
  return ACCESS_RANK[level] >= ACCESS_RANK[required];
}

export interface ServerHealthCheckResult {
  ok: boolean;
  status: ServerStatus;
  latency_ms: number | null;
  agent_version: string | null;
  docker_version: string | null;
  os_info: string | null;
  cpu_cores: number | null;
  memory_total_bytes: number | null;
  metrics: HostMetrics | null;
  error: string | null;
}

export async function checkServerHealth(pg: Pool, server: ManagedServerRow): Promise<ServerHealthCheckResult> {
  const started = Date.now();
  // Windows düğümlerine asla Linux Docker/systemd uçları gönderilmez; yalnız /v1/windows/health yoklanır.
  if (server.platform === "windows") {
    try {
      const health = await callRemoteAgent<{ ok?: boolean; agent_version?: string; machine?: string }>(server, "GET", "/windows/health", undefined, 10_000);
      const latency = Math.max(1, Date.now() - started);
      const agentVersion = health.agent_version ?? server.agent_version;
      await pg.query(
        `UPDATE managed_servers SET status = 'online', last_seen_at = NOW(), last_error = NULL, latency_ms = $2,
            agent_version = COALESCE($3, agent_version), updated_at = NOW() WHERE id = $1`,
        [server.id, latency, agentVersion],
      );
      return {
        ok: true,
        status: "online",
        latency_ms: latency,
        agent_version: agentVersion,
        docker_version: null,
        os_info: server.os_info,
        cpu_cores: server.cpu_cores,
        memory_total_bytes: server.memory_total_bytes !== null ? Number(server.memory_total_bytes) : null,
        metrics: null,
        error: null,
      };
    } catch (err) {
      const message = (err as Error).message.slice(0, 400);
      const nextStatus: ServerStatus = err instanceof AppsAgentError && err.status === 401 ? "error" : "offline";
      await pg.query("UPDATE managed_servers SET status = $2, last_error = $3, latency_ms = NULL, updated_at = NOW() WHERE id = $1", [server.id, nextStatus, message]);
      return {
        ok: false,
        status: nextStatus,
        latency_ms: null,
        agent_version: server.agent_version,
        docker_version: null,
        os_info: server.os_info,
        cpu_cores: server.cpu_cores,
        memory_total_bytes: server.memory_total_bytes !== null ? Number(server.memory_total_bytes) : null,
        metrics: null,
        error: message,
      };
    }
  }
  try {
    const [info, hostInfo, metrics] = await Promise.all([
      callRemoteAgent<{ version?: string; cpus?: number; memory_bytes?: number }>(server, "GET", "/info", undefined, 10_000),
      callRemoteAgent<{ os_info?: string; cpu_cores?: number; memory_total_bytes?: number; agent_version?: string }>(
        server,
        "GET",
        "/host/info",
        undefined,
        10_000,
      ).catch(() => null),
      callRemoteAgent<HostMetrics>(server, "GET", "/host/metrics", undefined, 10_000).catch(() => null),
    ]);
    const latency = Math.max(1, Date.now() - started);
    const agentVersion = hostInfo?.agent_version ?? null;
    const dockerVersion = typeof info.version === "string" ? info.version : null;
    const osInfo = hostInfo?.os_info ?? null;
    const cpuCores = hostInfo?.cpu_cores ?? (typeof info.cpus === "number" ? info.cpus : null);
    const memoryTotal = hostInfo?.memory_total_bytes ?? (typeof info.memory_bytes === "number" ? info.memory_bytes : null);

    await pg.query(
      `UPDATE managed_servers
          SET status = 'online', last_seen_at = NOW(), last_error = NULL, latency_ms = $2,
              agent_version = COALESCE($3, agent_version), docker_version = COALESCE($4, docker_version),
              os_info = COALESCE($5, os_info), cpu_cores = COALESCE($6, cpu_cores),
              memory_total_bytes = COALESCE($7, memory_total_bytes),
              last_metrics = COALESCE($8::jsonb, last_metrics), updated_at = NOW()
        WHERE id = $1`,
      [server.id, latency, agentVersion, dockerVersion, osInfo, cpuCores, memoryTotal, metrics ? JSON.stringify(metrics) : null],
    );
    return {
      ok: true,
      status: "online",
      latency_ms: latency,
      agent_version: agentVersion,
      docker_version: dockerVersion,
      os_info: osInfo,
      cpu_cores: cpuCores,
      memory_total_bytes: memoryTotal,
      metrics,
      error: null,
    };
  } catch (err) {
    const message = (err as Error).message.slice(0, 400);
    const nextStatus: ServerStatus = err instanceof AppsAgentError && err.status === 401 ? "error" : "offline";
    await pg.query(
      `UPDATE managed_servers SET status = $2, last_error = $3, latency_ms = NULL, updated_at = NOW() WHERE id = $1`,
      [server.id, nextStatus, message],
    );
    return {
      ok: false,
      status: nextStatus,
      latency_ms: null,
      agent_version: server.agent_version,
      docker_version: server.docker_version,
      os_info: server.os_info,
      cpu_cores: server.cpu_cores,
      memory_total_bytes: server.memory_total_bytes !== null ? Number(server.memory_total_bytes) : null,
      metrics: null,
      error: message,
    };
  }
}

/**
 * Uzak sunucuda çalıştırılacak güvenli agent kurulum betiğini üretir.
 * Sertifikalar ve belirteç yalnızca root/sp-apps (0600) tarafından okunur.
 */
/** Uzak sunucuya giden dosyalar. Agent tek dosyadır; o sunucuda derleme yapılmaz. */
const NODE_FILES = [
  ["apps/api/dist/agent/bundle.mjs", "agent.mjs"],
  ["ops/scripts/node-agent-install.sh", "node-agent-install.sh"],
  ["host-packages.sh", "host-packages.sh"],
  ["apps-module.sh", "apps-module.sh"],
] as const;

async function nodeArchive(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sp-node-"));
  try {
    for (const [source, name] of NODE_FILES) {
      await fsp.copyFile(path.join(PROJECT_ROOT, source), path.join(dir, name)).catch(() => {
        throw new AppsAgentError(500, `Kurulum dosyası panelde bulunamadı: ${source}`);
      });
    }
    const { stdout } = await execFileAsync("tar", ["-C", dir, "-czf", "-", ...NODE_FILES.map(([, name]) => name)], {
      encoding: "buffer",
      maxBuffer: 32 * 1024 * 1024,
    });
    return stdout.toString("base64").replace(/.{76}/g, "$&\n");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Uzak sunucuda çalıştırılacak tek dosyalık kurulum. Yeniden çalıştırmak agent'ı
 * günceller; o sunucudaki uygulamaları ve siteleri durdurmaz.
 */
export async function buildNodeInstallScript(server: ManagedServerRow): Promise<string> {
  const token = openSecret(server.token_encrypted);
  const agentKey = openSecret(server.agent_key_encrypted);
  return `#!/usr/bin/env bash
# ${panelName()} — Uzak sunucu kurulumu (${server.name.replace(/[^\p{L}\p{N} ._-]/gu, "")} / ${server.slug})
# Yalnız uzak sunucuda, root olarak çalıştırılır: sudo bash bu-dosya.sh
# Bu dosya o sunucunun gizli anahtarını içerir; kurulumdan sonra silin.
set -euo pipefail
umask 077

if [ "$(id -u)" -ne 0 ]; then
  echo "Hata: Bu betiği root (sudo) olarak çalıştırın." >&2
  exit 1
fi

CONF_DIR="/etc/studio-panel-agent"
APP_DIR="/opt/studio-panel-agent"
mkdir -p "$CONF_DIR"
chmod 700 "$CONF_DIR"
install -d -m 0755 "$APP_DIR"

cat > "$CONF_DIR/ca.crt" <<'EOF_CA'
${server.ca_cert_pem.trim()}
EOF_CA

cat > "$CONF_DIR/agent.crt" <<'EOF_CERT'
${server.agent_cert_pem.trim()}
EOF_CERT

cat > "$CONF_DIR/agent.key" <<'EOF_KEY'
${agentKey.trim()}
EOF_KEY

cat > "$CONF_DIR/agent.env" <<'EOF_ENV'
AGENT_TLS_HOST=0.0.0.0
AGENT_TLS_PORT=${server.port}
AGENT_TLS_CA=/etc/studio-panel-agent/ca.crt
AGENT_TLS_CERT=/etc/studio-panel-agent/agent.crt
AGENT_TLS_KEY=/etc/studio-panel-agent/agent.key
AGENT_AUTH_TOKEN=${token}
AGENT_ACME_EMAIL=${/^[^\s'"$\\]+@[^\s'"$\\]+$/.test(env.OWNER_EMAIL) ? env.OWNER_EMAIL : ""}
AGENT_ALLOW_SERVICE_RESTART=0
EOF_ENV

base64 -d <<'EOF_FILES' | tar -xzf - -C "$APP_DIR" --no-same-owner
${(await nodeArchive()).trim()}
EOF_FILES
find "$APP_DIR" -maxdepth 1 -type f -exec chmod 0644 {} +
umask 022
exec bash "$APP_DIR/node-agent-install.sh"
`;
}

let monitorTimer: NodeJS.Timeout | null = null;
let polling = false;

/**
 * Uzak sunucuların sağlık ve bağlantı izleyicisi (30 sn aralık).
 * Tek sunuculu kurulumlarda tablo boştur; hiçbir ağ isteği yapılmaz.
 */
export function startServerHealthMonitor(pg: Pool, onError: (err: unknown) => void): void {
  if (monitorTimer) return;
  const tick = async () => {
    if (polling) return;
    polling = true;
    try {
      const { rows } = await pg.query<ManagedServerRow>(
        "SELECT * FROM managed_servers WHERE enabled = TRUE ORDER BY id",
      );
      if (rows.length === 0) return;
      for (const server of rows) {
        const prevStatus = server.status;
        const res = await checkServerHealth(pg, server);
        if (prevStatus === "online" && !res.ok) {
          const detail = `Sunucu: ${server.name} (${server.host}:${server.port}) · Hata: ${res.error ?? "ulaşılamadı"}`;
          await pg
            .query("INSERT INTO alert_events (kind, name, detail) VALUES ('down', $1, $2)", [
              `Uzak sunucu: ${server.name}`,
              detail,
            ])
            .catch(() => undefined);
          void sendTelegramMessage(
            formatAlertCard("down", `Uzak sunucu erişilemiyor: ${server.name}`, [
              ["Adres", `${server.host}:${server.port}`],
              ["Neden", (res.error ?? "bağlantı koptu").slice(0, 200)],
              ["Not", "Sunucudaki uygulamalar ve siteler çalışmaya devam eder"],
            ]),
          ).catch(() => undefined);
        } else if ((prevStatus === "offline" || prevStatus === "error") && res.ok) {
          const detail = `Sunucu: ${server.name} (${server.host}:${server.port}) · Gecikme: ${res.latency_ms ?? 0} ms`;
          await pg
            .query("INSERT INTO alert_events (kind, name, detail) VALUES ('up', $1, $2)", [
              `Uzak sunucu: ${server.name}`,
              detail,
            ])
            .catch(() => undefined);
          void sendTelegramMessage(
            formatAlertCard("up", `Uzak sunucu yeniden çevrimiçi: ${server.name}`, [
              ["Adres", `${server.host}:${server.port}`],
              ["Gecikme", `${res.latency_ms ?? 0} ms`],
            ]),
          ).catch(() => undefined);
        }
      }
    } catch (err) {
      onError(err);
    } finally {
      polling = false;
    }
  };
  monitorTimer = setInterval(() => void tick(), 30_000);
  monitorTimer.unref?.();
}

export function stopServerHealthMonitor(): void {
  if (!monitorTimer) return;
  clearInterval(monitorTimer);
  monitorTimer = null;
}
