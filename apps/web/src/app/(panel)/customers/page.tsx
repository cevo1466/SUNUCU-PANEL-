"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MagnifyingGlassIcon, PlusIcon, UserGroupIcon } from "@heroicons/react/24/outline";
import { PASSWORD_HINT, passwordProblem } from "@studio-panel/shared";
import { accounts, termBadge, type Credentials, type LimitStatus, type LimitUsage, type ReportAccount } from "@/lib/accounts";
import { api, type HostingPlan } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { matches } from "@/lib/search";
import { useAction, useResource } from "@/lib/useResource";
import { CredentialsDialog } from "@/components/features/accounts/CredentialsDialog";
import { PlanSelect } from "@/components/features/accounts/PlanSelect";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody } from "@/components/ui/Panel";
import { PasswordField } from "@/components/ui/PasswordField";

const FILTERS = { all: "Bütün hesaplar", customer: "Müşteriler", reseller: "Bayiler", suspended: "Askıda olanlar", full: "Sınırına yaklaşanlar" };
type Filter = keyof typeof FILTERS;
const near = (item: ReportAccount) => [item.usage?.disk_level, item.usage?.traffic_level].some((level) => level && level !== "ok");
const passes = (item: ReportAccount, filter: Filter) => filter === "all" || (filter === "suspended" ? item.suspended_at !== null : filter === "full" ? near(item) : item.role === filter);

