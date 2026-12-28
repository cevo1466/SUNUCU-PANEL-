/** Kurulum başlamadan önceki adımlar. Her biri {title, lead, body, next} döndürür. */
import { call } from "./api.js";
import { app, badge, busy, button, choice, copyButton, errorLine, errorText, facts, field, go, notice, portText, section, set, t, validate } from "./core.js";
import { download, h, icon, qrSvg } from "./dom.js";
import { languageSwitch, themeSwitch } from "./switches.js";
import { encode } from "./vendor/uqr.js";

const next = (step, label = t("ui.next")) => ({ label, run: async () => { go(step); } });
/** Sunucu kurallarından geçerse sonraki adıma, geçmezse aynı ekranda hatalara. */
const checked = (step, target) => ({ label: t("ui.next"), run: async () => ((await validate(step)) ? go(target) : app.render({ errors: true })) });

export function welcome() {
  const { server, version } = app.boot;
  return {
    title: t("welcome.title"), lead: t("welcome.lead"),
    body: [
      h("div", { class: "nameplate" }, h("img", { src: "/icon.svg", alt: "" }),
        h("span", {}, t("ui.server")), h("strong", {}, server.ip || server.hostname), h("span", {}, `${server.hostname}, ${server.os}`)),
      h("p", { class: "muted" }, t("welcome.version", { version })),
      h("div", { class: "row preferences" },
        h("div", {}, h("p", { class: "label" }, t("welcome.language")), languageSwitch(true)),
        h("div", {}, h("p", { class: "label" }, t("welcome.theme")), themeSwitch(true))),
    ],
    next: next("requirements", app.reached > 1 ? t("welcome.continue") : t("welcome.start")),
  };
}

const GROUPS = {
  system: ["os", "arch", "kernel", "virtualization", "systemd", "cgroup"],
  resources: ["cpu", "memory", "swap", "disk", "docker_disk", "inodes", "quota"],
  network: ["ipv4", "ipv6", "hostname", "dns", "internet", "ports", "firewall"],
  docker: ["docker", "rootless"],
};

async function measure(fresh) {
  app.facts = await call("facts", { config: app.config, fresh });
  if (!app.config.public_ip && app.facts.ip) set({ public_ip: app.facts.ip });
}

export function requirements() {
  if (!app.facts) {
    measure(true).catch((error) => { app.failure = errorText(error); }).finally(() => app.step === "requirements" && app.render());
    return { title: t("req.title"), lead: t("req.lead"), body: [h("div", { class: "row" }, h("span", { class: "spin" }), t("req.measuring"))], next: null };
  }
  const rows = Object.fromEntries(app.facts.checks.map((row) => [row.id, row]));
  const line = (row) => [
    t(`check.${row.id}`),
    [row.value && h("span", {}, row.value), row.code && h("p", {}, t(`check_note.${row.code}`, row.params))],
    badge(row.status, t(`check_status.${row.status}`)),
  ];
  return {
    title: t("req.title"), lead: t("req.lead"),
    body: [
      app.facts.blocked ? notice("fail", t("req.blocked"), t("req.blocked_text")) : notice("ok", t("req.ready"), t("req.ready_text")),
      ...Object.entries(GROUPS).map(([group, ids]) =>
        section(t(`req.group_${group}`), facts(ids.filter((id) => rows[id]).map((id) => line(rows[id]))))),
    ],
    extra: button(t("req.again"), () => { app.facts = null; app.render(); }, { symbol: "refresh" }),
    next: app.facts.blocked ? { ...next("server"), disabled: true } : next("server"),
  };
}

