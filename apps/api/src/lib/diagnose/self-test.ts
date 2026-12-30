import assert from "node:assert/strict";
import { isPublicAddress } from "./collect.js";
import type { Facts, Measured, SiteFacts, Vantage } from "./facts.js";
import { visibleChecks, visibleFinding, type Run } from "./incidents.js";
import { technicalReport } from "./report.js";
import { evaluate, isCdn, logLine, maskEvidence, recovered, rejectionKind, RULE_IDS } from "./rules.js";

/**
 * Her kural için normal, sorunlu ve yetersiz veri örneği. Yanlış alarm (sağlıklı örnekte bulgu) ve
 * kaçırılan vaka (sorunlu örnekte beklenen nedenin çıkmaması) sayılır; ikisi de sıfır olmalıdır.
 */
const AT = "2026-12-29T09:00:00.000Z", GB = 1024 ** 3;
const m = <T>(value: T, vantage: Vantage = "sunucu içi", source = "deneme"): Measured<T> => ({ at: AT, source, vantage, value });
const none = (reason = "zaman aşımı"): Measured<never> => ({ at: AT, source: "deneme", vantage: "sunucu içi", value: null, reason });
const SOCKET = "/var/www/vhosts/.sp-php/20001.sock";
const found = (...values: string[]) => ({ state: "found" as const, values });
const absent = { state: "none" as const, values: [] };
const stamp = (minutesAgo: number) => {
  const at = new Date(Date.parse(AT) - minutesAgo * 60_000), two = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}/${two(at.getMonth() + 1)}/${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
};
const nginxLine = (text: string, minutesAgo = 2) => `${stamp(minutesAgo)} [error] 30#30: *12 ${text}, client: 203.0.113.9, server: ornek.test, request: "GET /?token=gizli HTTP/1.1", host: "ornek.test"`;
const phpLine = (text: string, clock = "08:58:00") => `[29-Dec-2026 ${clock} UTC] PHP ${text}`;
const hop = (status: number, extra: object = {}) => ({ url: "https://ornek.test/", status, location: null, ms: 120, fatal: null, ...extra });

function healthy(): Facts {
  return structuredClone<Facts>({
    domain: "ornek.test",
    panel: { runtime_type: "php", php_version: "8.4", ssl: true, names: ["ornek.test", "www.ornek.test"], server_ips: ["198.51.100.7"], routing: "local", own_dns: true, mailboxes: 2, remote_app: false },
    site: m<SiteFacts>({ at: Date.parse(AT) / 1000, uid: 20001, vhost: { present: true, paused: false, sockets: [SOCKET], roots: [], upstreams: [], https: true, names: ["ornek.test"] }, expected_socket: SOCKET, php: "8.4", fpm_master: true, pools: { [SOCKET]: { exists: true, answers: true } },
      folder: { exists: true, entries: 12, index: ["index.php"], mode: "755", nginx_reads: true, unreadable_index: [], wordpress: true }, errors: [], codes: { 200: 40 }, max_children: [], processes: { count: 2, rss_mb: 60 }, apache: false, waf: "block" }),
    http: m({ http: [hop(301, { url: "http://ornek.test/", location: "https://ornek.test/" }), hop(200)], https: [hop(200)] }),
    neighbour: m({ ok: true }),
    certificates: m(["ornek.test", "www.ornek.test"].map((name) => ({ name, served: true, covers: true, names: ["ornek.test", "www.ornek.test"], valid_to: "2027-03-01T00:00:00.000Z", days: 61, self_signed: false, chain_error: null }))),
    resolver: m({ A: found("198.51.100.7"), AAAA: absent, NS: found("ns1.ornek.test"), MX: found("10 mail.ornek.test"), "www.A": found("198.51.100.7"), "www.AAAA": absent, "www.CNAME": absent, "mail.A": found("198.51.100.7"), SPF: found("v=spf1 a mx -all"), DMARC: found("v=DMARC1; p=quarantine"), DKIM: found("v=DKIM1; p=AAAA"), DS: absent, DNSKEY: absent }, "çözümleyici"),
    authority: m({ A: found("198.51.100.7"), AAAA: absent, MX: found("10 mail.ornek.test") }, "yetkili ad sunucusu"),
    mail: m({ at: Date.parse(AT) / 1000, running: { postfix: true, dovecot: true, opendkim: true }, accepts_locally: true, waiting: [], waiting_count: 0, failed: [], delivered: 14, submit_closed: [] }, "yerel posta sunucusu"),
    mail_tls: m([{ port: 993, state: "ok", detail: "Geçerli" }, { port: 465, state: "ok", detail: "Geçerli" }]),
    mail_external: m({ mx_provider: "here", ptr: { state: "ok", detail: "mail.ornek.test" } }, "çözümleyici"),
    mailboxes: m([{ address: "a@ornek.test", used_mb: 40, quota_mb: 1000 }]),
    quota: m({ disk_percent: 40, inode_percent: 12, traffic_paused: false }),
    wordpress: m({ id: 1, version: "7.0", error: null, plugins: [{ slug: "form", name: "Form" }], maintenance: false }),
    waf: m({ mode: "block", blocked: 0, last: null }),
    server: m({ disk: { total: 100 * GB, free: 60 * GB }, inodes: { total: 1000, free: 800 }, memory: { total: 8 * GB, available: 4 * GB }, load: 0.5, cpus: 4, pressure: { cpu: 1, memory: 0, io: 2 }, connections: 80 }),
    backup: m({ last_at: "2026-12-29T02:00:00.000Z" }),
    changes: m([{ at: AT, label: "DNS kaydı eklendi" }]),
  });
}
const site = (facts: Facts) => facts.site!.value!;
const status = (facts: Facts, code: number, extra: object = {}) => {
  facts.http!.value!.https = [hop(code, extra)];
};
const refused = "connect() to unix:/var/www/vhosts/.sp-php/20001.sock failed (2: No such file or directory) while connecting to upstream";

