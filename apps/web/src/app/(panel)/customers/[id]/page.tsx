"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ChevronRightIcon, NoSymbolIcon, PlayIcon, TrashIcon } from "@heroicons/react/24/outline";
import { accounts, EVENT_TEXT, termBadge, type AccountDetail } from "@/lib/accounts";
import { api } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { PlanSelect } from "@/components/features/accounts/PlanSelect";
import { OverridesForm, SubscriptionForm } from "@/components/features/accounts/SubscriptionForm";
import { SuspendDialog } from "@/components/features/accounts/SuspendDialog";
import { UsageDetails } from "@/components/features/UsageDetails";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

export default function CustomerPage() {
  const id = Number(useParams<{ id: string }>().id);
  const router = useRouter();
  const { user, reloadDomains } = useShell();
  const isAdmin = user?.role === "admin";
  const read = useCallback(async () => {
    const [detail, { customers }, { plans }] = await Promise.all([accounts.read(id), api.customers(), api.plans()]);
    return { detail, plans, domains: customers.find((item) => item.id === id)?.domains ?? [] };
  }, [id]);
  const data = useResource(read);
  const { busy, run } = useAction();
  const [suspending, setSuspending] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const detail = data.data?.detail, sub = detail?.subscription;
  const badge = detail && termBadge(detail.term, sub!.suspended_at !== null);
  const changed = async () => { await Promise.all([data.reload(), reloadDomains()]); };
  return (
    <>
      <PageHeader
        title={detail ? <span translate="no">{detail.customer.username}</span> : "Müşteri"}
        breadcrumb={<><Link href="/customers">Müşteriler</Link><ChevronRightIcon aria-hidden="true" /><span translate="no">{detail?.customer.username ?? ""}</span></>}
        sub={detail && badge && <span className="sp-row"><span translate="no">{detail.customer.email}</span>{detail.customer.role === "reseller" && <Badge tone="info">Bayi</Badge>}<Badge tone={badge.tone}>{badge.text}</Badge></span>}
        actions={detail && (
          <>
            {sub!.suspended_at ? <Button variant="primary" disabled={sub!.suspended_by_admin && !isAdmin} onClick={() => setResuming(true)}><PlayIcon aria-hidden="true" />Askıyı kaldır</Button> : <Button onClick={() => setSuspending(true)}><NoSymbolIcon aria-hidden="true" />Askıya al</Button>}
            <Button variant="danger" onClick={() => setRemoving(true)}><TrashIcon aria-hidden="true" />Hesabı sil</Button>
          </>
        )}
      />
      <Loaded resource={data} rows={8}>
        {({ detail: account, plans, domains }) => (
          <div className="sp-stack">
            {account.subscription.suspended_at && (
              <Note tone="warn">
                Hesap {formatDateTime(account.subscription.suspended_at)} tarihinden beri askıda ({account.subscription.suspend_reason === "expired" ? "süresi dolduğu için" : account.subscription.suspended_by_admin ? "yönetici aldı" : "bayi aldı"}). {account.subscription.suspend_note && <span translate="no">{account.subscription.suspend_note}</span>}
              </Note>
            )}
            {account.over.map((text) => <Note key={text} tone="warn">{text}</Note>)}
            <div className="sp-grid-2">
              <div className="sp-stack">
                <PlanPanel account={account} plans={plans} onSaved={changed} />
                <DomainsPanel customer={account.customer} domains={domains} onChange={changed} />
              </div>
              <Panel><PanelHead title="Kullanım" /><PanelBody><UsageDetails customerId={id} /></PanelBody></Panel>
            </div>
            <SubscriptionForm key={JSON.stringify(account.subscription)} detail={account} onSaved={changed} />
            {isAdmin && <OverridesForm key={`o${JSON.stringify(account.subscription.overrides)}${account.base_plan?.id}`} detail={account} onSaved={changed} />}
            <History events={account.events} />
            {suspending && <SuspendDialog customer={account.customer} onClose={() => setSuspending(false)} onDone={changed} />}
            <ConfirmDialog open={resuming} onClose={() => setResuming(false)} destructive={false} title="Askı kaldırılsın mı?" confirmLabel="Askıyı kaldır" description={`${account.customer.username} hesabında askının kapattığı siteler, posta gönderimi, FTP ve görevler yeniden açılır.`}
              onConfirm={async () => { const done = await run(() => accounts.resume(id), (value) => (value.problems.length ? `Askı kaldırıldı, ${value.problems.length} iş tamamlanamadı: ${value.problems[0]}` : "Askı kaldırıldı")); if (done) { setResuming(false); await changed(); } }} />
            <ConfirmDialog open={removing} onClose={() => setRemoving(false)} title={`${account.customer.username} hesabı silinsin mi?`} confirmLabel="Hesabı sil" confirmPhrase={account.customer.username}
              description={`${account.customer.email} panele artık giremez.${domains.length ? ` ${domains.length} alan adı silinmez; size geçer ve yayında kalır.` : ""}${account.customer.role === "reseller" ? " Bayinin müşterileri doğrudan yöneticiye bağlanır." : ""}`}
              onConfirm={async () => { if (await run(() => api.deleteCustomer(id), "Müşteri hesabı silindi")) { await reloadDomains(); router.push("/customers"); } }} />
            {busy && <span className="sp-visually-hidden" role="status">İşlem sürüyor</span>}
          </div>
        )}
      </Loaded>
    </>
  );
}

