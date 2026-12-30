#!/usr/bin/env node
/*
  Studio Panel v3.0.0 kapsamlı tarayıcı testi.
  4 rol (yönetici, bayi, müşteri, sınırlı ekip üyesi) + girişsiz;
  7 genişlik (320, 360, 390, 768, 1024, 1280, 1440);
  açık ve koyu tema; Türkçe ve İngilizce;
  yatay taşma, konsol/ağ hatası, WCAG 2.2 AA (axe-core), kontrast, klavye/odak,
  uzun Türkçe metin, diyalog, dosya yükleme, prefers-reduced-motion, veri yalıtımı,
  çalışmayan menü düğmesi ve ekran görüntüsü doğrulaması.

  Çalıştırma (tests/regression/ui.sh üzerinden):
    NODE_PATH=... node tests/browser/audit.cjs
*/
const { chromium } = require("playwright");
const AxeBuilder = require("@axe-core/playwright").default;
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const BASE = process.env.BASE_URL || "http://172.30.9.10";
const SHOTS = process.env.UI_SHOTS || "";
const RESULTS = process.env.RESULTS || "";
const SUITE = process.env.SUITE || "ui";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@example.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "Ci-only-Admin-2026";
const TEST_PASSWORD = process.env.TEST_PASSWORD || "Ci-only-Pass-2026";
const D_ATOLYE = process.env.D_ATOLYE || "1";
const ATOLYE_ID = process.env.ATOLYE_ID || "2";

const ALL_WIDTHS = [320, 360, 390, 768, 1024, 1280, 1440];
const ALLOWED_4XX_5XX = [
  { status: 503, match: /\/api\/security\/firewall(\?|$)/ },
  { status: 503, match: /\/api\/security\/ssh(\?|$)/ },
  { status: 403, match: /\/api\/reports(\/|$)/ },
  { status: 403, match: /\/api\/limits(\?|$)/ },
];

let passed = 0;
let failed = 0;
const manifest = { generatedAt: new Date().toISOString(), base: BASE, shots: [] };

