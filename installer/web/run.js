/** Kurulum sürerken, bittiğinde ve kurulu panel bulunduğunda görünen ekranlar. */
import { call } from "./api.js";
import { app, announce, badge, busy, button, copyButton, errorText, facts, go, notice, section, t } from "./core.js";
import { download, h, icon } from "./dom.js";
import { checkPassword, passwordFields, recordTable } from "./steps.js";

const live = { state: null, log: "", offset: 0, revision: -1, skew: 0, offline: 0, showLog: false, polling: null, report: "" };
const ACTIVE = ["starting", "running"];
const LOG_LIMIT = 400_000;

export const job = () => live.state?.job ?? "install";

function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const part = (value) => String(value).padStart(2, "0");
  return total >= 3600 ? `${Math.floor(total / 3600)}:${part(Math.floor((total % 3600) / 60))}:${part(total % 60)}` : `${part(Math.floor(total / 60))}:${part(total % 60)}`;
}

/** Durumu izler. Bağlantı koparsa kurulum etkilenmez; aynı yerden okumaya devam eder. */
export async function watch() {
  if (live.polling) return;
  const control = new AbortController();
  live.polling = control;
  try {
    while (!control.signal.aborted) {
      let answer;
      try {
        answer = await call("progress", { revision: live.revision, offset: live.offset }, control.signal);
      } catch (error) {
        if (error.code === "aborted") return;
        if (error.status === 401) { app.sessionLost(); return; }
        live.offline += 1;
        update();
        await new Promise((resolve) => { setTimeout(resolve, 2500); });
        continue;
      }
      live.offline = 0;
      live.skew = answer.now - Date.now() / 1000;
      live.log = (live.log + answer.log).slice(-LOG_LIMIT);
      live.offset = answer.offset;
      const before = live.state?.current;
      live.state = answer.state;
      live.revision = answer.state.revision ?? 0;
      if (answer.state.current && answer.state.current !== before) announce(t(`step.${answer.state.current}`));
      if (answer.state.status === "done") {
        live.report = (await call("report", { language: app.lang }).catch(() => ({ text: "" }))).text;
        app.config = answer.state.config;
        go("done");
        return;
      }
      update(answer.log);
      if (!ACTIVE.includes(answer.state.status) && !answer.log) return;
    }
  } finally {
    if (live.polling === control) live.polling = null;
  }
}

export function stop() {
  live.polling?.abort();
  live.polling = null;
}

const SYMBOL = { done: "done", warning: "warn", failed: "fail" };

function stage(step) {
  const time = h("time", {}, step.finished_at && step.started_at ? clock(step.finished_at - step.started_at) : "");
  const active = step.status === "running";
  return h("li", { "data-status": step.status },
    active ? h("span", { class: "spin" }) : SYMBOL[step.status] ? icon(SYMBOL[step.status]) : h("span", { class: "led" }),
    h("div", {}, t(`step.${step.id}`), h("span", { class: "hidden" }, ` (${t(`step_status.${step.status}`)})`),
      step.warning ? h("small", { class: "note" }, t(`warning.${step.warning}`)) : active && live.state.activity && h("small", { class: "mono" }, live.state.activity)),
    active ? h("time", { id: "stage-time" }) : time);
}

function problem(state) {
  if (live.offline > 1) return notice("warn", t("run.offline"), t("run.offline_help"));
  const act = (operation, data = {}) => (event) => busy(event.currentTarget, async () => {
    try {
      await call(operation, data);
    } catch (error) {
      if (error.code !== "password_needed") throw error;
      // Parola yalnız bellekteydi ve sunucuyla birlikte silindi: form açılır.
      live.state.status = "needs_password";
      update();
      return;
    }
    live.revision = -1;
    if (operation === "restart") { app.facts = null; stop(); go("server"); return; }
    watch();
  });
  if (state.status === "needs_password") {
    return h("div", {}, notice("warn", t("run.password"), t("run.password_text")),
      h("form", { onsubmit: (event) => event.preventDefault() }, passwordFields(), h("div", { class: "row spaced" }, button(t("run.resume"), async (event) => {
        const node = event.currentTarget;
        app.errors = await checkPassword();
        if (Object.keys(app.errors).length) return app.render({ errors: true });
        const password = app.secret.password;
        return busy(node, async () => {
          await call("retry", { admin_password: password });
          app.secret = { password: "", again: "", token: "", weak: false };
          live.revision = -1;
          watch();
        });
      }, { kind: "primary", type: "submit" }))));
  }
  if (state.status === "interrupted") return notice("warn", t("run.interrupted"), t("run.interrupted_text"), h("div", { class: "row" }, button(t("run.resume"), act("retry"), { kind: "small" })));
  if (state.status !== "failed") return "";
  const error = state.error;
  // Yarım kalan denemeden ayarlara dönüş yalnız kalıcı veri yokken mümkündür; sunucu ayrıca denetler.
  const early = ["prepare", "packages", "docker", "settings", "image", "start"].includes(error.step) && state.job === "install";
  return notice("fail", t("run.failed", { step: t(`step.${error.step}`) }), t(`error.${error.code}`, error.params),
    error.detail && h("p", { class: "mono detail" }, error.detail),
    h("div", { class: "row" }, button(t("run.retry"), act("retry"), { kind: "small", symbol: "refresh" }), early && button(t("run.restart"), act("restart"), { kind: "small" })));
}

