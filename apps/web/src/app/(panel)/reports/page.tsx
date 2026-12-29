"use client";

import Link from "next/link";
import { ArrowDownTrayIcon, ChevronRightIcon, TableCellsIcon } from "@heroicons/react/24/outline";
import { accounts, termBadge } from "@/lib/accounts";
import { formatBytes, formatCount } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState } from "@/components/ui/Bits";
import { Loaded } from "@/components/ui/Loaded";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody } from "@/components/ui/Panel";

/** Hesapların son ölçülen kullanımı, en çok yer kaplayan önce. */
export default function ReportsPage() {
  const data = useResource(accounts.report);
  const rows = [...(data.data?.accounts ?? [])].sort((a, b) => (b.usage?.bytes ?? -1) - (a.usage?.bytes ?? -1));
  const pages = usePages(rows, 50);
  return (
    <>
      <PageHeader title="Hesap raporu" breadcrumb={<><Link href="/tools">Araçlar ve ayarlar</Link><ChevronRightIcon aria-hidden="true" /><span>Hesap raporu</span></>} sub="Son ölçümün değerleri. Trafik bu ayın başından beri." actions={<a className="sp-btn sp-btn--secondary" href="/api/reports/accounts?format=csv" download><ArrowDownTrayIcon aria-hidden="true" />CSV indir</a>} />
      <Loaded resource={data} rows={6}>
        {({ summary }) => (
          <div className="sp-stack">
            <dl className="sp-figures">
              {[["Hesap", formatCount(summary.total)], ["Alan adı", formatCount(summary.domains)], ["Kullanılan disk", formatBytes(summary.bytes)], ["Sınırına yaklaşan", formatCount(summary.near_limit)], ["Askıda", formatCount(summary.suspended)], ["Yenilemesi geciken", formatCount(summary.overdue)]].map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
            </dl>
            <Panel>
              <PanelBody flush>
                {rows.length === 0 ? <EmptyState icon={TableCellsIcon} title="Raporlanacak hesap yok" /> : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead><tr><th>Hesap</th><th>Paket</th><th>Durum</th><th className="sp-num">Alan adı</th><th className="sp-num">Disk</th><th className="sp-num">Dosya</th><th className="sp-num">Trafik</th></tr></thead>
                      <tbody>
                        {pages.items.map((item) => {
                          const badge = termBadge(item.term, item.suspended_at !== null), { usage } = item;
                          return (
                            <tr key={item.id}>
                              <td style={{ overflowWrap: "anywhere" }}><Link className="sp-link" href={`/customers/${item.id}`} translate="no">{item.username}</Link> {item.role === "reseller" && <Badge tone="info">Bayi</Badge>}</td>
                              <td data-label="Paket">{item.plan ? <span translate="no">{item.plan}</span> : "Paket yok"}</td>
                              <td data-label="Durum"><Badge tone={badge.tone}>{badge.text}</Badge></td>
                              <td data-label="Alan adı" className="sp-num">{item.domains}</td>
                              <td data-label="Disk" className="sp-num">{usage ? `${formatBytes(usage.bytes)} / ${usage.disk_limit ? formatBytes(usage.disk_limit) : "sınırsız"}` : "Ölçülmedi"}</td>
                              <td data-label="Dosya" className="sp-num">{usage ? formatCount(usage.inodes) : "Ölçülmedi"}</td>
                              <td data-label="Trafik" className="sp-num">{usage ? `${formatBytes(usage.traffic)} / ${usage.traffic_limit ? formatBytes(usage.traffic_limit) : "sınırsız"}` : "Ölçülmedi"}</td>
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
    </>
  );
}
