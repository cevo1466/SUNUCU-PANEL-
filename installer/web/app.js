/** Kabuk: giriş, sol menü, adım çerçevesi. Ekranlar steps.js ve run.js içindedir. */
import { call, forget, hasSession, login } from "./api.js";
import { app, busy, button, errorLine, errorText, go, loadLanguage, notice, STEPS, t } from "./core.js";
import { h, icon } from "./dom.js";
import * as run from "./run.js";
import * as steps from "./steps.js";
import { languageSwitch, themeSwitch } from "./switches.js";

const root = document.getElementById("app");
const VIEWS = { ...steps, install: run.install, done: run.done };

function rail() {
  const server = app.boot?.server;
  const index = STEPS.indexOf(app.step);
  const locked = ["install", "done"].includes(app.step) || app.existing || app.closed;
  const unit = (step, at) => {
    const past = at < index;
    return h("li", {}, h("button", { type: "button", class: "unit", "data-state": past ? "done" : undefined, "aria-current": at === index ? "step" : undefined, "aria-label": t(`nav.${step}`),
      disabled: locked || at > app.reached || at >= STEPS.indexOf("install"), onclick: () => go(step) },
      h("span", {}, t(`nav.${step}`)), past && icon("check"), past && h("span", { class: "hidden" }, t("ui.done"))));
  };
  return h("aside", { class: "rail" }, h("div", {},
    h("div", { class: "brand" }, h("img", { src: "/icon.svg", alt: "" }), "Studio Panel", app.boot && h("small", {}, app.boot.version)),
    app.boot && !app.existing && !app.closed && h("nav", { "aria-label": t("ui.rail") }, h("ol", { class: "rack" }, STEPS.map(unit))),
    server && h("div", { class: "plate" }, h("span", { class: "label-text" }, t("ui.server")), h("strong", {}, server.ip || server.hostname), h("span", {}, server.hostname), h("span", {}, server.os))));
}

function frame({ title, lead, body, next, back, extra, note }) {
  const index = STEPS.indexOf(app.step);
  const forward = next && button(next.label, (event) => busy(event.currentTarget, () => attempt(next.run)), { kind: "primary", disabled: next.disabled, id: "next" });
  const showBack = back !== false && index > 0 && app.boot;
  return h("div", { class: "window" }, rail(), h("main", { class: "work" },
    h("div", { class: "bar" }, languageSwitch(), themeSwitch()),
    h("div", { class: "page", id: "page", tabIndex: -1 },
      h("div", { class: "head" }, h("h1", {}, title), lead && h("p", {}, lead)), ...body),
    (forward || showBack || extra) && h("div", { class: "actions" },
      showBack && button(t("ui.back"), () => go(STEPS[index - 1])), extra, note && h("p", { class: "muted note" }, note), forward && h("span", { class: "push" }), forward)));
}

/** Ekranı durumdan yeniden çizer. moved: yeni adım, errors: ilk hatalı alana git. */
app.render = ({ moved, errors, top } = {}) => {
  const view = app.closed ? run.closed : !app.boot ? loginView : app.existing && !["install", "done"].includes(app.step) ? run.existing : VIEWS[app.step];
  const focused = document.activeElement?.id;
  const scroll = window.scrollY;
  root.replaceChildren(frame(view()));
  document.title = `${document.querySelector("h1").textContent} | Studio Panel`;
  if (moved || top) {
    window.scrollTo(0, 0);
    if (moved) document.getElementById("page").focus({ preventScroll: true });
  } else if (errors) {
    document.querySelector('[aria-invalid="true"]')?.focus();
  } else {
    window.scrollTo(0, scroll);
    if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  }
};

/** Beklenmeyen hata sessiz kalmaz; oturum düşmüşse giriş ekranına döner. */
async function attempt(work) {
  try {
    await work();
  } catch (error) {
    report(error);
  }
}

function report(error) {
  if (error.status === 401) return app.sessionLost();
  if (!error.code) throw error;
  document.getElementById("problem")?.remove();
  const box = notice("fail", "", errorText(error));
  box.id = "problem";
  document.querySelector(".page .head").after(box);
  box.scrollIntoView({ block: "nearest" });
  return undefined;
}

window.addEventListener("unhandledrejection", (event) => {
  if (!event.reason?.code) return;
  event.preventDefault();
  report(event.reason);
});

app.sessionLost = () => {
  forget();
  run.stop();
  app.boot = null;
  app.loginNote = t("login.expired");
  app.render({ moved: true });
};

function loginView() {
  const input = h("input", { id: "code", class: "input code-input", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", maxlength: 14, placeholder: "XXXX-XXXX-XXXX",
    "aria-invalid": app.errors.code ? "true" : undefined, "aria-describedby": "code-error code-help" });
  const submit = h("button", { class: "btn primary large", type: "submit" }, t("login.submit"));
  return {
    title: t("login.title"), lead: t("login.lead"), next: null, back: false,
    body: [
      app.loginNote && notice("warn", "", app.loginNote),
      h("form", { class: "login section", onsubmit: (event) => { event.preventDefault(); busy(submit, () => enter(input.value)); } },
        h("div", { class: "field" }, h("label", { for: "code" }, t("login.code")), input, app.errors.code && errorLine("code", app.errors.code)),
        submit, h("p", { class: "hint", id: "code-help" }, t("login.help"))),
    ],
  };
}

async function enter(code) {
  try {
    await login(code);
  } catch (error) {
    app.errors = { code: error.code };
    app.render({ errors: true });
    return;
  }
  app.errors = {};
  app.loginNote = "";
  await open();
}

/** İlk bilgi: hangi sunucu, taslak seçimler, süren veya kurulu panel var mı. */
async function open() {
  app.boot = await call("bootstrap");
  app.config = app.boot.draft;
  app.hasDomain = Boolean(app.config.domain);
  if (app.boot.two_factor && !app.twoFactor) app.twoFactor = { on: true };
  app.existing = app.boot.mode === "existing";
  if (app.boot.mode === "resume") return go("install");
  if (app.existing) return app.render({ moved: true });
  const saved = sessionStorage.getItem("sp-step");
  const step = STEPS.indexOf(saved) > 0 && STEPS.indexOf(saved) < STEPS.indexOf("install") ? saved : "welcome";
  if (STEPS.indexOf(step) > 1) app.facts = await call("facts", { config: app.config });
  return go(step);
}

async function main() {
  let lang;
  try { lang = localStorage.getItem("sp-lang"); } catch { /* depolama kapalı olabilir */ }
  await loadLanguage(["tr", "en"].includes(lang) ? lang : navigator.language.startsWith("tr") ? "tr" : navigator.language.startsWith("en") ? "en" : "tr");
  // Başlatıcı kodu adresin # bölümünde verir: sunucuya gönderilmez, burada hemen silinir.
  const hash = new URLSearchParams(location.hash.slice(1));
  if (location.hash) history.replaceState(null, "", "/");
  const port = Number(hash.get("p"));
  if (Number.isInteger(port) && port > 1023 && port < 65536) sessionStorage.setItem("sp-panel-port", String(port));
  app.panelPort = Number(sessionStorage.getItem("sp-panel-port")) || 8485;
  if (hash.get("k")) return enter(hash.get("k"));
  if (hasSession()) {
    try {
      return await open();
    } catch (error) {
      if (error.status !== 401) app.loginNote = errorText(error);
    }
  }
  return app.render();
}

// Başlatıcı yeniden çalıştırılınca aynı sekmede yalnız # bölümü değişebilir.
window.addEventListener("hashchange", () => location.hash.includes("k=") && location.reload());
main();
