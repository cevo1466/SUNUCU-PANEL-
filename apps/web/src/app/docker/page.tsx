"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowPathIcon, CubeIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type DockerStatus } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { AppShell, PageHeader } from "@/components/layout/AppShell";
import { Panel } from "@/components/ui/Panel";
import { EmptyState, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { TabPanel, Tabs, type TabDef } from "@/components/ui/Tabs";
import { Containers, SystemContainers } from "@/components/features/docker/Containers";
import { Images, Networks, Volumes } from "@/components/features/docker/Resources";
import { errorText } from "@/components/features/docker/shared";

type View = "containers" | "images" | "volumes" | "networks";
const VIEWS: TabDef<View>[] = [
  { id: "containers", label: "Konteynerler" },
  { id: "images", label: "İmajlar" },
  { id: "volumes", label: "Veri alanları" },
  { id: "networks", label: "Ağlar" },
];

export default function DockerPage() {
  const [status, setStatus] = useState<DockerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>("containers");

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await api.dockerStatus());
      setError(null);
    } catch (err) {
      setDenied(err instanceof ApiError && err.status === 403);
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const problem = error ?? status?.error ?? null;
  return (
    <AppShell>
      <PageHeader title="Docker" breadcrumb="Uygulamalar" />
      {denied ? (
        <Panel>
          <EmptyState icon={LockClosedIcon} title="Bu sayfa yalnız yöneticiye açık" text="Uygulama işlemleri için yöneticinize başvurun." />
        </Panel>
      ) : problem ? (
        <div className="sp-stack" role="alert">
          <Note tone="err">Docker bilgisi okunamadı: {problem} Siteler ve e-posta bundan etkilenmez.</Note>
          <div>
            <Button size="sm" onClick={load} loading={busy}>
              <ArrowPathIcon aria-hidden="true" />
              Yeniden dene
            </Button>
          </div>
        </div>
      ) : !status ? (
        <Panel>
          <LoadingRow label="Docker durumu okunuyor" />
        </Panel>
      ) : !status.enabled ? (
        <div className="sp-stack">
          <Panel>
            <EmptyState
              icon={CubeIcon}
              title="Uygulamalar modülü kapalı"
              text="Açmak için sunucuda panelin kurulu olduğu klasörde şu komutu çalıştırın: sudo bash apps-module.sh enable"
            />
          </Panel>
          <SystemContainers />
        </div>
      ) : (
        <div className="sp-stack">
          {status.info && (
            <p className="sp-hint">
              Docker {status.info.version}, {status.info.cpus} çekirdek ve {formatBytes(status.info.memory_bytes)} bellekli sunucuda.
              Uygulamalar panelden, sitelerden ve e-postadan ayrı çalışır; panelin kendi korumalı konteynerleri aşağıda salt okunur olarak gösterilir.
            </p>
          )}
          <Tabs tabs={VIEWS} active={view} onChange={setView} label="Docker bölümleri" />
          <TabPanel id={view} active>
            {view === "containers" ? <Containers /> : view === "images" ? <Images /> : view === "volumes" ? <Volumes /> : <Networks />}
          </TabPanel>
          <SystemContainers />
        </div>
      )}
    </AppShell>
  );
}
