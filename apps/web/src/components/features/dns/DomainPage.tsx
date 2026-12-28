"use client";

import { Suspense, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import type { Domain } from "@/lib/api";
import { DomainGate, DomainPicker } from "@/components/domain/DomainPicker";
import { AppShell, PageHeader, useShell } from "@/components/layout/AppShell";

/** Tek alan adı üzerinde çalışan DNS sayfalarının kabuğu; ?domain= ile açılan alan adını seçer. */
export function DnsDomainPage({ title, children }: { title: string; children: (domain: Domain) => ReactNode }) {
  return (
    <AppShell>
      {/* useSearchParams bir Suspense sınırı ister; okunana kadar başlık görünür kalsın. */}
      <Suspense fallback={<PageHeader title={title} breadcrumb="DNS" />}>
        <View title={title}>{children}</View>
      </Suspense>
    </AppShell>
  );
}

function View({ title, children }: { title: string; children: (domain: Domain) => ReactNode }) {
  const { domains } = useShell();
  const [selectedId, setSelectedId] = useState(Number(useSearchParams().get("domain")) || null);
  return (
    <>
      <PageHeader title={title} breadcrumb="DNS" />
      <DomainGate domains={domains}>
        {(list) => {
          const current = list.find((domain) => domain.id === selectedId) ?? list[0];
          return (
            <div className="sp-stack">
              <DomainPicker domains={list} selectedId={current.id} onSelect={setSelectedId} label="DNS bölgesi" />
              {children(current)}
            </div>
          );
        }}
      </DomainGate>
    </>
  );
}
