import type { Pool } from "pg";
import { dnsServerStatus, dnsZone } from "./dns-server.js";
import { askGuard } from "./guard.js";
import { mailLimits } from "./mail-limits.js";
import { runRoot } from "./root.js";
import { scanStatus } from "./scan.js";
import { readServerHealth } from "./server-health.js";
import { spamStatus } from "./spam.js";
import { parseWafEvent, type WafEvent } from "./waf.js";

/**
 * Güvenlik olaylarının kaynakları. Her kaynak kendi modülünün zaten tuttuğu
 * kaydı okur; burada yeni bir günlük veya servis yoktur.
 */
export type Level = 0 | 1 | 2 | 3 | 4;

export interface Signal {
  key: string;
  kind: EventKind;
  level: Level;
  detail: string;
  domain?: string | null;
  subject?: string | null;
  /** Son görülme. Durum olaylarında okuma anıdır. */
  at: Date;
  count?: number;
  /** count, yeni olay sayısı değil kaynağın verdiği toplamdır. */
  total?: boolean;
}

export interface Source {
  name: string;
  label: string;
  /** Durum bildiren kaynağın türleri: sinyali gelmeyen açık olay kapanır. */
  ongoing?: EventKind[];
  /** Kaç turda bir okunur (tur beş dakikadır). */
  every: number;
  /** null: modül kurulu değil. */
  read(pg: Pool, since: Date): Promise<Signal[] | null>;
}

interface KindInfo {
  label: string;
  impact: string;
  advice: string;
  href: string;
  /** Kendi modülü Telegram'a zaten bildiriyor; ikinci mesaj gitmez. */
  announced?: boolean;
}

export const KINDS = {
  panel_login: {
    label: "Hatalı panel girişi",
    impact: "Biri panel hesabının parolasını deniyor olabilir. Parola tahmin edilirse o hesabın siteleri ve postaları ele geçer.",
    advice: "Denemeler size ait değilse hesapta iki adımlı girişi açın. Aynı adresten sürüyorsa adresi IP yönetiminden engelleyin.",
    href: "/security/addresses",
  },
  login_refused: {
    label: "İzin verilmeyen yerden panel girişi",
    impact: "Parola doğruydu ama adres erişim kuralına uymadığı için oturum açılmadı.",
    advice: "Girişi yapan siz veya müşteriniz değilse o hesabın parolasını hemen değiştirin.",
    href: "/security/access",
  },
  mail_login: {
    label: "Hatalı posta girişi",
    impact: "Posta kutusunun parolası deneniyor. Ele geçen kutudan spam gönderilir ve sunucunun adresi kara listeye girer.",
    advice: "Adres tanıdık değilse Fail2ban'de e-posta korumasını açın. Müşteriye aitse telefonundaki eski parolayı düzeltmesini isteyin.",
    href: "/mail/limits",
  },
  ban: {
    label: "Fail2ban engeli",
    impact: "Çok sayıda hatalı giriş yapan adresler geçici olarak engellendi. Hizmetler etkilenmez.",
    advice: "İşlem gerekmez. Müşteriniz yanlışlıkla engellendiyse Fail2ban sayfasından engeli kaldırın.",
    href: "/security/fail2ban",
  },
  waf_blocked: {
    label: "WAF saldırıyı durdurdu",
    impact: "İstek siteye ulaşmadı.",
    advice: "Meşru bir işlem engellendiyse WAF sayfasında yalnız o yol için istisna ekleyin.",
    href: "/security/waf",
  },
  waf_passed: {
    label: "Saldırıya benzeyen istek siteye ulaştı",
    impact: "WAF bu sitede yalnız izliyor. Yazılımda açık varsa istek başarılı olmuş olabilir.",
    advice: "Sitenin yazılımını ve eklentilerini güncelleyin. Meşru istekler takılmıyorsa siteyi engelleme kipine alın.",
    href: "/security/waf",
  },
  malware: {
    label: "Zararlı dosya bulundu",
    impact: "Site ziyaretçilere zararlı içerik sunabilir veya spam göndermek için kullanılabilir.",
    advice: "Tarama sonucunu açın, dosyayı karantinaya alın, sitenin parolalarını değiştirin ve yazılımını güncelleyin.",
    href: "/security/malware",
    announced: true,
  },
  spam_held: {
    label: "Gelen spam karantinada",
    impact: "İletiler alıcıya ulaşmadı, karantinada bekliyor.",
    advice: "Yanlışlıkla tutulan ileti varsa Karantina sayfasından teslim edin.",
    href: "/mail/quarantine",
  },
  send_limit: {
    label: "Gönderim limiti aşıldı",
    impact: "Hesabın yeni iletileri gönderilmiyor. Hesap veya site ele geçirilmiş olabilir.",
    advice: "Müşteri toplu gönderim yapmadıysa hesabın parolasını değiştirin ve siteyi tarayın. Limit düşükse hesap için ayrı limit verin.",
    href: "/mail/limits",
    announced: true,
  },
  outage: {
    label: "Kesinti veya kaynak uyarısı",
    impact: "Etkilenen hizmet yavaşlamış veya durmuş olabilir.",
    advice: "Servis yönetimi sayfasında duran servisi, Kaynak izleme sayfasında kullanımı denetleyin.",
    href: "/server",
    announced: true,
  },
  quota: {
    label: "Paket sınırına yaklaşıldı",
    impact: "Sınır dolunca yeni dosya ve posta yazılamaz, uygulaması durdurulabilir. Var olan veriler silinmez.",
    advice: "Müşterinin gereksiz dosyalarını silmesini isteyin veya paketini yükseltin.",
    href: "/customers",
    announced: true,
  },
  certificate: {
    label: "SSL sertifikası bitiyor",
    impact: "Süre dolunca ziyaretçiler güvenlik uyarısı görür, sertifikayı kullanan posta bağlantıları kesilir.",
    advice: "Sertifikalar bitmeden bir ay önce kendiliğinden yenilenir; yenilenmediyse alan adının DNS kaydı bu sunucuyu göstermiyor olabilir. SSL sayfasından yeniden deneyin.",
    href: "/ssl",
  },
  dnssec: {
    label: "DNSSEC zinciri kırık",
    impact: "Üst bölgedeki DS kaydı anahtarla uyuşmuyor. DNSSEC denetleyen sağlayıcılar alan adını hiç çözmez; site ve posta onlar için kapalıdır.",
    advice: "DNSSEC sayfasındaki DS kaydını alan adı firmanızda birebir girin veya oradaki DS kaydını silin.",
    href: "/dns/dnssec",
  },
  secondary_dns: {
    label: "İkincil DNS uyumsuz",
    impact: "İkincil sunucu yanıt vermiyor veya eski kayıtları sunuyor. Kayıt değişiklikleri bazı ziyaretçilere ulaşmaz.",
    advice: "İkincil sunucunun açık olduğunu ve 53 numaralı porta erişildiğini denetleyin.",
    href: "/dns/secondary",
  },
} satisfies Record<string, KindInfo>;
export type EventKind = keyof typeof KINDS;