export function server() {
  const zones = app.boot.timezones;
  const extra = ["container_name", "shell_user", "hostname", "timezone"];
  return {
    title: t("server.title"), lead: t("server.lead"),
    body: [
      h("div", { class: "grid" },
        field("panel_name", { hint: t("server.name_hint"), maxlength: 60 }),
        field("public_ip", { mono: true, inputmode: "decimal", hint: t("server.ip_hint", { ips: app.facts?.ips.v4.join(", ") || app.boot.server.ip }) })),
      h("details", { open: extra.some((name) => app.errors[name]) || app.openAdvanced, ontoggle: (event) => { app.openAdvanced = event.target.open; } },
        h("summary", {}, icon("chevron"), t("ui.advanced")),
        h("div", { class: "inside grid" },
          field("container_name", { mono: true, hint: t("server.container_hint"), maxlength: 50 }),
          field("shell_user", { mono: true, hint: t("server.user_hint"), maxlength: 32 }),
          field("hostname", { mono: true, optional: true, hint: t("server.hostname_hint", { hostname: app.boot.server.hostname }) }),
          h("div", { class: "field" }, h("label", { for: "timezone" }, t("field.timezone")),
            h("select", { id: "timezone", class: "input", onchange: (event) => set({ timezone: event.target.value }) },
              h("option", { value: "" }, t("server.timezone_keep", { timezone: app.boot.timezone })),
              zones.map((zone) => h("option", { value: zone, selected: zone === app.config.timezone }, zone))),
            app.errors.timezone && errorLine("timezone", app.errors.timezone)),
          field("directory", { mono: true, wide: true, value: app.boot.directory, readOnly: true, hint: t("server.directory_hint") }))),
      app.facts?.swap
        ? h("p", { class: "muted" }, t("server.swap_exists"))
        : choice({ type: "checkbox", name: "swap", checked: app.config.swap, title: t("field.swap"), text: t("server.swap_hint"), onchange: (event) => set({ swap: event.target.checked }) }),
    ],
    next: checked("server", "domain"),
  };
}

const TONES = { ok: "ok", missing: "warn", different: "warn", unknown: "unknown" };
const dnsBadge = (status) => badge(TONES[status], t(`dns_status.${status}`));

