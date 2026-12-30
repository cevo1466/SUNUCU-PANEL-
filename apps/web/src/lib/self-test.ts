/**
 * apps/web — saf mantık self-test'i.
 *
 * NEDEN VAR: bu paketin doğrulaması uzun süre yalnızca `build + lint` idi.
 * İkisi de TİPLERİ denetler, MANTIĞI denetlemez. Yükleme ilerlemesi bunun
 * bedelini ödedi: `overallUploadedBytes`'ın yaptığı iş tip olarak kusursuz
 * (number girer, number çıkar) ama HESABI yanlıştı ve çubuk gerçek transferin
 * %8'inde %100 gösteriyordu. Derleme de lint de bunu göremezdi.
 *
 * Kapsam bilinçli olarak dar: DOM ve React gerektirmeyen, sessizce yanlış
 * cevap verebilen saf fonksiyonlar. Bileşen testi için ayrı bir koşucu
 * (jsdom/vitest) gerekir; o bağımlılık bu konteynerde bilerek eklenmedi.
 *
 * Çalıştırma: npm test --workspace=apps/web
 */

import assert from "node:assert/strict";
import { overallUploadedBytes } from "./upload.js";
import { formatBytes, formatBytesPerSecond, formatDuration } from "./format.js";
import { readFileSync } from "node:fs";
import { panelUpdateView } from "./panel-update.js";
import type { PanelUpdateInfo } from "./api.js";
import { activeNavHref, isNavItemVisible, NAV_GROUPS, NAV_ITEMS, type Viewer } from "./nav.js";
import { explainSmtp, filterDeliveries, filterQueue, type Delivery, type QueuedMessage } from "./mail-server.js";
import { periodText, portAccess, ruleDiff, type FirewallStatus } from "./security.js";
import { loadEnglish, translate } from "./i18n/index.js";
import { filterModules, needsAttention, type ModuleItem } from "./modules.js";
import { installedPanelName, passwordProblem } from "@studio-panel/shared";
import { brandIcon, hasProductLogo } from "./branding.js";

let failures = 0;
function test(name: string, run: () => void): void {
  try {
    run();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${(err as Error).message}`);
  }
}

test("Katvo ilk kurulum ve eski varsayılan ad için kullanılır", () => {
  assert.equal(installedPanelName(), "Katvo");
  assert.equal(installedPanelName(""), "Katvo");
  assert.equal(installedPanelName("Studio Panel"), "Katvo");
  assert.equal(installedPanelName("Eko Panel"), "Eko Panel");
  assert.equal(installedPanelName("Deneme Paneli"), "Deneme Paneli");
});

test("özel marka ve yüklenen logo/favicon menüde ve sekmede önceliklidir", () => {
  const custom = { name: "Eko Panel", logo_url: null };
  const builtin = { name: "Katvo", logo_url: null };
  assert.equal(hasProductLogo(custom), false);
  assert.equal(brandIcon(custom), null);
  assert.match(brandIcon(builtin) ?? "", /^data:image\/svg\+xml,/);
  const logo_url = "/api/branding/logo?v=5";
  const favicon_url = "/api/branding/favicon?v=9";
  for (const brand of [custom, builtin]) {
    assert.equal(hasProductLogo({ ...brand, logo_url }), false);
    assert.equal(brandIcon({ ...brand, logo_url }), logo_url);
    assert.equal(brandIcon({ ...brand, logo_url, favicon_url }), favicon_url);
  }
});

console.log("— yükleme ilerlemesi (overallUploadedBytes)");

test("tek dosya, yarısı gitmiş → yarısı raporlanır", () => {
  const loaded = overallUploadedBytes({
    completedFileBytes: 0,
    batchFileBytes: 1000,
    batchLoaded: 600,
    batchTotal: 1200, // gövde, dosyadan büyük (multipart zarfı)
    totalFileBytes: 1000,
  });
  assert.equal(loaded, 500);
});

test("multipart ek yükü yüzdeyi ŞİŞİRMEZ (gerçek ölçüm: 300 küçük dosya)", () => {
  // Ölçülen değerler: dosyaların toplamı 7090 bayt, gerçek gövde 83930 bayt.
  // Eski mantık `loaded`'ı doğrudan dosya baytıyla karşılaştırdığı için
  // gövdenin %10'unda çubuk çoktan %100'e ulaşmıştı.
  const totalFileBytes = 7090;
  const batchTotal = 83930;
  const loadedAtTenPercent = overallUploadedBytes({
    completedFileBytes: 0,
    batchFileBytes: totalFileBytes,
    batchLoaded: Math.round(batchTotal * 0.1),
    batchTotal,
    totalFileBytes,
  });
  const percent = (loadedAtTenPercent / totalFileBytes) * 100;
  assert.ok(
    percent > 8 && percent < 12,
    `gövdenin %10'unda çubuk ~%10 olmalı, %${percent.toFixed(1)} çıktı`,
  );
});

