"use client";

import { useCallback, useEffect, useState } from "react";
import { UserGroupIcon } from "@heroicons/react/24/outline";
import { PASSWORD_HINT, passwordProblem } from "@studio-panel/shared";
import { api, ApiError, type Customer, type CustomerDisk, type Domain, type HostingPlan, type PlanLimits } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { PLAN_FIELDS, planSummary } from "@/lib/plans";
import { AppShell, PageHeader, useShell } from "@/components/layout/AppShell";
import { FormModal, ListError, useAction, usePolled } from "@/components/features/docker/shared";
import { EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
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
  const [disk, setDisk] = useState<Map<number, CustomerDisk> | "failed" | null>(null);
  const [adding, setAdding] = useState(false);
  const [access, setAccess] = useState<{ email: string; password: string } | null>(null);
  const [managedId, setManagedId] = useState<number | null>(null);
  const [removing, setRemoving] = useState<Customer | null>(null);
  const [editing, setEditing] = useState<HostingPlan | "new" | null>(null);
  const [removingPlan, setRemovingPlan] = useState<HostingPlan | null>(null);

  useEffect(() => {
    if (user?.role !== "admin") return;
    api.customersDisk().then(
      (result) => setDisk(new Map(result.disk.map((row) => [row.id, row]))),
      () => setDisk("failed"),
    );
  }, [user?.role]);

  const header = <PageHeader title="Müşteriler ve paketler" breadcrumb="Web siteleri" />;
  if (user && user.role !== "admin") {
    return (
      <>
        {header}
        <Panel>
          <EmptyState icon={UserGroupIcon} title="Bu sayfa yalnız yöneticiye açık" text="Kendi paketinizi Panel özeti sayfasında görebilirsiniz." />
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
                      <th className="sp-cell-actions">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.customers.map((customer) => (
                      <tr key={customer.id}>
                        <td style={{ overflowWrap: "anywhere" }}>
                          <strong>{customer.username}</strong>
                          <div className="sp-hint">{customer.email}</div>
                        </td>
                        <td data-label="Paket">{planOf(customer)?.name ?? "Sınırsız"}</td>
                        <td data-label="Domain">
                          {customer.usage.domains}
                          {planOf(customer)?.max_domains ? ` / ${planOf(customer)!.max_domains}` : ""}
                        </td>
                        <td data-label="Disk">{diskText(customer)}</td>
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
              <Button size="sm" disabled={!data} onClick={() => setEditing("new")}>
                Paket oluştur
              </Button>
            }
          />
          <PanelBody flush>
            {!data ? (
              !error && <LoadingRow label="Paketler okunuyor" />
            ) : data.plans.length === 0 ? (
              <EmptyState title="Henüz paket yok" text="Paket; domain, disk, veritabanı, e-posta, FTP ve görev sayısını sınırlar." />
            ) : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Paket</th>
                      <th>Sınırlar</th>
                      <th>Müşteri</th>
                      <th className="sp-cell-actions">İşlem</th>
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
                        <td className="sp-cell-actions">
                          <Button size="sm" aria-label={`${plan.name} paketini düzenle`} onClick={() => setEditing(plan)}>
                            Düzenle
                          </Button>{" "}
                          <Button size="sm" variant="ghost" aria-label={`${plan.name} paketini sil`} onClick={() => setRemovingPlan(plan)}>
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
      </div>

      {adding && data && (
        <CustomerForm
          plans={data.plans}
          onClose={() => setAdding(false)}
          onSaved={async (result) => {
            setAccess(result);
            await reload();
          }}
        />
      )}
      {editing && (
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
  onClose,
  onSaved,
}: {
  plans: HostingPlan[];
  onClose: () => void;
  onSaved: (access: { email: string; password: string }) => Promise<void>;
}) {
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [planId, setPlanId] = useState<number | null>(null);

  async function save() {
    if (username.trim().length < 3) throw new Error("Kullanıcı adı en az 3 karakter olmalı.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) throw new Error("Geçerli bir e-posta adresi yazın.");
    const problem = password ? passwordProblem(password) : null;
    if (problem) throw new Error(problem);
    await onSaved(
      await api.createCustomer({ username: username.trim(), email: email.trim(), password: password || undefined, plan_id: planId }),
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
      <PlanSelect plans={plans} value={planId} onChange={setPlanId} />
    </FormModal>
  );
}

function PlanForm({ plan, onClose, onSaved }: { plan: HostingPlan | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(plan?.name ?? "");
  const [values, setValues] = useState(() =>
    Object.fromEntries(PLAN_FIELDS.map(({ key }) => [key, plan?.[key]?.toString() ?? ""])) as Record<keyof PlanLimits, string>,
  );

  async function save() {
    if (!name.trim()) throw new Error("Pakete bir ad verin.");
    const limits = {} as PlanLimits;
    for (const { key, label, min } of PLAN_FIELDS) {
      const text = values[key].trim();
      if (text && (!/^\d{1,9}$/.test(text) || Number(text) < min)) throw new Error(`${label}: ${min} veya daha büyük bir tam sayı yazın.`);
      limits[key] = text ? Number(text) : null;
    }
    const input = { name: name.trim(), ...limits };
    await (plan ? api.updatePlan(plan.id, input) : api.createPlan(input));
    await onSaved();
  }

  return (
    <FormModal title={plan ? "Paketi düzenle" : "Paket oluştur"} submitLabel="Kaydet" onClose={onClose} onSubmit={save}>
      <Field label="Paket adı">
        <input className="sp-input" value={name} maxLength={60} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      </Field>
      <Note>Boş bırakılan sınır uygulanmaz. Sınırı düşürmek var olan hesapları silmez, yalnız yenisini engeller.</Note>
      {PLAN_FIELDS.map(({ key, label, hint }) => (
        <Field key={key} label={label} hint={hint}>
          <input
            className="sp-input"
            inputMode="numeric"
            placeholder="Sınırsız"
            value={values[key]}
            onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
          />
        </Field>
      ))}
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
