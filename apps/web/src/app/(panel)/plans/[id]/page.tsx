"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { api, type HostingPlan, type ManagedServer, type PlanAppRights, type PlanLimits, type PlanInput, type PlanPermissions } from "@/lib/api";
import { DEFAULT_PLAN_PERMISSIONS, parseLimit, PLAN_APP_RIGHTS, PLAN_FIELDS, PLAN_GROUPS, PLAN_PERMISSION_ITEMS, PLAN_TECH_ITEMS } from "@/lib/plans";
import { useAction, useResource } from "@/lib/useResource";
import { serverPhp } from "@/lib/server-php";
import { PageHeader } from "@/components/layout/AppShell";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

type PlatformMode = "linux_only" | "windows_only" | "both";

function platformModeOf(p: Pick<PlanPermissions, "allow_linux_hosting" | "allow_windows_hosting">): PlatformMode {
  if (p.allow_linux_hosting && p.allow_windows_hosting) return "both";
  if (p.allow_windows_hosting) return "windows_only";
  return "linux_only";
}

/** Paket formu uzun olduğu için pencere değil tam sayfadır. `new`: boş paket. */
export default function PlanPage() {
  const { id } = useParams<{ id: string }>();
  const data = useResource(useCallback(async () => {
    const [{ plans }, access, php, inv] = await Promise.all([
      api.plans(),
      api.appAccess().catch(() => null),
      serverPhp.read().catch(() => null),
      api.servers().catch(() => null),
    ]);
    const plan = id === "new" ? null : (plans.find((item) => item.id === Number(id)) ?? undefined);
    if (plan === undefined) throw new Error("missing");
    return {
      plan,
      servers: access?.servers ?? [],
      managedServers: inv?.servers ?? [],
      versions: php?.versions.filter((item) => item.enabled).map((item) => item.name) ?? [],
    };
  }, [id]));
  const title = id === "new" ? "Paket oluştur" : (data.data?.plan?.name ?? "Paket");
  return (
    <>
      <PageHeader title={id === "new" ? title : <span translate="no">{title}</span>} breadcrumb={<><Link href="/plans">Paketler</Link><ChevronRightIcon aria-hidden="true" /><span translate={id === "new" ? undefined : "no"}>{title}</span></>} />
      <Loaded resource={{ ...data, error: data.error && "Paket okunamadı veya silinmiş." }} rows={10}>
        {({ plan, servers, managedServers, versions }) => (
          <PlanForm key={plan?.id ?? "new"} plan={plan} servers={servers} managedServers={managedServers} versions={versions} />
        )}
      </Loaded>
    </>
  );
}