type Change = (facts: Facts) => void;
interface Sample {
  check: string;
  name: string;
  cause: string;
  faulty: Change;
  /** Ölçüm eksik: kural ne bulgu üretmeli ne de "sağlıklı" demeli. */
  missing: Change;
}
const noSite: Change = (f) => { f.site = none(); };
const noHttp: Change = (f) => { f.http = none(); };
const noMail: Change = (f) => { f.mail = none(); };
const noResolver: Change = (f) => { f.resolver = none(); };
const SAMPLES: Sample[] = [
  { check: "web.paused", name: "yayın durdurulmuş", cause: "web:paused", faulty: (f) => { site(f).vhost = { present: false, paused: true }; status(f, 503); }, missing: noSite },
  { check: "web.vhost", name: "Nginx ayarı yok", cause: "web:vhost", faulty: (f) => { site(f).vhost = { present: false, paused: false }; status(f, 404); }, missing: noSite },
  { check: "web.php-pool", name: "502, soket yok, havuz kapalı", cause: "web:php-pool", faulty: (f) => { site(f).pools[SOCKET] = { exists: false, answers: false }; site(f).errors = [nginxLine(refused)]; status(f, 502); }, missing: (f) => { site(f).pools = {}; } },
  { check: "web.php-pool", name: "yanlış soket, havuz çalışıyor", cause: "web:php-socket", faulty: (f) => { site(f).vhost.sockets = ["/var/www/vhosts/.sp-php/20009.sock"]; site(f).errors = [nginxLine(refused.replace("20001", "20009"))]; status(f, 502); }, missing: noSite },
  { check: "web.folder", name: "boş kök dizin", cause: "web:empty-root", faulty: (f) => { site(f).folder = { exists: true, entries: 0, index: [] }; status(f, 403); }, missing: noSite },
  { check: "web.folder", name: "ana sayfa dosyası yok", cause: "web:no-index", faulty: (f) => { site(f).folder.index = []; status(f, 404); }, missing: noSite },
  { check: "web.folder", name: "okuma izni kapalı", cause: "web:permissions", faulty: (f) => { site(f).folder.unreadable_index = ["index.php"]; site(f).errors = [nginxLine('open() "/var/www/vhosts/ornek.test/public/index.php" failed (13: Permission denied)')]; status(f, 403); }, missing: noSite },
  { check: "wordpress.health", name: "eklenti kaynaklı 500", cause: "wordpress:plugins:form", faulty: (f) => { site(f).errors = [phpLine("Fatal error:  Uncaught Error: Call to undefined function x() in /var/www/vhosts/ornek.test/public/wp-content/plugins/form/form.php:3")]; status(f, 500); }, missing: (f) => { f.wordpress = none(); } },
  { check: "wordpress.health", name: "bakım kipi", cause: "wordpress:maintenance", faulty: (f) => { f.wordpress!.value!.maintenance = true; status(f, 503); }, missing: (f) => { f.wordpress = none(); } },
  { check: "web.php-error", name: "kod hatası", cause: "web:php-error", faulty: (f) => { delete f.wordpress; site(f).errors = [phpLine("Parse error:  syntax error in /var/www/vhosts/ornek.test/public/index.php on line 4")]; status(f, 500); }, missing: noSite },
  { check: "web.php-error", name: "bellek sınırı", cause: "web:php-memory", faulty: (f) => { delete f.wordpress; site(f).errors = [phpLine("Fatal error:  Allowed memory size of 134217728 bytes exhausted in /x.php on line 4")]; status(f, 500); }, missing: noSite },
  { check: "web.workers", name: "işçi sınırı", cause: "web:workers", faulty: (f) => { site(f).max_children = ["[29-Dec-2026 08:50:00] WARNING: [pool sp20001] server reached max_children setting (4)"]; f.site!.at = new Date(Date.parse("29-Dec-2026 08:55:00")).toISOString(); }, missing: noSite },
  { check: "web.upstream", name: "uygulama yanıtsız", cause: "web:upstream", faulty: (f) => { f.panel.runtime_type = "app"; site(f).errors = [nginxLine("connect() failed (111: Connection refused) while connecting to upstream")]; status(f, 502); }, missing: (f) => { f.panel.runtime_type = "app"; f.http = none(); } },
  { check: "web.waf", name: "güvenlik duvarı 403", cause: "web:waf", faulty: (f) => { f.waf!.value = { mode: "block", blocked: 7, last: "941100" }; status(f, 403); }, missing: (f) => { f.waf = none(); } },
  { check: "web.redirect", name: "yönlendirme döngüsü", cause: "web:redirect-loop", faulty: (f) => { f.http!.value = { http: [hop(301, { url: "http://ornek.test/", location: "https://ornek.test/" }), hop(301, { location: "http://ornek.test/" })], https: [hop(301, { location: "http://ornek.test/" }), hop(301, { url: "http://ornek.test/", location: "https://ornek.test/" })] }; }, missing: noHttp },
  { check: "web.http", name: "nedeni bilinmeyen 500", cause: "web:http-500", faulty: (f) => { status(f, 500); }, missing: noHttp },
  { check: "web.speed", name: "yavaş yanıt", cause: "web:slow", faulty: (f) => { status(f, 200, { ms: 4200 }); }, missing: noHttp },
  { check: "ssl.certificate", name: "ad uyuşmazlığı", cause: "ssl:name:www.ornek.test", faulty: (f) => { Object.assign(f.certificates!.value![1], { covers: false, names: ["ornek.test"] }); }, missing: (f) => { f.certificates = none(); } },
  { check: "ssl.certificate", name: "süresi dolmuş", cause: "ssl:expired:ornek.test", faulty: (f) => { f.certificates!.value![0].days = -3; }, missing: (f) => { f.certificates = none(); } },
  { check: "ssl.certificate", name: "yenilenmemiş", cause: "ssl:expiring:ornek.test", faulty: (f) => { f.certificates!.value![0].days = 6; }, missing: (f) => { f.certificates = none(); } },
  { check: "ssl.certificate", name: "sertifika yok", cause: "ssl:missing:ornek.test", faulty: (f) => { Object.assign(f.certificates!.value![0], { served: false, covers: false, names: [], days: null }); }, missing: (f) => { f.certificates = none(); } },
  { check: "ssl.certificate", name: "eksik zincir", cause: "ssl:chain:ornek.test", faulty: (f) => { f.certificates!.value![0].chain_error = "UNABLE_TO_VERIFY_LEAF_SIGNATURE"; }, missing: (f) => { f.certificates = none(); } },
  { check: "dns.address", name: "yanlış AAAA", cause: "dns:wrong-aaaa:ornek.test", faulty: (f) => { f.resolver!.value!.AAAA = found("2001:db8::9"); }, missing: noResolver },
  { check: "dns.address", name: "başka sunucu", cause: "dns:elsewhere:ornek.test", faulty: (f) => { f.resolver!.value!.A = found("203.0.113.50"); }, missing: (f) => { f.resolver!.value!.A = { state: "error", values: [], error: "ETIMEOUT" }; } },
  { check: "dns.address", name: "A kaydı yok", cause: "dns:no-address:ornek.test", faulty: (f) => { f.resolver!.value!.A = absent; }, missing: noResolver },
  { check: "dns.dnssec", name: "DS var, imza yok", cause: "dns:ds-without-key", faulty: (f) => { f.resolver!.value!.DS = found("12345 13 2 AB"); }, missing: (f) => { f.resolver!.value!.DS = { state: "error", values: [], error: "SERVFAIL" }; } },
  { check: "mail.services", name: "Dovecot kapalı", cause: "mail:services", faulty: (f) => { f.mail!.value!.running.dovecot = false; }, missing: noMail },
  { check: "mail.routing", name: "harici MX'e rağmen yerel teslim", cause: "mail:local-with-external-mx", faulty: (f) => { f.mail_external!.value!.mx_provider = "google"; f.resolver!.value!.MX = found("1 smtp.google.com"); }, missing: (f) => { f.mail_external!.value!.mx_provider = "unknown"; } },
  { check: "mail.routing", name: "MX burada, teslim kapalı", cause: "mail:external-with-local-mx", faulty: (f) => { f.mail!.value!.accepts_locally = false; }, missing: noMail },
  { check: "mail.routing", name: "MX yok", cause: "mail:no-mx", faulty: (f) => { f.mail_external!.value!.mx_provider = "none"; f.resolver!.value!.MX = absent; }, missing: (f) => { f.mail_external = none(); } },
  { check: "mail.quota", name: "kutu dolu", cause: "mail:quota", faulty: (f) => { f.mailboxes!.value![0].used_mb = 1000; }, missing: (f) => { f.mailboxes = none(); } },
  { check: "mail.queue", name: "gönderim sınırı", cause: "mail:limit", faulty: (f) => { f.mail!.value!.submit_closed = ["limit"]; }, missing: noMail },
  { check: "mail.queue", name: "alıcı ret", cause: "mail:rejected:blocklist", faulty: (f) => { f.mail!.value!.failed = [{ at: 1, direction: "out", sender: "a@ornek.test", recipient: "b@dis.test", relay: "mx.dis.test", state: "bounced", code: "5.7.1", reason: "550 5.7.1 blocked using zen.spamhaus.org" }]; }, missing: noMail },
  { check: "mail.queue", name: "bekleyen ileti", cause: "mail:deferred", faulty: (f) => { f.mail!.value!.waiting = [{ id: "A", at: 1, sender: "a@ornek.test", recipient: "b@dis.test", queue: "deferred", reason: "450 4.2.0 Greylisted" }]; f.mail!.value!.waiting_count = 1; }, missing: noMail },
  { check: "mail.identity", name: "DMARC eksik", cause: "mail:identity", faulty: (f) => { f.resolver!.value!.DMARC = absent; }, missing: (f) => { f.resolver!.value!.DMARC = { state: "error", values: [], error: "SERVFAIL" }; } },
  { check: "mail.identity", name: "çift SPF", cause: "mail:spf-duplicate", faulty: (f) => { f.resolver!.value!.SPF = found("v=spf1 a -all", "v=spf1 mx -all"); }, missing: noResolver },
  { check: "mail.tls", name: "posta sertifikası", cause: "mail:tls", faulty: (f) => { f.mail_tls!.value![0] = { port: 993, state: "warn", detail: "Adı kapsamıyor" }; }, missing: (f) => { f.mail_tls = none(); } },
  { check: "mail.ptr", name: "ters DNS", cause: "mail:ptr", faulty: (f) => { f.mail_external!.value!.ptr = { state: "warn", detail: "Kayıt yok" }; }, missing: (f) => { f.mail_external!.value!.ptr = { state: "unknown", detail: "Bakılamadı" }; } },
  { check: "resource.quota", name: "hesap kotası", cause: "resource:quota", faulty: (f) => { f.quota!.value!.disk_percent = 100; }, missing: (f) => { f.quota = none(); } },
  { check: "resource.server", name: "disk dolu", cause: "server:disk", faulty: (f) => { f.server!.value!.disk.free = GB; }, missing: (f) => { f.server = none(); } },
  { check: "resource.server", name: "bellek bitti", cause: "server:memory", faulty: (f) => { f.server!.value!.memory.available = GB / 8; }, missing: (f) => { f.server = none(); } },
  { check: "resource.server", name: "kaynak bekleme", cause: "server:pressure", faulty: (f) => { f.server!.value!.pressure.io = 70; }, missing: (f) => { f.server = none(); } },
  {
    check: "web.dotnet",
    name: "ASP.NET Core yayını başarısız",
    cause: "dotnet:release",
    faulty: (f) => {
      f.app_dotnet = {
        at: AT,
        source: "ASP.NET Core uygulama durumu",
        vantage: "panel",
        value: { app_name: "ornek", kind: "dotnet", active_release: 1, last_status: "failed", last_error: "Derleme başarısız.", has_dp_keys_volume: true, forwarded_headers_enabled: true },
      };
    },
    missing: (f) => { f.app_dotnet = none(); },
  },
  {
    check: "web.dotnet",
    name: "ASP.NET Core Data Protection kalıcı değil",
    cause: "dotnet:dataprotection",
    faulty: (f) => {
      f.app_dotnet = {
        at: AT,
        source: "ASP.NET Core uygulama durumu",
        vantage: "panel",
        value: { app_name: "ornek", kind: "dotnet", active_release: 1, last_status: "live", last_error: null, has_dp_keys_volume: false, forwarded_headers_enabled: true },
      };
    },
    missing: (f) => { f.app_dotnet = none(); },
  },
  {
    check: "web.windows_iis",
    name: "Windows IIS 500.19 bozuk web.config",
    cause: "iis:500.19",
    faulty: (f) => {
      f.windows_iis = {
        at: AT,
        source: "Windows IIS ajanı",
        vantage: "panel",
        value: {
          site_name: "win.ornek.test",
          site_kind: "aspnet_core",
          http_status: 500,
          substatus: 19,
          web_config_valid: false,
          web_config_error: "XML etiketi bozuk",
          app_pool_running: true,
          ancm_v2_installed: true,
          aspnet_fx4_installed: true,
        },
      };
    },
    missing: (f) => { f.windows_iis = none(); },
  },
];
/** Bulgu üretmeyen, yalnız uyaran kurallar. */
const WARN_ONLY: Array<Pick<Sample, "check" | "faulty" | "missing">> = [
  { check: "dns.authority", faulty: (f) => { f.authority!.value!.A = found("198.51.100.8"); }, missing: (f) => { f.authority = none(); } },
  { check: "resource.backup", faulty: (f) => { f.backup!.value!.last_at = null; }, missing: (f) => { f.backup = none(); } },
];

