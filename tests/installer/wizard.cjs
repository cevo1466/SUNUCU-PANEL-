#!/usr/bin/env node
/*
  Kurulum sihirbazı uçtan uca: gerçek arayüz, web ve yardımcı süreç; sahte sunucu (fake_host.py).
  NODE_PATH içinde playwright gerekir.  Ekran görüntüleri: SHOTS=<dizin>
*/
const { chromium } = require("playwright");
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const FAKE = path.join(__dirname, "fake_host.py");
const PORT = Number(process.env.PORT || 18484);
const BASE = `http://127.0.0.1:${PORT}`;
const SIZES = [[1920, 1080], [1440, 900], [1366, 768], [1024, 768], [390, 844]];
const shots = process.env.SHOTS;
let passed = 0, failed = 0;
const ok = (name, value, note = "") => { if (value) passed += 1; else failed += 1; console.log(`${value ? "✓" : "✗"} ${name}${value ? "" : ` — ${note}`}`); };
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const processes = new Set();

/** Tek sahte sunucu: kendi durum dizini ve servis süreci. */
class Host {
  constructor(env = {}) {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "sihirbaz-"));
    this.env = { ...process.env, STUDIO_INSTALLER_STATE: `${this.dir}/state`, STUDIO_INSTALLER_RUN: `${this.dir}/run`, ...env };
  }
  async start() {
    this.process = spawn("python3", [FAKE, "serve", String(PORT)], { env: this.env, stdio: ["ignore", "ignore", "pipe"] });
    processes.add(this.process);
    this.errors = "";
    this.process.stderr.on("data", (data) => { this.errors += data; });
    this.exited = new Promise((resolve) => { this.process.once("exit", resolve); });
    for (let i = 0; i < 50; i += 1) {
      try { if (this.code()) return this; } catch { /* daha açılmadı */ }
      await sleep(100);
    }
    throw new Error(`servis açılmadı: ${this.errors}`);
  }
  code() { return execFileSync("python3", [FAKE, "code"], { env: this.env }).toString().trim(); }
  state() { return JSON.parse(fs.readFileSync(`${this.dir}/state/state.json`, "utf8")); }
  async stop() { this.process.kill(); await this.exited; }
  files() { return execFileSync("sh", ["-c", `find ${this.dir} -type f -exec cat {} +`]).toString(); }
}

let browser;
async function tab(options = {}) {
  const context = await browser.newContext({ locale: "tr-TR", viewport: { width: 1440, height: 900 }, colorScheme: "light", ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/Failed to load resource/.test(message.text())) page.problems.push(message.text()); });
  page.on("request", (request) => { if (!request.url().startsWith(BASE) && !/^(data|blob):/.test(request.url())) page.problems.push(`dış istek: ${request.url()}`); });
  return page;
}
const title = (page, text) => page.waitForFunction((wanted) => document.querySelector("h1")?.textContent === wanted, text);
const next = (page) => page.click("#next");
const enter = async (page, host) => { await page.goto(`${BASE}/#k=${host.code()}&p=8485`); };

/** Aynı adımı bütün boyut ve temalarda denetler. */
async function survey(page, name) {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (wide > 0) ok(`${name} ${width}x${height} ${theme} yatay taşma yok`, false, `${wide}px`);
      if (shots) await page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
}

async function toServer(page) {
  await page.waitForSelector(".nameplate");
  await next(page);
  await page.waitForSelector(".facts");
  await next(page);
  await title(page, "Sunucu ayarları");
}

async function toSummary(page, password) {
  await toServer(page);
  await next(page);
  await title(page, "Alan adı ve DNS");
  await next(page);
  await title(page, "Yönetici hesabı");
  await page.fill("#admin_email", "yonetici@firmaniz.com");
  await page.fill("#admin_password", password);
  await page.fill("#password_again", password);
  await next(page);
  await title(page, "Kurulum profili");
  await next(page);
  await title(page, "Güvenlik");
  await next(page);
  await title(page, "Kurulum özeti");
}

