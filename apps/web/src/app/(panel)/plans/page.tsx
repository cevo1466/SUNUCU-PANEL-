"use client";

import { useState } from "react";
import Link from "next/link";
import { PlusIcon, RectangleGroupIcon } from "@heroicons/react/24/outline";
import { api, type HostingPlan } from "@/lib/api";
import { planSummary } from "@/lib/plans";
import { useAction, useResource } from "@/lib/useResource";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { EmptyState } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody } from "@/components/ui/Panel";

export default function PlansPage() {
  const { user } = useShell();
  const isAdmin = user?.role === "admin";
  const data = useResource(api.plans);
  const { run } = useAction();
  const [removing, setRemoving] = useState<HostingPlan | null>(null);
  const create = isAdmin && <Link className="sp-btn sp-btn--primary" href="/plans/new"><PlusIcon aria-hidden="true" />Paket oluştur</Link>;
  return (
    <>
      <PageHeader title="Paketler" sub="Paket, hesabın site, alan ve kaynak sınırlarını belirler. Paketi olmayan hesap sınırsızdır." actions={data.data?.plans.length ? create : undefined} />
      <Loaded resource={data}>
        {({ plans }) => (
          <Panel>
            <PanelBody flush>
              {plans.length === 0 ? <EmptyState icon={RectangleGroupIcon} title="Henüz paket yok" text={isAdmin ? "Örneğin Başlangıç: 1 site, 5 GB disk, 10 posta kutusu." : "Paketleri yönetici oluşturur."} action={create} /> : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead><tr><th>Paket</th><th>Sınırlar</th><th className="sp-num">Hesap</th>{isAdmin && <th className="sp-cell-actions">İşlem</th>}</tr></thead>
                    <tbody>
                      {plans.map((plan) => (
                        <tr key={plan.id}>
                          <td style={{ overflowWrap: "anywhere" }}><strong translate="no">{plan.name}</strong></td>
                          <td data-label="Sınırlar">{planSummary(plan)}</td>
                          <td data-label="Hesap" className="sp-num">{plan.customers}</td>
                          {isAdmin && (
                            <td className="sp-cell-actions">
                              <Link className="sp-btn sp-btn--secondary sp-btn--sm" href={`/plans/${plan.id}`} aria-label={`${plan.name} paketini düzenle`}>Düzenle</Link>{" "}
                              <Button size="sm" variant="ghost" disabled={plan.customers > 0} title={plan.customers > 0 ? "Hesabı olan paket silinemez" : undefined} aria-label={`${plan.name} paketini sil`} onClick={() => setRemoving(plan)}>Sil</Button>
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
        )}
      </Loaded>
      {removing && <ConfirmDialog open onClose={() => setRemoving(null)} title="Paket silinsin mi?" confirmLabel="Paketi sil" description={`${removing.name} paketi kalıcı olarak silinir. Bu pakette hesap yok, hiçbir site etkilenmez.`} onConfirm={async () => { if (await run(() => api.deletePlan(removing.id), "Paket silindi")) { setRemoving(null); await data.reload(); } }} />}
    </>
  );
}
