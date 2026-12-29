import { interpretIisFailure } from "../windows.js";
import type { DnsKey, Facts, HttpHop, Measured, SiteFacts } from "./facts.js";

/** Kural kümesinin sürümü; sonuçla birlikte saklanır. Kural değişince artırılır. */
export const RULESET = "2026.12.1";

export type Service = "web" | "ssl" | "dns" | "mail" | "wordpress" | "resource";
export type CheckState = "ok" | "problem" | "warning" | "unknown" | "info";
export interface Check {
  key: string;
  service: Service;
  label: string;
  state: CheckState;
  detail: string;
  at: string | null;
  source: string;
  vantage: string;
}
export interface Evidence {
  at: string;
  source: string;
  vantage: string;
  text: string;
}
export type RepairKind = "restart_pool" | "republish" | "permissions" | "mail_external" | "disable_plugin" | "resume_maintenance";
export interface Finding {
  /** Olayın kimliği: aynı neden yeniden ölçülünce aynı olay güncellenir. */
  cause: string;
  rule: string;
  service: Service;
  severity: "critical" | "warning" | "info";
  certainty: "certain" | "probable";
  title: string;
  /** Kesinliğin gerekçesi: hangi bağımsız ölçümler aynı şeyi söylüyor? */
  confidence: string;
  expected: string;
  actual: string;
  evidence: Evidence[];
  action: string;
  /** Kesin değilse bir sonraki ayırt edici kontrol. */
  next_check?: string;
  repair?: { kind: RepairKind; label: string; params?: Record<string, string> };
  /** Müşteriye yazılabilecek, iç ayrıntı taşımayan cümle. Yoksa yanıta girmez. */
  shareable?: string;
  /** Bulguyu üreten kontrol; olay, bu kontrol yeniden sağlıklı ölçülünce kapanır. `evaluate` doldurur. */
  check?: string;
  /** Sunucu geneli: yalnız yönetici görür. */
  admin_only?: boolean;
}

interface Rule {
  id: string;
  service: Service;
  label: string;
  needs: (facts: Facts) => Array<Measured<unknown> | undefined>;
  /** null: söyleyecek ayrı bir şey yok. undefined: kural bu siteye uygulanmaz (ör. statik sitede PHP). */
  run: (facts: Facts, tools: Tools) => Finding[] | Check["detail"] | null | undefined;
}
interface Tools {
  /** Daha önceki bir kural bu belirtiyi açıkladı mı? */
  explained: Set<string>;
  explain: (...symptoms: string[]) => void;
  /** Bulgu değil ama bilinmesi gereken durum. */
  warn: (detail: string) => void;
  unknown: (detail: string) => void;
}