/** Yazılan alan adından adresleri hemen gösterir; geçerliliğe sunucu karar verir. */
function hostList() {
  const base = app.config.domain.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[/?#:]/)[0];
  if (!base.includes(".")) return "";
  return facts([
    [t("domain.name_panel"), h("span", { class: "mono" }, `panel.${base}`)],
    [t("domain.name_mail"), h("span", { class: "mono" }, `mail.${base}`)],
    app.config.dns_provider === "local" && [t("domain.name_ns"), h("span", { class: "mono" }, [app.config.dns_primary_ns || `ns1.${base}`, app.config.dns_secondary_ns].filter(Boolean).join(", "))],
  ]);
}

export function domain() {
  const pick = (has) => () => {
    app.hasDomain = has;
    app.dns = null;
    app.errors = {};
    if (!has) set({ domain: "", dns_primary_ns: "", dns_secondary_ns: "" });
    app.render();
  };
  const body = [h("div", { class: "choices two", role: "radiogroup", "aria-label": t("nav.domain") },
    choice({ name: "has", checked: app.hasDomain, title: t("domain.have"), text: t("domain.have_text"), onchange: pick(true) }),
    choice({ name: "has", checked: !app.hasDomain, title: t("domain.later"), text: t("domain.later_text"), onchange: pick(false) }))];
  if (!app.hasDomain) {
    body.push(notice("info", "", t("domain.later_note")));
    return { title: t("domain.title"), lead: t("domain.lead"), body, next: checked("domain", "admin") };
  }

  const names = h("div", { "aria-live": "polite" }, hostList());
  const refresh = (name) => (value) => {
    // Adı elle değiştirilmemiş ad sunucusu, alan adıyla birlikte değişir.
    if (name === "domain" && app.config.dns_primary_ns.startsWith("ns1.")) set({ domain: value, dns_primary_ns: "" });
    else set({ [name]: value });
    app.dns = null;
    document.getElementById("records")?.replaceChildren();
    names.replaceChildren(hostList());
  };
  const provider = (id) => choice({ name: "provider", checked: app.config.dns_provider === id, title: t(`domain.provider_${id}`), text: t(`domain.provider_${id}_text`),
    onchange: () => { set({ dns_provider: id }); app.dns = null; app.render(); } });
  body.push(
    section("", h("div", { class: "grid" }, field("domain", { mono: true, hint: t("domain.hint"), inputmode: "url", oninput: refresh("domain") }), h("div", {}, h("p", { class: "label" }, t("domain.names")), names)),
      h("p", { class: "hint" }, t("domain.webmail_note"))),
    section(t("domain.provider"), h("div", { class: "choices three", role: "radiogroup", "aria-label": t("domain.provider") }, provider("local"), provider("cloudflare"), provider("external")),
      app.config.dns_provider === "local" && h("div", { class: "grid" },
        field("dns_primary_ns", { mono: true, oninput: refresh("dns_primary_ns"), placeholder: `ns1.${app.config.domain || "…"}` }),
        field("dns_secondary_ns", { mono: true, optional: true, oninput: refresh("dns_secondary_ns") })),
      app.config.dns_provider === "cloudflare" && cloudflareToken()),
    section(t("domain.records"), h("p", { class: "muted" }, t("domain.records_lead")),
      button(t("domain.check"), (event) => busy(event.currentTarget, async () => {
        if (!(await validate("domain"))) return app.render({ errors: true });
        app.dns = await call("dns", { config: app.config });
        app.render();
      }), { symbol: "refresh" }),
      h("div", { id: "records" }, app.dns && recordTable(app.dns))));
  return {
    title: t("domain.title"), lead: t("domain.lead"), body,
    next: { label: t("ui.next"), run: async () => {
      // "Alan adım var" seçiliyken boş bırakılırsa sessizce alan adsız kurulum başlamasın.
      if (!app.config.domain.trim()) { app.errors = { domain: "domain_invalid" }; return app.render({ errors: true }); }
      return checked("domain", "admin").run();
    } },
  };
}

function cloudflareToken() {
  const result = h("p", { class: "hint", role: "status" });
  return h("div", {}, field("cloudflare_token", {
    type: "password", optional: true, mono: true, value: app.secret.token, hint: t("domain.token_hint"), oninput: (value) => { app.secret.token = value.trim(); result.textContent = ""; },
    after: button(t("domain.token_check"), (event) => busy(event.currentTarget, async () => {
      const { valid } = await call("cloudflare", { token: app.secret.token });
      result.textContent = t(valid === null ? "domain.token_unknown" : valid ? "domain.token_ok" : "domain.token_bad");
    })),
  }), result);
}

export function recordTable({ records, extra, ssl }) {
  const cell = (name, ...children) => h("td", { "data-label": t(`domain.col_${name}`) }, ...children);
  const found = (row) => row.status === "different" && row.found.length > 0 && h("p", {}, t("domain.found", { found: row.found.join(", ") }));
  const table = (rows) => h("div", { class: "scroll" }, h("table", { class: "stack" },
    h("thead", {}, h("tr", {}, ["type", "name", "value", "priority", "ttl", "status"].map((name) => h("th", { scope: "col" }, t(`domain.col_${name}`))))),
    h("tbody", {}, rows.map((row) => h("tr", {},
      cell("type", row.type),
      cell("name", h("span", { class: "copyable" }, h("span", { class: "mono" }, row.name), copyButton(row.name, row.name))),
      cell("value", h("div", {}, h("span", { class: "copyable" }, h("span", { class: "mono" }, row.value), copyButton(row.value, row.value)), found(row))),
      cell("priority", row.priority ?? ""),
      cell("ttl", row.ttl),
      cell("status", dnsBadge(row.status)))))));
  const registrar = records.filter((row) => row.need === "registrar");
  const more = (row) => [t(`extra.${row.id}`, row), [h("span", {}, t(`extra.${row.id}_text`, row)), found(row)], dnsBadge(row.status)];
  return h("div", { class: "records" },
    table(records.filter((row) => row.need !== "registrar")),
    registrar.length > 0 && [h("h3", {}, t("domain.registrar")), table(registrar)],
    h("h3", {}, t("domain.others")),
    facts([[t("extra.ssl"), t(`ssl.${ssl.reason}`), dnsBadge(ssl.status)], ...extra.map(more)]),
    h("p", { class: "hint" }, t("domain.dkim_note")),
    ssl.status !== "ok" && notice("info", "", t("domain.not_ready")));
}

// --- yönetici ---

/** Parola alanı, göster/gizle düğmesiyle. Değer yalnız app.secret içindedir. */
export function passwordFields({ generate = false } = {}) {
  let shown = false;
  const meter = h("div", { class: "meter", role: "status" });
  let timer;
  const measureStrength = () => {
    clearTimeout(timer);
    if (!app.secret.password) return meter.replaceChildren();
    timer = setTimeout(async () => {
      const answer = await call("password", { password: app.secret.password, names: [app.config.admin_user, app.config.admin_email.split("@")[0]] }).catch(() => null);
      if (!answer) return;
      meter.dataset.level = answer.strength;
      meter.replaceChildren(h("span", { class: "bars" }, h("i"), h("i"), h("i")), t(`admin.strength_${answer.strength}`));
    }, 250);
  };
  const eye = h("button", { type: "button", class: "btn icon", "aria-label": t("ui.show"), title: t("ui.show"), onclick: () => show(!shown) }, icon("eye"));
  function show(value) {
    shown = value;
    for (const id of ["admin_password", "password_again"]) document.getElementById(id).type = shown ? "text" : "password";
    eye.replaceChildren(icon(shown ? "eyeoff" : "eye"));
    eye.title = t(shown ? "ui.hide" : "ui.show");
    eye.setAttribute("aria-label", eye.title);
  }
  const generated = h("p", { class: "hint", role: "status" });
  const block = h("div", { class: "grid" },
    h("div", {}, field("admin_password", { type: "password", mono: true, autocomplete: "new-password", value: app.secret.password, after: eye,
      oninput: (value) => { app.secret.password = value; app.secret.weak = false; generated.textContent = ""; measureStrength(); } }), meter),
    field("password_again", { type: "password", mono: true, autocomplete: "new-password", value: app.secret.again, oninput: (value) => { app.secret.again = value; } }),
    app.errors.admin_password === "password_weak" && h("div", { class: "wide" }, choice({ type: "checkbox", name: "weak", checked: app.secret.weak, title: t("admin.weak_ok"), onchange: (event) => { app.secret.weak = event.target.checked; } })),
    generate && h("div", { class: "wide" }, button(t("admin.generate"), async () => {
      const { password } = await call("password", { generate: true });
      Object.assign(app.secret, { password, again: password, weak: false });
      for (const id of ["admin_password", "password_again"]) document.getElementById(id).value = password;
      show(true);
      generated.textContent = t("admin.generated");
      measureStrength();
    }, { symbol: "refresh" }), generated));
  if (app.secret.password) measureStrength();
  return block;
}

/** Parola kuralları sunucudadır; tekrar eşleşmesi yalnız burada bilinir. */
export async function checkPassword() {
  const { error_code, strength } = await call("password", { password: app.secret.password, names: [app.config.admin_user, app.config.admin_email.split("@")[0]] });
  const errors = {};
  if (error_code) errors.admin_password = error_code;
  else if (strength === 0 && !app.secret.weak) errors.admin_password = "password_weak";
  if (!error_code && app.secret.again !== app.secret.password) errors.password_again = "password_mismatch";
  return errors;
}

export function admin() {
  return {
    title: t("admin.title"), lead: t("admin.lead"),
    body: [
      h("div", { class: "grid" }, field("admin_user", { autocomplete: "username", maxlength: 32 }), field("admin_email", { type: "email", autocomplete: "email", hint: t("admin.email_hint") })),
      section("", passwordFields({ generate: true }), h("p", { class: "hint" }, t("admin.memory_note"))),
      twoFactor(),
    ],
    next: { label: t("ui.next"), run: async () => {
      const errors = await checkPassword();
      const valid = await validate("admin");
      app.errors = { ...app.errors, ...errors };
      if (valid && !Object.keys(errors).length) go("services");
      else app.render({ errors: true });
    } },
  };
}

function twoFactor() {
  const state = app.twoFactor;
  const box = (...children) => section(t("admin.twofa"), h("p", { class: "muted" }, t("admin.twofa_lead")), ...children);
  const remove = button(t("admin.twofa_remove"), async () => { await call("totp_clear"); app.twoFactor = null; app.render(); }, { kind: "small" });
  if (!state) {
    return box(button(t("admin.twofa_start"), (event) => busy(event.currentTarget, async () => {
      if (!(await validate("admin"))) return app.render({ errors: true });
      app.twoFactor = await call("totp_begin", { config: app.config });
      app.render();
      document.getElementById("totp")?.focus();
    }), { symbol: "lock" }));
  }
  if (state.secret) {
    const code = h("input", { id: "totp", class: "input mono", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 7, "aria-describedby": "totp-error" });
    const confirm = async () => {
      try {
        app.twoFactor = await call("totp_confirm", { code: code.value });
        app.render();
      } catch (error) {
        document.getElementById("totp-problem").replaceChildren(errorLine("totp", error.code));
        code.select();
      }
    };
    code.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); confirm(); } });
    const matrix = encode(state.uri, { border: 1 });
    return box(h("div", { class: "qr" }, qrSvg(matrix, t("admin.twofa_qr")), h("div", {},
      h("b", {}, t("admin.twofa_scan")),
      h("p", { class: "hint" }, t("admin.twofa_manual"), " ", h("span", { class: "mono" }, state.secret.match(/.{1,4}/g).join(" "))),
      h("div", { class: "field code-field" }, h("label", { for: "totp" }, t("admin.twofa_code")), h("div", { class: "with" }, code, button(t("admin.twofa_confirm"), confirm)), h("div", { id: "totp-problem" })),
      remove)));
  }
  return box(notice("ok", t("admin.twofa_on"), "", h("div", { class: "row" }, remove)),
    state.codes && h("p", {}, t("admin.twofa_codes")),
    state.codes && h("ul", { class: "codes" }, state.codes.map((code) => h("li", {}, code))),
    state.codes && button(t("admin.twofa_download"), () => download("studio-panel-kurtarma-kodlari.txt", `${state.codes.join("\n")}\n`), { symbol: "download" }));
}

