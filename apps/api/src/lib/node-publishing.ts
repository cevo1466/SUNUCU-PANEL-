import { spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import dns from "node:dns/promises";
import fsSync from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import { AppsAgentError } from "./apps-agent.js";
import { resolveCloudflareForDomainOwner } from "./customer-cloudflare.js";
import { applyDomainLocalDns, toCloudflarePayload } from "./dnsProvision.js";
import { resolveZoneForDomain } from "./dns-sync.js";
import { isPublishPaused } from "./domain.js";
import { isZoneDeployed } from "./localDns.js";
import { customCertIsLive, httpsIsLive } from "./nginxTemplate.js";
import { rootArgs } from "./root.js";
import { republish } from "./publishing.js";
import { nodeMark, readRuntime } from "./runtime.js";
import { callRemoteAgent, openSecret, type ManagedServerRow } from "./servers.js";
import { exportCertificates } from "./ssl-backup.js";

/**
 * Uzak sunucudaki uygulamanın yayını.
 *
 * Alan adını uzak sunucunun kendi Nginx'i, kendi sertifikasıyla sunar (bkz.
 * agent/web.ts); merkezi panel kapansa da yayın sürer. DNS henüz merkeze
 * bakıyorken gelen ziyaretçiyi merkezdeki Nginx karşılıklı TLS ile oraya
 * aktarır. Böylece geçişin hiçbir anında site kapanmaz.
 */

type Queryable = Pick<Pool | PoolClient, "query">;
const DAY = 86_400_000;
const LIVE_CONF_DIR = "/etc/nginx/conf.d";
/** Kayıt çevrilirken kısaltılır: geri dönmek gerekirse ziyaretçi bir saat eski adreste kalmasın. */
const SWITCHED_TTL = 300;

export interface NodeSite {
  domain: string;
  app: string;
  published: boolean;
  paused?: boolean;
  basic_auth: string | null;
  https: { source: "panel" | "acme" | null; names: string[]; expires_at: string; fingerprint: string } | null;
  certificate_error: string | null;
  next_try_at: string | null;
}
export interface NodeWebStatus {
  running: boolean;
  transit_port: number;
  sites: NodeSite[];
}

const OLD_AGENT =
  "Uzak sunucudaki agent bu sürümün alan adı yayınını desteklemiyor. Sunucular sayfasındaki kurulum betiğini o sunucuda yeniden çalıştırın.";

async function callWeb<T>(server: ManagedServerRow, method: string, reqPath: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  try {
    return await callRemoteAgent<T>(server, method, `/web${reqPath}`, body, timeoutMs);
  } catch (err) {
    if (err instanceof AppsAgentError && err.status === 404 && err.message === "Not Found") throw new AppsAgentError(409, OLD_AGENT);
    throw err;
  }
}

/** DNS kayıtlarının göstereceği adres. */
export function publicAddress(server: Pick<ManagedServerRow, "host" | "public_ip">): string | null {
  return server.public_ip ?? (net.isIPv4(server.host) ? server.host : null);
}

/** Nginx'in uzak sunucuya bağlanırken kullandığı istemci sertifikasını yerine koyar. */
async function installTransitKey(server: ManagedServerRow): Promise<void> {
  const input = `###ca###\n${server.ca_cert_pem.trim()}\n###cert###\n${server.client_cert_pem.trim()}\n###key###\n${openSecret(server.client_key_encrypted).trim()}\n`;
  await new Promise<void>((resolve, reject) => {
    const child = spawn("sudo", rootArgs("node-transit.sh", "put", String(server.id)), { stdio: ["pipe", "ignore", "pipe"], timeout: 20_000 });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim().slice(-300) || `node-transit.sh ${code}`))));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Yayındaki sertifika; uzak sunucu DNS dönmeden HTTPS açabilsin diye gönderilir. */
