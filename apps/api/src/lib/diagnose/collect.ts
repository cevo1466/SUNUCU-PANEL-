import * as dns from "node:dns/promises";
import net from "node:net";
import os from "node:os";
import tls from "node:tls";
import type { Pool } from "pg";
import { env } from "../../env.js";
import { checkMailCertificate, checkPtr } from "../mail-health.js";
import { detectMx } from "../mail-routing.js";
import { mailboxUsages } from "../mail-usage.js";
import { PANEL_SCOPE } from "../backup-storage.js";
import { runRoot } from "../root.js";
import { NGINX_ADDRESS, certificateCovers } from "../served-cert.js";
import { maskSecrets } from "../server-logs.js";
import { auditLabel } from "../audit.js";
import { DATA_PROTECTION_DIR } from "../../agent/dotnet.js";
import { callTargetAgent, getManagedServer } from "../servers.js";
import { hasRealMtlsBundle } from "../hosting-platforms.js";
import { callWindowsAgent } from "../windows.js";
import { liveFetcher, pageFatal } from "../wp-pages.js";
import type { CertificateFacts, DnsAnswer, DnsKey, DnsSet, Facts, HttpHop, Measured, MailFacts, ServerFacts, SiteFacts, Vantage } from "./facts.js";
import { SYMPTOMS, type Service, type Symptom } from "./rules.js";