// --- servisler ---

const NEEDS = { php: ["nginx"], webmail: ["postfix", "dovecot"], postfix: ["dovecot"], opendkim: ["postfix"], adminer: ["php", "mariadb"] };

export function services() {
  const { profile } = app.config;
  const fit = app.facts?.apps_ready !== false;
  const select = (id) => () => { set({ profile: id, ...app.boot.profiles[id] }); app.errors = {}; app.render(); };
  const card = (id) => choice({ name: "profile", checked: profile === id, disabled: !fit && app.boot.profiles[id]?.apps, title: t(`profile.${id}`), text: t(`profile.${id}_text`), onchange: select(id) });
  const option = (id) => choice({ type: "checkbox", name: id, checked: app.config[id], disabled: profile !== "custom" || (id === "apps" && !fit), title: t(`option.${id}`), text: t(`option.${id}_text`),
    onchange: (event) => { set({ [id]: event.target.checked }); } });
  return {
    title: t("services.title"), lead: t("services.lead"),
    body: [
      !fit && notice("warn", t("services.apps_unfit"), t("services.apps_unfit_text")),
      h("div", { class: "choices two", role: "radiogroup", "aria-label": t("services.title") }, ["hosting", "apps", "full", "custom"].map(card)),
      section(t("services.optional"), h("div", { class: "choices two" }, option("apps"), option("backups")), app.errors.apps && errorLine("apps", app.errors.apps)),
      section(t("services.core"), h("p", { class: "muted" }, t("services.core_lead")),
        h("div", { class: "scroll" }, h("table", { class: "stack" },
          h("thead", {}, h("tr", {}, ["name", "about", "needs", "version"].map((name) => h("th", { scope: "col" }, t(`services.col_${name}`))))),
          h("tbody", {}, Object.entries(app.boot.core).map(([id, version]) => h("tr", {},
            h("td", { "data-label": t("services.col_name") }, h("b", {}, t(`service.${id}`))),
            h("td", { "data-label": t("services.col_about") }, t(`about.${id}`)),
            h("td", { "data-label": t("services.col_needs") }, (NEEDS[id] ?? []).map((need) => t(`service.${need}`)).join(", ")),
            h("td", { "data-label": t("services.col_version") }, version))))))),
    ],
    next: checked("services", "security"),
  };
}

