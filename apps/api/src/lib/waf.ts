import type { FastifyInstance } from "fastify";
import { runRoot } from "./root.js";

/**
 * Sitelerin önündeki Nginx'e eklenen ModSecurity ve OWASP CRS (ops/scripts/waf-ctl.py).
 * Ayarların aslı sunucudadır; panel kapalıyken de geçerli kalırlar.
 */
export type WafMode = "off" | "monitor" | "block";
export interface WafException {
  rule: string;
  /** Boşsa kural bütün sitede, doluysa yalnız bu yolla başlayan adreslerde kapanır. */
  path: string;
}
interface WafStatus {
  enabled: boolean;
  installed: boolean;
  outdated: boolean;
  crs: string;
  job: { state: "running" | "done" | "failed"; error: string; at: number } | null;
  sites: Record<string, { mode: WafMode; exceptions: WafException[]; undo: boolean }>;
}
export interface WafEvent {
  id: string;
  at: string | null;
  domain: string;
  address: string;
  method: string;
  path: string;
  blocked: boolean;
  rules: Array<{ id: string; message: string; kind: string; match: string }>;
}

const LOG_LINES = 1_000;
const SHOWN_EVENTS = 200;

/** Puanı toplayıp sonucu uygulayan kurallar: neden değil, sonuçturlar. */
const SUMMARY_RULE = /^9(?:49|59|80)/;
const KINDS: Record<string, string> = {
  "attack-sqli": "SQL enjeksiyonu",
  "attack-xss": "XSS (sayfaya kod ekleme)",
  "attack-lfi": "Sunucu dosyası okuma",
  "attack-rfi": "Uzak dosya çalıştırma",
  "attack-rce": "Komut çalıştırma",
  "attack-injection-php": "PHP kodu ekleme",
  "attack-injection-generic": "Kod ekleme",
  "attack-injection-java": "Java kodu ekleme",
  "attack-fixation": "Oturum sabitleme",
  "attack-reputation-scanner": "Tarama aracı",
  "attack-protocol": "HTTP kurallarına aykırı istek",
  "attack-multipart-header": "Bozuk dosya yükleme isteği",
  "attack-generic": "Genel saldırı kalıbı",
};

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

/** Olay günlüğünün bir satırı; tanınmayan veya yarım satır atlanır. Sorgu dizesi gösterilmez. */
export function parseWafEvent(line: string): WafEvent | null {
  let entry;
  try {
    entry = JSON.parse(line).transaction;
  } catch {
    return null;
  }
  if (!entry?.request || !Array.isArray(entry.messages)) return null;
  const at = Date.parse(`${entry.time_stamp} UTC`);
  const rules = entry.messages
    .filter((item: { details?: { ruleId?: string } }) => item.details?.ruleId && !SUMMARY_RULE.test(item.details.ruleId))
    .map((item: { message?: string; details: { ruleId: string; data?: string; tags?: string[] } }) => {
      const tag = item.details.tags?.find((name) => name in KINDS);
      return {
        id: text(item.details.ruleId, 10),
        message: text(item.message, 200),
        kind: tag ? KINDS[tag] : "Kurala aykırı istek",
        match: text(item.details.data, 200),
      };
    });
  if (rules.length === 0) return null;
  return {
    id: text(entry.unique_id, 40),
    at: Number.isNaN(at) ? null : new Date(at).toISOString(),
    domain: text(entry.request.hostname, 253).toLowerCase().replace(/:\d+$/, "").replace(/^www\./, ""),
    address: text(entry.client_ip, 45),
    method: text(entry.request.method, 12),
    path: text(entry.request.uri, 2_000).split("?")[0].slice(0, 300),
    blocked: entry.is_interrupted === true,
    rules,
  };
}

export async function wafStatus(fastify: FastifyInstance) {
  const [raw, { rows }] = await Promise.all([
    runRoot(["waf-ctl.py", "status"]),
    fastify.pg.query<{ domain_name: string }>("SELECT domain_name FROM domains ORDER BY domain_name"),
  ]);
  const { sites, ...status } = JSON.parse(raw) as WafStatus;
  const log = status.installed ? await runRoot(["waf-ctl.py", "log", String(LOG_LINES)]) : "";
  const events = log.split("\n").map(parseWafEvent).filter((event): event is WafEvent => event !== null).reverse();
  return {
    ...status,
    sites: rows.map(({ domain_name: domain }) => ({
      ...(sites[domain.toLowerCase()] ?? { mode: "off", exceptions: [], undo: false }),
      domain,
      caught: events.filter((event) => event.domain === domain.toLowerCase()).length,
    })),
    events: events.slice(0, SHOWN_EVENTS),
  };
}

/** Derleme dakikalar sürer; istek beklemez, ilerleme `status` içindeki `job` ile izlenir. */
export function startWafInstall(onError: (err: unknown) => void): void {
  runRoot(["waf-ctl.py", "install"], undefined, 30 * 60_000).catch(onError);
}
export const removeWaf = () => runRoot(["waf-ctl.py", "remove"]);
export const saveWafSite = (domain: string, mode: WafMode, exceptions: WafException[]) =>
  runRoot(["waf-ctl.py", "site"], { domain, mode, exceptions });
export const undoWafSite = (domain: string) => runRoot(["waf-ctl.py", "site-undo", domain]);