test("paket sınırında birim karışmaz (biten paket + süren paket)", () => {
  // 3 paket, her biri 1000 dosya baytı. İlk ikisi bitmiş, üçüncü yarıda.
  const loaded = overallUploadedBytes({
    completedFileBytes: 2000,
    batchFileBytes: 1000,
    batchLoaded: 5000,
    batchTotal: 10000,
    totalFileBytes: 3000,
  });
  assert.equal(loaded, 2500);
});

test("toplamı ASLA aşmaz (zarf payı büyük olsa bile)", () => {
  const loaded = overallUploadedBytes({
    completedFileBytes: 0,
    batchFileBytes: 100,
    batchLoaded: 99999,
    batchTotal: 1000,
    totalFileBytes: 100,
  });
  assert.equal(loaded, 100);
});

test("batchTotal bilinmiyorsa uydurma ilerleme gösterilmez", () => {
  // lengthComputable=false durumunda tarayıcı toplamı bildirmez.
  const loaded = overallUploadedBytes({
    completedFileBytes: 700,
    batchFileBytes: 300,
    batchLoaded: 0,
    batchTotal: 0,
    totalFileBytes: 1000,
  });
  assert.equal(loaded, 700, "biten iş korunmalı, süren pakete 0 pay verilmeli");
});

console.log("— biçimlendirme");

test("formatDuration saniyeyi okunur birime çevirir", () => {
  assert.equal(formatDuration(45), "45 sn");
  assert.equal(formatDuration(150), "2 dk 30 sn");
  assert.equal(formatDuration(120), "2 dk");
  assert.equal(formatDuration(3600), "1 sa");
  assert.equal(formatDuration(5400), "1 sa 30 dk");
});

test("belirsiz süre/hız uydurulmaz", () => {
  assert.equal(formatDuration(Number.NaN), "—");
  assert.equal(formatDuration(-1), "—");
  assert.equal(formatBytesPerSecond(0), "—");
  assert.equal(formatBytesPerSecond(Number.NaN), "—");
});

test("formatBytes birim atlar", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1024), "1,0 KB");
  assert.equal(formatBytes(314572800), "300,0 MB");
});

// --- Diyalog odagi: efekt YALNIZCA `open`'a bagli olmali ---
//
// GERCEK ARIZA (2026-09-02, kullanici bildirdi): "e-posta hesabi olustururken
// istedigim sifreyi belirleyemiyorum, beni surekli sekme degistirtiyor".
// Modal'in efekt bagimliligi `[open, handleKeyDown]`di; `handleKeyDown`
// useCallback ve bagimliligi `onClose`, cagiran taraf ise her yerde satir ici
// ok fonksiyonu veriyor. Satir ici fonksiyon her render'da yeni kimliktir, yani
// efekt her render'da yeniden calisiyordu — diyalogdaki bir alana her harf
// yazildiginda odak once diyalog disina, sonra ILK alana ziplıyordu. Parola
// yazmak imkansizdi ve panelin BUTUN diyaloglarini etkiliyordu.
//
// Burada DOM yok; kaynak metni denetleniyor (kabuk script'lerinde de ayni
// yaklasim kullaniliyor). Zayif bir test degil: hatanin kendisi tam olarak
// bir bagimlilik listesiydi.
test("Modal odak efekti yalnizca `open` degistiginde calisir", () => {
  const source = readFileSync(
    new URL("../components/ui/Modal.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    /\}, \[open\]\);/.test(source),
    "Modal'in odak efekti `[open]` bagimliligiyla bitmeli",
  );
  assert.ok(
    !/\}, \[open, handleKeyDown\]\);/.test(source),
    "efekt handleKeyDown'a baglanirsa her render'da odak calinir",
  );
  assert.ok(
    source.includes("keyHandlerRef"),
    "klavye isleyicisi ref uzerinden okunmali ki efekt yeniden calismasin",
  );
});