const evidence = (from: Measured<unknown>, text: string): Evidence => ({ at: from.at, source: from.source, vantage: from.vantage, text });
const last = (hops: HttpHop[] | null | undefined) => hops?.at(-1);
const statusOf = (facts: Facts): number | null => {
  const value = facts.http?.value;
  if (!value) return null;
  const hop = value.https?.length ? last(value.https) : last(value.http);
  return hop && !hop.error && !hop.external ? hop.status : null;
};
const failing = (facts: Facts, ...codes: number[]) => {
  const value = facts.http?.value;
  return Boolean(value && [...value.http, ...(value.https ?? [])].some((hop) => codes.includes(hop.status)));
};
const hour = 3_600_000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Nginx ve PHP hata satırının zamanı ve metni. Nginx sunucunun saatiyle, PHP yanında yazan bölgeyle yazar. */
export function logLine(line: string): { at: number | null; text: string } {
  const php = /^\[(\d\d)-(\w{3})-(\d{4}) (\d\d:\d\d:\d\d) ([\w/+-]+)\] (.*)$/.exec(line);
  if (php) return { at: zonedTime(+php[3], MONTHS.indexOf(php[2]), +php[1], php[4], php[5]), text: php[6] };
  const match = /^(\d{4})\/(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d) \[\w+\] [^:]*: (?:\*\d+ )?(.*)$/.exec(line);
  if (!match) return { at: null, text: line };
  const [, y, m, d, h, i, s, text] = match;
  return { at: new Date(+y, +m - 1, +d, +h, +i, +s).getTime(), text };
}
function zonedTime(year: number, month: number, day: number, clock: string, zone: string): number | null {
  const [h, m, s] = clock.split(":").map(Number), utc = Date.UTC(year, month, day, h, m, s);
  try {
    // Bölgenin o andaki farkı: aynı an o bölgede nasıl yazılıyor?
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(utc).map((part) => [part.type, part.value]));
    return utc - (Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - utc);
  } catch {
    return null;
  }
}
/** Son bir saatin satırları: eski arızanın izi bugünkü sorunun kanıtı sayılmaz. */
function recentErrors(facts: Facts, pattern: RegExp): string[] {
  const site = facts.site;
  if (!site?.value?.errors) return [];
  const now = Date.parse(site.at);
  return site.value.errors.map(logLine).filter((line) => line.at !== null && now - line.at < hour && line.at <= now + 60_000 && pattern.test(line.text)).map((line) => line.text);
}
/** Kanıta giren günlük satırından istemci adresi ve sunucu yolu çıkarılır. */
export const maskEvidence = (text: string, domain: string) =>
  text.replace(/, client: [0-9a-fA-F.:]+/g, "").replace(/, (?:server|host|referrer): [^,]*/g, "").replaceAll(`/var/www/vhosts/${domain}/`, "").replace(/\/var\/www\/vhosts\/\S+/g, "(site klasörü)").replace(/\?[^" ]*/g, "?…").slice(0, 300);

const RULES: Rule[] = [
  {
    id: "web.paused", service: "web", label: "Yayın durumu",
    needs: (f) => [f.site],
    run: ({ site, quota, domain }, { explain }) => {
      if (!site!.value!.vhost.paused) return site!.value!.vhost.present ? "Yayında" : null;
      explain("http", "vhost");
      const traffic = quota?.value?.traffic_paused;
      return [{ cause: "web:paused", rule: "web.paused", service: "web", severity: "info", certainty: "certain", title: traffic ? "Yayın, aylık trafik sınırı dolduğu için durdurulmuş" : "Yayın panelden durdurulmuş",
        confidence: "Alan adının Nginx ayarı durdurulmuş olarak işaretli.", expected: "Yayında", actual: "Durdurulmuş; ziyaretçi 503 görür", evidence: [evidence(site!, `${domain} için durdurma sayfası yayında`)],
        action: traffic ? "Müşterinin paketini yükseltin veya ay başını bekleyin." : "Bilerek durdurulduysa işlem gerekmez. Değilse alan adının sayfasından yayını sürdürün.", shareable: "Sitenizin yayını şu anda durdurulmuş durumda." }];
    },
  },
  {
    id: "web.vhost", service: "web", label: "Nginx ayarı",
    needs: (f) => [f.site],
    run: ({ site, panel }, { explain, explained }) => {
      const { vhost } = site!.value!;
      if (vhost.present || explained.has("vhost")) return vhost.present ? "Yerinde" : null;
      explain("http");
      return [{ cause: "web:vhost", rule: "web.vhost", service: "web", severity: "critical", certainty: "certain", title: "Alan adı yayınlanmamış", confidence: "Nginx klasöründe bu alan adının ayar dosyası yok.",
        expected: "Alan adına ait bir Nginx ayarı", actual: "Dosya yok; istek varsayılan sayfaya düşer", evidence: [evidence(site!, "Nginx ayar dosyası bulunamadı")], action: "Alan adını yeniden yayınlayın.",
        repair: panel.remote_app ? undefined : { kind: "republish", label: "Nginx ayarını yeniden üret ve yayınla" }, shareable: "Alan adınızın yayın ayarı sunucuda eksik." }];
    },
  },
  {
    // Kabul senaryosu: 502 + günlükte bulunamayan soket + çalışmayan havuz TEK olaydır.
    id: "web.php-pool", service: "web", label: "PHP havuzu",
    needs: (f) => (f.panel.runtime_type === "php" ? [f.site] : []),
    run: (facts, { explain, unknown }) => {
      if (facts.panel.runtime_type !== "php") return undefined;
      const site = facts.site!, value = site.value!, wanted = value.expected_socket;
      if (!wanted) return null;
      const pool = value.pools[wanted], used = value.vhost.sockets ?? [];
      const wrong = used.find((socket) => socket !== wanted);
      const log = recentErrors(facts, /connect\(\) to unix:.* failed|upstream prematurely closed|connect\(\) failed .*upstream/);
      const http = facts.http;
      const seen = failing(facts, 502, 504) && http ? [evidence(http, `Site ${statusOf(facts)} döndürüyor`)] : [];
      const logs = log.length ? [{ ...evidence(site, `${maskEvidence(log.at(-1)!, facts.domain)}${log.length > 1 ? ` (son bir saatte ${log.length} kez)` : ""}`), source: "Nginx hata günlüğü", vantage: "günlük" }] : [];
      if (pool?.answers === false) {
        explain("http", "http:502", "php");
        const proofs = 1 + Number(seen.length > 0) + Number(logs.length > 0);
        return [{ cause: "web:php-pool", rule: "web.php-pool", service: "web", severity: "critical", certainty: "certain", title: "Sitenin PHP havuzu çalışmıyor",
          confidence: proofs > 1 ? `Birbirinden bağımsız ${proofs} ölçüm aynı nedeni gösteriyor.` : "Havuza doğrudan sorulan istek yanıtsız kaldı.", expected: `PHP ${value.php} havuzu yanıt verir`, actual: pool.exists ? "Soket var ama yanıt veren süreç yok" : "Havuzun soketi yok",
          evidence: [...seen, ...logs, evidence(site, `${wanted.split("/").pop()}: ${pool.exists ? "bağlantı reddedildi" : "soket bulunamadı"}${value.fpm_master ? "" : `; PHP ${value.php} ana süreci çalışmıyor`}`)],
          action: "PHP havuzunu yeniden başlatın.", repair: { kind: "restart_pool", label: "PHP havuzunu yeniden başlat" }, shareable: "Sitenizin PHP hizmeti yanıt vermiyor; bu yüzden sayfalar açılmıyor." }];
      }
      if (wrong && !value.apache) {
        explain("http", "http:502", "php");
        return [{ cause: "web:php-socket", rule: "web.php-socket", service: "web", severity: "critical", certainty: "certain", title: "Nginx yanlış PHP soketine bağlanıyor", confidence: pool?.answers ? "Sitenin kendi havuzu çalışıyor; Nginx ayarındaki soket ise başka." : "Nginx ayarındaki soket sitenin havuzuna ait değil.",
          expected: wanted.split("/").pop()!, actual: wrong.split("/").pop()!, evidence: [...seen, ...logs, evidence(site, `Nginx ayarı ${wrong.split("/").pop()} soketini gösteriyor; sitenin havuzu ${wanted.split("/").pop()} ve ${pool?.answers ? "çalışıyor" : "durumu ölçülemedi"}`)],
          action: "Nginx ayarını yeniden üretin.", repair: { kind: "republish", label: "Nginx ayarını yeniden üret ve yayınla" }, shareable: "Sitenizin yayın ayarı yanlış PHP hizmetini gösteriyor." }];
      }
      if (pool?.answers === null || pool === undefined) {
        unknown("Havuza ulaşılamadı; çalışıp çalışmadığı bilinmiyor.");
        return null;
      }
      return `PHP ${value.php} havuzu yanıt veriyor`;
    },
  },
  {
    id: "web.folder", service: "web", label: "Site klasörü",
    needs: (f) => (["php", "static"].includes(f.panel.runtime_type) ? [f.site] : []),
    run: (facts, { explain, explained }) => {
      if (!["php", "static"].includes(facts.panel.runtime_type)) return undefined;
      const site = facts.site!, { folder } = site.value!;
      const seen = facts.http && failing(facts, 403, 404, 500) ? [evidence(facts.http, `Site ${statusOf(facts)} döndürüyor`)] : [];
      const base = { service: "web" as const, severity: "critical" as const, certainty: "certain" as const };
      if (!folder.exists || folder.entries === 0) {
        explain("http", "http:403", "http:404");
        return [{ ...base, cause: "web:empty-root", rule: "web.empty-root", title: folder.exists ? "Site klasörü boş" : "Site klasörü yok", confidence: "Klasörün içeriği doğrudan okundu.", expected: "public klasöründe site dosyaları", actual: folder.exists ? "Klasör boş" : "Klasör bulunamadı",
          evidence: [...seen, evidence(site, folder.exists ? "public klasöründe dosya yok" : "public klasörü yok")], action: "Site dosyalarını yükleyin veya son yedekten geri alın.", shareable: "Alan adınızın klasöründe yayınlanacak dosya bulunmuyor." }];
      }
      if (!folder.index?.length && failing(facts, 403, 404)) {
        explain("http", "http:403", "http:404");
        return [{ ...base, cause: "web:no-index", rule: "web.no-index", title: "Ana sayfa dosyası yok", confidence: "Klasörde dosya var ama hiçbiri ana sayfa değil; site de ana sayfayı açamıyor.", expected: "index.php veya index.html", actual: `${folder.entries} dosya ve klasör var, ana sayfa yok`,
          evidence: [...seen, evidence(site, "index.php ve index.html bulunamadı")], action: "Dosyalar bir alt klasöre açılmış olabilir (ör. public/site). İçeriği public klasörüne taşıyın.", shareable: "Site klasörünüzde ana sayfa dosyası (index) bulunmuyor." }];
      }
      if (folder.nginx_reads === false || folder.unreadable_index?.length) {
        explain("http", "http:403", "http:404", "http:500");
        const denied = recentErrors(facts, /\(13: Permission denied\)/);
        return [{ ...base, cause: "web:permissions", rule: "web.permissions", title: "Web sunucusu site dosyalarını okuyamıyor", confidence: "Okuma, web sunucusunun kendi kullanıcısıyla denendi.", expected: "Nginx klasöre girer ve ana sayfayı okur", actual: folder.nginx_reads === false ? "Klasöre girilemiyor" : `${folder.unreadable_index![0]} okunamıyor`,
          evidence: [...seen, ...(denied.length ? [{ ...evidence(site, maskEvidence(denied.at(-1)!, facts.domain)), source: "Nginx hata günlüğü", vantage: "günlük" }] : []), evidence(site, `public klasörünün izni ${folder.mode}`)],
          action: "Yalnız web sunucusunun okuma iznini düzeltin. Dosyaları herkese yazılır yapmayın.", repair: { kind: "permissions", label: "Dosya izinlerini düzelt" }, shareable: "Site dosyalarınızın okuma izni web sunucusuna kapalı." }];
      }
      return explained.has("http") ? `${folder.entries} öğe` : `${folder.entries} öğe, ana sayfa ${folder.index?.[0] ?? "yok"}`;
    },
  },
  {
    id: "wordpress.health", service: "wordpress", label: "WordPress",
    needs: (f) => (f.wordpress ? [f.wordpress] : []),
    run: (facts, { explain, explained }) => {
      const wp = facts.wordpress?.value;
      if (!wp) return undefined;
      if (wp.maintenance) {
        explain("http", "http:503");
        return [{ cause: "wordpress:maintenance", rule: "wordpress.maintenance", service: "wordpress", severity: "warning", certainty: "certain", title: "WordPress bakım kipinde", confidence: "Bakım dosyası sitede duruyor.", expected: "Site ziyaretçiye açık", actual: "Bakım sayfası gösteriliyor",
          evidence: [evidence(facts.wordpress!, ".maintenance dosyası var")], action: "Bakım bittiyse kapatın. Yarıda kalmış bir güncelleme de bu dosyayı bırakabilir.", repair: { kind: "resume_maintenance", label: "Bakım kipini kapat" }, shareable: "WordPress siteniz bakım kipinde." }];
      }
      const lines = recentErrors(facts, /PHP (?:Fatal|Parse) error/);
      const broken = failing(facts, 500) || facts.http?.value?.http.concat(facts.http.value.https ?? []).some((hop) => hop.fatal);
      if (!broken) return wp.error && !explained.has("php") ? null : `Sürüm ${wp.version ?? "bilinmiyor"}`;
      // Yol, hatanın hangi eklentide doğduğunu gösterir; yalnız satırın geçmesi neden sayılmaz, sayfa da şu an bozuk olmalı.
      const guilty = lines.map((line) => /wp-content\/(plugins|themes)\/([\w.-]+)/.exec(line)).filter((match) => match !== null).at(-1);
      if (!guilty) return null;
      explain("http", "http:500", "php-error");
      const plugin = guilty[1] === "plugins" ? wp.plugins.find((item) => item.slug === guilty[2]) : undefined;
      const name = plugin?.name ?? guilty[2];
      return [{ cause: `wordpress:${guilty[1]}:${guilty[2]}`, rule: "wordpress.component", service: "wordpress", severity: "critical", certainty: "probable", title: `${name} ${guilty[1] === "plugins" ? "eklentisi" : "teması"} siteyi düşürüyor`,
        confidence: "Sayfa şu an hata veriyor ve son PHP hatası bu bileşenin dosyasında oluşmuş. Bileşen kapatılınca düzelirse kesinleşir.", expected: "Sayfa hatasız açılır", actual: `Ana sayfa ${statusOf(facts) ?? "yanıtsız"}`,
        evidence: [evidence(facts.http!, `Ana sayfa ${statusOf(facts)} döndürüyor`), { ...evidence(facts.site!, maskEvidence(lines.at(-1)!, facts.domain)), source: "PHP hata günlüğü", vantage: "günlük" }],
        action: plugin ? `${name} eklentisini kapatıp siteyi yeniden ölçün. Eklentinin ayarları ve verisi silinmez.` : "Bileşeni güncelleyin veya son çalışan sürümüne dönün.", next_check: "Bileşen kapalıyken ana sayfa açılıyor mu?",
        repair: plugin ? { kind: "disable_plugin", label: `${name} eklentisini kapat`, params: { slug: plugin.slug } } : undefined, shareable: `WordPress sitenizdeki ${name} ${guilty[1] === "plugins" ? "eklentisi" : "teması"} hata veriyor.` }];
    },
  },
  {
    id: "web.php-error", service: "web", label: "PHP hataları",
    needs: (f) => (f.panel.runtime_type === "php" ? [f.site] : []),
    run: (facts, { explained, explain, warn }) => {
      if (facts.panel.runtime_type !== "php") return undefined;
      const lines = recentErrors(facts, /PHP (?:Fatal|Parse) error/), memory = lines.filter((line) => /Allowed memory size/.test(line));
      if (!lines.length) return "Son bir saatte ölümcül PHP hatası yok";
      if (explained.has("php-error")) return null;
      const broken = failing(facts, 500) || facts.http?.value?.http.concat(facts.http.value.https ?? []).some((hop) => hop.fatal);
      if (!broken) {
        warn(`Son bir saatte ${lines.length} ölümcül PHP hatası var ama ana sayfa açılıyor; belirli bir sayfayı etkiliyor olabilir.`);
        return null;
      }
      explain("http", "http:500");
      return [{ cause: memory.length ? "web:php-memory" : "web:php-error", rule: "web.php-error", service: "web", severity: "critical", certainty: "probable", title: memory.length ? "PHP bellek sınırına takılıyor" : "Sitenin kodu PHP hatası veriyor", confidence: "Sayfa şu an hata veriyor ve aynı saatte günlükte ölümcül PHP hatası var.", expected: "Sayfa hatasız açılır", actual: `Ana sayfa ${statusOf(facts) ?? "yanıtsız"}`,
        evidence: [evidence(facts.http!, `Ana sayfa ${statusOf(facts)} döndürüyor`), { ...evidence(facts.site!, maskEvidence(lines.at(-1)!, facts.domain)), source: "PHP hata günlüğü", vantage: "günlük" }], action: memory.length ? "PHP ayarlarından bellek sınırını yükseltin; sürekli dolan bellek kod hatası da olabilir." : "Hatadaki dosyayı ve son değişikliği inceleyin.",
        next_check: "Hata satırındaki dosya en son ne zaman değişti?", shareable: "Sitenizin kodu bir PHP hatası veriyor." }];
    },
  },
  {
    id: "web.workers", service: "web", label: "PHP işçi sayısı",
    needs: (f) => (f.panel.runtime_type === "php" ? [f.site] : []),
    run: (facts) => {
      const lines = facts.site?.value?.max_children;
      if (facts.panel.runtime_type !== "php") return undefined;
      if (lines === null || lines === undefined) return null;
      const now = Date.parse(facts.site!.at);
      const stamps = lines.map((line) => Date.parse(/^\[([^\]]+)\]/.exec(line)?.[1] ?? "")).filter((at) => now - at < hour);
      if (!stamps.length) return "Son bir saatte sınıra dayanmadı";
      return [{ cause: "web:workers", rule: "web.workers", service: "web", severity: "warning", certainty: "certain", title: "Sitenin PHP işçileri doluyor", confidence: "PHP havuzu sınıra ulaştığını kendi günlüğüne yazmış.", expected: "Boşta işçi kalır", actual: `Son bir saatte ${stamps.length} kez sınıra ulaşıldı`,
        evidence: [{ ...evidence(facts.site!, "server reached max_children"), source: "PHP-FPM günlüğü", vantage: "günlük" }], action: "Önce yavaş sayfaları bulun. Trafik gerçekten arttıysa PHP ayarlarından işçi sayısını yükseltin.", next_check: "Yanıt süresi yüksek mi, yoksa istek sayısı mı arttı?", shareable: "Sitenize gelen istekler ayrılan PHP kapasitesini zaman zaman dolduruyor." }];
    },
  },
  {
    id: "web.upstream", service: "web", label: "Uygulama",
    needs: (f) => (["proxy", "app"].includes(f.panel.runtime_type) ? [f.http] : []),
    run: (facts, { explain }) => {
      if (!["proxy", "app"].includes(facts.panel.runtime_type)) return undefined;
      const refused = recentErrors(facts, /connect\(\) failed|upstream timed out|no live upstreams/);
      if (!failing(facts, 502, 504)) return "Yanıt veriyor";
      explain("http", "http:502");
      return [{ cause: "web:upstream", rule: "web.upstream", service: "web", severity: "critical", certainty: refused.length ? "certain" : "probable", title: "Sitenin arkasındaki uygulama yanıt vermiyor", confidence: refused.length ? "Site hata veriyor ve Nginx uygulamaya bağlanamadığını yazmış." : "Site hata veriyor; günlükte henüz karşılığı yok.",
        expected: "Uygulama isteği yanıtlar", actual: `Site ${statusOf(facts)} döndürüyor`, evidence: [evidence(facts.http!, `Site ${statusOf(facts)} döndürüyor`), ...(refused.length ? [{ ...evidence(facts.site!, maskEvidence(refused.at(-1)!, facts.domain)), source: "Nginx hata günlüğü", vantage: "günlük" }] : [])],
        action: "Uygulamanın günlüğüne bakın ve yeniden başlatın.", next_check: "Uygulama konteyneri çalışıyor mu, doğru portu mu dinliyor?", shareable: "Sitenizin arkasındaki uygulama şu anda yanıt vermiyor." }];
    },
  },
  {
    id: "web.waf", service: "web", label: "Web güvenlik duvarı",
    needs: (f) => (f.waf ? [f.waf] : []),
    run: (facts, { explain, explained }) => {
      const waf = facts.waf?.value;
      if (!waf) return null;
      if (waf.mode !== "block" || !waf.blocked) return waf.mode === "off" ? "Bu sitede kapalı" : "Son bir saatte engellenen istek yok";
      if (!failing(facts, 403) || explained.has("http:403")) return `Son bir saatte ${waf.blocked} istek engellendi; ana sayfa etkilenmiyor`;
      explain("http", "http:403");
      return [{ cause: "web:waf", rule: "web.waf", service: "web", severity: "warning", certainty: "probable", title: "Güvenlik duvarı ziyaretçiyi engelliyor olabilir", confidence: "Site 403 döndürüyor ve aynı saatte engellenen istekler var.", expected: "Ana sayfa açılır", actual: `Ana sayfa 403; ${waf.blocked} engelleme`,
        evidence: [evidence(facts.http!, "Site 403 döndürüyor"), evidence(facts.waf!, waf.last ?? `${waf.blocked} engelleme`)], action: "Engellenen istek meşruysa yalnız o kural ve yol için istisna ekleyin. Duvarı bütünüyle kapatmayın.", next_check: "Engellenen istek ana sayfaya mı gelmiş?", shareable: "Sitenizin güvenlik duvarı bazı istekleri engelliyor." }];
    },
  },
  {
    id: "web.redirect", service: "web", label: "Yönlendirme",
    needs: (f) => [f.http],
    run: (facts, { explain }) => {
      const { http, https } = facts.http!.value!;
      for (const hops of [http, https ?? []]) {
        const urls = hops.map((hop) => hop.url);
        const next = last(hops);
        if (next?.location && urls.includes(next.location) && hops.length > 1) {
          explain("http");
          return [{ cause: "web:redirect-loop", rule: "web.redirect-loop", service: "web", severity: "critical", certainty: "certain", title: "Site kendine yönlendirip duruyor", confidence: "Yönlendirmeler adım adım izlendi ve başa döndü.", expected: "Yönlendirme bir sayfada biter", actual: urls.join(" → ").slice(0, 300), evidence: [evidence(facts.http!, [...urls, next.location].join(" → ").slice(0, 300))],
            action: "HTTPS yönlendirmesi hem panelde hem sitede (veya CDN'de) açıksa birini kapatın. WordPress'te site adresinin https ile başladığını doğrulayın.", shareable: "Sitenizin yönlendirme ayarı sonsuz döngüye giriyor." }];
        }
      }
      const external = [...http, ...(https ?? [])].find((hop) => hop.external);
      return external ? `Başka bir adrese yönleniyor: ${external.location ?? external.url}` : http.length > 1 ? `${http.length - 1} adımda bitiyor` : "Yönlendirme yok";
    },
  },
  {
    id: "web.http", service: "web", label: "Site yanıtı",
    needs: (f) => [f.http],
    run: (facts, { explained, unknown }) => {
      const value = facts.http!.value!, hop = value.https?.length ? last(value.https)! : last(value.http)!;
      if (hop.error) {
        unknown(`Site ölçülemedi: ${hop.error}`);
        return null;
      }
      if (hop.external) return "Başka bir adrese yönleniyor";
      const bad = hop.status >= 500 || hop.status === 403 || hop.status === 404 || hop.fatal;
      if (!bad) return `${hop.status}, ${hop.ms} ms`;
      if (explained.has("http")) return null;
      const near = facts.neighbour?.value;
      const text: Record<number, string> = { 403: "Erişim reddediliyor", 404: "Ana sayfa bulunamıyor", 500: "Sunucu hatası", 502: "Arkadaki hizmete bağlanılamıyor", 503: "Hizmet geçici olarak kapalı", 504: "Arkadaki hizmet zamanında yanıt vermiyor" };
      return [{ cause: `web:http-${hop.status}`, rule: "web.http", service: "web", severity: "critical", certainty: "probable", title: hop.fatal ?? `Site ${hop.status} döndürüyor`, confidence: `${text[hop.status] ?? "Beklenmeyen yanıt"}. Nedeni gösteren ikinci bir kanıt bulunamadı.`, expected: "200", actual: String(hop.status),
        evidence: [evidence(facts.http!, `${hop.url} ${hop.status} döndürüyor`), ...(near ? [evidence(facts.neighbour!, near.ok ? "Aynı sunucudaki başka bir site açılıyor; sorun bu siteye özgü" : "Aynı sunucudaki başka bir site de açılmıyor")] : [])],
        action: "Sitenin hata günlüğüne ve son değişikliklere bakın.", next_check: hop.status === 503 ? "Site veya bir eklentisi bakım sayfası mı gösteriyor?" : "Hata günlüğünde aynı dakikaya ait satır var mı?", shareable: `Siteniz şu anda ${hop.status} hatası veriyor; nedenini inceliyoruz.` }];
    },
  },
  {
    id: "web.speed", service: "web", label: "Yanıt süresi",
    needs: (f) => [f.http],
    run: (facts, { explained }) => {
      const hop = last(facts.http!.value!.https) ?? last(facts.http!.value!.http)!;
      if (hop.error || hop.external || explained.has("http") || hop.status >= 400) return null;
      if (hop.ms < 1500) return `${hop.ms} ms`;
      return [{ cause: "web:slow", rule: "web.slow", service: "web", severity: "warning", certainty: "probable", title: "Site geç yanıt veriyor", confidence: "Tek ölçümdür; süre sunucunun içinden ölçüldü, ziyaretçinin internet bağlantısı buna eklenir.", expected: "1,5 saniyenin altında", actual: `${(hop.ms / 1000).toFixed(1).replace(".", ",")} saniye`,
        evidence: [evidence(facts.http!, `İlk yanıt ${hop.ms} ms`)], action: "Önbellek eklentisi, yavaş veritabanı sorguları ve son eklenen eklentilere bakın.", next_check: "Birkaç dakika arayla ölçüm aynı mı? Sunucunun işlemcisi veya diski dolu mu?", shareable: "Sitenizin sayfa üretme süresi yüksek görünüyor." }];
    },
  },
  {
    id: "ssl.certificate", service: "ssl", label: "Sertifika",
    needs: (f) => [f.certificates],
    run: (facts, { explain }) => {
      const list = facts.certificates!.value!, out: Finding[] = [];
      const base = { service: "ssl" as const, rule: "ssl.certificate", certainty: "certain" as const, confidence: "Sertifika, ziyaretçiye sunulduğu şekliyle okundu." };
      // Hiç SSL açılmamış site bir arıza değildir; her ad için ayrı olay da açılmaz.
      if (!facts.panel.ssl && list.every((cert) => !cert.served || cert.self_signed)) {
        return [{ ...base, cause: "ssl:not-enabled", severity: "info", title: "Bu sitede HTTPS açılmamış", expected: "Geçerli sertifika", actual: "Yalnız HTTP yayında", evidence: [evidence(facts.certificates!, "443 portunda bu ad için sertifika yok")], action: "SSL sayfasından ücretsiz sertifika alın.", shareable: "Sitenizde henüz SSL sertifikası bulunmuyor." }];
      }
      for (const cert of list) {
        const proof = (text: string) => [evidence(facts.certificates!, text)];
        if (!cert.served || cert.self_signed) {
          out.push({ ...base, cause: `ssl:missing:${cert.name}`, severity: facts.panel.ssl ? "critical" : "warning", title: `${cert.name} için geçerli sertifika yok`, expected: `${cert.name} adını kapsayan sertifika`, actual: cert.served ? "Sunucunun kendi imzaladığı varsayılan sertifika" : "HTTPS yanıt vermiyor", evidence: proof(cert.served ? "Kendinden imzalı sertifika sunuluyor" : "443 portunda bu ad için sertifika yok"), action: "SSL sayfasından ücretsiz sertifika alın. Önce alan adının bu sunucuya yönlendiğinden emin olun.", shareable: `${cert.name} adresiniz için SSL sertifikası bulunmuyor.` });
        } else if (!cert.covers) {
          explain("ssl");
          out.push({ ...base, cause: `ssl:name:${cert.name}`, severity: "critical", title: `Sertifika ${cert.name} adını kapsamıyor`, expected: cert.name, actual: cert.names.join(", ").slice(0, 200), evidence: proof(`Sunulan sertifika: ${cert.names.join(", ").slice(0, 200)}`), action: `SSL sayfasından sertifikayı ${cert.name} adını da içerecek şekilde yenileyin. Bu ad HTTPS üzerinden başka adrese yönleniyorsa bile önce geçerli sertifika gerekir.`, shareable: `SSL sertifikanız ${cert.name} adını kapsamıyor; tarayıcılar bu yüzden uyarı gösteriyor.` });
        } else if (cert.days !== null && cert.days < 0) {
          out.push({ ...base, cause: `ssl:expired:${cert.name}`, severity: "critical", title: `${cert.name} sertifikasının süresi dolmuş`, expected: "Geçerli tarih", actual: `${-cert.days} gün önce doldu`, evidence: proof(`Bitiş: ${cert.valid_to}`), action: "SSL sayfasından yenileyin. Yenileme başarısız oluyorsa alan adı bu sunucuya yönlenmiyor olabilir.", shareable: `${cert.name} adresinin SSL sertifikasının süresi dolmuş.` });
        } else if (cert.days !== null && cert.days < 14) {
          out.push({ ...base, cause: `ssl:expiring:${cert.name}`, severity: "warning", title: `${cert.name} sertifikası ${cert.days} gün içinde bitiyor`, expected: "Bitişe 30 gün kala yenilenir", actual: `${cert.days} gün kaldı; otomatik yenileme çalışmamış`, evidence: proof(`Bitiş: ${cert.valid_to}`), action: "Yenilemeyi SSL sayfasından elle deneyin; hata iletisi nedeni gösterir.", shareable: `${cert.name} sertifikası yakında sona eriyor.` });
        } else if (cert.chain_error) {
          out.push({ ...base, cause: `ssl:chain:${cert.name}`, severity: "warning", certainty: "probable", title: `${cert.name} sertifika zinciri doğrulanamıyor`, expected: "Güvenilen bir kuruma ulaşan zincir", actual: cert.chain_error, evidence: proof(cert.chain_error), action: "Kendi sertifikanızı yüklediyseniz ara sertifikaları da ekleyin.", next_check: "Sertifika bilerek özel bir kurumdan mı alındı?", shareable: `${cert.name} sertifikasının zinciri eksik görünüyor.` });
        }
      }
      const days = list.map((cert) => cert.days).filter((value): value is number => value !== null);
      return out.length ? out : `${list.length} ad kapsanıyor, ${Math.min(...days)} gün geçerli`;
    },
  },
  {
    id: "dns.address", service: "dns", label: "Alan adının adresi",
    needs: (f) => [f.resolver],
    run: (facts, { unknown, warn }) => {
      const answers = facts.resolver!.value!, own = facts.panel.server_ips, out: Finding[] = [];
      if (!own.length) {
        unknown("Sunucunun genel IP adresi panelde tanımlı değil; karşılaştırma yapılamadı.");
        return null;
      }
      const ours6 = own.filter((ip) => ip.includes(":"));
      for (const [prefix, name] of [["", facts.domain], ["www.", `www.${facts.domain}`]] as const) {
        const a = answers[`${prefix}A` as DnsKey], aaaa = answers[`${prefix}AAAA` as DnsKey];
        if (!a || a.state === "error") {
          if (!prefix) {
            unknown(`DNS yanıtı alınamadı: ${a?.error ?? "sorgulanmadı"}`);
            return null;
          }
          continue;
        }
        if (prefix && !facts.panel.names.includes(name)) continue;
        const proof = [evidence(facts.resolver!, `${name} A: ${a.values.join(", ") || "kayıt yok"}`)];
        if (a.state === "none") {
          const extra = aaaa?.state === "found";
          out.push({ cause: `dns:no-address:${name}`, rule: "dns.no-address", service: "dns", severity: prefix ? "warning" : "critical", certainty: "certain", title: `${name} hiçbir adrese çözülmüyor`, confidence: "Çözümleyici kaydın olmadığını kesin olarak bildirdi.", expected: own[0], actual: extra ? "Yalnız IPv6 kaydı var" : "A kaydı yok", evidence: proof,
            action: facts.panel.own_dns ? "DNS sayfasından A kaydını ekleyin. Kayıt panelde varsa alan adının ad sunucuları bu sunucuyu göstermiyor olabilir." : "A kaydını alan adının DNS'ini yöneten firmada ekleyin.", shareable: `${name} için DNS kaydı bulunmuyor.` });
        } else if (!a.values.some((ip) => own.includes(ip))) {
          // CDN ziyaretçiyi kendi adresinden karşılar; bu bir arıza değildir.
          const cdn = a.values.every(isCdn);
          if (cdn) {
            warn(`${name} bir CDN'e (Cloudflare olabilir) gidiyor; sunucuya ulaşıp ulaşmadığı buradan görülemez.`);
            continue;
          }
          out.push({ cause: `dns:elsewhere:${name}`, rule: "dns.elsewhere", service: "dns", severity: "critical", certainty: "probable", title: `${name} başka bir sunucuyu gösteriyor`, confidence: "Adres bu sunucuya ait değil. Bir CDN veya bilerek başka sunucuda tutulan site olabilir.", expected: own.join(", "), actual: a.values.join(", "), evidence: proof, action: "Site bu sunucudaysa A kaydını düzeltin. Değişiklik eski kaydın süresi (TTL) kadar gecikebilir.",
            next_check: "Bu adres bir CDN'e veya eski barındırma firmasına mı ait?", shareable: `${name} şu anda başka bir sunucuyu (${a.values[0]}) gösteriyor.` });
        }
        if (aaaa?.state === "found" && !aaaa.values.some((ip) => ours6.includes(ip)) && !aaaa.values.every(isCdn)) {
          out.push({ cause: `dns:wrong-aaaa:${name}`, rule: "dns.wrong-aaaa", service: "dns", severity: "critical", certainty: ours6.length || a.values.some((ip) => own.includes(ip)) ? "certain" : "probable", title: `${name} IPv6 kaydı başka bir sunucuyu gösteriyor`, confidence: a.values.some((ip) => own.includes(ip)) ? "IPv4 kaydı bu sunucuda, IPv6 kaydı değil: ziyaretçilerin bir bölümü başka yere gidiyor." : "IPv6 adresi bu sunucuya ait değil.",
            expected: ours6[0] ?? "AAAA kaydı olmamalı", actual: aaaa.values.join(", "), evidence: [...proof, evidence(facts.resolver!, `${name} AAAA: ${aaaa.values.join(", ")}`)], action: ours6.length ? "AAAA kaydını bu sunucunun IPv6 adresiyle değiştirin." : "AAAA kaydını silin; bu sunucunun tanımlı bir IPv6 adresi yok.", shareable: `${name} için IPv6 (AAAA) kaydı başka bir sunucuyu gösteriyor; bazı ziyaretçiler bu yüzden siteyi açamıyor.` });
        }
      }
      return out.length ? out : `${facts.domain} → ${answers.A?.values.join(", ")}`;
    },
  },
  {
    id: "dns.authority", service: "dns", label: "Yetkili ad sunucusu",
    needs: (f) => [f.resolver, f.authority],
    run: (facts, { warn }) => {
      const public_ = facts.resolver!.value!, official = facts.authority!.value!;
      const same = (key: DnsKey) => [...(public_[key]?.values ?? [])].sort().join() === [...(official[key]?.values ?? [])].sort().join();
      const differ = (["A", "AAAA", "MX"] as DnsKey[]).filter((key) => public_[key]?.state !== "error" && official[key] && official[key]!.state !== "error" && !same(key));
      // Tek başına arıza değildir: önbellek süresi dolunca kendiliğinden düzelir.
      if (differ.length) warn(`${differ.join(", ")} kaydı yetkili sunucuda değişmiş; çözümleyiciler eski yanıtı süresi dolana kadar tutar.`);
      return differ.length ? null : "Çözümleyiciyle aynı yanıtı veriyor";
    },
  },
  {
    id: "dns.dnssec", service: "dns", label: "DNSSEC",
    needs: (f) => [f.resolver],
    run: (facts, { unknown }) => {
      const { DS, DNSKEY } = facts.resolver!.value!;
      if (!DS || DS.state === "error") {
        unknown(`Üst bölgedeki DS kaydına bakılamadı${DS?.error ? `: ${DS.error}` : ""}.`);
        return null;
      }
      if (DS.state === "none") return "Kullanılmıyor";
      if (DNSKEY?.state === "none") {
        return [{ cause: "dns:ds-without-key", rule: "dns.ds-without-key", service: "dns", severity: "critical", certainty: "certain", title: "DNSSEC zinciri kopuk", confidence: "Alan adı firmasında DS kaydı var, alan adının kendisi imzalı değil. Doğrulama yapan çözümleyiciler alan adını hiç açmaz.", expected: "DS kaydıyla eşleşen imzalı bölge", actual: "DS var, DNSKEY yok",
          evidence: [evidence(facts.resolver!, `DS: ${DS.values.join(", ").slice(0, 120)}; DNSKEY yok`)], action: "Alan adı firmasındaki DS kaydını silin veya DNSSEC'i yeniden açıp doğru DS kaydını yazın.", shareable: "Alan adınızın DNSSEC ayarı eksik; bazı kullanıcılar alan adını hiç açamıyor." }];
      }
      return "DS ve DNSKEY yerinde";
    },
  },
  {
    id: "mail.services", service: "mail", label: "Posta servisleri",
    needs: (f) => [f.mail],
    run: (facts, { explain }) => {
      const { running } = facts.mail!.value!, down = Object.entries(running).filter(([, up]) => !up).map(([name]) => name);
      if (!down.length) return "Çalışıyor";
      explain("mail");
      return [{ cause: "mail:services", rule: "mail.services", service: "mail", severity: "critical", certainty: "certain", title: "Posta servisi çalışmıyor", confidence: "Süreç listesinde servis yok.", expected: "Postfix, Dovecot ve OpenDKIM çalışır", actual: `Çalışmayan: ${down.join(", ")}`, evidence: [evidence(facts.mail!, `${down.join(", ")} süreci bulunamadı`)], action: "Sunucu sayfasından servisi başlatın.", shareable: "Sunucudaki e-posta hizmeti şu anda çalışmıyor." }];
    },
  },
  {
    // Harici MX'e rağmen yerel teslim: site formundan çıkan ileti gerçek kutuya hiç ulaşmaz.
    id: "mail.routing", service: "mail", label: "Posta yönü",
    needs: (f) => [f.mail, f.mail_external],
    run: (facts, { unknown, warn }) => {
      const { mx_provider: provider } = facts.mail_external!.value!, { accepts_locally: local } = facts.mail!.value!;
      if (provider === "unknown" || local === null) {
        unknown("MX kaydına bakılamadı; postanın yönü bilinmiyor.");
        return null;
      }
      const outside = !["here", "none"].includes(provider);
      const label = facts.resolver?.value?.MX?.values.join(", ") ?? provider;
      if (outside && local) {
        return [{ cause: "mail:local-with-external-mx", rule: "mail.local-with-external-mx", service: "mail", severity: "critical", certainty: "certain", title: "Posta dışarıda ama sunucu iletileri kendi kutusuna koyuyor", confidence: "MX kaydı başka bir posta sağlayıcısını gösteriyor; bu sunucu ise aynı alan adının postasını kendisi teslim alıyor.", expected: "Site formundan çıkan ileti gerçek posta sağlayıcısına gider", actual: "İleti bu sunucudaki kutuya düşer, müşteri görmez",
          evidence: [evidence(facts.resolver ?? facts.mail_external!, `MX: ${label}`), evidence(facts.mail!, `${facts.domain} yerel teslim listesinde; ${facts.panel.mailboxes} yerel kutu var`)], action: "Posta yönünü harici yapın. Yerel kutulardaki eski iletiler silinmez.", repair: { kind: "mail_external", label: "Posta yönünü harici yap" }, shareable: "E-postanız başka bir sağlayıcıda, ancak sitenizden gönderilen iletiler bu sunucuda kalıyordu." }];
      }
      if (!outside && !local && facts.panel.mailboxes > 0 && provider === "here") {
        return [{ cause: "mail:external-with-local-mx", rule: "mail.external-with-local-mx", service: "mail", severity: "critical", certainty: "certain", title: "MX bu sunucuyu gösteriyor ama posta kabul edilmiyor", confidence: "MX kaydı bu sunucuda, posta yönü ise harici seçilmiş.", expected: "Yerel teslim açık", actual: "Gelen ileti reddedilir", evidence: [evidence(facts.mail!, "Alan adı yerel teslim listesinde değil")], action: "E-posta sayfasından posta yönünü bu sunucu yapın.", shareable: "Alan adınızın e-posta ayarı eksik; gelen iletiler kabul edilmiyor." }];
      }
      if (provider === "none" && facts.panel.mailboxes > 0) {
        return [{ cause: "mail:no-mx", rule: "mail.no-mx", service: "mail", severity: "critical", certainty: "certain", title: "MX kaydı yok; dışarıdan posta gelmez", confidence: "Çözümleyici MX kaydının olmadığını bildirdi, alan adında posta kutusu var.", expected: `mail.${facts.domain}`, actual: "Kayıt yok", evidence: [evidence(facts.mail_external!, "MX kaydı bulunamadı")], action: "E-posta sayfasındaki DNS önizlemesinden MX kaydını ekleyin.", shareable: "Alan adınızın MX kaydı olmadığı için dışarıdan e-posta gelmiyor." }];
      }
      if (provider === "none") warn("MX kaydı ve posta kutusu yok; e-posta kullanılmıyor.");
      return provider === "none" ? null : outside ? "Harici sağlayıcı; sunucu da dışarı gönderiyor" : "Bu sunucu";
    },
  },
  {
    id: "mail.quota", service: "mail", label: "Kutu doluluğu",
    needs: (f) => [f.mailboxes],
    run: (facts, { warn }) => {
      const full = facts.mailboxes!.value!.filter((box) => box.quota_mb && box.used_mb >= box.quota_mb * 0.98);
      const near = facts.mailboxes!.value!.filter((box) => box.quota_mb && box.used_mb >= box.quota_mb * 0.9 && !full.includes(box));
      if (near.length) warn(`${near.map((box) => box.address).join(", ")} dolmak üzere.`);
      if (!full.length) return near.length ? null : `${facts.mailboxes!.value!.length} kutu, dolu olan yok`;
      const refused = facts.mail?.value?.failed.filter((row) => /quota|mailbox is full|5\.2\.2/i.test(`${row.code} ${row.reason}`)) ?? [];
      return [{ cause: "mail:quota", rule: "mail.quota", service: "mail", severity: "critical", certainty: "certain", title: `${full.length} posta kutusu dolu`, confidence: refused.length ? "Kutunun boyutu ölçüldü; aynı gün doluluk nedeniyle geri çevrilen ileti de var." : "Kutunun boyutu ölçüldü.", expected: "Kotanın altında", actual: full.map((box) => `${box.address}: ${box.used_mb} / ${box.quota_mb} MB`).join(", ").slice(0, 300),
        evidence: [evidence(facts.mailboxes!, full.map((box) => `${box.address}: ${box.used_mb} / ${box.quota_mb} MB`).join(", ").slice(0, 300)), ...(refused.length ? [{ ...evidence(facts.mail!, `Son 24 saatte ${refused.length} ileti "kutu dolu" yanıtıyla kaldı`), vantage: "günlük" }] : [])], action: "Kotayı yükseltin veya eski iletileri temizleyin.", shareable: `${full.map((box) => box.address).join(", ")} posta kutusu dolu olduğu için yeni iletiler gelmiyor.` }];
    },
  },
  {
    id: "mail.queue", service: "mail", label: "Gönderim kuyruğu",
    needs: (f) => [f.mail],
    run: (facts, { explained, warn }) => {
      const { waiting, waiting_count: count, failed, submit_closed: closed } = facts.mail!.value!, out: Finding[] = [];
      if (closed.includes("limit")) {
        out.push({ cause: "mail:limit", rule: "mail.limit", service: "mail", severity: "warning", certainty: "certain", title: "Site gönderim sınırına ulaştı", confidence: "Sunucu bu sitenin gönderimini kendisi durdurdu.", expected: "Sınırın altında", actual: "Siteden posta çıkışı kapalı", evidence: [evidence(facts.mail!, "Site kullanıcısı gönderim listesinden çıkarılmış")], action: "Önce sitenin ele geçirilip spam atmadığını kontrol edin; sonra sınırı yükseltin.", shareable: "Siteniz e-posta gönderim sınırına ulaştığı için gönderim durduruldu." });
      }
      const rejected = failed.filter((row) => row.direction === "out" && row.state === "bounced"), stuck = waiting.filter((row) => row.queue === "deferred" && row.reason);
      const group = (rows: Array<{ reason: string }>) => rows.at(0)?.reason.slice(0, 200) ?? "";
      if (rejected.length && !explained.has("mail")) {
        const kind = rejectionKind(rejected[0].reason, rejected[0].code);
        out.push({ cause: `mail:rejected:${kind.key}`, rule: "mail.rejected", service: "mail", severity: "warning", certainty: kind.certain ? "certain" : "probable", title: kind.title, confidence: "Karşı sunucunun ret yanıtı okundu. Yanıt, o alıcı için geçerlidir.", expected: "Alıcı sunucu iletiyi kabul eder", actual: `Son 24 saatte ${rejected.length} ileti geri çevrildi`, evidence: [{ ...evidence(facts.mail!, `${rejected[0].code} ${group(rejected)}`), source: "Postfix günlüğü", vantage: "günlük" }], action: kind.action, next_check: "Farklı bir sağlayıcıdaki alıcıya gönderim de reddediliyor mu?", shareable: kind.shareable });
      }
      if (stuck.length && !explained.has("mail")) out.push({ cause: "mail:deferred", rule: "mail.deferred", service: "mail", severity: "warning", certainty: "probable", title: `${count} ileti gönderilmeyi bekliyor`, confidence: "Karşı sunucu geçici hata vermiş; Postfix yeniden deniyor.", expected: "Kuyruk boş", actual: `${count} ileti bekliyor`, evidence: [{ ...evidence(facts.mail!, group(stuck)), source: "Postfix kuyruğu" }], action: "Yanıttaki nedene göre ilerleyin; sunucu gönderimi kendiliğinden yeniden dener.", next_check: "Bekleyenlerin hepsi aynı alıcı alan adına mı gidiyor?", shareable: "Bazı iletileriniz karşı sunucunun geçici yanıtı nedeniyle beklemede; gönderim yeniden deneniyor." });
      if (!out.length && failed.length) warn(`Son 24 saatte ${failed.length} ileti teslim edilemedi.`);
      return out.length ? out : failed.length ? null : `${count} bekleyen, son 24 saatte ${facts.mail!.value!.delivered} teslim`;
    },
  },
  {
    id: "mail.identity", service: "mail", label: "SPF, DKIM ve DMARC",
    needs: (f) => [f.resolver, f.mail_external],
    run: (facts, { unknown }) => {
      const answers = facts.resolver!.value!, { mx_provider: provider } = facts.mail_external!.value!;
      if (!facts.panel.mailboxes && ["none", "unknown"].includes(provider)) return undefined;
      const checks: Array<[DnsKey, string]> = [["SPF", "SPF"], ...(provider === "here" ? [["DKIM", "DKIM"] as [DnsKey, string]] : []), ["DMARC", "DMARC"]];
      const broken = checks.filter(([key]) => !answers[key] || answers[key]!.state === "error");
      if (broken.length) {
        unknown(`${broken.map(([, label]) => label).join(", ")} kaydına bakılamadı.`);
        return null;
      }
      const missing = checks.filter(([key]) => answers[key]!.state === "none"), spf = answers.SPF!.values;
      if (spf.length > 1) return [{ cause: "mail:spf-duplicate", rule: "mail.spf-duplicate", service: "mail", severity: "warning", certainty: "certain", title: "Birden çok SPF kaydı var", confidence: "RFC 7208 tek kayıt ister; birden çoğu varsa alıcı hepsini geçersiz sayar.", expected: "Tek SPF kaydı", actual: `${spf.length} kayıt`, evidence: [evidence(facts.resolver!, spf.join(" | ").slice(0, 300))], action: "Kayıtları tek satırda birleştirin.", shareable: "Alan adınızda birden fazla SPF kaydı var; e-postalarınız bu yüzden spam sayılabilir." }];
      if (!missing.length) return "Yerinde";
      return [{ cause: "mail:identity", rule: "mail.identity", service: "mail", severity: "warning", certainty: "certain", title: `${missing.map(([, label]) => label).join(", ")} kaydı eksik`, confidence: "Çözümleyici kaydın olmadığını bildirdi. Kaydın eksikliği spam riskini artırır; tek başına teslim edilmeme nedeni olduğu söylenemez.", expected: checks.map(([, label]) => label).join(", "), actual: `Eksik: ${missing.map(([, label]) => label).join(", ")}`, evidence: [evidence(facts.resolver!, missing.map(([, label]) => `${label} bulunamadı`).join("; "))], action: "E-posta sayfasındaki DNS önizlemesinden eksik kayıtları ekleyin.", shareable: `E-posta kimlik doğrulaması için ${missing.map(([, label]) => label).join(", ")} kaydı eksik.` }];
    },
  },
  {
    id: "mail.tls", service: "mail", label: "Posta sertifikası",
    needs: (f) => (f.panel.routing === "local" && f.panel.mailboxes ? [f.mail_tls] : []),
    run: (facts, { unknown }) => {
      if (!facts.panel.mailboxes || facts.panel.routing !== "local") return undefined;
      if (!facts.mail_tls?.value) return null;
      const bad = facts.mail_tls.value.filter((row) => row.state === "warn" || row.state === "err");
      if (bad.length) return [{ cause: "mail:tls", rule: "mail.tls", service: "mail", severity: "warning", certainty: "certain", title: "Posta programları sertifika uyarısı gösterir", confidence: "Sertifika IMAP ve SMTP portlarından okundu.", expected: `mail.${facts.domain} adını kapsayan geçerli sertifika`, actual: bad[0].detail, evidence: bad.map((row) => evidence(facts.mail_tls!, `Port ${row.port}: ${row.detail}`)), action: "SSL sayfasından posta sertifikasını kurun.", shareable: "E-posta sunucunuzun sertifikası eksik; posta programları uyarı gösterebilir." }];
      if (facts.mail_tls.value.some((row) => row.state === "unknown")) {
        unknown(facts.mail_tls.value.find((row) => row.state === "unknown")!.detail);
        return null;
      }
      return "Geçerli";
    },
  },
  {
    id: "mail.ptr", service: "mail", label: "Ters DNS (PTR)",
    needs: (f) => (f.panel.mailboxes ? [f.mail_external] : []),
    run: (facts, { unknown }) => {
      if (!facts.panel.mailboxes) return undefined;
      const { ptr } = facts.mail_external!.value!;
      if (ptr.state === "ok") return ptr.detail;
      if (ptr.state === "unknown") {
        unknown(ptr.detail);
        return null;
      }
      return [{ cause: "mail:ptr", rule: "mail.ptr", service: "mail", severity: "warning", certainty: "certain", title: "Sunucunun ters DNS kaydı uygun değil", confidence: "Kayıt iki yönde de sorgulandı.", expected: "Sunucuya geri çözülen bir ad", actual: ptr.detail, evidence: [evidence(facts.mail_external!, ptr.detail)], action: "Kaydı sunucuyu aldığınız firmanın panelinden yazın.", admin_only: true }];
    },
  },
  {
    id: "resource.quota", service: "resource", label: "Hesap kotası",
    needs: (f) => (f.quota ? [f.quota] : []),
    run: (facts, { warn }) => {
      const value = facts.quota?.value;
      if (!value) return null;
      const parts = [["disk", value.disk_percent], ["dosya sayısı", value.inode_percent]] as const;
      const full = parts.filter(([, percent]) => percent !== null && percent >= 100), near = parts.filter(([, percent]) => percent !== null && percent >= 90 && percent < 100);
      if (near.length) warn(`${near.map(([name, percent]) => `${name} %${percent}`).join(", ")} dolu.`);
      if (!full.length) return near.length ? null : parts.some(([, percent]) => percent !== null) ? parts.filter(([, percent]) => percent !== null).map(([name, percent]) => `${name} %${percent}`).join(", ") : "Sınır yok";
      return [{ cause: "resource:quota", rule: "resource.quota", service: "resource", severity: "critical", certainty: "certain", title: "Hesabın kotası dolu", confidence: "Kullanım çekirdeğin kota sayacından veya son ölçümden okundu.", expected: "%100'ün altında", actual: full.map(([name, percent]) => `${name} %${percent}`).join(", "), evidence: [evidence(facts.quota!, full.map(([name, percent]) => `${name} %${percent}`).join(", "))], action: "Yer açın veya paketi yükseltin. Dolu kotada yükleme, oturum ve posta teslimi başarısız olur.", shareable: "Hesabınızın disk alanı dolu; bu yüzden yeni dosya ve ileti kaydedilemiyor." }];
    },
  },
  {
    id: "resource.server", service: "resource", label: "Sunucu kaynakları",
    needs: (f) => (f.server ? [f.server] : []),
    run: (facts, { warn }) => {
      const value = facts.server?.value;
      if (!value) return null;
      const free = Math.round((value.disk.free / value.disk.total) * 100), inodes = value.inodes.total ? Math.round((value.inodes.free / value.inodes.total) * 100) : 100, memory = Math.round((value.memory.available / value.memory.total) * 100);
      const out: Finding[] = [], base = { rule: "resource.server", service: "resource" as const, certainty: "certain" as const, confidence: "Değer çekirdekten okundu.", admin_only: true };
      if (free < 3 || inodes < 3) out.push({ ...base, cause: "server:disk", severity: "critical", title: "Sunucunun diski dolu", expected: "En az %10 boş", actual: `Disk %${free}, dosya sayısı %${inodes} boş`, evidence: [evidence(facts.server!, `${(value.disk.free / 1e9).toFixed(1)} GB boş`)], action: "Eski yedekleri ve günlükleri temizleyin veya diski büyütün. Dolu diskte veritabanı yazamaz." });
      if (memory < 4) out.push({ ...base, cause: "server:memory", severity: "critical", title: "Sunucuda boş bellek kalmadı", expected: "En az %10 kullanılabilir", actual: `%${memory} kullanılabilir`, evidence: [evidence(facts.server!, `${Math.round(value.memory.available / 1e6)} MB kullanılabilir`)], action: "En çok bellek kullanan siteyi Kaynaklar sayfasından bulun." });
      const pressure = Object.entries(value.pressure).filter(([, share]) => share !== null && share > 40).map(([name, share]) => `${{ cpu: "işlemci", memory: "bellek", io: "disk" }[name]} %${Math.round(share!)}`);
      if (pressure.length) out.push({ ...base, cause: "server:pressure", severity: "warning", title: "İşler sunucu kaynağı bekliyor", expected: "%20'nin altında bekleme", actual: pressure.join(", "), evidence: [evidence(facts.server!, `Son bir dakikada bekleme: ${pressure.join(", ")}`)], action: "Yoğunluğu yapan siteyi veya işlemi bulun; yedekleme sürüyorsa bitmesini bekleyin." });
      if (free >= 3 && free < 10) warn(`Diskin yalnız %${free} kadarı boş.`);
      return out.length ? out : free < 10 ? null : `Disk %${free} boş, bellek %${memory} kullanılabilir, yük ${value.load.toFixed(1)} / ${value.cpus} çekirdek`;
    },
  },
  {
    id: "web.dotnet", service: "web", label: "ASP.NET Core çalışma ortamı",
    needs: (f) => (f.app_dotnet ? [f.app_dotnet] : []),
    run: (facts, { warn }) => {
      const value = facts.app_dotnet?.value;
      if (!value) return undefined;
      const out: Finding[] = [];
      const base = { rule: "web.dotnet", service: "web" as const, certainty: "certain" as const, confidence: "Ölçüm uygulama servisi ve yayın kaydından okundu." };
      if (value.active_release === 0 || value.last_status === "failed") {
        out.push({
          ...base,
          cause: "dotnet:release",
          severity: value.active_release === 0 ? "critical" : "warning",
          title: value.active_release === 0 ? "ASP.NET Core uygulaması yayında değil" : "Son ASP.NET Core yayını başarısız oldu",
          expected: "Sağlıklı çalışan aktif ASP.NET Core sürümü",
          actual: value.last_error ?? (value.active_release === 0 ? "Aktif konteyner yok" : `Son durum: ${value.last_status}`),
          evidence: [evidence(facts.app_dotnet!, `${value.app_name}: aktif #${value.active_release ?? "?"}, son durum ${value.last_status ?? "yok"}`)],
          action: "Uygulamalarım sayfasından son yayın günlüğünü inceleyin. Önceki sağlıklı sürüm varsa yayında kalır; hatayı düzeltip yeniden yayınlayın.",
          shareable: "Uygulamanın son sürümü başlatılamadı; yayın günlükleri kontrol ediliyor.",
        });
      }
      if (value.active_release && !value.has_dp_keys_volume) {
        out.push({
          ...base,
          cause: "dotnet:dataprotection",
          severity: "warning",
          title: "Data Protection anahtarları kalıcı alanda değil",
          expected: "İzole kalıcı Data Protection anahtar hacmi",
          actual: "Kalıcı anahtar hacmi bağlı görünmüyor",
          evidence: [evidence(facts.app_dotnet!, `${value.app_name}: kalıcı anahtar hacmi eksik`)],
          action: "Yeniden başlatma ve geri dönüşlerde oturum çerezlerinin geçerli kalması için uygulamayı yeniden yayınlayın.",
        });
      }
      if (facts.panel.ssl && value.active_release && !value.forwarded_headers_enabled) {
        warn("ASPNETCORE_FORWARDEDHEADERS_ENABLED tanımlı görünmüyor; HTTPS yönlendirmeleri için UseForwardedHeaders yapılandırmasını kontrol edin.");
      }
      return out.length ? out : `${value.app_name} çalışıyor (#${value.active_release ?? "?"}), Data Protection kalıcı`;
    },
  },
  {
    id: "web.windows_iis", service: "web", label: "Windows IIS ve uygulama havuzu",
    needs: (f) => (f.windows_iis ? [f.windows_iis] : []),
    run: (facts) => {
      const value = facts.windows_iis?.value;
      if (!value) return undefined;
      const issue = interpretIisFailure(value);
      if (!issue) return `${value.site_name} IIS sitesi ve uygulama havuzu sağlıklı`;
      return [{
        cause: issue.code,
        rule: "web.windows_iis",
        service: "web",
        severity: issue.certain ? "critical" : "warning",
        certainty: issue.certain ? "certain" : "probable",
        title: issue.title,
        confidence: issue.certain
          ? "Kanıt doğrudan Windows IIS ajanı yapılandırma ve havuz ölçümünden okundu."
          : "Yanıt kodu tek başına kesin neden değildir; ek günlük incelemesi gerektirir.",
        expected: "Sağlıklı IIS sitesi, geçerli web.config ve çalışan Application Pool",
        actual: issue.detail,
        evidence: [evidence(facts.windows_iis!, `${value.site_name}: ${issue.detail}`)],
        action: issue.action,
        ...(issue.certain ? {} : { next_check: "Windows sunucuda uygulama stdout günlüğünü ve Event Viewer kayıtlarını kontrol edin." }),
      }];
    },
  },
  {
    id: "resource.backup", service: "resource", label: "Son yedek",
    needs: (f) => (f.backup ? [f.backup] : []),
    run: (facts, { warn }) => {
      const value = facts.backup?.value;
      if (!value) return null;
      const days = value.last_at ? Math.floor((Date.parse(facts.backup!.at) - Date.parse(value.last_at)) / (24 * hour)) : null;
      if (days === null || days > 7) {
        warn(days === null ? "Bu alan adının panelde yedeği yok." : `Son yedek ${days} gün önce.`);
        return null;
      }
      return days === 0 ? "Bugün" : `${days} gün önce`;
    },
  },
];

export const RULE_IDS = RULES.map((rule) => rule.id);

/** Bilinen CDN aralıkları (Cloudflare, https://www.cloudflare.com/ips/ — 2026-12). Eşleşme "olabilir" demektir. */
const CDN4 = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
const CDN6 = /^(2400:cb00|2606:4700|2803:f800|2405:b500|2405:8100|2a06:98c[0-7]|2c0f:f248):/i;
const number4 = (ip: string) => ip.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
export function isCdn(ip: string): boolean {
  if (ip.includes(":")) return CDN6.test(ip);
  const value = number4(ip);
  return CDN4.some((range) => {
    const [base, bits] = range.split("/"), size = 2 ** (32 - Number(bits));
    return Math.floor(value / size) === Math.floor(number4(base) / size);
  });
}

/** Ret yanıtından neden. Yanıt metni sağlayıcıya göre değişir; tanınmayan yanıt olduğu gibi gösterilir. */
export function rejectionKind(reason: string, code: string): { key: string; title: string; action: string; shareable: string; certain: boolean } {
  if (/blocked using|blacklist|block ?list|spamhaus|spamcop|barracuda|poor reputation|S3150|S3140/i.test(reason)) return { key: "blocklist", certain: true, title: "Sunucunun adresi bir engel listesinde", action: "Önce spam gönderen hesabı bulup durdurun, sonra listenin kendi sayfasından çıkarma isteyin.", shareable: "Karşı sunucu, gönderen adresi engel listesinde gördüğü için iletiyi kabul etmedi." };
  if (/SPF|DKIM|DMARC|unauthenticated|authentication (?:check|required)|5\.7\.2[36]/i.test(reason)) return { key: "authentication", certain: true, title: "Alıcı, gönderenin kimliğini doğrulayamadı", action: "SPF, DKIM ve DMARC kayıtlarını tamamlayın.", shareable: "Karşı sunucu, alan adınızın e-posta doğrulama kayıtlarını yeterli bulmadı." };
  if (/user unknown|no such user|does not exist|recipient rejected|5\.1\.1|unknown user|mailbox unavailable/i.test(`${code} ${reason}`)) return { key: "recipient", certain: true, title: "Alıcı adresi bulunamadı", action: "Adresin yazımını kontrol edin.", shareable: "İletinin gönderildiği adres karşı tarafta bulunmuyor." };
  if (/quota|mailbox (?:is )?full|5\.2\.2|over ?quota/i.test(`${code} ${reason}`)) return { key: "recipient-full", certain: true, title: "Alıcının kutusu dolu", action: "Alıcıya başka bir yoldan haber verin.", shareable: "Alıcının posta kutusu dolu." };
  if (/spam|content|policy|5\.7\.1/i.test(`${code} ${reason}`)) return { key: "policy", certain: false, title: "Alıcı sunucu iletiyi kurallarına aykırı buldu", action: "Ret yanıtındaki bağlantıyı açın; içerik, gönderim hızı veya adres itibarı olabilir.", shareable: "Karşı sunucu iletiyi kendi kuralları nedeniyle kabul etmedi." };
  return { key: "other", certain: false, title: "Alıcı sunucu iletileri geri çeviriyor", action: "Ret yanıtını okuyup nedenine göre ilerleyin.", shareable: "Karşı sunucu iletiyi kabul etmedi." };
}

export interface Diagnosis {
  ruleset: string;
  findings: Finding[];
  checks: Check[];
  /** Sitenin bugünkü ayarına uygulanmayan kurallar. */
  inapplicable: string[];
  /** Bulguların açıkladığı belirtiler (ör. http). */
  explained: string[];
}

/** Belirtiye göre bakılan alanlar. Tam kontrolde hepsi. */
export const SYMPTOMS = {
  site_down: { label: "Site açılmıyor", services: ["web", "dns", "ssl", "wordpress", "resource"] },
  ssl: { label: "SSL hatası", services: ["ssl", "dns", "web"] },
  mail_in: { label: "Mail alamıyorum", services: ["mail", "dns", "resource"] },
  mail_out: { label: "Mail gönderemiyorum", services: ["mail", "dns", "resource"] },
  slow: { label: "Site yavaş", services: ["web", "wordpress", "resource"] },
  wordpress: { label: "WordPress sorunu", services: ["wordpress", "web", "resource"] },
  full: { label: "Tam kontrol", services: ["web", "ssl", "dns", "mail", "wordpress", "resource"] },
} as const satisfies Record<string, { label: string; services: Service[] }>;
export type Symptom = keyof typeof SYMPTOMS;

const RANK = { critical: 0, warning: 1, info: 2 };
export function evaluate(facts: Facts, symptom: Symptom = "full"): Diagnosis {
  const services: readonly Service[] = SYMPTOMS[symptom].services;
  const explained = new Set<string>(), findings: Finding[] = [], checks: Check[] = [], inapplicable: string[] = [];
  for (const rule of RULES) {
    if (!services.includes(rule.service)) continue;
    const needs = rule.needs(facts);
    const from = needs.find((item) => item);
    const base = { key: rule.id, service: rule.service, label: rule.label, at: from?.at ?? null, source: from?.source ?? "", vantage: from?.vantage ?? "" };
    const absent = needs.find((item) => !item || item.value === null);
    if (needs.length && (absent || needs.some((item) => !item))) {
      // Ölçülemeyen kontrol sağlıklı sayılmaz; açıkça söylenir.
      checks.push({ ...base, state: "unknown", detail: `Kontrol edilemedi: ${absent?.reason ?? "ölçüm yapılmadı"}` });
      continue;
    }
    const notes: Array<[CheckState, string]> = [];
    const result = rule.run(facts, { explained, explain: (...symptoms) => symptoms.forEach((item) => explained.add(item)), warn: (detail) => notes.push(["warning", detail]), unknown: (detail) => notes.push(["unknown", detail]) });
    if (Array.isArray(result)) {
      findings.push(...result.map((finding) => ({ ...finding, check: rule.id })));
      const worst = result.some((finding) => finding.severity !== "info");
      if (result.length) checks.push({ ...base, state: worst ? "problem" : "info", detail: result.map((finding) => finding.title).join("; ") });
    } else if (result === undefined) inapplicable.push(rule.id);
    else if (result !== null) checks.push({ ...base, state: "ok", detail: result });
    for (const [state, detail] of notes) checks.push({ ...base, state, detail });
  }
  findings.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  return { ruleset: RULESET, findings, checks, inapplicable, explained: [...explained] };
}

/**
 * Bu turda bulunmayan olay gerçekten düzeldi mi? "Bulgu yok" yetmez: kontrol yeniden ölçülmüş ve
 * ölçüm eksiksiz olmalı. Kural artık uygulanmıyorsa (site PHP'den statiğe geçti) olay da biter.
 */
export function recovered(diagnosis: Diagnosis, check: string): string | null {
  if (diagnosis.inapplicable.includes(check)) return "Bu kontrol sitenin bugünkü ayarına uygulanmıyor.";
  const own = diagnosis.checks.filter((item) => item.key === check);
  if (own.some((item) => item.state === "unknown")) return null;
  const well = own.find((item) => item.state === "ok");
  if (own.length) return well ? `Yeni ölçüm sağlıklı: ${well.detail}` : "Yeni ölçümde bu neden görülmedi.";
  // Kural susmuşsa siteye bakılır: ana sayfa açılıyorsa siteyi düşüren neden kalkmıştır.
  const page = diagnosis.checks.find((item) => item.key === "web.http");
  return /^(web|wordpress)\./.test(check) && page?.state === "ok" ? `Site yeniden açılıyor: ${page.detail}` : null;
}

export type { SiteFacts };