let ticking;

/** Yalnız değişen bölümleri yeniler; günlükte okunan yer kaymaz. */
function update(added = "") {
  const box = document.getElementById("run");
  if (!box || !live.state) return;
  const { state } = live;
  const done = state.steps.filter((step) => ["done", "warning"].includes(step.status)).length;
  const now = document.getElementById("run-now");
  const title = state.current ? t(`step.${state.current}`) : t(`status.${state.status}`);
  now.replaceChildren(h("strong", {}, ACTIVE.includes(state.status) ? title : t(`status.${state.status}`)), h("span", { id: "run-count" }));
  const bar = document.getElementById("run-bar");
  bar.max = state.steps.length;
  bar.value = done;
  bar.dataset.tone = state.status === "failed" ? "fail" : "";
  bar.setAttribute("aria-valuetext", t("run.count", { done, total: state.steps.length }));
  document.getElementById("run-stages").replaceChildren(...state.steps.map(stage));
  const place = document.getElementById("run-problem");
  // Parola formu açıkken yeniden çizilirse yazılan silinirdi.
  const key = `${state.status}:${live.offline > 1}:${state.revision}`;
  if (place.dataset.key !== key) { place.replaceChildren(problem(state)); place.dataset.key = key; }
  const log = document.getElementById("run-log");
  if (log && added) {
    const bottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.textContent = live.log;
    if (bottom) log.scrollTop = log.scrollHeight;
  }
  tick();
}

function tick() {
  const { state } = live;
  if (!state || !document.getElementById("run")) { clearInterval(ticking); ticking = null; return; }
  const now = Date.now() / 1000 + live.skew;
  const end = ACTIVE.includes(state.status) ? now : state.finished_at ?? now;
  const done = state.steps.filter((step) => ["done", "warning"].includes(step.status)).length;
  document.getElementById("run-count").textContent = `${t("run.count", { done, total: state.steps.length })}, ${t("run.elapsed", { time: clock(end - state.created_at) }).toLocaleLowerCase(app.lang)}`;
  const current = state.steps.find((step) => step.status === "running");
  const time = document.getElementById("stage-time");
  if (time && current) time.textContent = clock(now - current.started_at);
  ticking ??= setInterval(tick, 1000);
}

export function install() {
  const toggle = button(t(live.showLog ? "run.log_hide" : "run.log_show"), () => { live.showLog = !live.showLog; app.render(); }, { kind: "small", "aria-expanded": String(live.showLog) });
  queueMicrotask(() => {
    update();
    const log = document.getElementById("run-log");
    if (log) log.scrollTop = log.scrollHeight;
    watch();
  });
  return {
    title: t(`run.title_${job()}`), lead: t("run.lead"),
    body: [h("div", { id: "run" },
      h("div", { id: "run-problem" }),
      h("div", { class: "now", id: "run-now" }, h("strong", {}, t("run.starting")), h("span", { id: "run-count" })),
      h("progress", { id: "run-bar", max: 1, value: 0, "aria-label": t(`run.title_${job()}`) }),
      h("ol", { class: "stages", id: "run-stages" }),
      h("div", { class: "row" }, toggle, button(t("run.log_download"), async () => {
        download("studio-panel-kurulum.log", (await call("log")).text);
      }, { kind: "small", symbol: "download" })),
      live.showLog && h("pre", { class: "log", id: "run-log", tabIndex: 0, "aria-label": t("run.log_label") }, live.log))],
    next: null, back: false,
  };
}

// --- bitiş ---

const tunnelUrl = () => `http://127.0.0.1:${app.panelPort}/login`;

/** Oturumu, kodu ve servisi kapatır; panel sekmesi bundan etkilenmez. */
async function close() {
  await call("finish");
  stop();
  app.closed = true;
  app.render({ moved: true });
}