export function security() {
  const option = (id, disabled = false) => choice({ type: "checkbox", name: id, checked: app.config[id] && !disabled, disabled, title: t(`option.${id}`), text: t(`option.${id}_text`),
    onchange: (event) => { set({ [id]: event.target.checked }); if (id === "security") app.render(); } });
  const edit = (step) => button(t("ui.edit"), () => go(step), { kind: "small" });
  const found = app.facts?.firewall;
  return {
    title: t("security.title"), lead: t("security.lead"),
    body: [
      section(t("security.choices"), facts([
        [t("admin.twofa"), app.twoFactor && !app.twoFactor.secret ? t("security.twofa_on") : t("security.twofa_off"), edit("admin")],
        [t("option.backups"), app.config.backups ? t("option.backups_text") : t("security.backups_off"), edit("services")],
      ])),
      section(t("security.modules"), h("div", { class: "choices two" }, option("security"), option("fail2ban", !app.config.security))),
      section(t("security.builtin"), h("ul", { class: "bullets" }, ["php", "redis", "http", "updates", "ssh"].map((id) => h("li", {}, t(`security.${id}`))))),
      section(t("security.firewall"), h("p", {}, found ? t("security.firewall_found", { name: found }) : t("security.firewall_none")),
        app.facts && h("p", { class: "mono" }, portText(app.facts.ports))),
    ],
    next: checked("security", "summary"),
  };
}