const PASSWORD = "Uzun-Deneme-Parolasi-4417";

async function fullWalk() {
  console.log("» Baştan sona kurulum");
  const host = await new Host({ FAKE_STEP: "0.6" }).start();
  const page = await tab();
  await page.goto(BASE);
  await page.waitForSelector("#code");
  await survey(page, "00-giris");
  await page.fill("#code", "YANLIS-KOD");
  await page.click("button[type=submit]");
  ok("yanlış kod açıklanıyor", (await page.locator("#code-error").textContent()).includes("Kod yanlış"));
  await enter(page, host);
  await page.waitForSelector(".nameplate");
  ok("kod adres çubuğundan silindi", page.url() === `${BASE}/`, page.url());
  ok("hangi sunucu olduğu görünüyor", (await page.locator(".nameplate").textContent()).includes("203.0.113.10"));
  ok("başlıkta ve menüde Katvo görünüyor", (await page.title()).endsWith(" | Katvo") && (await page.locator(".brand img").getAttribute("alt")) === "Katvo");
  ok("yerleşik simge yükleniyor", await page.locator(".brand img").evaluate(async (img) => { await img.decode(); return img.naturalWidth > 0; }));
  await survey(page, "01-hosgeldiniz");
  await page.click("text=English");
  await title(page, "Let’s install Katvo");
  await page.click("text=Türkçe");
  await title(page, "Katvo’yu kuralım");
  await next(page);
  await page.waitForSelector(".facts");
  await survey(page, "02-gereksinimler");
  await next(page);

  await title(page, "Sunucu ayarları");
  ok("kurulumdaki varsayılan ad Katvo", (await page.inputValue("#panel_name")) === "Katvo");
  await page.fill("#public_ip", "198.51.100.9");
  await next(page);
  await page.waitForSelector("#public_ip[aria-invalid=true]");
  ok("sunucuda olmayan IP kabul edilmiyor", (await page.evaluate(() => document.activeElement.id)) === "public_ip");
  await page.fill("#public_ip", "203.0.113.10");
  await page.click("summary");
  await survey(page, "03-sunucu");
  await next(page);

  await title(page, "Alan adı ve DNS");
  await page.click("text=Alan adım var");
  await next(page);
  await page.waitForSelector("#domain[aria-invalid=true]");
  ok("alan adı boşken alan adsız kuruluma geçilmiyor", true);
  await page.fill("#domain", "https://www.Firmaniz.com/iletisim");
  await page.click("text=Kayıtları denetle");
  await page.waitForSelector("#records table");
  ok("yapıştırılan adres alan adına indirgendi", (await page.inputValue("#domain")) === "firmaniz.com");
  ok("eksik ve farklı kayıtlar ayrı", (await page.locator("#records").textContent()).match(/Farklı[\s\S]*Eksik/) !== null);
  await survey(page, "04-dns");
  await next(page);

  await title(page, "Yönetici hesabı");
  await page.fill("#admin_email", "yonetici@firmaniz.com");
  await page.fill("#admin_password", "12345678");
  await page.fill("#password_again", "123");
  await next(page);
  await page.waitForSelector("#admin_password[aria-invalid=true]");
  ok("zayıf ve eşleşmeyen parola durduruldu", (await page.locator(".error").count()) === 2);
  await page.click("button:has-text(\"Güçlü parola üret\")");
  await page.waitForFunction(() => document.querySelector(".meter")?.dataset.level === "2");
  const password = await page.inputValue("#admin_password");
  await page.click("text=Şimdi kur");
  await page.waitForSelector("#totp");
  await survey(page, "05-yonetici");
  const secret = (await page.locator(".qr .hint .mono").textContent()).replaceAll(" ", "");
  await page.fill("#totp", "000000");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#totp-problem .error");
  await page.fill("#totp", totp(secret));
  await page.keyboard.press("Enter");
  await page.waitForSelector(".codes");
  const recovery = await page.locator(".codes li").first().textContent();
  ok("iki adımlı giriş kodla doğrulandı", (await page.locator(".codes li").count()) >= 8);
  await next(page);

  await title(page, "Kurulum profili");
  await page.click("text=Tam kurulum");
  await survey(page, "06-servisler");
  await next(page);
  await title(page, "Güvenlik");
  ok("Güvenlik Merkezi ve Fail2ban seçili gelir", (await page.isChecked('[name="security"]')) && (await page.isChecked('[name="fail2ban"]')));
  await page.uncheck('[name="security"]');
  ok("servis olmadan Fail2ban seçilemez", (await page.isDisabled('[name="fail2ban"]')) && !(await page.isChecked('[name="fail2ban"]')));
  await page.check('[name="security"]');
  ok("servis geri seçilince Fail2ban tercihi korunur", await page.isChecked('[name="fail2ban"]'));
  await survey(page, "07-guvenlik");
  await next(page);
  await title(page, "Kurulum özeti");
  const summary = await page.locator("main").textContent();
  ok("özette parola ve anahtar yok", !summary.includes(password) && !summary.includes(secret));
  ok("başlatmadan önce durum dosyası yok", !fs.existsSync(`${host.dir}/state/state.json`));
  await survey(page, "08-ozet");
  await next(page);

  await title(page, "Katvo kuruluyor");
  await page.waitForFunction(() => document.querySelectorAll('.stages [data-status="done"]').length >= 2);
  await page.click("text=Teknik günlüğü göster");
  await page.waitForFunction(() => document.getElementById("run-log")?.textContent.includes("sahte"));
  await survey(page, "09-kurulum");
  ok("günlükte parola gizli", !(await page.locator("#run-log").textContent()).includes(password));
  const again = await page.evaluate(async () => {
    const send = (op, data) => fetch(`/api/${op}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Installer-Token": sessionStorage.getItem("sp-installer-token") }, body: JSON.stringify(data) }).then((r) => r.json());
    const { draft } = await send("bootstrap", {});
    return [await send("start", { config: draft, admin_password: "Baska-Bir-Parola-9981" }), await send("finish", {})];
  });
  ok("ikinci kurulum başlatılamıyor", again[0].error === "already_started", JSON.stringify(again[0]));
  ok("kurulum sürerken servis kapatılamıyor", again[1].error === "still_running", JSON.stringify(again[1]));
  await page.reload();
  await title(page, "Katvo kuruluyor");
  ok("sayfa yenilenince kurulum ekranı geri geliyor", true);

  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Katvo hazır", null, { timeout: 40_000 });
  await page.waitForSelector("table");
  await survey(page, "10-tamamlandi");
  const files = host.files();
  ok("parola, 2FA anahtarı ve kurtarma kodu diskte kalmadı", ![password, secret, recovery].some((value) => files.includes(value)));
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]));
  ok("tarayıcı depolamasında parola yok", !stored.includes(password) && !stored.includes(secret));
  const link = await page.getAttribute("a.btn.primary", "href");
  ok("HTTPS yokken panel tünelden açılıyor", link === "http://127.0.0.1:8485/login", link);
  const [report] = await Promise.all([page.waitForEvent("download"), page.click("text=Kurulum raporunu indir")]);
  const text = fs.readFileSync(await report.path(), "utf8");
  ok("rapor sırsız ve dolu", text.includes("panel.firmaniz.com") && ![password, secret, recovery].some((value) => text.includes(value)));
  await page.click("text=Kurulum servisini kapat");
  await title(page, "Kurulum servisi kapandı");
  const exit = await Promise.race([host.exited, sleep(8000).then(() => "açık")]);
  ok("servis kendini kapattı", exit === 0, String(exit));
  ok("bağlantı noktası kapalı", await fetch(BASE).then(() => false, () => true));
  ok("sayfa hatası ve dış istek yok", page.problems.length === 0, page.problems.join(" | "));
  await page.context().close();
}

async function interruptions() {
  console.log("» Yenileme, hata, kopma ve yarım kalma");
  const host = await new Host({ FAKE_STEP: "0.5", FAKE_FAIL: "docker" }).start();
  let page = await tab();
  await enter(page, host);
  await toServer(page);
  await page.fill("#panel_name", "Deneme Paneli");
  await page.waitForTimeout(700);
  await page.reload();
  await title(page, "Sunucu ayarları");
  ok("yenilemede adım ve seçimler korundu", (await page.inputValue("#panel_name")) === "Deneme Paneli");
  await page.click(".unit >> nth=0");
  await toSummary(page, PASSWORD);
  await page.reload();
  await title(page, "Kurulum özeti");
  ok("yenilemeden sonra parola yeniden isteniyor", await page.isVisible("#admin_password"));
  await page.fill("#admin_password", PASSWORD);
  await page.fill("#password_again", PASSWORD);
  await next(page);
  await title(page, "Katvo kuruluyor");
  await page.waitForSelector('#run-problem [data-tone="fail"]');
  const problem = await page.locator("#run-problem").textContent();
  ok("başarısız adım nedeniyle gösteriliyor", problem.includes("Docker hazırlanıyor") && problem.includes("ağ bağlantısı"), problem);
  if (shots) await page.screenshot({ path: `${shots}/12-hata.png` });
  await page.click("text=Bu adımı yeniden dene");
  await page.waitForFunction(() => document.querySelectorAll('.stages [data-status="done"]').length >= 4);
  ok("yeniden denemede kaldığı adımdan sürdü", true);

  await host.stop();
  const at = host.state().steps.filter((step) => step.status === "done").length;
  await page.waitForFunction(() => document.getElementById("run-problem")?.textContent.includes("bağlantı koptu"), null, { timeout: 15_000 });
  await sleep(1500);
  ok("servis kapanınca kurulum sürüyor", host.state().steps.filter((step) => step.status === "done").length > at);
  await host.start();
  await page.waitForSelector("#code", { timeout: 15_000 });
  ok("yeni servis eski oturumu kabul etmiyor", (await page.locator(".notice").textContent()).includes("Oturum kapandı"));
  await page.context().close();
  page = await tab();
  await enter(page, host);
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Katvo hazır", null, { timeout: 30_000 });
  ok("başka tarayıcıdan yeni kodla devam edildi", true);
  await host.stop();
  await page.context().close();
}

async function lostPassword() {
  console.log("» Sunucu yeniden başlarsa");
  const host = await new Host({ FAKE_STEP: "0.4" }).start();
  const page = await tab();
  await enter(page, host);
  await toSummary(page, PASSWORD);
  await next(page);
  await page.waitForFunction(() => document.querySelectorAll('.stages [data-status="done"]').length >= 3);
  const engine = execFileSync("sh", ["-c", `for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline 2>/dev/null | grep -q 'fake_host.py engine' && grep -qz 'STATE=${host.dir}/' $p/environ && basename $p; done; true`]).toString().trim();
  process.kill(Number(engine), "SIGKILL");
  fs.rmSync(`${host.dir}/run/secrets.json`);
  await page.waitForFunction(() => document.getElementById("run-problem")?.textContent.includes("yarıda kesildi"), null, { timeout: 25_000 });
  ok("ölen motor yarıda kesildi diye görünüyor", true);
  await page.click("text=Kaldığı yerden sürdür");
  await page.waitForSelector("#admin_password", { timeout: 20_000 });
  ok("kaybolan parola formla isteniyor", true);
  await page.fill("#admin_password", PASSWORD);
  await page.fill("#password_again", PASSWORD);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Katvo hazır", null, { timeout: 30_000 });
  ok("kurulum tamamlandı", host.state().status === "done");
  await host.stop();
  await page.context().close();
}

async function limits() {
  console.log("» Uygun olmayan sunucu ve var olan kurulum");
  let host = await new Host({ FAKE_WEAK: "1" }).start();
  let page = await tab();
  await enter(page, host);
  await toServer(page);
  await next(page);
  await next(page);
  await title(page, "Yönetici hesabı");
  await page.fill("#admin_email", "yonetici@firmaniz.com");
  await page.fill("#admin_password", PASSWORD);
  await page.fill("#password_again", PASSWORD);
  await next(page);
  await title(page, "Kurulum profili");
  ok("küçük sunucuda uygulama profili kapalı", (await page.locator('input[name="profile"]:disabled').count()) === 2);
  await host.stop();
  await page.context().close();

  host = await new Host({ FAKE_BUSY: "1" }).start();
  page = await tab();
  await enter(page, host);
  await page.waitForSelector(".nameplate");
  await next(page);
  await page.waitForSelector(".facts");
  const text = await page.locator("main").textContent();
  ok("port çakışması servisiyle görünüyor ve ilerlenemiyor", text.includes("25/tcp (exim4)") && await page.isDisabled("#next"));
  await host.stop();
  await page.context().close();

  host = new Host();
  fs.mkdirSync(`${host.dir}/state`, { recursive: true });
  fs.writeFileSync(`${host.dir}/state/fake.env`, "PANEL_DISPLAY_NAME=Eski Panel\nPANEL_CONTAINER_NAME=core-panel\nPANEL_HOSTNAME=panel.firmaniz.com\nSERVER_PUBLIC_IP=203.0.113.10\nSESSION_SECRET=cok-gizli-deger\n");
  await host.start();
  page = await tab();
  await enter(page, host);
  await title(page, "Bu sunucuda Katvo zaten kurulu");
  ok("kurulu panelin özel adı korunuyor", (await page.locator("main").textContent()).includes("Eski Panel"));
  await survey(page, "13-kurulu");
  const refused = await page.evaluate(async () => (await fetch("/api/start", { method: "POST", headers: { "Content-Type": "application/json", "X-Installer-Token": sessionStorage.getItem("sp-installer-token") },
    body: JSON.stringify({ config: { public_ip: "203.0.113.10", admin_email: "a@firmaniz.com" }, admin_password: "Uzun-Deneme-Parolasi-4417" }) })).json());
  ok("kurulu panelin üstüne kurulum başlatılamıyor", refused.error === "already_installed", JSON.stringify(refused));
  ok("ayar dosyasındaki sır sayfaya gelmiyor", !(await page.content()).includes("cok-gizli-deger"));
  await page.click("button:text-is('Güncelle')");
  await title(page, "Güncelleme tamamlandı");
  ok("güncelleme aynı ekranda izleniyor", true);
  await host.stop();
  ok("sayfa hatası yok", page.problems.length === 0, page.problems.join(" | "));
  await page.context().close();
}

function totp(secret) {
  const crypto = require("crypto");
  const bits = [...secret].map((char) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = crypto.createHmac("sha1", key).update(counter).digest();
  const at = hash[19] & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  browser = await chromium.launch();
  const all = { fullWalk, interruptions, lostPassword, limits };
  const wanted = process.argv.slice(2);
  for (const [name, run] of Object.entries(all)) {
    if (wanted.length && !wanted.includes(name)) continue;
    try { await run(); } catch (error) {
      ok(name, false, String(error.stack).slice(0, 600));
      const [page] = browser.contexts().flatMap((context) => context.pages()).slice(-1);
      if (page && shots) await page.screenshot({ path: `${shots}/hata-${name}.png`, fullPage: true }).catch(() => {});
      break;
    }
  }
  await browser.close();
  for (const process of processes) process.kill();
  console.log(`\nsihirbaz: ${passed} geçti, ${failed} kaldı`);
  process.exit(failed ? 1 : 0);
})();