const count = (value: number, noun: string) => `${value.toLocaleString("tr-TR")} ${noun}`;

/** Posta günlüğünün yılı yazmayan UTC zamanı ("Dec 28 14:23:30"). */
export function logTime(text: string, now = new Date()): Date {
  const found = new Date(`${text} ${now.getUTCFullYear()} UTC`);
  // Ocakta okunan aralık satırı geçen yıla aittir.
  if (found.getTime() > now.getTime() + 86_400_000) found.setUTCFullYear(found.getUTCFullYear() - 1);
  return found;
}

export function wafSignals(events: WafEvent[], since: Date): Signal[] {
  const groups = new Map<string, { events: WafEvent[]; last: Date }>();
  for (const event of events) {
    const at = event.at ? new Date(event.at) : null;
    if (!at || at <= since) continue;
    const key = `waf:${event.blocked ? "blocked" : "passed"}:${event.domain}:${event.address}`;
    const group = groups.get(key) ?? { events: [], last: at };
    group.events.push(event);
    if (at > group.last) group.last = at;
    groups.set(key, group);
  }
  return [...groups].map(([key, { events: found, last }]) => {
    const { blocked, domain, address } = found[0];
    const reasons = [...new Set(found.map((event) => event.rules[0].kind))].slice(0, 3).join(", ");
    return {
      key, domain, subject: address, at: last, count: found.length,
      kind: blocked ? "waf_blocked" : "waf_passed",
      level: blocked ? 1 : 2,
      detail: `${address} adresinden: ${reasons}`,
    };
  });
}

/** Tek başına bir hatalı parola olay sayılmaz; insan kendi parolasını da yanlış yazar. */
export function loginLevel(tries: number): Level | null {
  return tries < 5 ? null : tries < 50 ? 1 : 2;
}

const LOGIN_WINDOW = "24 hours";
const QUOTA_NAMES: Record<string, string> = { disk: "disk", inodes: "dosya sayısı", traffic: "aylık trafik" };