// --- özet ---

export function summary() {
  const { config, facts: found, boot } = app;
  const group = (title, step, rows) => h("section", { class: "section" },
    h("div", { class: "title" }, h("h2", {}, title), button(t("ui.edit"), () => go(step), { kind: "small", "aria-label": `${title}: ${t("ui.edit")}` })), facts(rows));
  const mono = (value) => h("span", { class: "mono" }, value);
  const lost = !app.secret.password;
  const changes = [
    t("summary.change_packages"), t("summary.change_files", { directory: boot.directory }), t("summary.change_updater"),
    config.swap && !found?.swap && t("summary.change_swap"),
    config.hostname && t("summary.change_hostname", { hostname: config.hostname }),
    config.timezone && t("summary.change_timezone", { timezone: config.timezone }),
    config.apps && t("summary.change_apps"), config.backups && t("summary.change_backups"),
    config.security && t(config.fail2ban ? "summary.change_fail2ban" : "summary.change_security"),
  ].filter(Boolean);
  const warnings = (found?.checks ?? []).filter((row) => row.status === "warn" || row.status === "unknown");
  return {
    title: t("summary.title"), lead: t("summary.lead"),
    body: [
      app.failure && notice("fail", "", app.failure),
      h("div", { class: "columns" },
        group(t("nav.server"), "server", [
          [t("summary.version"), boot.version], [t("field.panel_name"), config.panel_name], [t("field.public_ip"), mono(config.public_ip)],
          [t("field.container_name"), mono(config.container_name)], [t("field.shell_user"), mono(config.shell_user)]]),
        group(t("nav.domain"), "domain", [
          [t("summary.address"), config.domain ? mono(`https://panel.${config.domain}`) : t("summary.tunnel")],
          [t("field.dns_provider"), config.domain ? t(`domain.provider_${config.dns_provider}`) : t("ui.none")],
          config.domain && config.dns_provider === "local" && [t("domain.name_ns"), mono([config.dns_primary_ns, config.dns_secondary_ns].filter(Boolean).join(", "))],
          app.dns && [t("extra.ssl"), t(`ssl.${app.dns.ssl.reason}`)]]),
        group(t("nav.admin"), "admin", [
          [t("field.admin_user"), config.admin_user], [t("field.admin_email"), config.admin_email],
          [t("field.admin_password"), lost ? t("ui.none") : t("summary.password_set")],
          [t("admin.twofa"), app.twoFactor && !app.twoFactor.secret ? t("security.twofa_on") : t("security.backups_off")]]),
        group(t("nav.services"), "services", [
          [t("services.title"), t(`profile.${config.profile}`)], [t("option.apps"), t(config.apps ? "yes" : "no")], [t("option.backups"), t(config.backups ? "yes" : "no")],
          [t("option.security"), t(config.security ? "yes" : "no")], [t("option.fail2ban"), t(config.security && config.fail2ban ? "yes" : "no")]])),
      section(t("summary.changes"), h("ul", { class: "bullets" }, changes.map((text) => h("li", {}, text)))),
      section("", facts([
        found && [t("summary.ports"), mono(portText(found.ports))],
        found && [t("summary.disk"), t("summary.disk_text", { min: found.min_disk, free: `${found.disk_free} GB` })],
      ])),
      section(t("summary.warnings"), warnings.length
        ? h("ul", { class: "bullets" }, warnings.map((row) => h("li", {}, `${t(`check.${row.id}`)}: ${row.code ? t(`check_note.${row.code}`, row.params) : row.value}`)))
        : h("p", { class: "muted" }, t("summary.no_warnings"))),
      lost && section(t("summary.password_again"), passwordFields()),
    ],
    note: t("summary.start_note"),
    next: { label: t("summary.start"), run: start },
  };
}