const reason = (err: unknown) => (err as { code?: string }).code ?? (err as Error).message;
/** Ölçüm başarısız olursa hata yutulmaz: değer null, nedeni yanında döner. */
async function measure<T>(source: string, vantage: Vantage, work: () => Promise<T>, limit = 20_000): Promise<Measured<T>> {
  const at = new Date().toISOString();
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([work(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${limit / 1000} saniyede yanıt gelmedi`)), limit); })]);
    return { at, source, vantage, value };
  } catch (err) {
    return { at, source, vantage, value: null, reason: reason(err) };
  } finally {
    clearTimeout(timer);
  }
}

// --- HTTP: her istek kendi Nginx'imize gider; yönlendirme yalnız sitenin kendi adları içinde izlenir ---

async function follow(name: string, secure: boolean, names: ReadonlySet<string>): Promise<HttpHop[]> {
  const hops: HttpHop[] = [];
  let url = new URL(`${secure ? "https" : "http"}://${name}/`);
  for (let step = 0; step < 6; step++) {
    const started = performance.now();
    const hop: HttpHop = { url: url.href, status: 0, location: null, ms: 0, fatal: null };
    hops.push(hop);
    try {
      const answer = await liveFetcher(url.hostname, url.protocol === "https:")(url.pathname + url.search);
      hop.status = answer.status;
      hop.ms = Math.round(performance.now() - started);
      hop.fatal = pageFatal(answer.body);
      if (answer.status < 300 || answer.status >= 400 || !answer.location) return hops;
      const next = new URL(answer.location, url);
      hop.location = next.href;
      // Başka ad, port veya şema: istek yapılmaz. Yönlendirme hedefi güvenilmez girdidir.
      if (!names.has(next.hostname) || next.port || !["http:", "https:"].includes(next.protocol)) {
        hop.external = true;
        return hops;
      }
      if (hops.some((item) => item.url === next.href)) return hops;
      url = next;
    } catch (err) {
      hop.ms = Math.round(performance.now() - started);
      hop.error = reason(err);
      return hops;
    }
  }
  return hops;
}

// --- sertifika ---

function certificate(name: string): Promise<CertificateFacts> {
  return new Promise((resolve, reject) => {
    const empty: CertificateFacts = { name, served: false, covers: false, names: [], valid_to: null, days: null, self_signed: false, chain_error: null };
    const socket = tls.connect({ host: NGINX_ADDRESS, port: 443, servername: name, rejectUnauthorized: false, timeout: 8_000 }, () => {
      const cert = socket.getPeerCertificate(), names = (cert.subjectaltname ?? "").split(/,\s*/).filter((item) => item.startsWith("DNS:")).map((item) => item.slice(4));
      const error = socket.authorized ? null : String(socket.authorizationError);
      socket.destroy();
      const same = JSON.stringify(cert.subject) === JSON.stringify(cert.issuer);
      resolve({ name, served: true, covers: certificateCovers(names, name), names, valid_to: cert.valid_to ? new Date(cert.valid_to).toISOString() : null, days: cert.valid_to ? Math.floor((Date.parse(cert.valid_to) - Date.now()) / 86_400_000) : null, self_signed: same && !names.length ? true : same, chain_error: error && !["CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID"].includes(error) ? error : null });
    });
    socket.on("timeout", () => socket.destroy(new Error("443 portu yanıt vermedi")));
    // Ad tanınmıyorsa Nginx el sıkışmayı reddeder: bu "sertifika yok" demektir, ölçüm hatası değil.
    socket.on("error", (err: NodeJS.ErrnoException) => (/unrecognized name|handshake failure|UNRECOGNIZED_NAME|HANDSHAKE_FAILURE/i.test(`${err.code} ${err.message}`) ? resolve(empty) : reject(err)));
  });
}

// --- DNS ---

const ABSENT = new Set(["ENOTFOUND", "ENODATA"]);
type Asker = Pick<dns.Resolver, "resolve4" | "resolve6" | "resolveCname" | "resolveNs" | "resolveMx" | "resolveTxt">;
const answer = async (work: Promise<string[]>): Promise<DnsAnswer> => {
  try {
    const values = await work;
    return { state: values.length ? "found" : "none", values };
  } catch (err) {
    return ABSENT.has(reason(err)) ? { state: "none", values: [] } : { state: "error", values: [], error: reason(err) };
  }
};
const texts = async (asker: Asker, name: string, pattern: RegExp) => (await asker.resolveTxt(name)).map((parts) => parts.join("")).filter((text) => pattern.test(text));
async function askAll(asker: Asker, domain: string): Promise<DnsSet> {
  const bare = (name: string) => name.replace(/\.$/, "").toLowerCase();
  const jobs: Array<[DnsKey, Promise<string[]>]> = [
    ["A", asker.resolve4(domain)], ["AAAA", asker.resolve6(domain)], ["NS", asker.resolveNs(domain).then((all) => all.map(bare))],
    ["MX", asker.resolveMx(domain).then((all) => all.sort((a, b) => a.priority - b.priority).map((mx) => `${mx.priority} ${bare(mx.exchange)}`))],
    ["www.A", asker.resolve4(`www.${domain}`)], ["www.AAAA", asker.resolve6(`www.${domain}`)], ["www.CNAME", asker.resolveCname(`www.${domain}`)], ["mail.A", asker.resolve4(`mail.${domain}`)],
    ["SPF", texts(asker, domain, /^v=spf1\b/i)], ["DMARC", texts(asker, `_dmarc.${domain}`, /^v=DMARC1\b/i)], ["DKIM", texts(asker, `default._domainkey.${domain}`, /^v=DKIM1\b|p=/i)],
  ];
  return Object.fromEntries(await Promise.all(jobs.map(async ([key, work]) => [key, await answer(work)]))) as DnsSet;
}
/** Yalnız genel internet adresine sorulur; kayıttan gelen ad iç ağı gösterirse atlanır. */
export function isPublicAddress(ip: string): boolean {
  if (ip === env.SERVER_PUBLIC_IP) return true;
  if (net.isIPv6(ip)) return /^[23][0-9a-f]{3}:/i.test(ip) && !/^(2001:db8|2002):/i.test(ip);
  const [a, b] = ip.split(".").map(Number);
  return net.isIPv4(ip) && a > 0 && a < 224 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b < 32) && !(a === 192 && (b === 168 || b === 0)) && !(a === 198 && (b === 18 || b === 19));
}
async function authority(domain: string): Promise<DnsSet> {
  // Alt alan adının ayrı bölgesi olmayabilir; ilk NS yanıtı veren üst ad bulunur.
  let zone = domain, servers: string[] = [];
  while (zone.includes(".") && !servers.length) {
    servers = await dns.resolveNs(zone).catch((err: unknown) => { if (ABSENT.has(reason(err))) return []; throw err; });
    if (!servers.length) zone = zone.slice(zone.indexOf(".") + 1);
  }
  const addresses = (await Promise.all(servers.slice(0, 4).map((name) => dns.resolve4(name).catch(() => [] as string[])))).flat().filter(isPublicAddress);
  if (!addresses.length) throw new Error("yetkili ad sunucusu bulunamadı");
  const resolver = new dns.Resolver({ timeout: 3_000, tries: 2 });
  resolver.setServers(addresses.slice(0, 2));
  return askAll(resolver, domain);
}

// --- toplama ---

export interface DiagnosedDomain {
  id: number;
  domain_name: string;
  user_id: number | null;
  runtime_type: Facts["panel"]["runtime_type"];
  php_version: string | null;
  ssl_status: boolean;
  dns_provider: string | null;
  mail_routing: "local" | "external";
  hosting_platform?: "linux" | "windows";
  windows_server_id?: number | null;
  node_id: number | null;
}

const serverAddresses = () => [...new Set([env.SERVER_PUBLIC_IP, ...Object.values(os.networkInterfaces()).flat().filter((item) => item && !item.internal && isPublicAddress(item.address)).map((item) => item!.address)].filter((ip): ip is string => Boolean(ip)))];

export async function collect(pg: Pool, domain: DiagnosedDomain, symptom: Symptom): Promise<Facts> {
  const name = domain.domain_name, services = new Set<Service>(SYMPTOMS[symptom].services);
  const [{ rows: aliases }, { rows: boxes }] = await Promise.all([
    pg.query<{ name: string }>("SELECT name FROM domain_aliases WHERE domain_id = $1", [domain.id]),
    pg.query<{ local_part: string; quota_mb: number | null }>("SELECT local_part, quota_mb FROM mail_accounts WHERE domain_id = $1 AND enabled ORDER BY id LIMIT 200", [domain.id]),
  ]);
  const names = [name, `www.${name}`, ...aliases.map((row) => row.name)];
  const facts: Facts = {
    domain: name,
    panel: { runtime_type: domain.runtime_type, php_version: domain.php_version, ssl: domain.ssl_status, names, server_ips: serverAddresses(), routing: domain.mail_routing, own_dns: domain.dns_provider === "local", mailboxes: boxes.length, remote_app: domain.node_id !== null },
  };
  const root = async <T>(...args: string[]) => JSON.parse(await runRoot(["diagnose.py", ...args], undefined, 40_000)) as T;
  const jobs: Array<Promise<void>> = [];
  const add = <K extends keyof Facts>(key: K, work: Promise<Facts[K]>) => jobs.push(work.then((value) => { facts[key] = value; }));

  // Site ölçümü günlüğü de okur; istek ondan önce gider ki bugünkü hata satırı günlükte bulunsun.
  const http = services.has("web") || services.has("ssl")
    ? measure("HTTP isteği", "sunucu içi", async () => ({ http: await follow(name, false, new Set(names)), https: domain.ssl_status ? await follow(name, true, new Set(names)) : null }), 70_000)
    : null;
  if (http) add("http", http);
  if (services.has("web") && domain.hosting_platform === "windows") {
    add(
      "windows_iis",
      measure(
        "Windows IIS ajanı",
        "panel",
        async () => {
          const { rows: wsRows } = await pg.query<{
            site_name: string;
            site_kind: string;
            server_id: number;
            status: string;
          }>("SELECT site_name, site_kind, server_id, status FROM windows_sites WHERE domain_id = $1 LIMIT 1", [domain.id]);
          const ws = wsRows[0];
          const serverId = ws?.server_id ?? domain.windows_server_id;
          if (!serverId) throw new Error("Windows sunucusu bağlı değil");
          const server = await getManagedServer(pg, serverId);
          if (!server || server.platform !== "windows") throw new Error("Windows sunucusu bulunamadı");
          const siteName = ws?.site_name ?? name;
          const siteKind = ws?.site_kind ?? "static";
          const caps = (server.capabilities ?? {}) as Record<string, unknown>;
          if (!hasRealMtlsBundle(server)) {
            return {
              site_name: siteName,
              site_kind: siteKind,
              http_status: null,
              substatus: null,
              web_config_valid: true,
              app_pool_running: ws ? ws.status === "active" : true,
              ancm_v2_installed: caps.aspnet_core_bundle !== false,
              aspnet_fx4_installed: caps.aspnet_framework_4x !== false,
              iis_running: true,
              agent_reachable: false,
              agent_error: "Windows sunucusu henüz mTLS ile eşleştirilmedi.",
            };
          }
          try {
            const diag = await callWindowsAgent<{
              http_status?: number | null;
              substatus?: number | null;
              web_config_valid?: boolean;
              web_config_error?: string | null;
              app_pool_running?: boolean;
              ancm_v2_installed?: boolean;
              aspnet_fx4_installed?: boolean;
              iis_running?: boolean | null;
              ntfs_ok?: boolean | null;
              ntfs_error?: string | null;
              ssl_binding_ok?: boolean | null;
              ssl_binding_error?: string | null;
            }>(server, "GET", `/windows/iis/sites/${encodeURIComponent(siteName)}/diagnose`, undefined, 15_000);

            // Bağlı MSSQL veritabanı varsa örneğin erişilebilirliğini doğrula
            let mssqlOk: boolean | null = null;
            let mssqlError: string | null = null;
            const { rows: dbRows } = await pg.query<{ instance_name: string; tls_verified: boolean }>(
              `SELECT i.instance_name, i.tls_verified
                 FROM windows_mssql_databases db
                 JOIN windows_mssql_instances i ON i.id = db.instance_id
                WHERE db.domain_id = $1
                LIMIT 1`,
              [domain.id],
            );
            if (dbRows[0]) {
              try {
                await callWindowsAgent(
                  server,
                  "POST",
                  "/windows/mssql/check",
                  { serverInstance: dbRows[0].instance_name, trustServerCertificate: !dbRows[0].tls_verified },
                  10_000,
                );
                mssqlOk = true;
              } catch (sqlErr) {
                mssqlOk = false;
                mssqlError = (sqlErr as Error).message;
              }
            }

            return {
              site_name: siteName,
              site_kind: siteKind,
              http_status: diag.http_status ?? null,
              substatus: diag.substatus ?? null,
              web_config_valid: diag.web_config_valid !== false,
              web_config_error: diag.web_config_error ?? null,
              app_pool_running: diag.app_pool_running !== false,
              ancm_v2_installed: diag.ancm_v2_installed ?? caps.aspnet_core_bundle !== false,
              aspnet_fx4_installed: diag.aspnet_fx4_installed ?? caps.aspnet_framework_4x !== false,
              iis_running: diag.iis_running ?? true,
              ntfs_ok: diag.ntfs_ok ?? true,
              ntfs_error: diag.ntfs_error ?? null,
              ssl_binding_ok: diag.ssl_binding_ok ?? true,
              ssl_binding_error: diag.ssl_binding_error ?? null,
              mssql_ok: mssqlOk,
              mssql_error: mssqlError,
              agent_reachable: true,
            };
          } catch (err) {
            return {
              site_name: siteName,
              site_kind: siteKind,
              http_status: null,
              substatus: null,
              web_config_valid: true,
              app_pool_running: true,
              ancm_v2_installed: true,
              aspnet_fx4_installed: true,
              agent_reachable: false,
              agent_error: (err as Error).message,
            };
          }
        },
        20_000,
      ),
    );
  }
  if (services.has("web") && domain.hosting_platform !== "windows") {
    add("site", (http ?? Promise.resolve()).then(() => measure("Nginx ayarı, PHP havuzu ve site klasörü", "panel", async () => {
      const value = await root<SiteFacts>("site", name);
      return { ...value, errors: value.errors?.map(maskSecrets) ?? null };
    }, 45_000)));
    add("neighbour", measure("Başka bir sitenin yanıtı", "sunucu içi", async () => {
      const { rows } = await pg.query<{ domain_name: string }>("SELECT domain_name FROM domains WHERE id <> $1 AND runtime_type IN ('php', 'static') ORDER BY random() LIMIT 3", [domain.id]);
      if (!rows.length) throw new Error("sunucuda başka site yok");
      const answers = await Promise.all(rows.map((row) => liveFetcher(row.domain_name, false)("/").then((found) => found.status < 500, () => false)));
      return { ok: answers.some(Boolean) };
    }, 65_000));
    add("waf", measure("Web güvenlik duvarı", "günlük", async () => {
      const [{ rows }, { waf }] = await Promise.all([
        pg.query<{ count: number; detail: string }>("SELECT count, detail FROM security_events WHERE kind = 'waf_blocked' AND domain = $1 AND last_at > NOW() - INTERVAL '1 hour' ORDER BY last_at DESC LIMIT 1", [name]),
        root<SiteFacts>("site", name),
      ]);
      return { mode: waf, blocked: rows[0]?.count ?? 0, last: rows[0]?.detail ?? null };
    }, 45_000));
    if (domain.runtime_type === "app") {
      const { rows: appRows } = await pg.query<{
        id: number;
        name: string;
        agent_target: number | null;
        last_kind: string | null;
        last_status: string | null;
        last_error: string | null;
      }>(
        `SELECT a.id, a.name, a.agent_target,
                (SELECT kind FROM app_releases WHERE app_id = a.id ORDER BY id DESC LIMIT 1) AS last_kind,
                (SELECT status FROM app_releases WHERE app_id = a.id ORDER BY id DESC LIMIT 1) AS last_status,
                (SELECT error FROM app_releases WHERE app_id = a.id ORDER BY id DESC LIMIT 1) AS last_error
           FROM apps a WHERE a.domain_id = $1 LIMIT 1`,
        [domain.id],
      );
      const app = appRows[0];
      if (app && (app.last_kind === "dotnet" || app.last_kind === "dotnet-publish")) {
        add("app_dotnet", measure("ASP.NET Core uygulama durumu", "panel", async () => {
          const running = await callTargetAgent<Array<{ name: string; active: number; container: string | null }>>(
            pg,
            app.agent_target,
            "GET",
            "/apps",
            undefined,
            8_000,
          ).catch(() => null);
          const state = running?.find((item) => item.name === app.name);
          let hasDpKeys = false;
          let forwardedHeaders = true;
          if (state?.container) {
            const detail = await callTargetAgent<{ env_names: string[]; volumes: Array<{ path: string }> }>(
              pg,
              app.agent_target,
              "GET",
              `/containers/${state.container}`,
              undefined,
              8_000,
            ).catch(() => null);
            if (detail) {
              hasDpKeys = detail.volumes.some((v) => v.path === DATA_PROTECTION_DIR);
              forwardedHeaders = detail.env_names.includes("ASPNETCORE_FORWARDEDHEADERS_ENABLED");
            }
          }
          return {
            app_name: app.name,
            kind: app.last_kind!,
            active_release: running ? (state?.active ?? 0) : null,
            last_status: app.last_status,
            last_error: app.last_error,
            has_dp_keys_volume: hasDpKeys,
            forwarded_headers_enabled: forwardedHeaders,
          };
        }, 20_000));
      }
    }
  }
  if (services.has("ssl")) {
    const wanted = [name, ...(await dns.resolve4(`www.${name}`).then((all) => all.length > 0, () => false) ? [`www.${name}`] : []), ...aliases.map((row) => row.name)].slice(0, 12);
    add("certificates", measure("Sunulan sertifika", "sunucu içi", () => Promise.all(wanted.map(certificate))));
  }
  if (services.has("dns") || services.has("mail")) {
    add("resolver", measure("DNS sorgusu", "çözümleyici", async () => {
      const found = await askAll(new dns.Resolver({ timeout: 4_000, tries: 2 }), name);
      // node:dns DS sorgulayamaz.
      const signed = await root<Record<"DS" | "DNSKEY", { status: string | null; values: string[] }>>("dnssec", name);
      for (const key of ["DS", "DNSKEY"] as const) found[key] = signed[key].status === "NOERROR" || signed[key].status === "NXDOMAIN" ? { state: signed[key].values.length ? "found" : "none", values: signed[key].values } : { state: "error", values: [], error: signed[key].status ?? "yanıt yok" };
      return found;
    }, 30_000));
    if (services.has("dns")) add("authority", measure("DNS sorgusu", "yetkili ad sunucusu", () => authority(name), 25_000));
  }
  if (services.has("mail")) {
    add("mail", measure("Posta servisleri, kuyruk ve günlük", "yerel posta sunucusu", () => root<MailFacts>("mail", name), 45_000));
    add("mail_external", measure("MX ve ters DNS", "çözümleyici", async () => {
      const [mx, ptr] = await Promise.all([detectMx(name), checkPtr(env.SERVER_PUBLIC_IP)]);
      return { mx_provider: mx.provider, ptr: { state: ptr.state, detail: ptr.detail } };
    }));
    add("mail_tls", measure("Posta sertifikası", "sunucu içi", async () => (await Promise.all([993, 465].map(async (port) => ({ port, ...(await checkMailCertificate(`mail.${name}`, port, "")) })))).map(({ port, state, detail }) => ({ port, state, detail }))));
    add("mailboxes", measure("Kutu boyutu", "yerel posta sunucusu", async () => {
      const usage = await mailboxUsages(name, boxes.map((box) => box.local_part), { refresh: symptom !== "full" });
      return usage.flatMap((item, i) => (item.bytes === null ? [] : [{ address: `${boxes[i].local_part}@${name}`, used_mb: Math.round(item.bytes / 1048576), quota_mb: boxes[i].quota_mb || null }]));
    }, 60_000));
  }
  if (services.has("wordpress") || services.has("web")) {
    const { rows } = await pg.query<{ id: number; inventory: { version?: string; plugins?: Array<{ slug: string; name: string; active: boolean }>; maintenance?: boolean }; error: string | null; checked_at: Date | null; path: string }>("SELECT id, inventory, error, checked_at, path FROM wordpress_sites WHERE domain_id = $1 AND unsupported IS NULL ORDER BY length(path) LIMIT 1", [domain.id]);
    if (rows[0]) {
      const { id, inventory, error } = rows[0];
      add("wordpress", measure("WordPress envanteri", "panel", async () => ({ id, version: inventory.version ?? null, error, plugins: (inventory.plugins ?? []).filter((plugin) => plugin.active).map(({ slug, name: label }) => ({ slug, name: label })), maintenance: await maintenanceOn(name) })));
    }
  }
  if (services.has("resource")) {
    add("server", measure("Çekirdek sayaçları", "sunucu içi", () => root<ServerFacts>("server")));
    if (domain.user_id !== null) add("quota", measure("Hesap kotası", "panel", async () => {
      const { accountUsage } = await import("../quota.js");
      const usage = await accountUsage(pg, domain.user_id!);
      if (!usage) throw new Error("kullanım henüz ölçülmedi");
      const percent = (used: number | null, limit: number | null) => (limit && used !== null ? Math.round((used / limit) * 100) : null);
      return { disk_percent: percent(usage.disk.bytes, usage.disk.limit), inode_percent: percent(usage.inodes.used, usage.inodes.limit), traffic_paused: usage.traffic.paused };
    }));
    add("backup", measure("Yedek kaydı", "panel", async () => {
      const { rows } = await pg.query<{ at: Date | null }>("SELECT MAX(finished_at) AS at FROM backup_runs WHERE domain_name = ANY($1) AND status = 'ok'", [[name, PANEL_SCOPE]]);
      return { last_at: rows[0].at?.toISOString() ?? null };
    }));
  }
  add("changes", measure("İşlem kaydı", "panel", async () => {
    const { rows } = await pg.query<{ created_at: Date; action: string }>("SELECT created_at, action FROM audit_events WHERE target = $1 AND kind = 'change' AND outcome = 'ok' AND created_at > NOW() - INTERVAL '3 days' ORDER BY id DESC LIMIT 10", [name]);
    return rows.map((row) => ({ at: row.created_at.toISOString(), label: auditLabel("change", row.action) }));
  }));
  await Promise.all(jobs);
  return facts;
}

async function maintenanceOn(domain: string): Promise<boolean> {
  const { status, body } = await liveFetcher(domain, false)("/");
  return status === 503 && /Briefly unavailable for scheduled maintenance|bakım (?:çalışması|nedeniyle)|wp-die-message/i.test(body);
}