async function liveCertificate(domain: string): Promise<{ fullchain: string; key: string } | null> {
  if (!httpsIsLive(domain)) return null;
  const set = customCertIsLive(domain) ? "custom" : "live";
  const parts = Object.fromEntries(
    (await exportCertificates(domain))
      .split(/^###/m)
      .slice(1)
      .map((part) => [part.slice(0, part.indexOf("###")), part.slice(part.indexOf("###") + 3).trim()]),
  );
  const fullchain = parts[`${set}.fullchain`];
  const key = parts[`${set}.privkey`];
  return fullchain && key ? { fullchain: `${fullchain}\n`, key: `${key}\n` } : null;
}

interface Placement {
  domain_id: number;
  domain_name: string;
  app: string;
  server: ManagedServerRow;
}

/** Alan adının uygulaması uzak sunucudaysa nerede olduğu. */
async function placementOf(db: Queryable, domainId: number): Promise<Placement | null> {
  const { rows } = await db.query<{ domain_name: string; app: string; server: ManagedServerRow }>(
    `SELECT d.domain_name, a.name AS app, to_jsonb(s) AS server
       FROM apps a JOIN domains d ON d.id = a.domain_id JOIN managed_servers s ON s.id = a.server_id
      WHERE a.domain_id = $1`,
    [domainId],
  );
  return rows[0] ? { domain_id: domainId, ...rows[0] } : null;
}

async function putSite(db: Queryable, { domain_id, domain_name, app, server }: Placement, known: NodeSite | null) {
  const runtime = await readRuntime(db, domain_id);
  const paused = isPublishPaused(domain_name);
  const auth = runtime.basic_auth_line ?? null;
  const certificate = await liveCertificate(domain_name).catch(() => null);
  const needed =
    certificate &&
    (!known?.https ||
      Date.parse(known.https.expires_at) - Date.now() < 30 * DAY ||
      (customCertIsLive(domain_name) && new X509Certificate(certificate.fullchain).fingerprint256 !== known.https.fingerprint));
  const same =
    known?.app === app &&
    Boolean(known.paused) === paused &&
    known.basic_auth === (auth && createHash("sha256").update(auth).digest("hex"));
  if (same && !needed) return;
  await callWeb(server, "PUT", `/sites/${domain_name}`, { app, paused, basic_auth: auth, certificate: needed ? certificate : null });
}

/**
 * Merkezdeki Nginx ayarı yazılmadan önce çağrılır: uzak sunucu siteyi sunmaya
 * hazır değilse hata verir ve hiçbir şey değişmez.
 */
export async function prepareNode(db: Queryable, domainId: number): Promise<number | null> {
  const placement = await placementOf(db, domainId);
  if (!placement) return null;
  if (!placement.server.enabled) throw new AppsAgentError(409, "Uygulamanın sunucusu devre dışı bırakılmış.");
  await putSite(db, placement, null);
  await installTransitKey(placement.server);
  return placement.server.id;
}

const usesTransit = (domain: string, server: ManagedServerRow) => {
  try {
    return fsSync.readFileSync(path.join(LIVE_CONF_DIR, `${domain}.conf`), "utf8").includes(`${nodeMark(server)}\n`);
  } catch {
    return false;
  }
};

/**
 * Adresi az önce geri çevrilen alan adı, DNS önbellekleri dolana kadar uzak
 * sunucuda da açık kalır: ziyaretçilerin bir kısmı hâlâ oraya gelir.
 */
const LEAVING_MS = 10 * 60_000;
const leaving = new Map<string, number>();
async function stillVisited(pg: Pool, domain: string, server: ManagedServerRow): Promise<boolean> {
  if ((leaving.get(domain) ?? 0) > Date.now()) return true;
  leaving.delete(domain);
  const { rows } = await pg.query<{ id: number }>("SELECT id FROM domains WHERE domain_name = $1", [domain]);
  const address = publicAddress(server);
  return rows.length > 0 && (await addressRecords(pg, rows[0].id, domain)).some((record) => record.content === address);
}

/** Alan adı bu arada ayrıldıysa geri yüklenen kendi ayarının üstüne yazılmaz. */
async function republishIfPlaced(pg: Pool, domainId: number, serverId: number): Promise<void> {
  const client = await pg.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(
      "SELECT 1 FROM domains d JOIN apps a ON a.domain_id = d.id WHERE d.id = $1 AND a.server_id = $2 AND d.runtime_type = 'app' FOR UPDATE OF d",
      [domainId, serverId],
    );
    if (rowCount) await republish(client, domainId);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const syncing = new Map<number, Promise<void>>();
/**
 * Uzak sunucudaki siteleri panelin kaydıyla eşitler: eksik olanı ekler, artık
 * olmayanı kaldırır, yenilenen sertifikayı gönderir. Sunucuya ulaşılamadığı
 * sırada yapılan değişiklikler böylece sonradan tamamlanır.
 */
export function syncNode(pg: Pool, serverId: number): Promise<void> {
  const running = syncing.get(serverId);
  const next = (running ?? Promise.resolve()).catch(() => undefined).then(() => syncOnce(pg, serverId));
  syncing.set(serverId, next);
  return next.finally(() => {
    if (syncing.get(serverId) === next) syncing.delete(serverId);
  });
}

async function syncOnce(pg: Pool, serverId: number): Promise<void> {
  const { rows: servers } = await pg.query<ManagedServerRow>("SELECT * FROM managed_servers WHERE id = $1 AND enabled", [serverId]);
  const server = servers[0];
  if (!server) return;
  const save = (status: unknown) => pg.query("UPDATE managed_servers SET web_status = $2 WHERE id = $1", [serverId, JSON.stringify(status)]);
  const { rows: wanted } = await pg.query<{ domain_id: number; domain_name: string; app: string }>(
    `SELECT d.id AS domain_id, d.domain_name, a.name AS app FROM apps a JOIN domains d ON d.id = a.domain_id
      WHERE a.server_id = $1 AND d.runtime_type = 'app'`,
    [serverId],
  );
  const problems: string[] = [];
  let status: NodeWebStatus;
  try {
    status = await callWeb<NodeWebStatus>(server, "GET", "");
    for (const site of status.sites) {
      if (!wanted.some((item) => item.domain_name === site.domain) && !(await stillVisited(pg, site.domain, server))) await callWeb(server, "DELETE", `/sites/${site.domain}`);
    }
    for (const item of wanted) {
      try {
        await putSite(pg, { ...item, server }, status.sites.find((site) => site.domain === item.domain_name) ?? null);
        // 2.0.0'da bağlanmış alan adı merkezdeki sokete bakar ve 502 verir.
        if (!isPublishPaused(item.domain_name) && !usesTransit(item.domain_name, server)) {
          await installTransitKey(server);
          await republishIfPlaced(pg, item.domain_id, serverId);
        }
      } catch (err) {
        problems.push(`${item.domain_name}: ${(err as Error).message}`);
      }
    }
    status = await callWeb<NodeWebStatus>(server, "GET", "");
  } catch (err) {
    // Son bilinen durum silinmez: siteler panel ulaşamasa da yayındadır.
    await save({ ...(server.web_status ?? {}), error: (err as Error).message.slice(0, 300), checked_at: new Date().toISOString() });
    return;
  }
  for (const site of status.sites) {
    const item = wanted.find((entry) => entry.domain_name === site.domain);
    // Ziyaretçinin gördüğü sertifika artık uzak sunucununkidir.
    if (item && site.https && (await certificateIsRemote(pg, item.domain_id))) {
      await pg.query("UPDATE domains SET ssl_status = TRUE, ssl_expiry = $2 WHERE id = $1", [item.domain_id, site.https.expires_at]);
    }
  }
  await save({ ...status, error: problems.join("; ").slice(0, 500) || null, checked_at: new Date().toISOString() });
}

/** Uygulaması olan bütün uzak sunucuları düzenli eşitler. */
export function startNodeSync(pg: Pool, onError: (err: unknown) => void): void {
  const all = async () => {
    const { rows } = await pg.query<{ id: number }>("SELECT id FROM managed_servers s WHERE enabled AND (web_status IS NOT NULL OR EXISTS (SELECT 1 FROM apps WHERE server_id = s.id))");
    for (const { id } of rows) await syncNode(pg, id);
  };
  setTimeout(() => void all().catch(onError), 15_000).unref();
  setInterval(() => void all().catch(onError), 5 * 60_000).unref();
}

export async function retryCertificate(pg: Pool, domainId: number): Promise<void> {
  const placement = await placementOf(pg, domainId);
  if (!placement) throw new AppsAgentError(404, "Bu alan adı uzak sunucudaki bir uygulamaya bağlı değil.");
  await callWeb(placement.server, "POST", `/sites/${placement.domain_name}/certificate`, undefined, 330_000);
}

// --- DNS ---

interface AddressRecord {
  id: number;
  record_type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
  cloudflare_id: string | null;
  previous_content: string | null;
  previous_ttl: number | null;
}
const addressRecords = async (db: Queryable, domainId: number, domain: string) =>
  (
    await db.query<AddressRecord>(
      `SELECT id, record_type, name, content, ttl, proxied, cloudflare_id, previous_content, previous_ttl
         FROM dns_records WHERE domain_id = $1 AND record_type = 'A' AND lower(name) = ANY($2) ORDER BY id`,
      [domainId, [domain, `www.${domain}`, "@", "www"]],
    )
  ).rows;

export interface NodeDnsPreview {
  domain_name: string;
  server_name: string;
  address: string | null;
  /** Kayıtlar uzak sunucuyu gösteriyor. */
  switched: boolean;
  /** Panelin çevirdiği ve eski değerini sakladığı kayıt var. */
  can_restore: boolean;
  changes: Array<{ name: string; from: string; to: string }>;
  /** Kayıtların gerçekte durduğu yer; ikisi de değilse kullanıcı kendi DNS sağlayıcısında değiştirir. */
  managed_by: Array<"cloudflare" | "local">;
  /** Uzak sunucu bu alan adını şu an sunuyor mu? */
  site: NodeSite | null;
  problem: string | null;
}

/** DNS çevrilince ne değişeceğini gösterir; hiçbir şeyi değiştirmez. */
export async function nodeDnsPreview(pg: Pool, domainId: number): Promise<NodeDnsPreview | null> {
  const placement = await placementOf(pg, domainId);
  if (!placement) return null;
  const { domain_name, server } = placement;
  const address = publicAddress(server);
  const records = await addressRecords(pg, domainId, domain_name);
  let site: NodeSite | null = null;
  let problem: string | null = null;
  try {
    const status = await callWeb<NodeWebStatus>(server, "GET", "", undefined, 10_000);
    site = status.sites.find((item) => item.domain === domain_name) ?? null;
    if (!status.running) problem = "Uzak sunucunun Nginx servisi çalışmıyor.";
    else if (!site?.published) problem = "Uygulama uzak sunucuda henüz yayında değil.";
    else if (!site.https && httpsIsLive(domain_name)) problem = "Uzak sunucuda bu alan adının sertifikası yok; çevrilirse HTTPS açılmaz.";
  } catch (err) {
    problem = (err as Error).message;
  }
  if (!address) problem = "Uzak sunucunun genel IPv4 adresi kayıtlı değil. Sunucular sayfasından ekleyin.";
  const cf = await resolveCloudflareForDomainOwner(pg, domainId, domain_name);
  return {
    domain_name,
    server_name: server.name,
    address,
    switched: records.length > 0 && address !== null && records.every((record) => record.content === address),
    can_restore: records.some((record) => record.previous_content !== null && record.content === address),
    changes: records.filter((record) => record.content !== address).map((record) => ({ name: record.name, from: record.content, to: address ?? "" })),
    managed_by: [
      ...(records.some((record) => record.cloudflare_id) && cf.configured ? (["cloudflare"] as const) : []),
      ...(isZoneDeployed(domain_name) ? (["local"] as const) : []),
    ],
    site,
    problem,
  };
}

async function writeRecords(
  pg: Pool,
  domain: { id: number; name: string },
  next: (record: AddressRecord) => { content: string; ttl: number; previous_content: string | null; previous_ttl: number | null } | null,
): Promise<number> {
  const client = (await resolveCloudflareForDomainOwner(pg, domain.id, domain.name)).client;
  let zoneId: string | null = null;
  let changed = 0;
  for (const record of await addressRecords(pg, domain.id, domain.name)) {
    const value = next(record);
    if (!value) continue;
    if (record.cloudflare_id && client.isConfigured) {
      zoneId ??= (await resolveZoneForDomain(client, domain.name)).zone?.id ?? null;
      if (zoneId) await client.updateDnsRecord(zoneId, record.cloudflare_id, toCloudflarePayload({ ...record, ...value }));
    }
    await pg.query("UPDATE dns_records SET content = $2, ttl = $3, previous_content = $4, previous_ttl = $5 WHERE id = $1", [
      record.id, value.content, value.ttl, value.previous_content, value.previous_ttl,
    ]);
    changed++;
  }
  if (changed && isZoneDeployed(domain.name)) {
    const result = await applyDomainLocalDns(pg, domain.id, domain.name);
    if (!result.applied) throw new AppsAgentError(500, `DNS bölgesi uygulanamadı: ${result.apply_error}`);
  }
  return changed;
}

/** Sitenin A kayıtlarını uzak sunucuya çevirir. Posta ve diğer kayıtlar değişmez. */
export async function switchDnsToNode(pg: Pool, domainId: number): Promise<void> {
  const preview = await nodeDnsPreview(pg, domainId);
  if (!preview) throw new AppsAgentError(404, "Bu alan adı uzak sunucudaki bir uygulamaya bağlı değil.");
  if (preview.problem) throw new AppsAgentError(409, preview.problem);
  const address = preview.address!;
  await writeRecords(pg, { id: domainId, name: preview.domain_name }, (record) =>
    record.content === address
      ? null
      : {
          content: address,
          ttl: Math.min(record.ttl, SWITCHED_TTL),
          previous_content: record.previous_content ?? record.content,
          previous_ttl: record.previous_ttl ?? record.ttl,
        },
  );
}

/**
 * Alan adı artık uzak sunucuda değilse (ya da başka sunucuya taşındıysa)
 * çevrilmiş kayıtları eski değerine döndürür. Elle değiştirilen kayda dokunmaz.
 */
export async function releaseDns(pg: Pool, domainId: number, force = false): Promise<number> {
  const { rows } = await pg.query<{ domain_name: string }>("SELECT domain_name FROM domains WHERE id = $1", [domainId]);
  if (!rows[0]) return 0;
  const placement = await placementOf(pg, domainId);
  const stays = placement && !force ? publicAddress(placement.server) : null;
  const { rows: servers } = await pg.query<ManagedServerRow>("SELECT host, public_ip FROM managed_servers");
  const addresses = servers.map(publicAddress);
  const changed = await writeRecords(pg, { id: domainId, name: rows[0].domain_name }, (record) =>
    record.previous_content !== null && record.content !== stays && addresses.includes(record.content)
      ? { content: record.previous_content, ttl: record.previous_ttl ?? record.ttl, previous_content: null, previous_ttl: null }
      : null,
  );
  if (changed) {
    leaving.set(rows[0].domain_name, Date.now() + LEAVING_MS);
    await renewReturning(rows[0].domain_name).catch(() => undefined);
  }
  return changed;
}

/**
 * DNS uzak sunucudayken bu sunucudaki sertifika yenilenmez; dönüşte süresi dolmuş
 * olabilir. Ziyaretçiler dönerken yenisi alınır, olmazsa gece turu yeniden dener.
 */
async function renewReturning(domain: string): Promise<void> {
  const certificate = await liveCertificate(domain);
  if (!certificate || customCertIsLive(domain) || Date.parse(new X509Certificate(certificate.fullchain).validTo) - Date.now() > 30 * DAY) return;
  spawn("sudo", rootArgs("ssl-renew.sh", domain), { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

/** Alan adı değişikliğinden sonra uzak sunucuları ve DNS'i yeni duruma getirir. */
export async function settleDomain(pg: Pool, domainId: number, serverIds: Array<number | null | undefined>): Promise<string | null> {
  let warning: string | null = null;
  await releaseDns(pg, domainId).catch((err: Error) => {
    warning = `DNS kayıtları eski adresine döndürülemedi: ${err.message} Alan adının DNS sekmesinden düzeltin.`;
  });
  for (const id of new Set(serverIds)) if (id) await syncNode(pg, id);
  const { rows } = await pg.query<{ domain_name: string; ssl_status: boolean }>("SELECT domain_name, ssl_status FROM domains WHERE id = $1", [domainId]);
  if (rows[0]?.ssl_status && !httpsIsLive(rows[0].domain_name) && !(await placementOf(pg, domainId))) {
    await pg.query("UPDATE domains SET ssl_status = FALSE, ssl_expiry = NULL WHERE id = $1", [domainId]);
    warning = `${warning ?? ""} Sertifika uzak sunucudaydı; bu sunucu için SSL sekmesinden yeniden alın.`.trim();
  }
  return warning;
}

/** Yayını durdurulan veya açılan alan adını uzak sunucuya hemen bildirir. */
export async function syncDomain(pg: Pool, domainName: string): Promise<void> {
  const { rows } = await pg.query<{ server_id: number }>(
    "SELECT a.server_id FROM apps a JOIN domains d ON d.id = a.domain_id WHERE d.domain_name = $1 AND a.server_id IS NOT NULL",
    [domainName],
  );
  if (rows[0]) await syncNode(pg, rows[0].server_id);
}

/** Ziyaretçinin doğrudan uzak sunucuya gittiği alan adı: sertifikayı da o sunucu alır. */
export async function certificateIsRemote(pg: Pool, domainId: number): Promise<boolean> {
  const placement = await placementOf(pg, domainId);
  const address = placement && publicAddress(placement.server);
  if (!address) return false;
  return dns.resolve4(placement.domain_name).then((found) => found.includes(address), () => false);
}