export function done() {
  const { state } = live;
  if (!state) { queueMicrotask(watch); return { title: t("ui.loading"), body: [h("span", { class: "spin" })], next: null, back: false }; }
  const { config, result, services } = state;
  const url = result.https ? `${result.url}/login` : tunnelUrl();
  const isInstall = state.job === "install";
  if (isInstall && config.domain && !app.dns && !app.dnsAsked) {
    app.dnsAsked = true;
    call("dns", { config }).then((answer) => { app.dns = answer; if (app.step === "done" && !app.closed) app.render(); }).catch(() => {});
  }
  const missing = app.dns?.records.some((row) => row.status !== "ok");
  const steps = isInstall ? [
    missing && t("done.next_dns"),
    config.domain && !result.https && t("done.next_ssl", { host: result.host }),
    !config.domain && t("done.next_domain", { directory: app.boot?.directory ?? "/opt/studio-panel-installer" }),
    config.domain && app.dns?.extra.find((row) => row.id === "ptr")?.status !== "ok" && t("done.next_ptr", { host: `mail.${config.domain}` }),
    !state.two_factor && t("done.next_twofa"),
    t("done.next_backup"),
  ].filter(Boolean) : [];
  const ssl = result.https ? badge("ok", t("done.https_ok")) : badge("warn", t(config.domain ? "done.https_wait" : "done.https_none"));
  const warned = state.steps.filter((step) => step.warning && !step.warning.startsWith("ssl_"));
  return {
    title: isInstall ? t("done.title") : t(`done.title_${state.job}`), lead: isInstall ? t("done.lead") : "",
    body: [
      ...warned.map((step) => notice("warn", t(`step.${step.id}`), t(`warning.${step.warning}`), step.id === "options" && [result.apps_error, result.security_error].filter(Boolean).map((text) => h("p", { class: "mono detail" }, text)))),
      isInstall && !result.https && notice("info", t("done.tunnel"), t("done.tunnel_text", { url: tunnelUrl() })),
      h("div", { class: "row" },
        // Yeni sekme gezinmeyle açılır; servis ancak bundan sonra kapanır.
        isInstall && h("a", { class: "btn primary large", href: url, target: "_blank", rel: "noopener", onclick: () => { setTimeout(() => close().catch(() => {}), 400); } }, t("done.open"), icon("open")),
        button(t("done.report"), () => download("studio-panel-kurulum-raporu.txt", live.report), { symbol: "download" }),
        button(t("done.close"), (event) => busy(event.currentTarget, close))),
      h("div", { class: "columns" },
        section(t("done.details"), facts([
          [t("summary.version"), state.version],
          isInstall && [t("summary.address"), h("span", { class: "copyable" }, h("span", { class: "mono" }, result.https ? result.url : tunnelUrl()), copyButton(result.https ? result.url : tunnelUrl(), t("summary.address")))],
          isInstall && [t("done.login"), config.admin_email], isInstall && [t("field.admin_user"), config.admin_user],
          [t("field.public_ip"), h("span", { class: "mono" }, config.public_ip)],
          isInstall && [t("extra.ssl"), ssl],
        ])),
        section(t("done.services"), facts(services.map((row) => [t(`service.${row.id}`), badge(row.status === "ok" ? "ok" : "warn", t(`health.${row.status}`))])))),
      steps.length > 0 && section(t("done.next"), h("ul", { class: "bullets" }, steps.map((text) => h("li", {}, text)))),
      isInstall && missing && section(t("domain.records"), recordTable(app.dns)),
    ],
    next: null, back: false,
  };
}

export function closed() {
  return { title: t("done.closed_title"), lead: t("done.closed_text"), body: [
    live.report && button(t("done.report"), () => download("studio-panel-kurulum-raporu.txt", live.report), { symbol: "download" })], next: null, back: false };
}

// --- kurulu panel ---

export function existing() {
  const found = app.boot.existing;
  if (!found.env) {
    return { title: t("existing.data_title"), lead: "", body: [notice("warn", "", t("existing.data_text", { directory: app.boot.directory })), button(t("done.close"), (event) => busy(event.currentTarget, close))], next: null, back: false };
  }
  const begin = (name) => (event) => busy(event.currentTarget, async () => {
    try {
      await call("job", { job: name });
    } catch (error) {
      app.failure = errorText(error);
      return app.render();
    }
    live.state = null;
    return go("install");
  });
  const url = found.host ? `https://${found.host}/login` : tunnelUrl();
  const row = (title, text, action) => h("div", { class: "task" }, h("div", {}, h("b", {}, title), h("p", { class: "muted" }, text)), action);
  return {
    title: t("existing.title"), lead: t("existing.lead"),
    body: [
      app.failure && notice("fail", "", app.failure),
      facts([
        [t("field.panel_name"), found.name],
        [t("summary.address"), h("span", { class: "mono" }, url)],
        [t("existing.container"), h("span", { class: "mono" }, found.container), badge(found.running ? "ok" : "warn", t(found.running ? "existing.running" : "existing.stopped"))],
      ]),
      h("div", { class: "tasks" },
        row(t("existing.update"), t("existing.update_text"), button(t("existing.update"), begin("update"))),
        row(t("existing.repair"), t("existing.repair_text"), button(t("existing.repair"), begin("repair")))),
      h("div", { class: "row" }, h("a", { class: "btn primary", href: url, target: "_blank", rel: "noopener" }, t("existing.open"), icon("open")),
        button(t("done.close"), (event) => busy(event.currentTarget, close))),
    ],
    next: null, back: false,
  };
}