export function runDiagnoseSelfTest(): void {
  const clean = evaluate(healthy());
  assert.deepEqual(clean.findings.map((finding) => finding.cause), [], "sağlıklı örnek yanlış alarm verdi");
  assert.deepEqual(clean.checks.filter((check) => check.state !== "ok").map((check) => check.key), []);
  let missed = 0, falseAlarms = 0;
  for (const sample of SAMPLES) {
    const facts = healthy();
    sample.faulty(facts);
    const result = evaluate(facts), causes = result.findings.map((finding) => finding.cause);
    if (!causes.includes(sample.cause)) { missed++; console.error(`kaçırıldı: ${sample.name}`, causes); }
    // Tek arıza tek olaydır: aynı belirti ikinci bir nedene yazılmaz.
    const extra = causes.filter((cause) => cause !== sample.cause);
    if (extra.length) { falseAlarms++; console.error(`fazladan bulgu: ${sample.name}`, extra); }
    const finding = result.findings.find((item) => item.cause === sample.cause)!;
    assert.equal(finding.check, sample.check, sample.name);
    assert.ok(finding.evidence.length && finding.confidence && finding.action && finding.expected && finding.actual, `${sample.name}: eksik alan`);
    if (finding.certainty === "probable") assert.ok(finding.next_check, `${sample.name}: muhtemel neden sonraki kontrolü göstermeli`);
    assert.ok(recovered(clean, sample.check) ?? clean.inapplicable.includes(sample.check), `${sample.name}: sağlıklı ölçüm olayı kapatmalı`);
  }
  for (const { check, missing } of [...SAMPLES, ...WARN_ONLY]) {
    const facts = healthy();
    missing(facts);
    const result = evaluate(facts), own = result.checks.filter((item) => item.key === check);
    assert.deepEqual(result.findings.filter((finding) => finding.check === check), [], `${check}: ölçüm yokken bulgu üretildi`);
    assert.ok(own.length && own.every((item) => item.state === "unknown"), `${check}: ölçülemeyen kontrol "${own.map((item) => item.state)}" göründü`);
    assert.equal(recovered(result, check), null, `${check}: ölçülemeyen tur olayı kapatmamalı`);
  }
  for (const { check, faulty } of WARN_ONLY) {
    const facts = healthy();
    faulty(facts);
    const result = evaluate(facts);
    assert.equal(result.findings.length, 0, `${check}: uyarı arıza sayılmamalı`);
    assert.equal(result.checks.find((item) => item.key === check)?.state, "warning");
  }
  assert.equal(missed, 0);
  assert.equal(falseAlarms, 0);
  const covered = new Set([...SAMPLES, ...WARN_ONLY].map((sample) => sample.check));
  assert.deepEqual(RULE_IDS.filter((id) => !covered.has(id)), [], "örneği olmayan kural var");

  // Üç belirti tek olay: 502, günlük ve havuz aynı bulgunun kanıtıdır.
  const pool = healthy();
  SAMPLES.find((sample) => sample.cause === "web:php-pool")!.faulty(pool);
  const [single] = evaluate(pool, "site_down").findings;
  assert.deepEqual(single.evidence.map((item) => item.vantage), ["sunucu içi", "günlük", "sunucu içi"]);
  assert.ok(!JSON.stringify(single).includes("203.0.113.9") && !JSON.stringify(single).includes("gizli"), "ziyaretçi adresi veya sorgu sızdı");
  // Eski günlük satırı bugünkü arızanın kanıtı değildir.
  const old = healthy();
  site(old).errors = [nginxLine(refused, 180)];
  assert.equal(evaluate(old).findings.length, 0);
  // CDN arkasındaki site ve değişmekte olan DNS arıza sayılmaz.
  const cdn = healthy();
  cdn.resolver!.value!.A = found("104.21.5.6");
  cdn.resolver!.value!.AAAA = found("2606:4700::6815:506");
  assert.deepEqual(evaluate(cdn).findings, []);
  assert.ok(isCdn("172.67.1.1") && !isCdn("172.80.0.1") && !isCdn("198.51.100.7"));

  // Hedef doğrulama: iç ağ, bulut metadata ve ayrılmış adreslere sorgu gitmez.
  for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.19.0.2", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "metadata", "::ffff:10.0.0.1"]) assert.equal(isPublicAddress(ip), false, ip);
  assert.ok(isPublicAddress("9.9.9.9") && isPublicAddress("2620:fe::fe"));

  assert.equal(logLine("[29-Dec-2026 12:00:00 Europe/Istanbul] PHP Fatal error: x").at, Date.parse("2026-12-29T09:00:00Z"));
  assert.equal(logLine("[29-Dec-2026 09:00:00 UTC] PHP Fatal error: x").at, Date.parse("2026-12-29T09:00:00Z"));
  assert.equal(logLine("anlamsız satır").at, null);
  assert.ok(!maskEvidence("open() /var/www/vhosts/baska.test/public/x failed, client: 1.2.3.4", "ornek.test").includes("baska.test"));
  assert.equal(rejectionKind("bilinmeyen bir yanıt", "5.0.0").certain, false);

  // Müşteri görünümü: sunucu geneli ve komşu site ayrıntısı çıkar.
  const down = healthy();
  status(down, 500);
  const diagnosis = evaluate(down);
  const generic = diagnosis.findings.find((finding) => finding.cause === "web:http-500")!;
  generic.evidence.push({ at: AT, source: "Başka bir sitenin yanıtı", vantage: "sunucu içi", text: "komşu" });
  assert.ok(!JSON.stringify(visibleFinding(generic, false)).includes("komşu"));
  assert.ok(!visibleChecks(diagnosis.checks, false).some((check) => ["resource.server", "mail.ptr"].includes(check.key)));

  // Metinler: teknik raporda yöneticiye özel bulgunun müşteri görünümüne sızmaması.
  const facts = healthy();
  facts.server!.value!.disk.free = GB;
  facts.mailboxes!.value![0].used_mb = 1000;
  const run: Run = { id: "1", symptom: "full", reason: "manual", created_at: new Date(AT), duration_ms: 900, changes: [], ...evaluate(facts) };
  assert.ok(technicalReport("ornek.test", run, true).includes("Sunucunun diski dolu") && !technicalReport("ornek.test", run, false).includes("Sunucunun diski"));

  // ASP.NET Core teşhis kuralı (web.dotnet): başarısız yayın ve eksik Data Protection hacmini ayırır.
  const dotnetBad = healthy();
  dotnetBad.panel.runtime_type = "app";
  dotnetBad.app_dotnet = {
    at: AT,
    source: "ASP.NET Core uygulama durumu",
    vantage: "panel",
    value: {
      app_name: "dotnet-ornek",
      kind: "dotnet",
      active_release: 1,
      last_status: "failed",
      last_error: "Derleme başarısız.",
      has_dp_keys_volume: false,
      forwarded_headers_enabled: false,
    },
  };
  const dotnetDiag = evaluate(dotnetBad, "full");
  assert.ok(dotnetDiag.findings.some((f) => f.cause === "dotnet:release"), "ASP.NET Core başarısız yayını bulgu üretmeli");
  assert.ok(dotnetDiag.findings.some((f) => f.cause === "dotnet:dataprotection"), "Eksik Data Protection hacmi bulgu üretmeli");

  // Windows IIS teşhis kuralları: W3SVC, AppPool, 500.19, 500.30, 500.31, 502.5, 503, NTFS, MSSQL, SSL binding, ajan erişimi
  const winCases: Array<{
    label: string;
    patch: Partial<NonNullable<Facts["windows_iis"]>["value"]>;
    cause: string;
    certainty: "certain" | "probable";
  }> = [
    { label: "W3SVC durmuş", patch: { iis_running: false }, cause: "iis:service-stopped", certainty: "certain" },
    { label: "NTFS izin hatası", patch: { ntfs_ok: false, ntfs_error: "Erişim reddedildi" }, cause: "iis:ntfs-permissions", certainty: "certain" },
    { label: "AppPool durmuş", patch: { app_pool_running: false, http_status: 503 }, cause: "iis:503", certainty: "certain" },
    { label: "500.31 eksik ANCM", patch: { site_kind: "aspnet_core", ancm_v2_installed: false }, cause: "iis:500.31", certainty: "certain" },
    { label: "Eksik .NET Framework", patch: { site_kind: "aspnet_framework", aspnet_fx4_installed: false }, cause: "iis:handler-missing", certainty: "certain" },
    { label: "SSL binding hatası", patch: { ssl_binding_ok: false, ssl_binding_error: "Sertifika eşleşmedi" }, cause: "iis:ssl-binding", certainty: "certain" },
    { label: "MSSQL bağlantı sorunu", patch: { mssql_ok: false, mssql_error: "Login failed" }, cause: "iis:mssql-connection", certainty: "probable" },
    { label: "HTTP 502.5", patch: { http_status: 502, substatus: 5 }, cause: "iis:502.5", certainty: "probable" },
    { label: "HTTP 500.30", patch: { http_status: 500, substatus: 30 }, cause: "iis:500.30", certainty: "probable" },
    { label: "Ajan erişilemiyor", patch: { agent_reachable: false, agent_error: "Zaman aşımı" }, cause: "iis:agent-unreachable", certainty: "probable" },
  ];
  for (const wc of winCases) {
    const f = healthy();
    f.windows_iis = {
      at: AT,
      source: "Windows IIS ajanı",
      vantage: "panel",
      value: {
        site_name: "win.ornek.test",
        site_kind: "aspnet_core",
        http_status: 200,
        substatus: 0,
        web_config_valid: true,
        app_pool_running: true,
        ancm_v2_installed: true,
        aspnet_fx4_installed: true,
        iis_running: true,
        ntfs_ok: true,
        ssl_binding_ok: true,
        mssql_ok: true,
        agent_reachable: true,
        ...wc.patch,
      },
    };
    const res = evaluate(f, "full");
    const hit = res.findings.find((item) => item.cause === wc.cause);
    assert.ok(hit, `Windows teşhis kuralı eşleşmeli (${wc.label}): aldı ${res.findings.map((x) => x.cause).join(",")}`);
    assert.equal(hit.certainty, wc.certainty, `Windows teşhis kesinliği (${wc.label})`);
  }

  console.log(`✓ Teşhis kuralları: ${RULE_IDS.length} kural, ${SAMPLES.length + WARN_ONLY.length} sorunlu ve ${SAMPLES.length + WARN_ONLY.length} yetersiz örnek; kaçırılan ${missed}, yanlış alarm ${falseAlarms}`);
}