export default function CustomersPage() {
  const { user } = useShell();
  const router = useRouter();
  const data = useResource(accounts.report, 60_000);
  const [limits, setLimits] = useState<LimitStatus | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState(false);
  const [access, setAccess] = useState<Credentials | null>(null);
  const [opened, setOpened] = useState<number | null>(null);
  useEffect(() => {
    if (user?.role !== "admin") return;
    let alive = true;
    accounts.limits().then((value) => { if (alive) setLimits(value); }, () => undefined);
    return () => { alive = false; };
  }, [user?.role]);
  const shown = (data.data?.accounts ?? []).filter((item) => passes(item, filter) && matches(query, item.username, item.email, item.plan ?? "", item.reseller ?? ""));
  const pages = usePages(shown, 25, `${query}|${filter}`);
  if (user && user.role === "customer") return <><PageHeader title="Müşteriler" /><Panel><EmptyState icon={UserGroupIcon} title="Bu sayfa yönetici ve bayilere açık" text="Kendi paketinizi Panel özeti sayfasında görebilirsiniz." /></Panel></>;
  return (
    <>
      <PageHeader title="Müşteriler" sub={data.data ? `${data.data.summary.total} hesap, ${data.data.summary.domains} alan adı` : undefined} actions={<Button variant="primary" onClick={() => setAdding(true)}><PlusIcon aria-hidden="true" />Müşteri ekle</Button>} />
      <Loaded resource={data} rows={6}>
        {(report) => (
          <div className="sp-stack">
            {limits && <LimitsSummary limits={limits} />}
            {report.accounts.length === 0 ? (
              <Panel><EmptyState icon={UserGroupIcon} title="Henüz müşteri yok" text="Müşteri yalnız kendisine verilen alan adlarını görür ve yönetir." action={<Button variant="primary" onClick={() => setAdding(true)}>İlk müşteriyi ekle</Button>} /></Panel>
            ) : (
              <>
            <div className="sp-toolbar">
              <div className="sp-toolbar-search"><MagnifyingGlassIcon aria-hidden="true" /><input className="sp-input" type="search" aria-label="Müşteri ara" placeholder="Ad, e-posta veya paket ara" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
              <select className="sp-select" aria-label="Göster" value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>{Object.entries(FILTERS).filter(([key]) => key !== "reseller" || user?.role === "admin").map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select>
              <span className="sp-toolbar-end" role="status">{shown.length} hesap</span>
            </div>
            <Panel>
              <PanelBody flush>
                {shown.length === 0 ? <EmptyState title="Bu aramaya uyan hesap yok" action={<Button onClick={() => { setQuery(""); setFilter("all"); }}>Aramayı temizle</Button>} /> : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead><tr><th>Müşteri</th><th>Paket</th><th>Durum</th><th className="sp-num">Alan adı</th><th className="sp-num">Disk</th><th className="sp-num">Bu ayki trafik</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                      <tbody>
                        {pages.items.map((item) => {
                          const state = termBadge(item.term, item.suspended_at !== null);
                          const live = limits?.accounts[String(item.id)];
                          return (
                            <tr key={item.id}>
                              <td style={{ overflowWrap: "anywhere" }}>
                                <Link className="sp-link" href={`/customers/${item.id}`} translate="no"><strong>{item.username}</strong></Link> {item.role === "reseller" && <Badge tone="info">Bayi</Badge>}
                                <div className="sp-hint"><span translate="no">{item.email}</span>{item.reseller && <> · Bayisi: <span translate="no">{item.reseller}</span></>}</div>
                                {live && <LiveLimit usage={live} />}
                              </td>
                              <td data-label="Paket">{item.plan ? <span translate="no">{item.plan}</span> : "Paket yok"}</td>
                              <td data-label="Durum"><Badge tone={state.tone}>{state.text}</Badge></td>
                              <td data-label="Alan adı" className="sp-num">{item.domains}</td>
                              <td data-label="Disk" className="sp-num"><Usage used={item.usage?.bytes} limit={item.usage?.disk_limit} full={item.usage?.disk_level} /></td>
                              <td data-label="Bu ayki trafik" className="sp-num"><Usage used={item.usage?.traffic} limit={item.usage?.traffic_limit} full={item.usage?.traffic_level} /></td>
                              <td className="sp-cell-actions"><Link className="sp-btn sp-btn--secondary sp-btn--sm" href={`/customers/${item.id}`} aria-label={`${item.username} hesabını yönet`}>Yönet</Link></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
            <Pager {...pages} />
              </>
            )}
          </div>
        )}
      </Loaded>
      {adding && <CustomerForm isAdmin={user?.role === "admin"} onClose={() => setAdding(false)} onSaved={(result) => { setAccess(result); setOpened(result.id); void data.reload(); }} />}
      <CredentialsDialog title="Müşteri hesabı açıldı" text="Müşteri panele bu bilgilerle girer. Sırada alan adı vermek var." access={access} onClose={() => { setAccess(null); if (opened) router.push(`/customers/${opened}`); }} />
    </>
  );
}

/** Sunucunun kaynak sınırlarını gerçekten zorlayıp zorlamadığı (GET /api/limits). */
function LimitsSummary({ limits }: { limits: LimitStatus }) {
  const configured = Object.keys(limits.limits).length;
  const sites = limits.limited_sites.length;
  const tone = limits.failed?.length ? "err" : limits.enforced ? "info" : "warn";
  return (
    <Note tone={tone}>
      {limits.enforced ? (
        <>
          Kaynak sınırları sunucuda zorlanıyor: {configured} hesapta işlem/bellek, {sites} sitede bağlantı sınırı etkin
          {limits.io_enforced ? "; disk G/Ç sınırı da açık." : limits.io_reason ? `; disk G/Ç sınırı kapalı (${limits.io_reason}).` : "; disk G/Ç sınırı kapalı."}
        </>
      ) : (
        <>Kaynak sınırları bu sunucuda zorlanamıyor{limits.reason ? `: ${limits.reason}` : "."}</>
      )}
      {limits.failed && limits.failed.length > 0 && <> Son uygulama hatası: {limits.failed.join("; ")}</>}
    </Note>
  );
}

function LiveLimit({ usage }: { usage: LimitUsage }) {
  const parts: string[] = [];
  if (usage.memory !== null) parts.push(`Bellek ${formatBytes(usage.memory)}`);
  if (usage.processes !== null) parts.push(`${usage.processes} süreç`);
  if (usage.oom_kills > 0) parts.push(`${usage.oom_kills} bellek kesintisi`);
  if (usage.refused_processes > 0) parts.push(`${usage.refused_processes} reddedilen süreç`);
  if (parts.length === 0) return null;
  return <div className="sp-hint">{parts.join(" · ")}</div>;
}

/** Ölçülmemiş, sınırsız ve sıfır birbirinden ayrı yazılır. */
function Usage({ used, limit, full }: { used: number | undefined; limit: number | null | undefined; full: string | undefined }) {
  if (used === undefined) return <span className="sp-hint">Ölçülmedi</span>;
  return <span data-tone={full && full !== "ok" ? "warn" : undefined}>{formatBytes(used)}{limit ? ` / ${formatBytes(limit)}` : <span className="sp-hint"> sınırsız</span>}{full && full !== "ok" && <> <Badge tone={full === "warning" ? "warn" : "err"}>{full === "full" ? "Doldu" : "Dolmak üzere"}</Badge></>}</span>;
}

function CustomerForm({ isAdmin, onClose, onSaved }: { isAdmin: boolean; onClose: () => void; onSaved: (result: Credentials & { id: number }) => void }) {
  const [plans, setPlans] = useState<HostingPlan[]>([]);
  useEffect(() => void api.plans().then((result) => setPlans(result.plans), () => undefined), []);
  const { busy, error, run } = useAction();
  const [form, setForm] = useState({ username: "", email: "", password: "", role: "customer" as "customer" | "reseller", plan_id: null as number | null });
  const [tried, setTried] = useState(false);
  const wrong = {
    username: form.username.trim().length < 3 ? "En az 3 karakter yazın." : null,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email.trim()) ? null : "Geçerli bir e-posta adresi yazın.",
    password: form.password ? passwordProblem(form.password) : null,
  };
  const save = useCallback(async () => {
    setTried(true);
    if (wrong.username || wrong.email || wrong.password) return;
    const result = await run(() => api.createCustomer({ username: form.username.trim(), email: form.email.trim(), password: form.password || undefined, plan_id: form.plan_id, ...(isAdmin ? { role: form.role } : {}) }));
    if (result) { onClose(); onSaved(result as Credentials & { id: number }); }
  }, [form, isAdmin, onClose, onSaved, run, wrong.email, wrong.password, wrong.username]);
  return (
    <Modal open onClose={onClose} locked={busy !== null} title="Müşteri ekle" footer={<><Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button><Button variant="primary" type="submit" form="customer-form" loading={busy !== null}>Hesabı aç</Button></>}>
      <form id="customer-form" className="sp-stack" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <Field label="Kullanıcı adı" error={tried && wrong.username}><input className="sp-input" value={form.username} maxLength={100} autoComplete="off" onChange={(event) => setForm({ ...form, username: event.target.value })} /></Field>
        <Field label="E-posta" hint="Panele bu adresle girer." error={tried && wrong.email}><input className="sp-input" type="email" value={form.email} maxLength={255} autoComplete="off" onChange={(event) => setForm({ ...form, email: event.target.value })} /></Field>
        <PasswordField label="Parola" value={form.password} generate hint={`Boş bırakırsanız panel üretir. ${PASSWORD_HINT}`} error={tried && wrong.password} onChange={(password) => setForm({ ...form, password })} />
        {isAdmin && (
          <Field label="Hesap türü" hint={form.role === "reseller" ? "Bayi kendi müşterilerini açar, paket atar ve yetkisi dahilinde alan adı yönetir." : "Müşteri, paket yetkileri dahilinde kendi alan adlarını ekleyip yönetebilir."}>
            <select className="sp-select" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as "customer" })}><option value="customer">Müşteri</option><option value="reseller">Bayi</option></select>
          </Field>
        )}
        <PlanSelect plans={plans} value={form.plan_id} onChange={(plan_id) => setForm({ ...form, plan_id })} />
      </form>
    </Modal>
  );
}