// --- Parola politikasi: kullanilabilir AMA zayif degil ---
//
// Kullanici (2026-09-02): "bu kadar kati olma, mesela Ornek135. yapacak kadar
// efektif olsun". 12 karakter dayatmasi makul parolalari reddediyor ve
// pratikte insanlari parolayi bos birakip uretilen rastgele diziyi bir yere
// yapistirmaya itiyordu. Kural artik UZUNLUK YA DA CESITLILIK istiyor.
test("parola kurali makul parolayi kabul, zayifi reddeder", () => {
  // Kullanicinin ornegi ve yakin varyantlari gecmeli.
  for (const kabul of ["Ornek135.", "Ornek135", "Parolam2026", "kirmizi at mavi deniz"]) {
    assert.equal(passwordProblem(kabul), null, `${kabul} kabul edilmeliydi`);
  }
  // Cesitlilik yoksa ve kisaysa gecmemeli.
  for (const red of ["ornek135", "12345678", "ORNEK135"]) {
    assert.ok(passwordProblem(red), `${red} reddedilmeliydi`);
  }
  // 8 karakterin altinda hicbir sey gecmez: bu kutular internete acik.
  assert.ok(passwordProblem("Ab1."));
  assert.ok(passwordProblem("Ornek1"));
  // Sebep ayirt edilmeli — kullanici neyi duzeltecegini bilmeli.
  assert.match(passwordProblem("Ornek1") ?? "", /en az 8 karakter/);
  assert.match(passwordProblem("ornek135") ?? "", /en az 3/);
});

// --- Panel guncellemesi: panel kapanirken hata gosterilmemeli ---
test("guncelleme ekrani kapanan paneli hata sanmaz, gercek hatayi gizlemez", () => {
  const info = (state: "idle" | "updating", patch: Partial<PanelUpdateInfo> = {}): PanelUpdateInfo => ({
    available: true,
    pending: false,
    status: {
      state,
      step: state === "updating" ? "Veritabanlari yedekleniyor" : null,
      current: { version: "v1.0.0", commit: "abc" },
      latest: null,
      update_available: false,
      maintenance: false,
      infra: null,
      checked_at: null,
      check_error: null,
      last_update: null,
    },
    ...patch,
  });
  assert.equal(panelUpdateView(null, false).kind, "loading");
  assert.equal(panelUpdateView(null, true).kind, "error");
  assert.equal(panelUpdateView(info("idle"), true).kind, "error");
  assert.equal(panelUpdateView(info("updating"), true).kind, "restarting");
  assert.equal(panelUpdateView(info("idle", { pending: true }), true).kind, "restarting");
  assert.deepEqual(panelUpdateView(info("updating"), false), { kind: "busy", label: "Veritabanlari yedekleniyor" });
  assert.equal(panelUpdateView(info("idle", { pending: true }), false).kind, "busy");
  assert.equal(panelUpdateView(info("idle"), false).kind, "ready");
  assert.equal(panelUpdateView({ available: false, pending: false, status: null }, false).kind, "not-installed");
});

