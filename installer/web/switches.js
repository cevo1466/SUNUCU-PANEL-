/** Dil ve tema seçimi. */
import { app, loadLanguage, t } from "./core.js";
import { h, icon } from "./dom.js";

function segment(label, options, current, choose, wide) {
  return h("div", { class: "segment", role: "group", "aria-label": label }, options.map(([value, text, symbol]) =>
    h("button", { type: "button", "aria-pressed": String(value === current()), "aria-label": text, title: text, onclick: () => choose(value) },
      symbol && icon(symbol), (wide || !symbol) && text)));
}

export function languageSwitch(wide = false) {
  const names = wide ? ["Türkçe", "English"] : ["TR", "EN"];
  return segment(t("ui.language"), [["tr", names[0]], ["en", names[1]]], () => app.lang, async (lang) => {
    await loadLanguage(lang);
    app.render();
  }, wide);
}

const theme = () => document.documentElement.dataset.theme ?? "system";

export function themeSwitch(wide = false) {
  return segment(t("ui.theme"), [["light", t("ui.theme_light"), "sun"], ["dark", t("ui.theme_dark"), "moon"], ["system", t("ui.theme_system"), "system"]], theme, (value) => {
    if (value === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = value;
    try {
      if (value === "system") localStorage.removeItem("sp-theme");
      else localStorage.setItem("sp-theme", value);
    } catch { /* depolama kapalı olabilir */ }
    app.render();
  }, wide);
}
