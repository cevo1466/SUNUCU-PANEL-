"use client";

import { useState } from "react";
import Link from "next/link";
import { LockClosedIcon, MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { formatDate, relativeDays } from "@/lib/format";
import { DomainGate } from "@/components/domain/DomainPicker";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { Badge, EmptyState, Note } from "@/components/ui/Bits";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

type State = { key: "none" | "ok" | "soon" | "expired"; tone: "ok" | "warn" | "err" | "neutral"; label: string };

function certState(domain: Domain): State {
  if (!domain.ssl_status) return { key: "none", tone: "neutral", label: "Sertifika yok" };
  const left = domain.ssl_expiry ? (new Date(domain.ssl_expiry).getTime() - Date.now()) / 86_400_000 : Infinity;
  if (left < 0) return { key: "expired", tone: "err", label: "Süresi doldu" };
  if (left < 30) return { key: "soon", tone: "warn", label: "30 günden az kaldı" };
  return { key: "ok", tone: "ok", label: "Geçerli" };
}

function Certificates({ domains }: { domains: Domain[] }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const all = domains.map((domain) => ({ domain, state: certState(domain) }));
  const text = query.trim().toLowerCase();
  const rows = all.filter(({ domain, state }) => domain.domain_name.includes(text) && (!filter || state.key === filter || (filter === "due" && ["soon", "expired"].includes(state.key))));
  const pages = usePages(rows, 25, `${text}|${filter}`);
  const due = all.filter(({ state }) => state.key === "soon" || state.key === "expired").length;
  return (
    <div className="sp-stack">
      {due > 0 && <Note tone="warn">{due} sertifikanın süresi dolmuş ya da bitmesine 30 günden az kalmış. Let&apos;s Encrypt sertifikaları her gece yenilenir; hâlâ burada görünen sitede yenileme başarısız olmuştur.</Note>}
      <Panel>
        <PanelHead title={<><LockClosedIcon aria-hidden="true" />Sertifikalar</>} note={`${all.filter(({ domain }) => domain.ssl_status).length} / ${all.length} alan adında kurulu`} />
        <div className="sp-toolbar">
          <label className="sp-toolbar-search">
            <MagnifyingGlassIcon aria-hidden="true" />
            <span className="sp-visually-hidden">Alan adı ara</span>
            <input className="sp-input" type="search" placeholder="Alan adı ara" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <select className="sp-select" aria-label="Duruma göre süz" value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="">Bütün durumlar</option>
            <option value="due">Yenilenmesi gerekenler</option>
            <option value="none">Sertifikası olmayanlar</option>
            <option value="ok">Geçerli olanlar</option>
          </select>
        </div>
        <PanelBody flush>
          {rows.length === 0 ? (
            <EmptyState icon={LockClosedIcon} title="Eşleşen alan adı yok" text="Aramayı veya durum süzgecini değiştirin." />
          ) : (
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Alan adı</th><th>Durum</th><th>Bitiş tarihi</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>
                {pages.items.map(({ domain, state }) => (
                  <tr key={domain.id}>
                    <td data-label="Alan adı"><Link className="sp-link" href={`/domains/${domain.id}?tab=ssl`} translate="no">{domain.domain_name}</Link></td>
                    <td data-label="Durum"><Badge tone={state.tone}>{state.label}</Badge></td>
                    <td data-label="Bitiş tarihi">{domain.ssl_expiry ? <>{formatDate(domain.ssl_expiry)} <span className="sp-hint">{relativeDays(domain.ssl_expiry)}</span></> : <span className="sp-hint">{domain.ssl_status ? "Okunamadı" : "Yok"}</span>}</td>
                    <td className="sp-cell-actions"><Link className="sp-btn sp-btn--secondary sp-btn--sm" href={`/domains/${domain.id}?tab=ssl`}>{domain.ssl_status ? "Yönet" : "Sertifika kur"}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Pager {...pages} />
        </PanelBody>
      </Panel>
    </div>
  );
}

export default function SslPage() {
  const { domains } = useShell();
  return (
    <>
      <PageHeader title="SSL sertifikaları" />
      <DomainGate domains={domains}>{(list) => <Certificates domains={list} />}</DomainGate>
    </>
  );
}
