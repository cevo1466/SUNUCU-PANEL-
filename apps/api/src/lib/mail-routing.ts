import * as dns from "node:dns/promises";
import type { Pool } from "pg";
import { env } from "../env.js";
import { applyMailReload, writeDovecotUsers } from "./mail.js";

/**
 * Alan adının gelen postası nerede? Karar panelde açıkça durur (domains.mail_routing);
 * burada yalnız DNS'in ne söylediği ölçülür ve olması gerekenle karşılaştırılır.
 * Hiçbir işlev DNS'e yazmaz.
 */
export type MailProvider = "google" | "microsoft" | "yandex" | "zoho" | "here" | "other" | "none" | "unknown";
/** Kaydı ve sunucunun teslim listesini birlikte değiştirir; dosya yazılamazsa kayıt geri alınır. */
export async function setMailRouting(pg: Pool, domainId: number, routing: "local" | "external"): Promise<{ applied: boolean; error?: string }> {
  const client = await pg.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE domains SET mail_routing = $1 WHERE id = $2", [routing, domainId]);
    await writeDovecotUsers(client, env.VHOSTS_ROOT);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    await writeDovecotUsers(client, env.VHOSTS_ROOT).catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return applyMailReload();
}

export interface DetectedMx {
  provider: MailProvider;
  hosts: string[];
  error?: string;
}
export const PROVIDER_LABEL: Record<MailProvider, string> = {
  google: "Google Workspace",
  microsoft: "Microsoft 365",
  yandex: "Yandex",
  zoho: "Zoho Mail",
  here: "bu sunucu",
  other: "başka bir posta sunucusu",
  none: "MX kaydı yok",
  unknown: "belirlenemedi",
};
const PROVIDERS: Array<[MailProvider, RegExp, string]> = [
  ["google", /(^|\.)(google|googlemail)\.com$/, "include:_spf.google.com"],
  ["microsoft", /\.(mail\.protection\.outlook\.com|mx\.microsoft)$/, "include:spf.protection.outlook.com"],
  ["yandex", /(^|\.)yandex\.(net|ru|com)$/, "include:_spf.yandex.net"],
  ["zoho", /(^|\.)zoho(mail)?\.(com|eu|in)$/, "include:zohomail.com"],
];

const MISSING = new Set(["ENOTFOUND", "ENODATA"]);
const code = (err: unknown) => (err as { code?: string }).code ?? (err as Error).message;

export function classifyMx(hosts: string[], ownHosts: string[]): MailProvider {
  if (!hosts.length) return "none";
  if (hosts.some((host) => ownHosts.includes(host))) return "here";
  return PROVIDERS.find(([, pattern]) => hosts.some((host) => pattern.test(host)))?.[0] ?? "other";
}

