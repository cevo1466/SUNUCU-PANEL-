"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { GlobeAltIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { EmptyState, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody } from "@/components/ui/Panel";

/** Alan adı listesi yüklenirken, okunamadığında veya boşken servis sayfalarının ortak durumu. */
export function DomainGate({ domains, children }: { domains: Domain[] | null; children: (domains: Domain[]) => ReactNode }) {
  const { domainsError, reloadDomains } = useShell();
  if (domains?.length) return <>{children(domains)}</>;
  if (domains === null && domainsError) return <Note tone="err">{domainsError} <Button size="sm" onClick={() => void reloadDomains()}>Yeniden dene</Button></Note>;
  return (
    <Panel>
      <PanelBody flush>
        {domains === null ? <LoadingRow label="Alan adları yükleniyor" /> : <EmptyState icon={GlobeAltIcon} title="Önce bir alan adı ekleyin" text="Bu sayfa, üst çubukta seçili alan adıyla çalışır." action={<Link className="sp-btn sp-btn--primary" href="/domains">Alan adlarına git</Link>} />}
      </PanelBody>
    </Panel>
  );
}

/** Tek alan adı üzerinde çalışan sayfa. Site üst çubuktan seçilir; seçim değişince içerik baştan kurulur. */
export function SitePage({ title, breadcrumb, children }: { title: string; breadcrumb?: ReactNode; children: (domain: Domain) => ReactNode }) {
  const { domains, domain } = useShell();
  return (
    <>
      <PageHeader title={title} breadcrumb={breadcrumb} sub={domain && <Link className="sp-link" href={`/domains/${domain.id}`} translate="no">{domain.domain_name}</Link>} />
      <DomainGate domains={domains}>{(list) => { const current = domain ?? list[0]; return <div className="sp-stack" key={current.id}>{children(current)}</div>; }}</DomainGate>
    </>
  );
}
