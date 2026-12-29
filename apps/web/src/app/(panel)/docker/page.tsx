"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowPathIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import { ModuleInlineInstall } from "@/components/features/modules/ModuleInlineInstall";
import { api, ApiError, type AccountRuntime, type DockerStatus, type ManagedServer } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { PageHeader, ToolsCrumb } from "@/components/layout/AppShell";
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
  const [accounts, setAccounts] = useState<AccountRuntime[]>([]);
  const [servers, setServers] = useState<ManagedServer[]>([]);
  const [serverId, setServerId] = useState<number | null>(null);

  useEffect(() => {
    api.servers().then(
      (res) => setServers(res.servers.filter((server) => server.enabled)),
      () => undefined,
    );
    api.accountRuntimes().then(
      (res) => setAccounts(res.accounts.filter((account) => account.state !== "off")),
      () => undefined,
    );
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await api.dockerStatus(serverId));
      setError(null);
      setDenied(false);
    } catch (err) {
      setDenied(err instanceof ApiError && err.status === 403);
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, [serverId]);

  useEffect(() => {
    setStatus(null);
    setError(null);
    void load();
  }, [load]);

  const problem = error ?? status?.error ?? null;
  const serverKey = serverId === null ? "local" : String(serverId);
  const serverSelector =
    servers.length + accounts.length > 0 ? (
      <select
        className="sp-input"
        aria-label="Hedef sunucu"
        value={serverId === null ? "" : String(serverId)}
        onChange={(event) => setServerId(event.target.value ? Number(event.target.value) : null)}
      >
        <option value="">Bu sunucu (yerel)</option>
        {accounts.map((account) => (
          <option key={account.id} value={-account.id}>
            Bu sunucu, {account.username} ortamı
          </option>
        ))}
        {servers.map((server) => (
          <option key={server.id} value={server.id}>
            {server.name} ({server.host})
          </option>
        ))}
      </select>
    ) : undefined;

  return (
    <>
      <PageHeader title="Docker" breadcrumb={ToolsCrumb} actions={serverSelector} />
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
          <ModuleInlineInstall
            moduleId="apps-runtime"
            onReady={load}
            title="Uygulamalar modülü kurulu değil"
            description="Docker konteynerlerini ve uygulamaları yönetmek için Uygulamalar modülünü tek tıkla kurabilirsiniz. Mevcut siteleriniz etkilenmez."
            installLabel="Uygulamalar modülünü kur"
          />
          {serverId === null && <SystemContainers />}
        </div>
      ) : (
        <div className="sp-stack">
          {status.info && (
            <p className="sp-hint">
              Docker {status.info.version}, {status.info.cpus} çekirdek ve {formatBytes(status.info.memory_bytes)} bellekli sunucuda.
              Uygulamalar panelden, sitelerden ve e-postadan ayrı çalışır
              {serverId === null ? "; panelin kendi korumalı konteynerleri aşağıda salt okunur olarak gösterilir." : "."}
            </p>
          )}
          <Tabs tabs={VIEWS} active={view} onChange={setView} label="Docker bölümleri" />
          <TabPanel id={view} active>
            {view === "containers" ? (
              <Containers key={serverKey} serverId={serverId} />
            ) : view === "images" ? (
              <Images key={serverKey} serverId={serverId} />
            ) : view === "volumes" ? (
              <Volumes key={serverKey} serverId={serverId} />
            ) : (
              <Networks key={serverKey} serverId={serverId} />
            )}
          </TabPanel>
          {serverId === null && <SystemContainers />}
        </div>
      )}
    </>
  );
}