function PlanForm({
  plan,
  servers,
  managedServers,
  versions,
}: {
  plan: HostingPlan | null;
  servers: Array<{ id: number; name: string }>;
  managedServers: ManagedServer[];
  versions: string[];
}) {
  const router = useRouter();
  const { busy, error, run } = useAction();
  const [name, setName] = useState(plan?.name ?? "");
  const [policy, setPolicy] = useState(plan?.traffic_policy ?? "warn");
  const [php, setPhp] = useState(plan?.php_version ?? "");
  const [values, setValues] = useState(() => Object.fromEntries(PLAN_FIELDS.map(({ key }) => [key, plan?.[key] == null ? "" : String(plan[key])])) as Record<keyof PlanLimits, string>);
  const [rights, setRights] = useState<PlanAppRights>({ apps_enabled: plan?.apps_enabled ?? false, allow_github: plan?.allow_github ?? false, allow_auto_deploy: plan?.allow_auto_deploy ?? false, allow_store: plan?.allow_store ?? false, allow_compose: plan?.allow_compose ?? false, app_servers: plan?.app_servers ?? [] });
  const [permissions, setPermissions] = useState<PlanPermissions>(() => ({
    allow_domain_create: plan?.allow_domain_create ?? DEFAULT_PLAN_PERMISSIONS.allow_domain_create,
    allow_domain_delete: plan?.allow_domain_delete ?? DEFAULT_PLAN_PERMISSIONS.allow_domain_delete,
    allow_subdomains: plan?.allow_subdomains ?? DEFAULT_PLAN_PERMISSIONS.allow_subdomains,
    allow_aliases: plan?.allow_aliases ?? DEFAULT_PLAN_PERMISSIONS.allow_aliases,
    allow_dns: plan?.allow_dns ?? DEFAULT_PLAN_PERMISSIONS.allow_dns,
    allow_ssl: plan?.allow_ssl ?? DEFAULT_PLAN_PERMISSIONS.allow_ssl,
    allow_mail: plan?.allow_mail ?? DEFAULT_PLAN_PERMISSIONS.allow_mail,
    allow_ftp: plan?.allow_ftp ?? DEFAULT_PLAN_PERMISSIONS.allow_ftp,
    allow_databases: plan?.allow_databases ?? DEFAULT_PLAN_PERMISSIONS.allow_databases,
    allow_wordpress: plan?.allow_wordpress ?? DEFAULT_PLAN_PERMISSIONS.allow_wordpress,
    allow_backups: plan?.allow_backups ?? DEFAULT_PLAN_PERMISSIONS.allow_backups,
    allow_linux_hosting: plan?.allow_linux_hosting ?? DEFAULT_PLAN_PERMISSIONS.allow_linux_hosting,
    allow_windows_hosting: plan?.allow_windows_hosting ?? DEFAULT_PLAN_PERMISSIONS.allow_windows_hosting,
    default_platform: plan?.default_platform ?? DEFAULT_PLAN_PERMISSIONS.default_platform,
    allow_platform_choice: plan?.allow_platform_choice ?? DEFAULT_PLAN_PERMISSIONS.allow_platform_choice,
    server_assignment_mode: plan?.server_assignment_mode ?? DEFAULT_PLAN_PERMISSIONS.server_assignment_mode,
    linux_servers: plan?.linux_servers ?? DEFAULT_PLAN_PERMISSIONS.linux_servers,
    windows_servers: plan?.windows_servers ?? DEFAULT_PLAN_PERMISSIONS.windows_servers,
    allow_php: plan?.allow_php ?? DEFAULT_PLAN_PERMISSIONS.allow_php,
    allow_aspnet_core: plan?.allow_aspnet_core ?? DEFAULT_PLAN_PERMISSIONS.allow_aspnet_core,
    allow_aspnet_framework: plan?.allow_aspnet_framework ?? DEFAULT_PLAN_PERMISSIONS.allow_aspnet_framework,
    allow_classic_asp: plan?.allow_classic_asp ?? DEFAULT_PLAN_PERMISSIONS.allow_classic_asp,
    allow_mysql: plan?.allow_mysql ?? DEFAULT_PLAN_PERMISSIONS.allow_mysql,
    allow_mssql: plan?.allow_mssql ?? DEFAULT_PLAN_PERMISSIONS.allow_mssql,
  }));
  const [tried, setTried] = useState(false);

  const linuxNodes = [{ id: 0, name: "Bu sunucu (yerel Linux)" }, ...managedServers.filter((s) => s.platform !== "windows").map((s) => ({ id: s.id, name: `${s.name} (${s.host})` }))];
  const windowsNodes = managedServers.filter((s) => s.platform === "windows");

  const parsed = Object.fromEntries(PLAN_FIELDS.map((field) => [field.key, parseLimit(field, values[field.key])]));
  const errorOf = (key: keyof PlanLimits) => { const result = parsed[key]; return "error" in result ? result.error : undefined; };
  const needed = rights.apps_enabled ? (["disk_mb", "max_apps", "max_memory_mb", "max_cpus"] as const).filter((key) => !values[key].trim()) : [];
  const invalid = !name.trim() || PLAN_FIELDS.some(({ key }) => errorOf(key)) || needed.length > 0 || (rights.apps_enabled && rights.app_servers.length === 0);

  const platformMode = platformModeOf(permissions);
  function setPlatformMode(mode: PlatformMode) {
    setPermissions((prev) => {
      if (mode === "linux_only") {
        return { ...prev, allow_linux_hosting: true, allow_windows_hosting: false, default_platform: "linux", allow_platform_choice: false };
      }
      if (mode === "windows_only") {
        return {
          ...prev,
          allow_linux_hosting: false,
          allow_windows_hosting: true,
          default_platform: "windows",
          allow_platform_choice: false,
          allow_aspnet_core: true,
          allow_aspnet_framework: true,
          allow_mssql: true,
        };
      }
      return {
        ...prev,
        allow_linux_hosting: true,
        allow_windows_hosting: true,
        allow_platform_choice: true,
        allow_aspnet_core: prev.allow_aspnet_core || !plan,
        allow_aspnet_framework: prev.allow_aspnet_framework || !plan,
      };
    });
  }

  function toggleServerIn(field: "linux_servers" | "windows_servers", serverId: number, checked: boolean) {
    setPermissions((prev) => ({
      ...prev,
      [field]: checked ? [...new Set([...prev[field], serverId])] : prev[field].filter((id) => id !== serverId),
    }));
  }

  async function save() {
    setTried(true);
    if (invalid) return;
    const limits = Object.fromEntries(PLAN_FIELDS.map(({ key }) => [key, (parsed[key] as { value: number | null }).value])) as unknown as PlanLimits;
    const input: PlanInput = { name: name.trim(), traffic_policy: policy, php_version: php || null, ...rights, ...permissions, ...limits };
    if (await run(() => (plan ? api.updatePlan(plan.id, input) : api.createPlan(input)), plan ? "Paket kaydedildi" : "Paket oluşturuldu")) router.push("/plans");
  }

  return (
    <form className="sp-stack" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Panel>
        <PanelBody>
          <div className="sp-stack">
            <Field label="Paket adı" className="sp-field--half" error={tried && !name.trim() ? "Pakete bir ad verin." : undefined}><input className="sp-input" value={name} maxLength={60} autoComplete="off" onChange={(event) => setName(event.target.value)} /></Field>
            <Note>Boş bırakılan sınır uygulanmaz. Sınırı düşürmek var olanları silmez, yalnız yenisini engeller{plan?.customers ? `. Değişiklik bu paketteki ${plan.customers} hesaba hemen uygulanır` : ""}.</Note>
          </div>
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHead title="Barındırma platformları ve sunucu ataması" note="Linux, Windows veya her iki platform; otomatik veya manuel sunucu seçimi" />
        <PanelBody>
          <div className="sp-stack">
            <div className="sp-form-grid">
              <Field label="Platform kapsamı" hint="Müşteriye paket atandığında seçilen platform ve sunucu yetkileri otomatik uygulanır.">
                <select className="sp-select" value={platformMode} onChange={(e) => setPlatformMode(e.target.value as PlatformMode)}>
                  <option value="linux_only">Yalnızca Linux hosting</option>
                  <option value="windows_only">Yalnızca Windows hosting</option>
                  <option value="both">Linux ve Windows hosting</option>
                </select>
              </Field>
              <Field label="Varsayılan hosting platformu">
                <select
                  className="sp-select"
                  value={permissions.default_platform}
                  disabled={platformMode !== "both"}
                  onChange={(e) => setPermissions((prev) => ({ ...prev, default_platform: e.target.value as "linux" | "windows" }))}
                >
                  {permissions.allow_linux_hosting && <option value="linux">Linux Hosting</option>}
                  {permissions.allow_windows_hosting && <option value="windows">Windows Hosting</option>}
                </select>
              </Field>
              <Field label="Sunucu ataması" hint="Otomatik modda kapasite ve sağlık durumuna göre en uygun sunucu seçilir.">
                <select
                  className="sp-select"
                  value={permissions.server_assignment_mode}
                  onChange={(e) => setPermissions((prev) => ({ ...prev, server_assignment_mode: e.target.value as "auto" | "manual" }))}
                >
                  <option value="auto">Otomatik sunucu ataması (önerilen)</option>
                  <option value="manual">Manuel sunucu seçimi</option>
                </select>
              </Field>
            </div>

            {platformMode === "both" && (
              <label className="sp-check">
                <input
                  type="checkbox"
                  checked={permissions.allow_platform_choice}
                  onChange={(e) => setPermissions((prev) => ({ ...prev, allow_platform_choice: e.target.checked }))}
                />
                <span>Müşteri alan adı eklerken Linux veya Windows platformunu seçebilsin</span>
              </label>
            )}

            <div className="sp-form-grid">
              {permissions.allow_linux_hosting && (
                <fieldset className="sp-stack">
                  <legend className="sp-label">İzin verilen Linux sunucuları</legend>
                  <p className="sp-hint">Boş bırakılırsa yerel Linux sunucusu kullanılır.</p>
                  {linuxNodes.map((srv) => (
                    <label className="sp-check" key={`lin-${srv.id}`}>
                      <input
                        type="checkbox"
                        checked={permissions.linux_servers.includes(srv.id)}
                        onChange={(e) => toggleServerIn("linux_servers", srv.id, e.target.checked)}
                      />
                      <span translate="no">{srv.name}</span>
                    </label>
                  ))}
                </fieldset>
              )}

              {permissions.allow_windows_hosting && (
                <fieldset className="sp-stack">
                  <legend className="sp-label">İzin verilen Windows sunucuları</legend>
                  <p className="sp-hint">
                    Hiçbiri işaretlenmezse etkin ve kapasitesi uygun tüm Windows sunucuları otomatik olarak kullanılır.
                  </p>
                  {windowsNodes.length === 0 ? (
                    <Note tone="warn">
                      Henüz bağlı bir Windows sunucusu yok. Modül Merkezinden Windows Hosting kurulum sihirbazıyla sunucu bağlayabilirsiniz.
                    </Note>
                  ) : (
                    windowsNodes.map((srv) => (
                      <label className="sp-check" key={`win-${srv.id}`}>
                        <input
                          type="checkbox"
                          checked={permissions.windows_servers.includes(srv.id)}
                          onChange={(e) => toggleServerIn("windows_servers", srv.id, e.target.checked)}
                        />
                        <span translate="no">
                          {srv.name} ({srv.host}) — {srv.status === "online" ? "çevrimiçi" : srv.status}
                        </span>
                      </label>
                    ))
                  )}
                </fieldset>
              )}
            </div>

            <fieldset className="sp-stack">
              <legend className="sp-label">Desteklenen teknolojiler</legend>
              <div className="sp-form-grid">
                {PLAN_TECH_ITEMS.filter(
                  (item) =>
                    (item.platform === "linux" && permissions.allow_linux_hosting) ||
                    (item.platform === "windows" && permissions.allow_windows_hosting),
                ).map((item) => (
                  <label className="sp-check" key={item.key} style={{ alignItems: "flex-start" }}>
                    <input
                      type="checkbox"
                      checked={permissions[item.key]}
                      onChange={(e) => setPermissions((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                    />
                    <span>
                      <strong>{item.label}</strong>
                      <br />
                      <span className="sp-hint">{item.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHead title="Barındırma yetkileri" note="Müşteri ve bayilerin bu pakette yapabileceği işlemler" />
        <PanelBody>
          <div className="sp-stack">
            <p className="sp-hint">Kapalı olan yetkiler hem API seviyesinde engellenir hem de arayüzde gizlenir. Bayi, kendi paketinde kapalı olan bir yetkiyi müşterisine veremez.</p>
            <div className="sp-form-grid">
              {PLAN_PERMISSION_ITEMS.map((item) => (
                <label className="sp-check" key={item.key} style={{ alignItems: "flex-start" }}>
                  <input
                    type="checkbox"
                    checked={permissions[item.key]}
                    onChange={(event) => setPermissions((prev) => ({ ...prev, [item.key]: event.target.checked }))}
                  />
                  <span>
                    <strong>{item.label}</strong>
                    <br />
                    <span className="sp-hint">{item.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </PanelBody>
      </Panel>
      {PLAN_GROUPS.filter((g) => g.id !== "windows_resources" || permissions.allow_windows_hosting).map((group) => (
        <Panel key={group.id}>
          <PanelHead title={group.title} />
          <PanelBody>
            <div className="sp-stack">
              {group.note && <p className="sp-hint">{group.note}</p>}
              {group.id === "apps" && (
                <>
                  <label className="sp-check"><input type="checkbox" checked={rights.apps_enabled} onChange={(event) => setRights({ ...rights, apps_enabled: event.target.checked })} /><span>Müşteri kendi uygulamasını yayınlayabilsin</span></label>
                  {rights.apps_enabled && (
                    <>
                      <Note tone="warn">Müşterinin kodu seçtiğiniz sunucuda derlenir ve çalışır. Uygulamalar sınırlı konteynerlerde ve ayrı ağlarda açılır ama sunucunun çekirdeği ortaktır. Tanımadığınız müşteriler için ayrı bir hedef sunucu seçin.</Note>
                      {PLAN_APP_RIGHTS.map(({ key, label }) => <label className="sp-check" key={key}><input type="checkbox" checked={rights[key]} onChange={(event) => setRights({ ...rights, [key]: event.target.checked })} /><span>{label}</span></label>)}
                      <fieldset className="sp-stack">
                        <legend className="sp-label">Uygulamaların çalışacağı sunucular</legend>
                        {servers.length === 0 && <p className="sp-hint">Uygulamalar modülü kapalı ve bağlı uzak sunucu yok.</p>}
                        {servers.map((server) => <label className="sp-check" key={server.id}><input type="checkbox" checked={rights.app_servers.includes(server.id)} onChange={(event) => setRights({ ...rights, app_servers: event.target.checked ? [...rights.app_servers, server.id] : rights.app_servers.filter((item) => item !== server.id) })} /><span translate="no">{server.name}</span></label>)}
                        {tried && rights.app_servers.length === 0 && <p className="sp-field-error">En az bir hedef sunucu seçin.</p>}
                      </fieldset>
                    </>
                  )}
                </>
              )}
              {(group.id !== "apps" || rights.apps_enabled) && (
                <div className="sp-form-grid">
                  {PLAN_FIELDS.filter((field) => field.group === group.id).map((field) => (
                    <Field key={field.key} label={field.label} hint={field.hint} error={errorOf(field.key) ?? (tried && (needed as string[]).includes(field.key) ? "Uygulama yayınlama açıkken bu sınır gerekir." : undefined)}>
                      <input className="sp-input" inputMode={field.decimal ? "decimal" : "numeric"} placeholder="Sınırsız" value={values[field.key]} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} />
                    </Field>
                  ))}
                  {group.id === "space" && (
                    <Field label="Trafik dolunca" hint="Durdurulan siteler yeni ayda veya paket yükseltilince kendiliğinden açılır.">
                      <select className="sp-select" value={policy} onChange={(event) => setPolicy(event.target.value as typeof policy)}><option value="warn">Yalnız uyar</option><option value="pause">Siteleri ay sonuna dek durdur</option></select>
                    </Field>
                  )}
                  {group.id === "resources" && (
                    <Field label="Yeni sitelerin PHP sürümü" hint="Var olan siteleri değiştirmez.">
                      <select className="sp-select" value={php} onChange={(event) => setPhp(event.target.value)}><option value="">Panelin varsayılanı</option>{[...new Set([...versions, ...(php ? [php] : [])])].map((version) => <option key={version} value={version}>PHP {version}</option>)}</select>
                    </Field>
                  )}
                </div>
              )}
            </div>
          </PanelBody>
        </Panel>
      ))}
      {error && <div role="alert"><Note tone="err">{error}</Note></div>}
      {tried && invalid && <div role="alert"><Note tone="err">İşaretli alanları düzeltin.</Note></div>}
      <div className="sp-row"><Button variant="primary" type="submit" loading={busy !== null}>{plan ? "Paketi kaydet" : "Paketi oluştur"}</Button><Link className="sp-btn sp-btn--ghost" href="/plans">Vazgeç</Link></div>
    </form>
  );
}