console.log("» güvenlik merkezi");
test("portun erişimi: kural, katı kip ve kapalı duvar", () => {
  const status = {
    enabled: true,
    strict: true,
    ssh_ports: ["2222"],
    hosting: [{ protocol: "tcp", port: "30000-30100", label: "FTP veri" }],
    ports: [{ protocol: "tcp", port: "3000-3010", access: "limited" }],
  } as unknown as FirewallStatus;
  assert.equal(portAccess(status, "tcp", 3005).access, "limited");
  assert.equal(portAccess(status, "udp", 3005).access, "closed");
  assert.equal(portAccess(status, "tcp", 2222).access, "open");
  assert.equal(portAccess(status, "tcp", 30050).access, "open");
  assert.equal(portAccess(status, "tcp", 6379).access, "closed");
  assert.equal(portAccess({ ...status, strict: false }, "tcp", 6379).access, "open");
  assert.equal(portAccess({ ...status, enabled: false }, "tcp", 3005).access, "open");
});
test("kural farkı yalnız değişen satırları gösterir", () => {
  const before = "table inet x {\n  chain a {\n    tcp dport 80 accept\n    tcp dport 80 accept\n  }\n}";
  const after = "table inet x {\n  chain a {\n    tcp dport 80 accept\n    tcp dport 81 drop\n  }\n}";
  assert.deepEqual(ruleDiff(before, after), [{ sign: "-", text: "tcp dport 80 accept" }, { sign: "+", text: "tcp dport 81 drop" }]);
});
test("süre metni", () => {
  assert.deepEqual([600, 3600, 5400, 604800].map(periodText), ["10 dakika", "1 saat", "90 dakika", "7 gün"]);
});
test("alt sayfada yalnız kendi menü öğesi işaretlenir", () => {
  const menuOf = (viewer: Viewer) => NAV_GROUPS.flatMap((group) => group.items).filter((item) => isNavItemVisible(item, viewer, true));
  const admin = menuOf({ role: "admin" }), customer = menuOf({ role: "customer" });
  assert.equal(activeNavHref("/security/ssh", admin), "/tools");
  assert.equal(activeNavHref("/mail/queue", admin), "/tools");
  assert.equal(activeNavHref("/account", admin), "/tools");
  assert.equal(activeNavHref("/account", customer), "/account");
  assert.equal(activeNavHref("/domains/12", admin), "/domains");
  assert.equal(activeNavHref("/dns/history", customer), "/dns");
  assert.ok(admin.length <= 17, "yönetici menüsü kaydırmadan sığar");
  assert.ok(!customer.some((item) => ["/tools", "/customers", "/migration"].includes(item.href)));
  // Ekip üyesi yalnız yetkisi olan alanları görür; hesap sahibinin sayfaları kapalıdır.
  const member = NAV_ITEMS.filter((item) => isNavItemVisible(item, { role: "customer", member: { areas: { mail: "read" }, domains: null } }, true)).map((item) => item.href);
  assert.ok(member.includes("/mail") && !member.includes("/files") && !member.includes("/members"));
});
test("SMTP yanıtı en kesin nedenle açıklanır", () => {
  assert.match(explainSmtp("host mx.a.test said: 550 5.1.1 <x@a.test>: User unknown") ?? "", /Alıcı adresi yok/);
  assert.match(explainSmtp("host mx.a.test said: 554 5.7.1 Service unavailable; blocked using zen.spamhaus.org") ?? "", /kara liste/);
  assert.match(explainSmtp("host mx.a.test said: 451 4.7.1 Greylisting in action") ?? "", /gri liste/);
  assert.match(explainSmtp("connect to mx.a.test[192.0.2.1]:25: Connection timed out") ?? "", /25 numaralı/);
  assert.match(explainSmtp("host mx.a.test said: 554 Transaction failed") ?? "", /kalıcı/);
  assert.equal(explainSmtp("mail for a.test loops back"), null);
  assert.equal(explainSmtp(""), null);
});
test("teslimat günlüğünde sorunlular ayrılır", () => {
  const row = (id: string, state: string, direction: Delivery["direction"], sender: string | null = null): Delivery => ({ at: 1, id, direction, sender, recipient: "veli@b.test", size: 1, relay: "", state, code: "", reason: "" });
  const rows = [row("A", "sent", "out", "bilgi@a.test"), row("B", "bounced", "out"), row("C", "rejected", "in"), row("D", "sent", "in")];
  const ids = (...args: [Parameters<typeof filterDeliveries>[1], string]) => filterDeliveries(rows, ...args).map((item) => item.id).join("");
  assert.equal(ids("problem", ""), "BC");
  assert.equal(ids("in", ""), "CD");
  assert.equal(ids("all", "BILGI@a"), "A");
});
test("kuyruk araması adres ve hata metnine bakar", () => {
  const message = (id: string, queue: QueuedMessage["queue"], address: string, reason = ""): QueuedMessage => ({
    id, queue, at: 1, size: 1, sender: "bilgi@a.test", recipients: [{ address, reason }], recipient_count: 1, attempts: 0, next_at: null, expires_at: null, spam: false,
  });
  const all = [message("AAAAAA", "deferred", "ali@b.test", "Connection refused"), message("BBBBBB", "hold", "veli@c.test")];
  assert.deepEqual(filterQueue(all, "all", "REFUSED").map((item) => item.id), ["AAAAAA"]);
  assert.deepEqual(filterQueue(all, "hold", "").map((item) => item.id), ["BBBBBB"]);
  assert.deepEqual(filterQueue(all, "hold", "ali@").map((item) => item.id), []);
});

