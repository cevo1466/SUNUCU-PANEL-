"use client";

import { LockClosedIcon } from "@heroicons/react/24/outline";
import { PageHeader, useShell, ToolsCrumb } from "@/components/layout/AppShell";
import { PanelUpdate } from "@/components/features/PanelUpdate";
import { Panel } from "@/components/ui/Panel";
import { EmptyState } from "@/components/ui/Bits";

/** Panel sürümü, güncelleme isteği ve son güncellemenin sonucu. */
export default function UpdatesPage() {
  return (
    <>
      <PageHeader title="Güncellemeler" breadcrumb={ToolsCrumb} />
      <Content />
    </>
  );
}

function Content() {
  const { user } = useShell();
  if (user && user.role !== "admin") {
    return (
      <Panel>
        <EmptyState icon={LockClosedIcon} title="Bu sayfa yalnız yöneticiye açık" />
      </Panel>
    );
  }
  return <PanelUpdate />;
}