export async function detectMx(domain: string): Promise<DetectedMx> {
  let hosts: string[];
  try {
    hosts = (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((mx) => mx.exchange.replace(/\.$/, "").toLowerCase()).filter(Boolean);
  } catch (err) {
    if (MISSING.has(code(err))) return { provider: "none", hosts: [] };
    return { provider: "unknown", hosts: [], error: code(err) };
  }
  const own = [`mail.${domain}`];
  let provider = classifyMx(hosts, own);
  // Adı farklı olsa da bu sunucuya çözülen MX buradadır.
  if (provider === "other" && env.SERVER_PUBLIC_IP) {
    const addresses = (await Promise.all(hosts.map((host) => dns.resolve4(host).catch(() => [] as string[])))).flat();
    if (addresses.includes(env.SERVER_PUBLIC_IP)) provider = "here";
  }
  return { provider, hosts };
}

/** SPF'e bu sunucuyu ve sağlayıcıyı ekler; var olan izinleri silmez. */
export function mergeSpf(current: string | null, needed: string[]): string {
  const parts = (current ?? "v=spf1 ~all").trim().split(/\s+/);
  const missing = needed.filter((item) => !parts.some((part) => part.toLowerCase().replace(/^\+/, "") === item.toLowerCase()));
  const all = parts.findIndex((part) => /^[+~?-]?all$|^redirect=/i.test(part));
  parts.splice(all === -1 ? parts.length : all, 0, ...missing);
  if (all === -1) parts.push("~all");
  return parts.join(" ");
}

export interface PlannedMailRecord {
  key: string;
  type: "MX" | "TXT" | "A";
  name: string;
  current: string[];
  wanted: string | null;
  /** ok: yerinde. add: yok. change: var ama farklı. keep: dış sağlayıcının kaydı, dokunulmaz. unknown: bakılamadı. */
  action: "ok" | "add" | "change" | "keep" | "unknown";
  note: string;
}

const flat = (value: string) => value.replace(/\s+/g, "");
async function txt(name: string, pattern: RegExp): Promise<string[] | null> {
  try {
    return (await dns.resolveTxt(name)).map((chunks) => chunks.join("")).filter((value) => pattern.test(value));
  } catch (err) {
    return MISSING.has(code(err)) ? [] : null;
  }
}

/** Seçilen yönlendirmeye göre olması gereken posta kayıtları ve şu an yayında olanlar. */
export async function mailDnsPreview(pg: Pool, domain: { id: number; domain_name: string }, routing: "local" | "external", mx: DetectedMx): Promise<PlannedMailRecord[]> {
  const name = domain.domain_name;
  const { rows } = await pg.query<{ record_type: string; name: string; content: string }>("SELECT record_type, name, content FROM dns_records WHERE domain_id = $1 AND record_type = 'TXT'", [domain.id]);
  const stored = (prefix: string, pattern: RegExp) => rows.find((row) => (row.name === `${prefix}.${name}` || row.name === prefix) && pattern.test(row.content))?.content ?? null;
  const [spf, dkim, dmarc] = await Promise.all([txt(name, /^v=spf1\b/i), txt(`default._domainkey.${name}`, /v=DKIM1|p=/i), txt(`_dmarc.${name}`, /^v=DMARC1\b/i)]);
  const out: PlannedMailRecord[] = [];
  const here = `mail.${name}`;

  if (mx.provider === "unknown") out.push({ key: "mx", type: "MX", name, current: [], wanted: null, action: "unknown", note: `MX kaydına bakılamadı (${mx.error}).` });
  else if (routing === "external") {
    out.push({
      key: "mx", type: "MX", name, current: mx.hosts, wanted: null,
      action: mx.provider === "none" ? "unknown" : mx.provider === "here" ? "change" : "keep",
      note: mx.provider === "here" ? "MX hâlâ bu sunucuyu gösteriyor. Posta sağlayıcınızın verdiği MX kaydını yazın; bu sunucu gelen postayı kabul etmez."
        : mx.provider === "none" ? "MX kaydı yok. Posta sağlayıcınızın verdiği kaydı ekleyin." : `Gelen posta ${PROVIDER_LABEL[mx.provider]} üzerinde. Panel bu kayda dokunmaz.`,
    });
  } else {
    out.push({
      key: "mx", type: "MX", name, current: mx.hosts, wanted: `10 ${here}`,
      action: mx.provider === "here" ? "ok" : mx.provider === "none" ? "add" : "change",
      note: mx.provider === "here" ? "Gelen posta bu sunucuya geliyor." : mx.provider === "none" ? "Dışarıdan posta gelmesi için gerekir." : `Gelen posta şu an ${PROVIDER_LABEL[mx.provider]} üzerinde. Değiştirirseniz yeni iletiler oraya gitmez.`,
    });
  }

  const ip = env.SERVER_PUBLIC_IP;
  const include = routing === "external" ? PROVIDERS.find(([provider]) => provider === mx.provider)?.[2] : undefined;
  const wantedSpf = mergeSpf(spf?.[0] ?? null, [...(ip ? [`${ip.includes(":") ? "ip6" : "ip4"}:${ip}`] : ["mx"]), ...(include ? [include] : [])]);
  out.push({
    key: "spf", type: "TXT", name, current: spf ?? [], wanted: wantedSpf,
    action: spf === null ? "unknown" : spf.length === 0 ? "add" : spf.length === 1 && spf[0] === wantedSpf ? "ok" : "change",
    note: (spf?.length ?? 0) > 1 ? "Birden çok SPF kaydı var; alıcılar hepsini geçersiz sayar. Tek kayıtta birleştirin." : "Sitenizin gönderdiği iletiler bu sunucudan çıkar. Var olan izinler korunur.",
  });
  const key = stored("default._domainkey", /p=/);
  out.push({
    key: "dkim", type: "TXT", name: `default._domainkey.${name}`, current: dkim ?? [], wanted: key,
    action: dkim === null || !key ? "unknown" : dkim.length === 0 ? "add" : dkim.some((value) => flat(value) === flat(key)) ? "ok" : "change",
    note: "Bu sunucudan çıkan iletilerin imzası. Dış sağlayıcının kendi DKIM kaydıyla birlikte durur.",
  });
  out.push({
    key: "dmarc", type: "TXT", name: `_dmarc.${name}`, current: dmarc ?? [], wanted: dmarc?.[0] ?? stored("_dmarc", /^v=DMARC1/i) ?? "v=DMARC1; p=none",
    action: dmarc === null ? "unknown" : dmarc.length ? "ok" : "add", note: "Gmail ve Yahoo toplu gönderimde bu kaydı ister.",
  });
  return out;
}

const escapeXml = (text: string) => text.replace(/[<>&'"]/g, (char) => `&#${char.charCodeAt(0)};`);

export interface ClientSettings {
  host: string;
  imap: { port: number; security: "SSL/TLS" };
  pop3: { port: number; security: "SSL/TLS" };
  smtp: { port: number; security: "SSL/TLS" };
  smtp_starttls: { port: number; security: "STARTTLS" };
}
export const clientSettings = (host: string): ClientSettings => ({
  host,
  imap: { port: 993, security: "SSL/TLS" },
  pop3: { port: 995, security: "SSL/TLS" },
  smtp: { port: 465, security: "SSL/TLS" },
  smtp_starttls: { port: 587, security: "STARTTLS" },
});

/** Thunderbird ve benzerleri (Mozilla ISPDB biçimi). */
export function autoconfigXml(domain: string, host: string): string {
  const server = (tag: string, type: string, port: number, socket: string) =>
    `<${tag} type="${type}"><hostname>${escapeXml(host)}</hostname><port>${port}</port><socketType>${socket}</socketType><username>%EMAILADDRESS%</username><authentication>password-cleartext</authentication></${tag}>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1"><emailProvider id="${escapeXml(domain)}"><domain>${escapeXml(domain)}</domain><displayName>${escapeXml(domain)}</displayName><displayShortName>${escapeXml(domain)}</displayShortName>
${server("incomingServer", "imap", 993, "SSL")}
${server("incomingServer", "pop3", 995, "SSL")}
${server("outgoingServer", "smtp", 465, "SSL")}
${server("outgoingServer", "smtp", 587, "STARTTLS")}
</emailProvider></clientConfig>
`;
}

/** Outlook (POX autodiscover). Adres istemcinin yazdığıdır, kutunun varlığı söylenmez. */
export function autodiscoverXml(address: string, host: string): string {
  const protocol = (type: string, port: number) =>
    `<Protocol><Type>${type}</Type><Server>${escapeXml(host)}</Server><Port>${port}</Port><DomainRequired>off</DomainRequired><LoginName>${escapeXml(address)}</LoginName><SPA>off</SPA><SSL>on</SSL><AuthRequired>on</AuthRequired></Protocol>`;
  return `<?xml version="1.0" encoding="utf-8"?>
<Autodiscover xmlns="http://schemas.microsoft.com/exchange/autodiscover/responseschema/2006"><Response xmlns="http://schemas.microsoft.com/exchange/autodiscover/outlook/responseschema/2006a"><Account><AccountType>email</AccountType><Action>settings</Action>${protocol("IMAP", 993)}${protocol("SMTP", 465)}</Account></Response></Autodiscover>
`;
}
