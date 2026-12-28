/** Ortak durum, metinler ve küçük form parçaları. */
import { call } from "./api.js";
import { h, icon } from "./dom.js";

export const STEPS = ["welcome", "requirements", "server", "domain", "admin", "services", "security", "summary", "install", "done"];

export const app = {
  lang: "tr",
  boot: null,        // sunucudan gelen ilk bilgi
  config: {},        // seçimler; sır içermez, sunucuda taslak olarak da durur
  secret: { password: "", again: "", token: "", weak: false }, // yalnız bu sekmenin belleği
  facts: null,
  dns: null,
  hasDomain: false,
  twoFactor: null,   // {secret, uri} veya {codes} veya {on: true}
  step: "welcome",
  reached: 0,
  errors: {},
  panelPort: 8485,   // bilgisayardaki tünel portu; başlatıcı farklı seçebilir
  render: () => {},
};

let strings = {};

export async function loadLanguage(lang) {
  strings = await (await fetch(`/i18n/${lang}.json`)).json();
  app.lang = lang;
  document.documentElement.lang = lang;
  try { localStorage.setItem("sp-lang", lang); } catch { /* depolama kapalı olabilir */ }
}

export function t(key, params = {}) {
  let text = strings[key] ?? key;
  for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, value);
  return text;
}

export const errorText = (error) => t(`error.${error.code ?? error}`, error.data?.params);

export function go(step) {
  app.step = step;
  app.errors = {};
  app.reached = Math.max(app.reached, STEPS.indexOf(step));
  try { sessionStorage.setItem("sp-step", step); } catch { /* yenilemede ilk adımdan başlar */ }
  app.render({ moved: true });
}

let draftTimer;
/** Seçimi yazar; sayfa yenilense de kaybolmaz. */
export function set(changes) {
  Object.assign(app.config, changes);
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => call("draft", { config: app.config }).catch(() => {}), 400);
}

/** Adımı sunucudaki kurallarla doğrular; tarayıcı kendi kuralını uydurmaz. */
export async function validate(step) {
  const result = await call("validate", { step, config: app.config });
  app.errors = result.errors;
  if (!Object.keys(result.errors).length) {
    clearTimeout(draftTimer);
    app.config = result.config;
    app.hosts = result.hosts;
    return true;
  }
  return false;
}

// --- parçalar ---

export function button(label, onclick, { kind = "", symbol, type = "button", ...props } = {}) {
  return h("button", { type, class: `btn ${kind}`.trim(), onclick, ...props }, symbol && icon(symbol), label);
}

/** Düğmeyi iş bitene kadar kilitler; çift tıklama ikinci istek göndermez. */
export async function busy(node, work) {
  if (node.disabled) return;
  const spinner = h("span", { class: "spin" });
  node.disabled = true;
  node.prepend(spinner);
  try {
    await work();
  } finally {
    node.disabled = false;
    spinner.remove();
  }
}

export function notice(tone, title, text, ...more) {
  const symbol = { ok: "done", warn: "warn", fail: "fail", info: "info" }[tone];
  return h("div", { class: "notice", "data-tone": tone, role: tone === "fail" ? "alert" : undefined },
    icon(symbol), h("div", {}, title && h("b", {}, title), text && h("p", {}, text), ...more));
}

export function badge(tone, label) {
  return h("span", { class: "badge", "data-tone": tone }, icon({ ok: "check", warn: "warn", fail: "fail", unknown: "unknown" }[tone]), label);
}

export function errorLine(id, code) {
  return h("p", { class: "error", id: `${id}-error` }, icon("warn"), h("span", {}, t(`error.${code}`)));
}

/** Etiket, açıklama ve hata bir arada; ekran okuyucu üçünü de okur. */
export function field(name, { hint, optional, wide, type = "text", mono, after, value, oninput, ...props } = {}) {
  const code = app.errors[name];
  const input = h("input", {
    id: name, name, type, class: `input${mono ? " mono" : ""}`, value: value ?? app.config[name] ?? "",
    autocomplete: "off", spellcheck: "false", autocapitalize: "none",
    "aria-invalid": code ? "true" : undefined,
    "aria-describedby": [code && `${name}-error`, hint && `${name}-hint`].filter(Boolean).join(" ") || undefined,
    oninput: (event) => {
      clearError(name);
      if (oninput) oninput(event.target.value);
      else set({ [name]: event.target.value });
    },
    ...props,
  });
  return h("div", { class: `field${wide ? " wide" : ""}` },
    h("label", { for: name }, t(`field.${name}`), optional && h("span", { class: "muted" }, ` (${t("ui.optional")})`)),
    after ? h("div", { class: "with" }, input, after) : input,
    code && errorLine(name, code),
    hint && h("p", { class: "hint", id: `${name}-hint` }, hint));
}

function clearError(name) {
  delete app.errors[name];
  document.getElementById(name)?.removeAttribute("aria-invalid");
  document.getElementById(`${name}-error`)?.remove();
}

/** Radyo veya anahtar kartı. */
export function choice({ type = "radio", name, checked, disabled, title, text, onchange }) {
  return h("label", { class: "choice" },
    h("input", { type, name, checked, disabled, onchange }),
    h("div", {}, h("b", {}, title), text && h("span", {}, text)));
}

export function facts(rows) {
  return h("dl", { class: "facts" }, rows.filter(Boolean).map(([name, value, extra]) =>
    h("div", {}, h("dt", {}, name), h("dd", {}, value), extra && h("dd", {}, extra))));
}

export function section(title, ...children) {
  return h("section", { class: "section" }, title && h("h2", {}, title), ...children);
}

export function copyButton(value, label) {
  const node = h("button", { type: "button", class: "btn small icon plain", "aria-label": `${t("ui.copy")}: ${label}`, title: t("ui.copy"), onclick: async () => {
    await navigator.clipboard.writeText(value);
    node.replaceChildren(icon("check"));
    announce(t("ui.copied"));
    setTimeout(() => node.replaceChildren(icon("copy")), 1500);
  } }, icon("copy"));
  return node;
}

/** Ekran okuyucuya tek satır; görünen metni değiştirmez. */
export function announce(text) {
  document.getElementById("live").textContent = text;
}

/** Aynı satırda yazılmış port aralıkları. */
export function portText(ports) {
  return ports.map((p) => (p.first === p.last ? `${p.first}` : `${p.first}-${p.last}`) + `/${p.proto}`).join(", ");
}
