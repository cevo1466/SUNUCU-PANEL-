"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarDaysIcon, MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { accounts, termBadge, type ReportAccount } from "@/lib/accounts";
import { formatDate } from "@/lib/format";
import { matches } from "@/lib/search";
import { useAction, useResource } from "@/lib/useResource";
import { PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody } from "@/components/ui/Panel";

const FILTERS = { all: "Bütün abonelikler", soon: "Yenilenecekler", late: "Gecikenler", suspended: "Askıda olanlar", none: "Süresiz olanlar" };
type Filter = keyof typeof FILTERS;
const passes = ({ term, suspended_at }: ReportAccount, filter: Filter) => filter === "all" || (filter === "suspended" ? suspended_at !== null : filter === "late" ? term.state === "grace" || term.state === "over" : term.state === filter);
/** Önce ilgilenilmesi gerekenler: geciken, sonra yenilemesi yaklaşan. */
const order = (item: ReportAccount) => ["over", "grace", "soon", "active", "none"].indexOf(item.term.state);

export default function SubscriptionsPage() {
  const data = useResource(accounts.report, 60_000);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [renewing, setRenewing] = useState<ReportAccount | null>(null);
  const shown = (data.data?.accounts ?? []).filter((item) => passes(item, filter) && matches(query, item.username, item.email, item.plan ?? "")).sort((a, b) => order(a) - order(b) || String(a.renews_at).localeCompare(String(b.renews_at)));
  const pages = usePages(shown, 25, `${query}|${filter}`);
  const sum = data.data?.summary;
  return (
    <>
      <PageHeader title="Abonelikler" sub={sum && `${sum.renewing} yenilenecek, ${sum.overdue} geciken, ${sum.suspended} askıda`} />
      <Loaded resource={data} rows={6}>
        {(report) => report.accounts.length === 0 ? <Panel><EmptyState icon={CalendarDaysIcon} title="Henüz abonelik yok" text="Müşteri ekleyince yenileme tarihi ve süre dolunca ne olacağı buradan izlenir." action={<Link className="sp-btn sp-btn--primary" href="/customers">Müşterilere git</Link>} /></Panel> : (
          <div className="sp-stack">
            <div className="sp-toolbar">
              <div className="sp-toolbar-search"><MagnifyingGlassIcon aria-hidden="true" /><input className="sp-input" type="search" aria-label="Abonelik ara" placeholder="Müşteri veya paket ara" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
              <select className="sp-select" aria-label="Göster" value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>{Object.entries(FILTERS).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select>
              <span className="sp-toolbar-end" role="status">{shown.length} abonelik</span>
            </div>
            <Panel>
              <PanelBody flush>
                {shown.length === 0 ? <EmptyState title="Bu süzgece uyan abonelik yok" action={<Button onClick={() => { setQuery(""); setFilter("all"); }}>Hepsini göster</Button>} /> : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead><tr><th>Müşteri</th><th>Paket</th><th>Durum</th><th>Yenileme</th><th className="sp-num">Alan adı</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                      <tbody>
                        {pages.items.map((item) => {
                          const badge = termBadge(item.term, item.suspended_at !== null);
                          return (
                            <tr key={item.id}>
                              <td style={{ overflowWrap: "anywhere" }}><Link className="sp-link" href={`/customers/${item.id}`} translate="no"><strong>{item.username}</strong></Link><div className="sp-hint" translate="no">{item.email}</div></td>
                              <td data-label="Paket">{item.plan ? <span translate="no">{item.plan}</span> : "Paket yok"}</td>
                              <td data-label="Durum"><Badge tone={badge.tone}>{badge.text}</Badge></td>
                              <td data-label="Yenileme">{item.renews_at ? formatDate(item.renews_at) : "Süresiz"}</td>
                              <td data-label="Alan adı" className="sp-num">{item.domains}</td>
                              <td className="sp-cell-actions"><Button size="sm" aria-label={`${item.username} aboneliğini yenile`} onClick={() => setRenewing(item)}>Yenile</Button>{" "}<Link className="sp-btn sp-btn--ghost sp-btn--sm" href={`/customers/${item.id}`} aria-label={`${item.username} aboneliğinin ayrıntısı`}>Ayrıntı</Link></td>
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
          </div>
        )}
      </Loaded>
      {renewing && <RenewDialog account={renewing} onClose={() => setRenewing(null)} onDone={data.reload} />}
    </>
  );
}

function RenewDialog({ account, onClose, onDone }: { account: ReportAccount; onClose: () => void; onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [months, setMonths] = useState(12);
  const save = async () => { if (await run(() => accounts.renew(account.id, months), (value) => `Yeni yenileme tarihi: ${formatDate(value.renews_at)}`)) { onClose(); await onDone(); } };
  return (
    <Modal open onClose={onClose} title={`${account.username} aboneliğini yenile`} footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" loading={busy !== null} onClick={() => void save()}>Aboneliği yenile</Button></>}>
      <div className="sp-stack">
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <Field label="Uzatılacak süre" hint={account.renews_at ? `Süre ${formatDate(account.renews_at)} tarihinden başlar.` : "Süre bugünden başlar."}><select className="sp-select" value={months} onChange={(event) => setMonths(Number(event.target.value))}><option value={1}>1 ay</option><option value={3}>3 ay</option><option value={6}>6 ay</option><option value={12}>1 yıl</option><option value={24}>2 yıl</option></select></Field>
        {account.suspended_at && <Note>{account.suspend_reason === "expired" ? "Hesap süresi dolduğu için askıda. Yeni tarih bugünden ileriyse hizmetler kendiliğinden açılır." : "Bu hesap elle askıya alınmış. Yenileme askıyı kaldırmaz; hesabın sayfasından kaldırın."}</Note>}
      </div>
    </Modal>
  );
}
