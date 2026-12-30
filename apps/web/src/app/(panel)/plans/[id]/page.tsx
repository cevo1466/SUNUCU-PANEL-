"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { api, type HostingPlan, type PlanAppRights, type PlanLimits, type PlanInput, type PlanPermissions } from "@/lib/api";
import { DEFAULT_PLAN_PERMISSIONS, parseLimit, PLAN_APP_RIGHTS, PLAN_FIELDS, PLAN_GROUPS, PLAN_PERMISSION_ITEMS } from "@/lib/plans";
import { useAction, useResource } from "@/lib/useResource";
import { serverPhp } from "@/lib/server-php";
import { PageHeader } from "@/components/layout/AppShell";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

/** Paket formu uzun olduğu için pencere değil tam sayfadır. `new`: boş paket. */
export default function PlanPage() {
  const { id } = useParams<{ id: string }>();
  const data = useResource(useCallback(async () => {
    const [{ plans }, access, php] = await Promise.all([api.plans(), api.appAccess().catch(() => null), serverPhp.read().catch(() => null)]);
    const plan = id === "new" ? null : (plans.find((item) => item.id === Number(id)) ?? undefined);
    if (plan === undefined) throw new Error("missing");
    return { plan, servers: access?.servers ?? [], versions: php?.versions.filter((item) => item.enabled).map((item) => item.name) ?? [] };
  }, [id]));
  const title = id === "new" ? "Paket oluştur" : (data.data?.plan?.name ?? "Paket");
  return (
    <>
      <PageHeader title={id === "new" ? title : <span translate="no">{title}</span>} breadcrumb={<><Link href="/plans">Paketler</Link><ChevronRightIcon aria-hidden="true" /><span translate={id === "new" ? undefined : "no"}>{title}</span></>} />
      <Loaded resource={{ ...data, error: data.error && "Paket okunamadı veya silinmiş." }} rows={10}>{({ plan, servers, versions }) => <PlanForm key={plan?.id ?? "new"} plan={plan} servers={servers} versions={versions} />}</Loaded>
    </>
  );
}

function PlanForm({ plan, servers, versions }: { plan: HostingPlan | null; servers: Array<{ id: number; name: string }>; versions: string[] }) {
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
  }));
  const [tried, setTried] = useState(false);
  const parsed = Object.fromEntries(PLAN_FIELDS.map((field) => [field.key, parseLimit(field, values[field.key])]));
  const errorOf = (key: keyof PlanLimits) => { const result = parsed[key]; return "error" in result ? result.error : undefined; };
  const needed = rights.apps_enabled ? (["disk_mb", "max_apps", "max_memory_mb", "max_cpus"] as const).filter((key) => !values[key].trim()) : [];
  const invalid = !name.trim() || PLAN_FIELDS.some(({ key }) => errorOf(key)) || needed.length > 0 || (rights.apps_enabled && rights.app_servers.length === 0);

  async function save() {
    setTried(true);
    if (invalid) return;
    const limits = Object.fromEntries(PLAN_FIELDS.map(({ key }) => [key, (parsed[key] as { value: number | null }).value])) as unknown as PlanLimits;
    const input: PlanInput = { name: name.trim(), traffic_policy: policy, php_version: php || null, ...rights, ...permissions, ...limits };
    if (await run(() => (plan ? api.updatePlan(plan.id, input) : api.createPlan(input)), plan ? "Paket kaydedildi" : "Paket oluşturuldu")) router.push("/plans");
  }

  const togglePermission = (key: keyof PlanPermissions, checked: boolean) =>
    setPermissions((prev) => ({ ...prev, [key]: checked }));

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
                    onChange={(event) => togglePermission(item.key, event.target.checked)}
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
      {PLAN_GROUPS.map((group) => (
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