await_i18n();
async function await_i18n(): Promise<void> {
  await loadEnglish();
  test("İngilizce çeviri: 404, ekip alan listesi ve artımlı yedek", () => {
    assert.equal(translate("404: Sayfa bulunamadı"), "404: Page not found");
    assert.equal(translate("Dosyalar (görür), E-posta (görür)"), "Files (view), Email (view)");
    assert.equal(translate("29 Dec 2026, 09:00 · artımlı"), "29 Dec 2026, 09:00 · incremental");
    assert.equal(translate("29 Dec 2026, 09:00 · artımlı yedeğini indir"), "Download the 29 Dec 2026, 09:00 · incremental backup");
    assert.equal(translate("SQL yükle"), "Load SQL");
    assert.equal(translate("Modül Merkezi"), "Module Center");
    assert.equal(translate("Güvenlik servisini kur"), "Install security service");
  });

  test("Modül Merkezi süzgeçleri ve sol menüde kullanılmayan Windows sayfası olmaması", () => {
    const sample = (id: string, state: ModuleItem["state"], update = false): ModuleItem => ({
      id, name: id, description: id, category: "security", target: "linux-host", target_label: "Linux",
      dependencies: [], required_ram_mb: null, required_disk_mb: null, service_impact: "", manage_href: null,
      installed_version: null, catalog_version: "3.1.0", update_available: update, state, state_detail: null,
      primary_action: null, allowed_actions: [], reauth_actions: [], availability: "available", active_job: null, diagnostics: {},
    });
    const list = [sample("a", "installed_running", true), sample("b", "not_installed"), sample("c", "disconnected")];
    assert.deepEqual(filterModules(list, "installed", "").map((m) => m.id), ["a"]);
    assert.deepEqual(filterModules(list, "installable", "").map((m) => m.id), ["b"]);
    assert.deepEqual(filterModules(list, "updates", "").map((m) => m.id), ["a"]);
    assert.deepEqual(filterModules(list, "attention", "").map((m) => m.id), ["c"]);
    assert.equal(needsAttention(sample("x", "installed_stopped")), true);
    assert.equal(needsAttention(sample("y", "not_installed")), false);
    const leftItems = NAV_GROUPS.flatMap((g) => g.items);
    assert.equal(leftItems.some((item) => /windows|iis|mssql/i.test(item.href + item.label)), false, "Sol menüde kullanılmayan Windows sayfası olmamalı");
  });

  if (failures > 0) {
    console.error(`\n✗ apps/web self-test: ${failures} test kaldı.`);
    process.exit(1);
  }
  console.log("\n✓ apps/web self-test geçti (saf mantık: ilerleme hesabı + biçimlendirme)");
}