function record(kind, name, detail = "") {
  if (kind === "gecti") {
    passed += 1;
    console.log(`✓ ${name}`);
  } else if (kind === "kaldi") {
    failed += 1;
    console.error(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    console.log(`  ${name}`);
  }
  if (RESULTS) {
    const clean = `${name}${detail ? ` — ${detail}` : ""}`.replace(/[\t\r\n]+/g, " ").slice(0, 500);
    fs.appendFileSync(RESULTS, `${SUITE}\t${kind}\t${clean}\n`);
  }
}

const ok = (name, cond, detail = "") => record(cond ? "gecti" : "kaldi", name, cond ? "" : detail);

function isExpectedHttpFailure(url, status) {
  return ALLOWED_4XX_5XX.some((rule) => rule.status === status && rule.match.test(url));
}

function isIgnorableConsole(text, expectedStatuses) {
  if (text.includes("Opener-Policy")) return true;
  if (text.includes("Failed to load resource") && [...expectedStatuses].some((s) => text.includes(`status of ${s}`))) {
    return true;
  }
  return false;
}

async function openContext(browser, { width, height, theme = "light", lang = "tr", reducedMotion = "no-preference", email = null, password = null }) {
  const context = await browser.newContext({
    viewport: { width, height: height || (width < 600 ? 844 : 900) },
    locale: lang === "en" ? "en-GB" : "tr-TR",
    hasTouch: width < 600,
    reducedMotion,
  });
  await context.addInitScript((t) => {
    try { localStorage.setItem("studio-panel:theme", t); } catch {}
    const apply = () => { if (document.documentElement) document.documentElement.dataset.theme = t; };
    apply();
    document.addEventListener("DOMContentLoaded", apply, { once: true });
  }, theme);
  await context.addCookies([{ name: "sp_lang", value: lang, url: BASE }]);
  if (email) {
    const res = await context.request.post(`${BASE}/api/auth/login`, { data: { email, password } });
    if (!res.ok()) throw new Error(`${email} girişi başarısız: HTTP ${res.status()}`);
  }
  const page = await context.newPage();
  const errors = { console: [], page: [], http: [] };
  const expectedStatuses = new Set();
  page.on("response", (res) => {
    const status = res.status();
    if (status < 400) return;
    const url = res.url();
    if (isExpectedHttpFailure(url, status)) {
      expectedStatuses.add(status);
      return;
    }
    errors.http.push(`${status} ${url.replace(BASE, "")}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const txt = msg.text();
      if (!isIgnorableConsole(txt, expectedStatuses)) errors.console.push(txt.slice(0, 240));
    }
  });
  page.on("pageerror", (err) => errors.page.push(err.message.slice(0, 240)));
  return { context, page, errors, clearErrors: () => { errors.console.length = 0; errors.page.length = 0; errors.http.length = 0; expectedStatuses.clear(); } };
}

async function visit(page, route) {
  const res = await page.goto(`${BASE}${route}`, { waitUntil: "load", timeout: 30_000 });
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
  await page.waitForTimeout(300);
  return res ? res.status() : 0;
}

async function checkLayoutAndContrast(page, label) {
  const metrics = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const brightText = [];
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
      if (style.color === "rgb(0, 165, 223)") {
        const directText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
        if (directText) brightText.push(`${el.tagName}.${el.className}: ${el.textContent.trim().slice(0, 40)}`);
      }
    }
    return { overflow, brightText: brightText.slice(0, 5), title: document.title, h1: document.querySelector("h1")?.textContent?.trim() || "" };
  });
  ok(`${label}: yatay taşma yok`, metrics.overflow <= 0, `taşma ${metrics.overflow}px`);
  ok(`${label}: #00a5df metin rengi olarak kullanılmıyor`, metrics.brightText.length === 0, metrics.brightText.join("; "));
  return metrics;
}

async function runAxe(page, label) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const severe = result.violations.filter((v) => v.impact === "critical" || v.impact === "serious" || v.id === "color-contrast");
  const summary = severe.map((v) => `${v.id}(${v.impact}, ${v.nodes.length}): ${v.nodes[0]?.html?.slice(0, 80)}`).join(" | ");
  ok(`${label}: WCAG 2.2 AA ve kontrast (axe)`, severe.length === 0, summary);
}

async function capture(page, name, meta = {}) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  const size = fs.statSync(file).size;
  ok(`ekran görüntüsü geçerli (${name})`, size > 4096, `boyut ${size} bayt`);
  manifest.shots.push({ name, file: `${name}.png`, bytes: size, ...meta });
}

async function main() {
  const browser = await chromium.launch();
  try {
    // 1) Girişsiz ekranlar ve tüm 7 genişlikte taşma + açık/koyu tema + axe
    const publicRoutes = ["/login", "/webmail"];
    for (const width of ALL_WIDTHS) {
      const s = await openContext(browser, { width, theme: "light", lang: "tr" });
      for (const route of publicRoutes) {
        const status = await visit(s.page, route);
        ok(`girişsiz ${route} (${width}px): HTTP 200`, status === 200, `HTTP ${status}`);
        await checkLayoutAndContrast(s.page, `girişsiz ${route} (${width}px)`);
        ok(`girişsiz ${route} (${width}px): konsol/ağ hatası yok`, s.errors.page.length === 0 && s.errors.console.length === 0 && s.errors.http.length === 0, JSON.stringify(s.errors));
        if (width === 1280 || width === 390) await capture(s.page, `public-${route.slice(1)}-${width}-light`, { role: "anon", route, width, theme: "light" });
        s.clearErrors();
      }
      await s.context.close();
    }
    for (const theme of ["light", "dark"]) {
      const s = await openContext(browser, { width: 1280, theme, lang: "tr" });
      for (const route of publicRoutes) {
        await visit(s.page, route);
        await runAxe(s.page, `girişsiz ${route} (1280px, ${theme})`);
        if (theme === "dark") await capture(s.page, `public-${route.slice(1)}-1280-dark`, { role: "anon", route, width: 1280, theme });
      }
      await s.context.close();
    }

    // 2) Yönetici: 7 genişlikte temel ekranlar + uzun Türkçe adlar + 1280/390 tam ekran taraması
    const responsiveRoutes = [
      "/dashboard",
      "/domains",
      `/domains/${D_ATOLYE}`,
      `/domains/${D_ATOLYE}?tab=dns`,
      `/domains/${D_ATOLYE}?tab=mail`,
      "/customers",
      "/backups",
      "/diagnosis",
    ];
    for (const width of ALL_WIDTHS) {
      const s = await openContext(browser, { width, theme: "light", lang: "tr", email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      for (const route of responsiveRoutes) {
        const status = await visit(s.page, route);
        ok(`yönetici ${route} (${width}px): HTTP 200`, status === 200, `HTTP ${status}`);
        await checkLayoutAndContrast(s.page, `yönetici ${route} (${width}px)`);
        ok(`yönetici ${route} (${width}px): konsol/ağ hatası yok`, s.errors.page.length === 0 && s.errors.console.length === 0 && s.errors.http.length === 0, JSON.stringify(s.errors));
        if ((width === 320 || width === 390 || width === 768 || width === 1280 || width === 1440) && (route === "/dashboard" || route === "/domains" || route === `/domains/${D_ATOLYE}`)) {
          const slug = route === `/domains/${D_ATOLYE}` ? "domain-detail" : route.slice(1);
          await capture(s.page, `admin-${slug}-${width}-light`, { role: "admin", route, width, theme: "light" });
        }
        s.clearErrors();
      }
      await s.context.close();
    }

    const adminAllRoutes = [
      "/dashboard", "/domains", `/domains/${D_ATOLYE}`, `/domains/${D_ATOLYE}?tab=web`, `/domains/${D_ATOLYE}?tab=dns`,
      `/domains/${D_ATOLYE}?tab=mail`, `/domains/${D_ATOLYE}?tab=databases`, `/domains/${D_ATOLYE}?tab=files`,
      `/domains/${D_ATOLYE}?tab=ssl`, `/domains/${D_ATOLYE}?tab=backups`, `/domains/${D_ATOLYE}?tab=diagnosis`,
      `/domains/${D_ATOLYE}?tab=ftp`, `/domains/${D_ATOLYE}?tab=cron`,
      "/mail", "/wordpress", "/diagnosis", "/backups", "/migration",
      "/customers", `/customers/${ATOLYE_ID}`, "/plans", "/subscriptions", "/reports",
      "/tools", "/tools/modules", "/apps/new", "/license", "/security", "/security/ssh", "/server", "/settings", "/account",
    ];
    for (const width of [1280, 390]) {
      const s = await openContext(browser, { width, theme: "light", lang: "tr", email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      for (const route of adminAllRoutes) {
        if (responsiveRoutes.includes(route)) continue;
        const status = await visit(s.page, route);
        ok(`yönetici ${route} (${width}px): HTTP 200`, status === 200, `HTTP ${status}`);
        await checkLayoutAndContrast(s.page, `yönetici ${route} (${width}px)`);
        ok(`yönetici ${route} (${width}px): konsol/ağ hatası yok`, s.errors.page.length === 0 && s.errors.console.length === 0 && s.errors.http.length === 0, JSON.stringify(s.errors));
        if (route === "/tools/modules" || route === "/security/ssh" || route === "/apps/new") {
          if (route === "/apps/new") {
            const dotnetBtn = s.page.getByRole("button", { name: "ASP.NET Core (Linux)" });
            if (await dotnetBtn.isVisible().catch(() => false)) await dotnetBtn.click();
            await s.page.waitForTimeout(200);
          }
          await capture(s.page, `admin-${route.slice(1).replaceAll("/", "-")}-${width}-light`, { role: "admin", route, width, theme: "light" });
          if (route === "/tools/modules" && width === 1280) {
            const winRow = s.page.locator("tr, .sp-module-card").filter({ hasText: "Windows Hosting" }).first();
            const winBtn = winRow.getByRole("button", { name: "Kur" }).first();
            if (await winBtn.isVisible().catch(() => false)) {
              await winBtn.click();
              await s.page.waitForTimeout(250);
              await capture(s.page, "admin-windows-wizard-1280-light", { role: "admin", route: "/tools/modules#windows-wizard", width, theme: "light" });
              await s.page.keyboard.press("Escape");
              await s.page.waitForTimeout(150);
            }
          }
        }
        s.clearErrors();
      }
      await s.context.close();
    }

    // 3) Açık & koyu tema WCAG 2.2 AA (axe-core) ve koyu tema görüntüleri
    const axeRoutes = ["/dashboard", "/domains", `/domains/${D_ATOLYE}`, `/domains/${D_ATOLYE}?tab=dns`, `/domains/${D_ATOLYE}?tab=mail`, "/customers", "/backups", "/diagnosis", "/license", "/tools", "/tools/modules", "/apps/new", "/security/ssh", "/settings"];
    for (const theme of ["light", "dark"]) {
      const s = await openContext(browser, { width: 1280, theme, lang: "tr", email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      for (const route of axeRoutes) {
        await visit(s.page, route);
        await runAxe(s.page, `yönetici ${route} (1280px, ${theme})`);
        if (theme === "dark" && (route === "/dashboard" || route === "/domains" || route === `/domains/${D_ATOLYE}` || route === "/customers" || route === "/diagnosis" || route === "/tools/modules" || route === "/apps/new" || route === "/settings")) {
          const slug = route === `/domains/${D_ATOLYE}` ? "domain-detail" : route.slice(1).replaceAll("/", "-");
          await capture(s.page, `admin-${slug}-1280-dark`, { role: "admin", route, width: 1280, theme });
        }
        if (theme === "light" && route === "/settings") {
          await capture(s.page, "admin-settings-1280-light", { role: "admin", route, width: 1280, theme });
        }
        s.clearErrors();
      }
      await s.context.close();
    }

    // 4) Menüdeki bütün bağlantıların çalıştığını doğrula (çalışmayan düğme yok)
    {
      const s = await openContext(browser, { width: 1280, theme: "light", lang: "tr", email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      await visit(s.page, "/dashboard");
      const navLinks = await s.page.evaluate(() => [...document.querySelectorAll("nav a[href]")].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href") })));
      ok("yönetici sol menü bağlantıları bulundu", navLinks.length >= 8, `adet ${navLinks.length}`);
      const badNav = [];
      for (const item of navLinks) {
        if (!item.href || item.href === "#" || item.href.startsWith("javascript:")) {
          badNav.push(`${item.text} (${item.href})`);
          continue;
        }
        const st = await visit(s.page, item.href);
        const heading = await s.page.evaluate(() => document.querySelector("h1")?.textContent?.trim() || "");
        if (st !== 200 || !heading) badNav.push(`${item.href}: HTTP ${st}, h1="${heading}"`);
      }
      ok("menüdeki bütün bağlantılar çalışıyor", badNav.length === 0, badNav.join("; "));
      await s.context.close();
    }

    // 5) Klavye, odak, diyaloglar (ekleme, doğrulama, silme onayı) ve dosya yükleme
    {
      const s = await openContext(browser, { width: 1280, theme: "light", lang: "tr", email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      await visit(s.page, "/domains");
      // Klavye odak görünürlüğü
      await s.page.keyboard.press("Tab");
      await s.page.keyboard.press("Tab");
      const hasFocus = await s.page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return false;
        const st = getComputedStyle(el);
        return (st.outlineStyle !== "none" && st.outlineWidth !== "0px") || st.boxShadow !== "none";
      });
      ok("klavye odağı görünür", hasFocus);

      // Alan adı ekle diyalogu + geçersiz girdi + Escape ile kapanma
      await s.page.getByRole("button", { name: "Alan adı ekle" }).click();
      const modal = s.page.locator('[role="dialog"]');
      ok("alan adı ekle diyalogu açıldı", await modal.isVisible());
      await modal.locator("input").first().fill("gecersiz-ad");
      await modal.getByRole("button", { name: "Alan adı ekle" }).click();
      ok("geçersiz alan adında hata gösterildi", await modal.locator('[aria-invalid="true"]').count() > 0);
      await s.page.keyboard.press("Escape");
      ok("Escape ile diyalog kapandı", !(await modal.isVisible()));

      // Silme onay diyalogu: alan adını yazmadan onay düğmesi etkinleşmemeli
      const delBtn = s.page.getByRole("button", { name: /sil$/i }).first();
      if (await delBtn.isVisible().catch(() => false)) {
        await delBtn.click();
        const confirmModal = s.page.locator('[role="dialog"]');
        ok("silme onay diyalogu açıldı", await confirmModal.isVisible());
        const confirmAction = confirmModal.getByRole("button", { name: "Alan adını sil" });
        if ((await confirmAction.count()) > 0) {
          ok("silme onayı alan adı yazılmadan kilitli", await confirmAction.isDisabled());
        }
        await s.page.keyboard.press("Escape");
        ok("silme onayı Escape ile kapandı", !(await confirmModal.isVisible()));
      }

      // Dosya yükleme akışı (input[type=file]:not([webkitdirectory]) anında yükler)
      await visit(s.page, `/domains/${D_ATOLYE}?tab=files`);
      const tmpFile = path.join(os.tmpdir(), "ui-yukleme-test.txt");
      fs.writeFileSync(tmpFile, "tarayici-dosya-yukleme-ok\n");
      const fileInput = s.page.locator('input[type="file"]:not([webkitdirectory])').first();
      ok("dosya yöneticisinde yükleme alanı mevcut", (await fileInput.count()) > 0);
      if ((await fileInput.count()) > 0) {
        await fileInput.setInputFiles(tmpFile);
        await s.page.waitForFunction(() => document.body.innerText.includes("ui-yukleme-test.txt"), { timeout: 10_000 }).catch(() => {});
        const bodyText = await s.page.evaluate(() => document.body.innerText);
        ok("yüklenen dosya listede göründü", bodyText.includes("ui-yukleme-test.txt"), "ui-yukleme-test.txt bulunamadı");
      }
      fs.rmSync(tmpFile, { force: true });
      await s.context.close();
    }

    // 6) prefers-reduced-motion: reduce
    {
      const s = await openContext(browser, { width: 1280, theme: "light", lang: "tr", reducedMotion: "reduce", email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      await visit(s.page, "/domains");
      const maxDur = await s.page.evaluate(() => {
        let maxMs = 0;
        for (const el of document.querySelectorAll("body *")) {
          if (el.classList.contains("sp-spinner") || el.classList.contains("sp-boot-spinner") || el.classList.contains("sp-spin")) continue;
          const st = getComputedStyle(el);
          for (const raw of [st.transitionDuration, st.animationDuration]) {
            for (const token of raw.split(",")) {
              const t = token.trim();
              const ms = t.endsWith("ms") ? parseFloat(t) : t.endsWith("s") ? parseFloat(t) * 1000 : 0;
              if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
            }
          }
        }
        return maxMs;
      });
      ok("prefers-reduced-motion: animasyon ve geçişler kapalı", maxDur <= 20, `en uzun süre ${maxDur}ms`);
      await s.context.close();
    }

    // 7) İngilizce: yönetici, müşteri ve ekip üyesi (eksik çeviri ve bilinen kusurlar)
    {
      const enAdmin = await openContext(browser, { width: 1280, theme: "light", lang: "en", email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      for (const route of ["/dashboard", "/domains", `/domains/${D_ATOLYE}`, `/domains/${D_ATOLYE}?tab=start`, `/domains/${D_ATOLYE}?tab=web`, `/domains/${D_ATOLYE}?tab=databases`, `/domains/${D_ATOLYE}?tab=backups`, "/customers", "/license", "/tools/modules", "/security/ssh", "/settings"]) {
        await visit(enAdmin.page, route);
        const missing = await enAdmin.page.evaluate(() => window.__spMissing?.() ?? []);
        ok(`İngilizce yönetici ${route}: çevrilmemiş Türkçe yok`, missing.length === 0, JSON.stringify(missing.slice(0, 8)));
        const text = await enAdmin.page.evaluate(() => document.body.innerText);
        if (route === "/customers") {
          ok("İngilizce /customers: paket adı 'Başlangıç' çevrilmedi", text.includes("Başlangıç") && !text.includes("Started"), "paket adı bozuldu");
        }
        if (route.endsWith("?tab=web")) {
          ok("İngilizce ?tab=web: '404: Page not found' doğru çevrildi", !text.includes("Sayfa was not found"), "404 çevirisi bozuk");
        }
        if (route === "/domains") await capture(enAdmin.page, "admin-domains-1280-en", { role: "admin", route, width: 1280, lang: "en" });
      }
      await enAdmin.context.close();

      const enCust = await openContext(browser, { width: 1280, theme: "light", lang: "en", email: "atolye@example.com", password: TEST_PASSWORD });
      for (const route of ["/dashboard", "/members"]) {
        await visit(enCust.page, route);
        const missing = await enCust.page.evaluate(() => window.__spMissing?.() ?? []);
        ok(`İngilizce müşteri ${route}: çevrilmemiş Türkçe yok`, missing.length === 0, JSON.stringify(missing.slice(0, 8)));
        const text = await enCust.page.evaluate(() => document.body.innerText);
        if (route === "/members") {
          ok("İngilizce /members: yetki listesinde '(görür)' kalmadı", !text.includes("(görür)"), "alan listesi çevrilmedi");
        }
      }
      await enCust.context.close();
    }

    // 8) Bayi, Müşteri ve Ekip Üyesi rolleri + veri yalıtımı
    const roleSpecs = [
      { name: "bayi", email: "bayi@example.com", routes: ["/dashboard", "/domains", "/customers", "/plans", "/subscriptions", "/reports", "/account"], forbidden: [] },
      { name: "müşteri", email: "atolye@example.com", routes: ["/dashboard", "/domains", `/domains/${D_ATOLYE}`, "/mail", "/files", "/databases", "/dns", "/backups", "/diagnosis", "/members", "/account"], forbidden: ["denizkafe.test", "kurulumbekleyen.test", "yesilbahce-mimarlik"] },
      { name: "ekip-üyesi", email: "destek@example.com", routes: ["/dashboard", "/domains", "/files", "/mail", "/account"], forbidden: ["denizkafe.test", "kurulumbekleyen.test", "yesilbahce-mimarlik"] },
    ];
    for (const spec of roleSpecs) {
      for (const width of [1280, 390]) {
        const s = await openContext(browser, { width, theme: "light", lang: "tr", email: spec.email, password: TEST_PASSWORD });
        for (const route of spec.routes) {
          const st = await visit(s.page, route);
          ok(`${spec.name} ${route} (${width}px): HTTP 200`, st === 200, `HTTP ${st}`);
          await checkLayoutAndContrast(s.page, `${spec.name} ${route} (${width}px)`);
          ok(`${spec.name} ${route} (${width}px): konsol/ağ hatası yok`, s.errors.page.length === 0 && s.errors.console.length === 0 && s.errors.http.length === 0, JSON.stringify(s.errors));
          if (spec.forbidden.length) {
            const txt = await s.page.evaluate(() => document.body.innerText);
            const leaked = spec.forbidden.filter((f) => txt.includes(f));
            ok(`${spec.name} ${route} (${width}px): başka müşteri verisi sızmıyor`, leaked.length === 0, leaked.join(", "));
          }
          if (width === 1280 && route === "/domains") {
            await capture(s.page, `role-${spec.name}-domains-1280`, { role: spec.name, route, width, theme: "light" });
          }
          s.clearErrors();
        }
        // Müşteri ve ekip üyesi aramada başkasının verisini görmemeli
        if (width === 1280 && spec.forbidden.length) {
          await visit(s.page, "/domains");
          const search = s.page.locator('input[type="search"]').first();
          if (await search.isVisible().catch(() => false)) {
            await search.fill("denizkafe");
            await s.page.waitForTimeout(300);
            const txt = await s.page.evaluate(() => document.body.innerText);
            ok(`${spec.name} aramada başka müşteriyi görmüyor`, !txt.includes("denizkafe.test"));
          }
        }
        await s.context.close();
      }
    }

    if (SHOTS) {
      fs.writeFileSync(path.join(SHOTS, "manifest.json"), JSON.stringify(manifest, null, 2));
    }
  } finally {
    await browser.close();
  }

  console.log(`\nui-audit: ${passed} geçti, ${failed} kaldı`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
