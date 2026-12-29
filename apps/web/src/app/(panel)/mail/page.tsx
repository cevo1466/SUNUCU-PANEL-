"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowTopRightOnSquareIcon, EnvelopeIcon, MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { api, type Domain, type MailListResult } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { DomainGate } from "@/components/domain/DomainPicker";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { Badge, EmptyState, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

type Info = MailListResult | { error: string };

/** Ölçülemeyen kutu sıfır sayılmaz; toplam eksikse bunu yazar. */
function Used({ info }: { info: MailListResult }) {
  const measured = info.accounts.filter((account) => account.used_bytes !== null);
  const missing = info.accounts.length - measured.length;
  if (!info.accounts.length) return <span className="sp-hint">Yok</span>;
  if (!measured.length) return <span className="sp-hint">Ölçülemedi</span>;
  return <>{formatBytes(measured.reduce((sum, account) => sum + (account.used_bytes ?? 0), 0))}{missing > 0 && <span className="sp-hint"> ({missing} kutu ölçülemedi)</span>}</>;
}

function Row({ domain, info, retry }: { domain: Domain; info: Info | undefined; retry: () => void }) {
  const href = `/domains/${domain.id}?tab=mail`;
  const name = <td data-label="Alan adı"><Link className="sp-link" href={href} translate="no">{domain.domain_name}</Link></td>;
  if (!info) return <tr aria-busy="true">{name}<td colSpan={4}><span className="sp-skeleton-line" aria-hidden="true" /><span className="sp-visually-hidden">Okunuyor</span></td></tr>;
  if ("error" in info) return <tr>{name}<td colSpan={3} data-label="Durum"><Badge tone="err">Okunamadı</Badge> <span className="sp-hint">{info.error}</span></td><td className="sp-cell-actions"><Button size="sm" onClick={retry}>Yeniden dene</Button></td></tr>;
  const closed = info.accounts.filter((account) => !account.enabled).length;
  return (
    <tr>
      {name}
      <td data-label="Posta kutusu">{info.accounts.length}{closed > 0 && <span className="sp-hint"> ({closed} kapalı)</span>}</td>
      <td className="sp-num" data-label="Kullanım"><Used info={info} /></td>
      <td data-label="Webmail" className="sp-nowrap">
        <a className="sp-link" href={info.webmail.url} target="_blank" rel="noreferrer noopener">Aç<ArrowTopRightOnSquareIcon className="sp-icon-inline" aria-hidden="true" /><span className="sp-visually-hidden"> ({domain.domain_name}, yeni sekme)</span></a>
        {!info.webmail.https && <> <Badge tone="warn">HTTPS yok</Badge></>}
      </td>
      <td className="sp-cell-actions"><Link className="sp-btn sp-btn--secondary sp-btn--sm" href={href}>Yönet</Link></td>
    </tr>
  );
}

function Mail({ domains }: { domains: Domain[] }) {
  const [query, setQuery] = useState("");
  const [infos, setInfos] = useState<Record<number, Info>>({});
  const [round, setRound] = useState(0);
  const text = query.trim().toLowerCase();
  const pages = usePages(domains.filter((domain) => domain.domain_name.includes(text)), 25, text);
  // Yalnız görünen sayfa okunur: yüzlerce alan adında hepsini birden ölçmek diski yorar.
  const wanted = pages.items.map((domain) => domain.id).join(",");
  useEffect(() => {
    let live = true;
    for (const id of wanted.split(",").filter(Boolean).map(Number))
      api.listMailAccounts(id).then(
        (info) => live && setInfos((all) => ({ ...all, [id]: info })),
        (error: Error) => live && setInfos((all) => ({ ...all, [id]: { error: error.message || "Sunucuya ulaşılamadı." } })),
      );
    return () => { live = false; };
  }, [wanted, round]);
  const service = Object.values(infos).flatMap((info) => ("error" in info ? [] : [info.service]))[0];
  return (
    <div className="sp-stack">
      {service && !service.running && <Note tone="err">{service.note} Posta servisi çalışana kadar ileti gidip gelmez; kutular ve ayarlar silinmez.</Note>}
      <Panel>
        <PanelHead title={<><EnvelopeIcon aria-hidden="true" />Posta kutuları</>} note={`${domains.length} alan adı`} />
        <div className="sp-toolbar">
          <label className="sp-toolbar-search">
            <MagnifyingGlassIcon aria-hidden="true" />
            <span className="sp-visually-hidden">Alan adı ara</span>
            <input className="sp-input" type="search" placeholder="Alan adı ara" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
        </div>
        <PanelBody flush>
          {pages.total === 0 ? (
            <EmptyState icon={EnvelopeIcon} title="Eşleşen alan adı yok" text="Aramayı değiştirin." />
          ) : (
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Alan adı</th><th>Posta kutusu</th><th className="sp-num">Kullanım</th><th>Webmail</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>{pages.items.map((domain) => <Row key={domain.id} domain={domain} info={infos[domain.id]} retry={() => setRound((n) => n + 1)} />)}</tbody>
            </table>
          )}
          <Pager {...pages} />
        </PanelBody>
      </Panel>
    </div>
  );
}

export default function MailPage() {
  const { domains, user } = useShell();
  return (
    <>
      <PageHeader title="E-posta" actions={user?.role === "admin" && <Link className="sp-btn sp-btn--secondary" href="/mail/health">Posta sağlığı</Link>} />
      <DomainGate domains={domains}>{(list) => <Mail domains={list} />}</DomainGate>
    </>
  );
}
