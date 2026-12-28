"use client";

import { useCallback, useEffect, useState } from "react";
import { UserGroupIcon } from "@heroicons/react/24/outline";
import { PASSWORD_HINT, passwordProblem } from "@studio-panel/shared";
import { api, ApiError, type Customer, type CustomerDisk, type Domain, type HostingPlan, type PlanAppRights, type PlanLimits } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { PLAN_APP_RIGHTS, PLAN_FIELDS, planSummary } from "@/lib/plans";
import { AppShell, PageHeader, useShell } from "@/components/layout/AppShell";
import { UsageDetails } from "@/components/features/UsageDetails";
import { FormModal, ListError, useAction, usePolled } from "@/components/features/docker/shared";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

export default function CustomersPage() {
  return (
    <AppShell>
      <Customers />
    </AppShell>
  );
}

function Customers() {
  const { user } = useShell();
  const read = useCallback(async () => {
    const [{ customers }, { plans }] = await Promise.all([api.customers(), api.plans()]);
    return { customers, plans };
  }, []);
  const { data, error, reload } = usePolled(read, 30_000);
  const act = useAction(reload);
  const isAdmin = user?.role === "admin";
  const canAccess = user?.role === "admin" || user?.role === "reseller";
  const [disk, setDisk] = useState<Map<number, CustomerDisk> | "failed" | null>(null);
  const [traffic, setTraffic] = useState<Map<number, CustomerDisk> | "failed" | null>(null);
  const [adding, setAdding] = useState(false);
  const [access, setAccess] = useState<{ email: string; password: string } | null>(null);
  const [managedId, setManagedId] = useState<number | null>(null);
  const [removing, setRemoving] = useState<Customer | null>(null);
  const [editing, setEditing] = useState<HostingPlan | "new" | null>(null);
  const [removingPlan, setRemovingPlan] = useState<HostingPlan | null>(null);

  useEffect(() => {
    if (!canAccess) return;
    let active = true;
    api.customersDisk().then(
      (result) => {
        if (active) setDisk(new Map(result.disk.map((row) => [row.id, row])));
      },
      () => {
        if (active) setDisk("failed");
      },
    );
    api.customersTraffic().then(
      (result) => {
        if (active) setTraffic(new Map(result.traffic.map((row) => [row.id, row])));
      },
      () => {
        if (active) setTraffic("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [canAccess]);

  const header = <PageHeader title="Müşteriler ve paketler" breadcrumb="Web siteleri" />;
  if (user && !canAccess) {
    return (
      <>
        {header}
        <Panel>
          <EmptyState icon={UserGroupIcon} title="Bu sayfa yalnız yönetici ve bayilere açık" text="Kendi paketinizi Panel özeti sayfasında görebilirsiniz." />
        </Panel>
      </>
    );
  }

  const planOf = (customer: Customer) => data?.plans.find((plan) => plan.id === customer.plan_id) ?? null;
  const managed = data?.customers.find((customer) => customer.id === managedId) ?? null;

  function diskText(customer: Customer): string {
    if (disk === null) return "Ölçülüyor";
    const row = disk === "failed" ? undefined : disk.get(customer.id);
    if (!row) return "Ölçülemedi";
    const limit = planOf(customer)?.disk_mb;
    return `${row.complete ? "" : "En az "}${formatBytes(row.bytes)}${limit ? ` / ${formatBytes(limit * 1024 * 1024)}` : ""}`;
  }

  function trafficText(customer: Customer): string {
    if (traffic === null) return "Ölçülüyor";
    const row = traffic === "failed" ? undefined : traffic.get(customer.id);
    if (!row) return "Ölçülemedi";
    const limit = planOf(customer)?.traffic_gb;
    return `${row.complete ? "" : "En az "}${formatBytes(row.bytes)}${limit ? ` / ${limit} GB` : ""}`;
  }

  return (
    <>
      {header}
      <div className="sp-stack">
        <Panel>
          <PanelHead
            title="Müşteriler"
            actions={
              <Button size="sm" variant="primary" disabled={!data} onClick={() => setAdding(true)}>
                Müşteri ekle
              </Button>
            }
          />
          <ListError error={error} />
          <PanelBody flush>
            {!data ? (
              !error && <LoadingRow label="Müşteriler okunuyor" />
            ) : data.customers.length === 0 ? (
              <EmptyState icon={UserGroupIcon} title="Henüz müşteri yok" text="Müşteri yalnız kendisine verilen domainleri görür ve yönetir." />
            ) : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Müşteri</th>
                      <th>Paket</th>
                      <th>Domain</th>
                      <th>Disk</th>
                      <th>Trafik</th>
                      <th className="sp-cell-actions">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.customers.map((customer) => (
                      <tr key={customer.id}>
                        <td style={{ overflowWrap: "anywhere" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <strong>{customer.username}</strong>
                            {customer.role === "reseller" && <Badge tone="info">Bayi</Badge>}
                          </div>
                          <div className="sp-hint">
                            {customer.email}
                            {customer.reseller_username ? ` · Bayi: ${customer.reseller_username}` : ""}
                          </div>
                        </td>
                        <td data-label="Paket">{planOf(customer)?.name ?? "Sınırsız"}</td>
                        <td data-label="Domain">
                          {customer.usage.domains}
                          {planOf(customer)?.max_domains ? ` / ${planOf(customer)!.max_domains}` : ""}
                        </td>
                        <td data-label="Disk">{diskText(customer)}</td>
                        <td data-label="Trafik">{trafficText(customer)}</td>
                        <td className="sp-cell-actions">
                          <Button size="sm" aria-label={`${customer.username} hesabını yönet`} onClick={() => setManagedId(customer.id)}>
                            Yönet
                          </Button>{" "}
                          <Button size="sm" variant="ghost" aria-label={`${customer.username} hesabını sil`} onClick={() => setRemoving(customer)}>
                            Sil
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHead
            title="Hosting paketleri"
            note="Paketi olmayan müşteri sınırsızdır"
            actions={
              isAdmin ? (
                <Button size="sm" disabled={!data} onClick={() => setEditing("new")}>
                  Paket oluştur
                </Button>
              ) : undefined
            }
          />
          <PanelBody flush>
            {!data ? (
              !error && <LoadingRow label="Paketler okunuyor" />
            ) : data.plans.length === 0 ? (
              <EmptyState title="Henüz paket yok" text="Paket; domain, disk, trafik, veritabanı, e-posta, FTP, görev, uygulama ve bayi müşteri sınırlarını belirler." />
            ) : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Paket</th>
                      <th>Sınırlar</th>
                      <th>Müşteri</th>
                      {isAdmin && <th className="sp-cell-actions">İşlem</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {data.plans.map((plan) => (
                      <tr key={plan.id}>
                        <td style={{ overflowWrap: "anywhere" }}>
                          <strong>{plan.name}</strong>
                        </td>
                        <td data-label="Sınırlar">{planSummary(plan)}</td>
                        <td data-label="Müşteri">{plan.customers}</td>
                        {isAdmin && (
                          <td className="sp-cell-actions">
                            <Button size="sm" aria-label={`${plan.name} paketini düzenle`} onClick={() => setEditing(plan)}>
                              Düzenle
                            </Button>{" "}
                            <Button size="sm" variant="ghost" aria-label={`${plan.name} paketini sil`} onClick={() => setRemovingPlan(plan)}>
                              Sil
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PanelBody>
        </Panel>
      </div>

      {adding && data && (
        <CustomerForm
          plans={data.plans}
          isAdmin={isAdmin}
          onClose={() => setAdding(false)}
          onSaved={async (result) => {
            setAccess(result);
            await reload();
          }}
        />
      )}
      {isAdmin && editing && (
        <PlanForm plan={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />
      )}
      {managed && data && <ManageCustomer customer={managed} plans={data.plans} reload={reload} onClose={() => setManagedId(null)} />}
      <Modal
        open={access !== null}
        onClose={() => undefined}
        locked
        title="Müşteri hesabı açıldı"
        footer={
          <Button variant="primary" onClick={() => setAccess(null)}>
            Bilgileri kaydettim
          </Button>
        }
      >
        {access && (
          <div className="sp-stack">
            <p>Müşteri panele bu bilgilerle girer. Yönet düğmesinden domain verebilirsiniz.</p>
            <Field label="E-posta">
              <input className="sp-input sp-mono" readOnly value={access.email} />
            </Field>
            <Field label="Parola">
              <input className="sp-input sp-mono" readOnly value={access.password} />
            </Field>
            <Note tone="warn">Parola bir daha gösterilmez.</Note>
          </div>
        )}
      </Modal>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Müşteri hesabını sil"
        description={
          removing?.usage.domains
            ? `${removing.email} panele artık giremez. ${removing.usage.domains} domaini silinmez, size geçer ve yayında kalır.`
            : `${removing?.email ?? ""} panele artık giremez.`
        }
        onConfirm={async () => {
          const target = removing!;
          await act(() => api.deleteCustomer(target.id), "Müşteri hesabı silindi", "Müşteri hesabı silinemedi", target.email);
          setRemoving(null);
        }}
      />
      {isAdmin && (
        <ConfirmDialog
          open={removingPlan !== null}
          onClose={() => setRemovingPlan(null)}
          title="Paketi sil"
          description={`${removingPlan?.name ?? ""} paketi silinecek. Müşterisi olan paket silinemez.`}
          onConfirm={async () => {
            const target = removingPlan!;
            await act(() => api.deletePlan(target.id), "Paket silindi", "Paket silinemedi", target.name);
            setRemovingPlan(null);
          }}
        />
      )}
    </>
  );
}

function PlanSelect({ plans, value, onChange }: { plans: HostingPlan[]; value: number | null; onChange: (id: number | null) => void }) {
  const current = plans.find((plan) => plan.id === value);
  return (
    <Field label="Paket" hint={current ? planSummary(current) : "Müşteri hiçbir sayıyla sınırlanmaz."}>
      <select className="sp-select" value={value ?? ""} onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}>
        <option value="">Sınırsız</option>
        {plans.map((plan) => (
          <option key={plan.id} value={plan.id}>
            {plan.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function CustomerForm({
  plans,
  isAdmin,
  onClose,
  onSaved,
}: {
  plans: HostingPlan[];
  isAdmin: boolean;
  onClose: () => void;
  onSaved: (access: { email: string; password: string }) => Promise<void>;
}) {
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"customer" | "reseller">("customer");
  const [planId, setPlanId] = useState<number | null>(null);

  async function save() {
    if (username.trim().length < 3) throw new Error("Kullanıcı adı en az 3 karakter olmalı.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) throw new Error("Geçerli bir e-posta adresi yazın.");
    const problem = password ? passwordProblem(password) : null;
    if (problem) throw new Error(problem);
    await onSaved(
      await api.createCustomer({
        username: username.trim(),
        email: email.trim(),
        password: password || undefined,
        plan_id: planId,
        ...(isAdmin ? { role } : {}),
      }),
    );
  }

  return (
    <FormModal title="Müşteri ekle" submitLabel="Hesabı aç" onClose={onClose} onSubmit={save}>
      <Field label="Kullanıcı adı">
        <input className="sp-input" value={username} maxLength={100} autoComplete="off" onChange={(event) => setUsername(event.target.value)} />
      </Field>
      <Field label="E-posta" hint="Panele bu adresle girer.">
        <input className="sp-input" type="email" value={email} maxLength={255} autoComplete="off" onChange={(event) => setEmail(event.target.value)} />
      </Field>
      <Field label="Parola" hint={`Boş bırakırsanız panel üretir. ${PASSWORD_HINT}`}>
        <input className="sp-input" type="password" value={password} autoComplete="new-password" onChange={(event) => setPassword(event.target.value)} />
      </Field>
      {isAdmin && (
        <Field
          label="Hesap türü"
          hint={role === "reseller" ? "Bayi kendi müşterilerini açabilir ve onlara domain verebilir." : "Müşteri yalnız kendisine verilen domainleri yönetir."}
        >
          <select className="sp-select" value={role} onChange={(event) => setRole(event.target.value as "customer" | "reseller")}>
            <option value="customer">Müşteri</option>
            <option value="reseller">Bayi</option>
          </select>
        </Field>
      )}
      <PlanSelect plans={plans} value={planId} onChange={setPlanId} />
    </FormModal>
  );
}

function PlanForm({ plan, onClose, onSaved }: { plan: HostingPlan | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(plan?.name ?? "");
  const [values, setValues] = useState(() =>
    Object.fromEntries(PLAN_FIELDS.map(({ key }) => [key, plan?.[key] != null ? String(plan[key]) : ""])) as Record<keyof PlanLimits, string>,
  );

  const [policy, setPolicy] = useState(plan?.traffic_policy ?? "warn");
  const [rights, setRights] = useState<PlanAppRights>({
    apps_enabled: plan?.apps_enabled ?? false,
    allow_github: plan?.allow_github ?? false,
    allow_auto_deploy: plan?.allow_auto_deploy ?? false,
    allow_store: plan?.allow_store ?? false,
    allow_compose: plan?.allow_compose ?? false,
    app_servers: plan?.app_servers ?? [],
  });
  const [servers, setServers] = useState<Array<{ id: number; name: string }> | null>(null);
  useEffect(() => {
    api.appAccess().then((access) => setServers(access.servers), () => setServers([]));
  }, []);

  async function save() {
    if (!name.trim()) throw new Error("Pakete bir ad verin.");
    const limits = {} as PlanLimits;
    for (const { key, label, min, decimal } of PLAN_FIELDS) {
      const text = values[key].trim();
      if (!text) {
        limits[key] = null;
        continue;
      }
      if (decimal) {
        const normalized = text.replace(",", ".");
        const parsed = Number(normalized);
        if (!/^\d{1,6}(?:\.\d{1,3})?$/.test(normalized) || !Number.isFinite(parsed) || parsed < min) {
          throw new Error(`${label}: ${min.toLocaleString("tr-TR")} veya daha büyük bir sayı yazın.`);
        }
        limits[key] = parsed;
      } else {
        if (!/^\d{1,9}$/.test(text) || Number(text) < min) {
          throw new Error(`${label}: ${min} veya daha büyük bir tam sayı yazın.`);
        }
        limits[key] = Number(text);
      }
    }
    const input = { name: name.trim(), traffic_policy: policy, ...rights, ...limits };
    await (plan ? api.updatePlan(plan.id, input) : api.createPlan(input));
    await onSaved();
  }

  return (
    <FormModal title={plan ? "Paketi düzenle" : "Paket oluştur"} submitLabel="Kaydet" onClose={onClose} onSubmit={save}>
      <Field label="Paket adı">
        <input className="sp-input" value={name} maxLength={60} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      </Field>
      <Note>Boş bırakılan sınır uygulanmaz. Sınırı düşürmek var olan hesapları silmez, yalnız yenisini engeller.</Note>
      {PLAN_FIELDS.map(({ key, label, decimal, hint }) => (
        <Field key={key} label={label} hint={hint}>
          <input
            className="sp-input"
            inputMode={decimal ? "decimal" : "numeric"}
            placeholder="Sınırsız"
            value={values[key]}
            onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
          />
        </Field>
      ))}
      <Field label="Trafik dolunca" hint="Durdurulan siteler yeni ayda veya paket yükseltilince kendiliğinden açılır.">
        <select className="sp-select" value={policy} onChange={(event) => setPolicy(event.target.value as typeof policy)}>
          <option value="warn">Yalnız uyar</option>
          <option value="pause">Siteleri ay sonuna dek durdur</option>
        </select>
      </Field>
      <label className="sp-row">
        <input
          type="checkbox"
          checked={rights.apps_enabled}
          onChange={(event) => setRights((current) => ({ ...current, apps_enabled: event.target.checked }))}
        />
        Müşteri kendi uygulamasını yayınlayabilsin
      </label>
      {rights.apps_enabled && (
        <>
          <Note tone="warn">
            Müşterinin kodu seçtiğiniz sunucuda derlenir ve çalışır. Uygulamalar sınırlı konteynerlerde ve ayrı ağlarda açılır ama sunucunun
            çekirdeği ortaktır. Tanımadığınız müşteriler için ayrı bir hedef sunucu seçin. Disk, uygulama sayısı, bellek ve işlemci
            sınırları bu izinle birlikte zorunludur.
          </Note>
          {PLAN_APP_RIGHTS.map(({ key, label }) => (
            <label className="sp-row" key={key}>
              <input type="checkbox" checked={rights[key]} onChange={(event) => setRights((current) => ({ ...current, [key]: event.target.checked }))} />
              {label}
            </label>
          ))}
          <fieldset className="sp-stack">
            <legend className="sp-label">Uygulamaların çalışacağı sunucular</legend>
            {servers?.length === 0 && <span className="sp-hint">Uygulamalar modülü kapalı ve bağlı uzak sunucu yok.</span>}
            {servers?.map((server) => (
              <label className="sp-row" key={server.id}>
                <input
                  type="checkbox"
                  checked={rights.app_servers.includes(server.id)}
                  onChange={(event) =>
                    setRights((current) => ({
                      ...current,
                      app_servers: event.target.checked
                        ? [...current.app_servers, server.id]
                        : current.app_servers.filter((id) => id !== server.id),
                    }))
                  }
                />
                {server.name}
              </label>
            ))}
          </fieldset>
        </>
      )}
    </FormModal>
  );
}

function ManageCustomer({
  customer,
  plans,
  reload,
  onClose,
}: {
  customer: Customer;
  plans: HostingPlan[];
  reload: () => Promise<void>;
  onClose: () => void;
}) {
  const [showUsage, setShowUsage] = useState(false);
  const [free, setFree] = useState<Domain[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const readFree = useCallback(async () => {
    const { domains } = await api.listDomains();
    setFree(domains.filter((domain) => !domain.has_customer_account));
  }, []);
  useEffect(() => {
    readFree().catch(() => setProblem("Domainler okunamadı. Pencereyi kapatıp yeniden açın."));
  }, [readFree]);

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      setChosen("");
      await Promise.all([reload(), readFree()]);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : "Panele ulaşılamadı.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      locked={busy}
      title={customer.username}
      footer={
        <Button variant="primary" disabled={busy} onClick={onClose}>
          Kapat
        </Button>
      }
    >
      <div className="sp-stack">
        {problem && (
          <div role="alert">
            <Note tone="warn">{problem}</Note>
          </div>
        )}
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <PlanSelect plans={plans} value={customer.plan_id} onChange={(id) => run(() => api.setCustomerPlan(customer.id, id))} />
        </fieldset>
        <Button aria-expanded={showUsage} onClick={() => setShowUsage((open) => !open)}>
          {showUsage ? "Kullanımı gizle" : "Kullanımı göster"}
        </Button>
        {showUsage && <UsageDetails customerId={customer.id} />}
        {customer.domains.length > 0 && (
          <div className="sp-table-wrap">
            <table className="sp-table">
              <thead>
                <tr>
                  <th>Domain</th>
                  <th className="sp-cell-actions">İşlem</th>
                </tr>
              </thead>
              <tbody>
                {customer.domains.map((domain) => (
                  <tr key={domain.id}>
                    <td style={{ overflowWrap: "anywhere" }}>{domain.domain_name}</td>
                    <td className="sp-cell-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-label={`${domain.domain_name} domainini geri al`}
                        onClick={() => run(() => api.releaseCustomerDomain(customer.id, domain.id))}
                      >
                        Geri al
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Field
          label="Domain ver"
          hint={free?.length === 0 ? "Verilebilecek boşta domain yok." : "Müşteri verdiğiniz domaini siteleri, e-postaları ve dosyalarıyla yönetir."}
        >
          <select className="sp-select" value={chosen} disabled={busy || !free?.length} onChange={(event) => setChosen(event.target.value)}>
            <option value="">Seçin</option>
            {free?.map((domain) => (
              <option key={domain.id} value={domain.id}>
                {domain.domain_name}
              </option>
            ))}
          </select>
        </Field>
        <div>
          <Button disabled={!chosen || busy} loading={busy} onClick={() => run(() => api.giveCustomerDomain(customer.id, Number(chosen)))}>
            Domaini ver
          </Button>
        </div>
      </div>
    </Modal>
  );
}
