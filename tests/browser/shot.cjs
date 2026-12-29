// Sayfaların görüntüsünü alır; yatay taşmayı, konsol hatasını ve İngilizcesi eksik metni yazar.
//   node tests/browser/shot.cjs <taban adres> <çıktı klasörü> <genişlikler> <e-posta|-> <yollar...>
//   node tests/browser/shot.cjs http://172.30.9.10 /tmp/ui 390,1280 admin@example.com /dashboard '/domains/1?tab=dns'
// THEME=dark koyu tema, LANG2=en İngilizce, FULL=0 yalnız ilk ekran. "playwright" paketi ister.
// Parolalar tests/regression/lib.sh içindeki sahte test parolalarıdır.
const { chromium } = require("playwright"); const fs = require("fs");
const [base, out, widths, user, ...paths] = process.argv.slice(2);
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  await Promise.all(widths.split(",").map(async (w) => {
    const c = await b.newContext({ viewport: { width: +w, height: +w < 600 ? 844 : 900 }, locale: "tr-TR", hasTouch: +w < 600 });
    if (process.env.THEME) await c.addInitScript((t) => { try { localStorage.setItem("studio-panel:theme", t); } catch {} document.documentElement.dataset.theme = t; }, process.env.THEME);
    if (process.env.LANG2) await c.addCookies([{ name: "sp_lang", value: process.env.LANG2, url: base }]);
    const p = await c.newPage();
    p.on("console", (m) => { if (m.type() === "error" && !m.text().includes("Opener-Policy")) console.log(w, p.url(), m.text().slice(0, 300)); });
    p.on("pageerror", (e) => console.log(w, p.url(), "HATA", e.message.slice(0, 300)));
    if (user !== "-") {
      const r = await c.request.post(base + "/api/auth/login", { data: { email: user, password: user.startsWith("admin") ? "Ci-only-Admin-2026" : "Ci-only-Pass-2026" } });
      if (!r.ok()) console.log("giriş", r.status());
    }
    for (const path of paths) {
      await p.goto(base + path, { waitUntil: "load" });
      await p.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
      await p.waitForTimeout(250);
      const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (over > 0) console.log(w, path, "TAŞMA", over);
      if (process.env.LANG2) { const m = await p.evaluate(() => window.__spMissing?.(true) ?? []); if (m.length) console.log(w, path, 'EKSİK', JSON.stringify(m)); }
      await p.screenshot({ path: `${out}/${(path.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "kok")}-${w}.png`, fullPage: process.env.FULL !== "0" });
    }
  }));
  await b.close();
})();