/** Hatalı alan hangi adımdaysa oraya döner. */
const FIELD_STEP = { panel_name: "server", container_name: "server", shell_user: "server", public_ip: "server", hostname: "server", timezone: "server",
  domain: "domain", dns_primary_ns: "domain", dns_secondary_ns: "domain", dns_provider: "domain", cloudflare_token: "domain", admin_user: "admin", admin_email: "admin", profile: "services", apps: "services" };

async function start() {
  app.failure = "";
  const errors = await checkPassword();
  if (Object.keys(errors).length) {
    app.errors = errors;
    // Alanlar yalnız parola kaybolduysa bu ekrandadır; değilse yönetici adımında düzeltilir.
    if (document.getElementById("admin_password")) return app.render({ errors: true });
    go("admin");
    app.errors = errors;
    return app.render({ errors: true });
  }
  try {
    await call("start", { config: app.config, admin_password: app.secret.password, weak_ok: app.secret.weak, cloudflare_token: app.secret.token, language: app.lang });
  } catch (error) {
    if (error.code === "already_started") return go("install");
    const [name] = Object.keys(error.data.errors ?? {});
    if (FIELD_STEP[name]) {
      go(FIELD_STEP[name]);
      app.errors = error.data.errors;
      return app.render({ errors: true });
    }
    app.failure = errorText(error);
    return app.render({ top: true });
  }
  app.secret = { password: "", again: "", token: "", weak: false };
  app.startedHere = true;
  return go("install");
}