export const SOURCES: Source[] = [
  {
    name: "panel", label: "Panel girişleri", every: 1,
    async read(pg, since) {
      // İmleç milisaniye tutar; veritabanının mikrosaniyesi yuvarlanmazsa son kayıt her turda yeniden okunur.
      const { rows } = await pg.query<{ ip: string | null; action: string; actor: string; tries: number; last: Date }>(
        `SELECT ip, CASE WHEN action = 'login.refused' THEN action ELSE 'failed' END AS action, MAX(actor) AS actor, COUNT(*)::int AS tries, MAX(created_at) AS last
           FROM audit_events
          WHERE kind = 'auth' AND action IN ('login.failed', 'login.code_failed', 'login.blocked', 'login.refused') AND created_at > now() - interval '${LOGIN_WINDOW}'
          GROUP BY 1, 2 HAVING date_trunc('milliseconds', MAX(created_at)) > $1`,
        [since],
      );
      return rows.flatMap(({ ip, action, actor, tries, last }): Signal[] => {
        const base = { subject: ip, at: last, count: tries, total: true };
        if (action === "login.refused") return [{ ...base, key: `refused:${ip}`, kind: "login_refused", level: 2, detail: `${actor} hesabının doğru parolasıyla ${ip} adresinden denendi` }];
        const level = loginLevel(tries);
        return level === null ? [] : [{ ...base, key: `login:${ip}`, kind: "panel_login", level, detail: `${ip} adresinden 24 saatte ${count(tries, "deneme")}, son denenen hesap ${actor}` }];
      });
    },
  },
  {
    name: "mail_login", label: "Posta girişleri", every: 1,
    async read(_pg, since) {
      const { auth_failures: failures } = (await mailLimits()) as { auth_failures: Array<{ account: string; address: string; count: number; last: string }> };
      const groups = new Map<string, { tries: number; accounts: Set<string>; last: Date }>();
      for (const row of failures) {
        const at = logTime(row.last);
        const group = groups.get(row.address) ?? { tries: 0, accounts: new Set(), last: at };
        group.tries += row.count;
        if (row.account) group.accounts.add(row.account);
        if (at > group.last) group.last = at;
        groups.set(row.address, group);
      }
      return [...groups].flatMap(([address, { tries, accounts, last }]): Signal[] => {
        const level = loginLevel(tries);
        if (level === null || last <= since) return [];
        const names = [...accounts].slice(0, 3).join(", ");
        return [{ key: `mail-login:${address}`, kind: "mail_login", level, subject: address, at: last, count: tries, total: true, detail: `${address} adresinden ${count(tries, "deneme")}${names ? `, denenen: ${names}` : ""}` }];
      });
    },
  },
  {
    name: "fail2ban", label: "Fail2ban", every: 1,
    async read(_pg, since) {
      const { fail2ban } = await askGuard<{ fail2ban: { installed: boolean; jails: Array<{ name: string; label: string; banned: Array<{ address: string; since: number }> }> } }>("overview");
      if (!fail2ban.installed) return null;
      return fail2ban.jails.flatMap((jail): Signal[] => {
        const fresh = jail.banned.filter((row) => row.since * 1000 > since.getTime()).sort((a, b) => b.since - a.since);
        if (fresh.length === 0) return [];
        return [{ key: `ban:${jail.name}`, kind: "ban", level: 0, subject: jail.label, at: new Date(fresh[0].since * 1000), count: fresh.length, detail: `${jail.label}: ${fresh.slice(0, 3).map((row) => row.address).join(", ")}${fresh.length > 3 ? ` ve ${fresh.length - 3} adres daha` : ""} engellendi` }];
      });
    },
  },
  {
    name: "waf", label: "WAF", every: 1,
    async read(_pg, since) {
      const { installed } = JSON.parse(await runRoot(["waf-ctl.py", "status"])) as { installed: boolean };
      if (!installed) return null;
      const log = await runRoot(["waf-ctl.py", "log", "2000"]);
      return wafSignals(log.split("\n").map(parseWafEvent).filter((event): event is WafEvent => event !== null), since);
    },
  },
  {
    name: "scan", label: "Zararlı yazılım taraması", every: 1,
    async read(_pg, since) {
      const status = (await scanStatus()) as { ready: boolean; reports: Array<{ at: number; seconds: number; target: string; findings: number }> };
      if (!status.ready) return null;
      return status.reports
        .filter((report) => report.findings > 0 && (report.at + report.seconds) * 1000 > since.getTime())
        .map((report): Signal => ({ key: `malware:${report.target}`, kind: "malware", level: 3, domain: report.target.includes(".") ? report.target : null, at: new Date((report.at + report.seconds) * 1000), count: report.findings, total: true, detail: `${report.target}: ${count(report.findings, "zararlı dosya")}` }));
    },
  },
  {
    name: "spam", label: "Spam filtresi", every: 1,
    async read(_pg, since) {
      const status = (await spamStatus()) as { installed: boolean; recent: Array<{ at: string; recipients: string[]; action: string }> };
      if (!status.installed) return null;
      const held = status.recent.filter((row) => row.action === "reject" && new Date(row.at) > since);
      const groups = new Map<string, typeof held>();
      for (const row of held) {
        const domain = (row.recipients[0] ?? "").split("@")[1]?.toLowerCase() ?? "";
        groups.set(domain, [...(groups.get(domain) ?? []), row]);
      }
      return [...groups].map(([domain, rows]): Signal => ({ key: `spam:${domain}`, kind: "spam_held", level: 0, domain: domain || null, at: new Date(Math.max(...rows.map((row) => Date.parse(row.at)))), count: rows.length, detail: `${domain || "Bilinmeyen alıcı"} için gelen ${count(rows.length, "ileti")} karantinaya alındı` }));
    },
  },
  {
    name: "send_limit", label: "Gönderim limitleri", every: 1,
    async read(_pg, since) {
      const { refused } = (await mailLimits()) as { refused: Array<{ account: string; reason: string; count: number; at: number }> };
      return refused.filter((row) => row.at * 1000 > since.getTime()).map((row): Signal => {
        const php = row.account.startsWith("php:");
        const name = row.account.replace(/^php:/, "");
        return { key: `limit:${row.account}`, kind: "send_limit", level: 3, domain: name.split("@").pop() ?? null, subject: name, at: new Date(row.at * 1000), count: row.count, total: true, detail: php ? `${name} sitesinin PHP gönderimi durduruldu` : `${name} hesabının gönderimi durduruldu` };
      });
    },
  },
  {
    name: "alerts", label: "Kesinti ve kaynak uyarıları", ongoing: ["outage"], every: 1,
    async read(pg) {
      // Alarm motoru düzelmeyi de yazar: son kaydı "down" olan ad hâlâ sorunludur.
      const { rows } = await pg.query<{ name: string; kind: string; detail: string; created_at: Date }>(
        "SELECT DISTINCT ON (name) name, kind, detail, created_at FROM alert_events ORDER BY name, id DESC",
      );
      return rows.filter((row) => row.kind === "down").map((row): Signal => ({ key: `alert:${row.name}`, kind: "outage", level: /cpu|ram|bellek|disk/i.test(row.name) ? 2 : 4, subject: row.name, at: row.created_at, detail: `${row.name}. ${row.detail}`.slice(0, 500) }));
    },
  },
  {
    name: "quota", label: "Paket sınırları", ongoing: ["quota"], every: 1,
    async read(pg) {
      const { rows } = await pg.query<{ username: string; key: string; level: string }>(
        "SELECT username, l.key, l.value AS level FROM users, jsonb_each_text(quota_levels) l",
      );
      return rows.map(({ username, key, level }): Signal => ({
        key: `quota:${username}:${key}`, kind: "quota", level: level === "full" ? 2 : level === "critical" ? 1 : 0, subject: username, at: new Date(),
        detail: `${username} hesabının ${QUOTA_NAMES[key] ?? key} sınırı ${level === "full" ? "doldu" : level === "critical" ? "%90'ı geçti" : "%80'i geçti"}`,
      }));
    },
  },
  {
    name: "ssl", label: "SSL sertifikaları", ongoing: ["certificate"], every: 6,
    async read() {
      const health = await readServerHealth();
      if (health.certificateError) throw new Error(health.certificateError);
      return health.certificates.filter((cert) => cert.daysLeft <= 14).map((cert): Signal => ({
        key: `ssl:${cert.name}`, kind: "certificate", level: cert.daysLeft < 0 ? 4 : cert.daysLeft <= 3 ? 3 : 2, domain: cert.domains[0] ?? cert.name, at: new Date(),
        detail: cert.daysLeft < 0 ? `${cert.name} sertifikasının süresi doldu` : `${cert.name} sertifikasının bitmesine ${cert.daysLeft} gün kaldı`,
      }));
    },
  },
  {
    name: "dns", label: "DNS", ongoing: ["dnssec", "secondary_dns"], every: 6,
    async read() {
      const status = (await dnsServerStatus()) as {
        running: boolean;
        secondaries: Array<{ name: string; reachable: boolean; in_sync: number; total: number }>;
        zones: Array<{ domain: string; dnssec: boolean }>;
      };
      const found: Signal[] = status.secondaries.filter((row) => !row.reachable || row.in_sync < row.total).map((row) => ({
        key: `secondary:${row.name}`, kind: "secondary_dns", level: 2, subject: row.name, at: new Date(),
        detail: row.reachable ? `${row.name}: ${row.total} bölgenin ${row.total - row.in_sync} tanesi güncel değil` : `${row.name} yanıt vermiyor`,
      }));
      for (const { domain } of status.zones.filter((zone) => zone.dnssec)) {
        const zone = (await dnsZone(domain)) as { dnssec: { chain: string } };
        if (zone.dnssec.chain === "mismatch") found.push({ key: `dnssec:${domain}`, kind: "dnssec", level: 4, domain, at: new Date(), detail: `${domain} için üst bölgedeki DS kaydı sunucudaki anahtarla uyuşmuyor` });
      }
      return found;
    },
  },
];