function PlanPanel({ account, plans, onSaved }: { account: AccountDetail; plans: Parameters<typeof PlanSelect>[0]["plans"]; onSaved: () => Promise<void> }) {
  const current = account.base_plan?.id ?? null;
  const [plan, setPlan] = useState<number | null>(current);
  const preview = useResource(useCallback(() => (plan === current ? Promise.resolve(null) : accounts.previewPlan(account.customer.id, plan)), [account.customer.id, plan, current]));
  const { busy, error, run } = useAction();
  return (
    <Panel>
      <PanelHead title="Paket" note={account.base_plan ? <span translate="no">{account.base_plan.name}</span> : "Paket yok"} />
      <PanelBody>
        <div className="sp-stack">
          {error && <div role="alert"><Note tone="err">{error}</Note></div>}
          <PlanSelect plans={plans} value={plan} onChange={setPlan} />
          {plan !== current && preview.data && (preview.data.over.length ? <Note tone="warn"><ul className="sp-plain">{preview.data.over.map((text) => <li key={text}>{text}</li>)}</ul></Note> : <Note>Şimdiki kullanım yeni paketin sınırlarına sığıyor. Hiçbir hizmet durmaz.</Note>)}
          {plan === null && current !== null && preview.data && preview.data.overrides.length > 0 && <Note tone="warn">Bu hesaba özel sınırlar paket olmadan uygulanmaz.</Note>}
          <div><Button variant="primary" disabled={plan === current || preview.loading} loading={busy !== null} onClick={() => void run(() => api.setCustomerPlan(account.customer.id, plan), "Paket değişti").then((done) => done && onSaved())}>Paketi değiştir</Button></div>
        </div>
      </PanelBody>
    </Panel>
  );
}

function DomainsPanel({ customer, domains, onChange }: { customer: AccountDetail["customer"]; domains: Array<{ id: number; domain_name: string }>; onChange: () => Promise<void> }) {
  const { domains: all } = useShell();
  const free = (all ?? []).filter((item) => !item.has_customer_account && !domains.some((own) => own.id === item.id));
  const [chosen, setChosen] = useState("");
  const [taking, setTaking] = useState<{ id: number; domain_name: string } | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Panel>
      <PanelHead title="Alan adları" note={String(domains.length)} />
      <PanelBody flush>
        {domains.length === 0 ? <EmptyState title="Bu hesabın alan adı yok" text="Aşağıdan boştaki bir alan adını verin." /> : (
          <ul className="sp-rule-list">
            {domains.map((domain) => (
              <li className="sp-rule" key={domain.id}><div className="sp-rule-text"><Link className="sp-link" href={`/domains/${domain.id}`} translate="no">{domain.domain_name}</Link></div><Button size="sm" variant="ghost" aria-label={`${domain.domain_name} alan adını geri al`} onClick={() => setTaking(domain)}>Geri al</Button></li>
            ))}
          </ul>
        )}
      </PanelBody>
      <PanelBody>
        <div className="sp-stack">
          {error && <div role="alert"><Note tone="err">{error}</Note></div>}
          <div className="sp-row" style={{ alignItems: "flex-end" }}>
            <Field label="Alan adı ver" className="sp-field--grow" hint={free.length === 0 ? "Verilebilecek boşta alan adı yok." : undefined}>
              <select className="sp-select" value={chosen} disabled={free.length === 0} onChange={(event) => setChosen(event.target.value)}><option value="">Seçin</option>{free.map((domain) => <option key={domain.id} value={domain.id} translate="no">{domain.domain_name}</option>)}</select>
            </Field>
            <Button disabled={!chosen} loading={busy === "give"} onClick={() => void run(() => api.giveCustomerDomain(customer.id, Number(chosen)), "Alan adı verildi", "give").then(async (done) => { if (done) { setChosen(""); await onChange(); } })}>Ver</Button>
          </div>
        </div>
      </PanelBody>
      {taking && <ConfirmDialog open onClose={() => setTaking(null)} destructive={false} title="Alan adı geri alınsın mı?" confirmLabel="Geri al" description={`${customer.username} artık ${taking.domain_name} alan adını, dosyalarını ve postasını yönetemez. Site yayında kalır.`} onConfirm={async () => { if (await run(() => api.releaseCustomerDomain(customer.id, taking.id), "Alan adı geri alındı")) { setTaking(null); await onChange(); } }} />}
    </Panel>
  );
}

function History({ events }: { events: AccountDetail["events"] }) {
  return (
    <Panel>
      <PanelHead title="Hesap geçmişi" />
      <PanelBody flush>
        {events.length === 0 ? <EmptyState title="Henüz kayıt yok" /> : (
          <div className="sp-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Zaman</th><th>Olay</th><th>Yapan</th></tr></thead>
              <tbody>{events.map((event) => <tr key={event.id}><td>{formatDateTime(event.at)}</td><td data-label="Olay">{EVENT_TEXT[event.kind] ?? event.kind}{typeof event.detail.to === "string" && <span className="sp-hint"> {formatDate(event.detail.to)} tarihine kadar</span>}{typeof event.detail.plan === "string" && <span className="sp-hint" translate="no"> {event.detail.plan}</span>}{typeof event.detail.note === "string" && event.detail.note && <div className="sp-hint" translate="no">{event.detail.note}</div>}</td><td data-label="Yapan" translate="no">{event.actor}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}
