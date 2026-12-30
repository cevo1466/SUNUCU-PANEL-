"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowPathIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  CommandLineIcon,
  ComputerDesktopIcon,
  KeyIcon,
  LockClosedIcon,
  PencilSquareIcon,
  PlusIcon,
  ShieldCheckIcon,
  SignalIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import type { HostMetrics, Role } from "@studio-panel/shared";
import {
  api,
  ApiError,
  type LocalServerSummary,
  type ManagedServer,
  type ServerAccessLevel,
  type ServerPermission,
  type ServerService,
  type ServerStatus,
} from "@/lib/api";
import { formatCount, formatBytes,
  formatBytesPerSecond,
  formatDateTime,
  formatDuration,
  percentOf,
  thresholdOf, } from "@/lib/format";
import { PageHeader, useShell, ToolsCrumb } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, LoadingRow, Meter, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LogView } from "@/components/ui/LogView";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { TabPanel, Tabs, type TabDef } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { WindowsServerWorkspace } from "@/components/features/windows/WindowsServerWorkspace";
import type { WindowsServerSummary } from "@/lib/windows";

type SelectedServerId = "local" | number;
type DetailTab = "metrics" | "services" | "logs" | "permissions";
type LogSource = "agent" | "docker" | "nginx" | "system";

const STATUS_BADGE: Record<ServerStatus, { tone: BadgeTone; label: string }> = {
  online: { tone: "ok", label: "Çevrimiçi" },
  offline: { tone: "err", label: "Çevrimdışı" },
  pending: { tone: "warn", label: "Kurulum bekleniyor" },
  error: { tone: "err", label: "Hata" },
};

const ACCESS_LABEL: Record<ServerAccessLevel, string> = {
  viewer: "Görüntüleyici",
  operator: "Operatör",
  deployer: "Dağıtıcı",
};

const ACCESS_TONE: Record<ServerAccessLevel, BadgeTone> = {
  viewer: "neutral",
  operator: "info",
  deployer: "ok",
};

const ROLE_LABEL: Record<Role, string> = {
  admin: "Yönetici",
  reseller: "Bayi",
  customer: "Müşteri",
};

const LOG_SOURCES: Array<{ id: LogSource; label: string }> = [
  { id: "agent", label: "Agent" },
  { id: "docker", label: "Docker" },
  { id: "nginx", label: "Nginx" },
  { id: "system", label: "Sistem" },
];

function errorMessage(error: unknown, fallback = "İşlem tamamlanamadı."): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function slugify(value: string): string {
  const trMap: Record<string, string> = {
    ç: "c",
    Ç: "c",
    ğ: "g",
    Ğ: "g",
    ı: "i",
    İ: "i",
    ö: "o",
    Ö: "o",
    ş: "s",
    Ş: "s",
    ü: "u",
    Ü: "u",
  };
  return value
    .split("")
    .map((ch) => trMap[ch] ?? ch)
    .join("")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function formatCpuRamSummary(metrics: HostMetrics | null): { cpu: string; ram: string } {
  const cpu =
    metrics?.cpu.percent != null
      ? `%${metrics.cpu.percent.toFixed(1).replace(".", ",")}`
      : "ölçülemedi";
  const ram = metrics?.memory
    ? `${formatBytes(metrics.memory.usedBytes)} / ${formatBytes(metrics.memory.totalBytes)}`
    : "ölçülemedi";
  return { cpu, ram };
}

export default function ServersPage() {
  return <ServersContent />;
}

function ServersContent() {
  const { user } = useShell();
  const toast = useToast();
  const isAdmin = user?.role === "admin";

  const [localServer, setLocalServer] = useState<LocalServerSummary | null>(null);
  const [servers, setServers] = useState<ManagedServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

  const [selectedId, setSelectedId] = useState<SelectedServerId | null>(null);
  const [tab, setTab] = useState<DetailTab>("metrics");

  const [testingId, setTestingId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedServer | null>(null);
  const [deleting, setDeleting] = useState<ManagedServer | null>(null);
  const [installFor, setInstallFor] = useState<ManagedServer | null>(null);

  const loadServers = useCallback(async (keepSelection = true) => {
    try {
      const res = await api.servers();
      setLocalServer(res.local);
      setServers(res.servers);
      setError(null);
      setDenied(false);
      setSelectedId((prev) => {
        if (keepSelection && prev !== null) {
          if (prev === "local" && res.local) return "local";
          if (typeof prev === "number" && res.servers.some((item) => item.id === prev)) return prev;
        }
        if (res.local) return "local";
        return res.servers[0]?.id ?? null;
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setDenied(true);
      }
      setError(errorMessage(err, "Sunucu listesi okunamadı."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  const selectedRemote = useMemo(
    () => (typeof selectedId === "number" ? servers.find((item) => item.id === selectedId) ?? null : null),
    [selectedId, servers],
  );

  const showPermissionsTab = Boolean(selectedRemote && selectedRemote.access_level === "admin");

  useEffect(() => {
    if (tab === "permissions" && !showPermissionsTab) {
      setTab("metrics");
    }
  }, [tab, showPermissionsTab]);

  async function runConnectionTest(server: ManagedServer) {
    setTestingId(server.id);
    try {
      const res = await api.testServer(server.id);
      if (res.ok) {
        toast.ok(
          "Bağlantı doğrulandı",
          `${server.name}${res.latency_ms != null ? ` · ${res.latency_ms} ms` : ""}`,
        );
      } else {
        toast.error("Sunucuya ulaşılamadı", res.error ?? "Bağlantı testi başarısız oldu.");
      }
      await loadServers();
    } catch (err) {
      toast.error("Bağlantı testi başarısız", errorMessage(err));
    } finally {
      setTestingId(null);
    }
  }

  async function handleDelete(server: ManagedServer) {
    try {
      await api.deleteServer(server.id);
      toast.ok("Sunucu silindi", server.name);
      await loadServers();
    } catch (err) {
      toast.error("Sunucu silinemedi", errorMessage(err));
      throw err;
    }
  }

  const detailTabs = useMemo<TabDef<DetailTab>[]>(() => {
    const base: TabDef<DetailTab>[] = [
      { id: "metrics", label: "Kaynaklar" },
      { id: "services", label: "Servisler" },
      { id: "logs", label: "Günlükler" },
    ];
    if (showPermissionsTab) {
      base.push({ id: "permissions", label: "Yetkiler" });
    }
    return base;
  }, [showPermissionsTab]);

  const selectedLabel =
    selectedId === "local"
      ? localServer?.name || "Bu sunucu (yerel)"
      : selectedRemote?.name ?? null;

  const canRestartSelected =
    selectedId === "local"
      ? isAdmin
      : selectedRemote != null &&
        (selectedRemote.access_level === "admin" ||
          selectedRemote.access_level === "operator" ||
          selectedRemote.access_level === "deployer");

  const totalCount = (localServer ? 1 : 0) + servers.length;
  const linuxServers = useMemo(() => servers.filter((s) => s.platform !== "windows"), [servers]);
  const windowsServers = useMemo(() => servers.filter((s) => s.platform === "windows"), [servers]);

  return (
    <>
      <PageHeader
        title="Sunucular"
        breadcrumb={ToolsCrumb}
        actions={
          <div className="sp-row" style={{ gap: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => void loadServers()} disabled={loading}>
              <ArrowPathIcon aria-hidden="true" />
              Yenile
            </Button>
            {isAdmin && !denied && (
              <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                <PlusIcon aria-hidden="true" />
                Sunucu ekle
              </Button>
            )}
          </div>
        }
      />

      {denied ? (
        <Panel>
          <EmptyState
            icon={LockClosedIcon}
            title="Bu sayfa için yetkiniz yok"
            text="Sunucu yönetimi yalnız yöneticilere veya kendisine sunucu erişimi tanımlanmış kullanıcılara açıktır."
          />
        </Panel>
      ) : loading ? (
        <Panel>
          <LoadingRow label="Sunucular okunuyor" />
        </Panel>
      ) : error && totalCount === 0 ? (
        <div className="sp-stack" role="alert">
          <Note tone="err">Sunucular okunamadı: {error}</Note>
          <div>
            <Button size="sm" onClick={() => void loadServers()}>
              <ArrowPathIcon aria-hidden="true" />
              Yeniden dene
            </Button>
          </div>
        </div>
      ) : (
        <div className="sp-stack">
          {error && (
            <div role="alert">
              <Note tone="warn">Liste yenilenemedi: {error}</Note>
            </div>
          )}

          <Panel>
            <PanelHead
              title="Linux Sunucuları"
              note={`${(localServer ? 1 : 0) + linuxServers.length} sunucu`}
            />
            <PanelBody flush>
              {!localServer && linuxServers.length === 0 ? (
                <EmptyState
                  icon={ComputerDesktopIcon}
                  title="Henüz kayıtlı Linux sunucusu yok"
                  text="Uzak bir VDS veya VPS ekleyip mTLS korumalı Studio Panel agent kurulumuyla tek panelden yönetebilirsiniz."
                  action={
                    isAdmin ? (
                      <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
                        <PlusIcon aria-hidden="true" />
                        Sunucu ekle
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Sunucu ve İşletim Sistemi</th>
                        <th>Sağlık / Durum</th>
                        <th>IP / Adres</th>
                        <th>Kaynaklar</th>
                        <th>Alan Adı / Kapasite</th>
                        <th>Teknolojiler</th>
                        <th className="sp-cell-actions">İşlem</th>
                      </tr>
                    </thead>
                    <tbody>
                      {localServer && (
                        <LocalServerRow
                          server={localServer}
                          selected={selectedId === "local"}
                          onSelect={() => setSelectedId("local")}
                        />
                      )}
                      {linuxServers.map((server) => (
                        <RemoteServerRow
                          key={server.id}
                          server={server}
                          selected={selectedId === server.id}
                          isAdmin={isAdmin && server.access_level === "admin"}
                          testing={testingId === server.id}
                          onSelect={() => setSelectedId(server.id)}
                          onTest={() => void runConnectionTest(server)}
                          onInstall={() => setInstallFor(server)}
                          onEdit={() => setEditing(server)}
                          onDelete={() => setDeleting(server)}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHead
              title="Windows Sunucuları"
              note={`${windowsServers.length} sunucu · IIS / ASP.NET / MSSQL`}
              actions={
                isAdmin ? (
                  <a className="sp-btn sp-btn--sm sp-btn--secondary" href="/modules">
                    Windows Hosting Kurulumu
                  </a>
                ) : undefined
              }
            />
            <PanelBody flush>
              {windowsServers.length === 0 ? (
                <EmptyState
                  icon={ComputerDesktopIcon}
                  title="Henüz bağlı Windows sunucusu yok"
                  text="Windows Hosting (IIS, ASP.NET Framework, ASP.NET Core, MSSQL) için Modül Merkezinden Windows Hosting kurulum sihirbazını çalıştırarak gerçek bir Windows Server bağlayabilirsiniz."
                />
              ) : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Sunucu ve İşletim Sistemi</th>
                        <th>Sağlık / Durum</th>
                        <th>IP / Adres</th>
                        <th>Kaynaklar</th>
                        <th>Alan Adı / Kapasite</th>
                        <th>Kurulu Modüller</th>
                        <th className="sp-cell-actions">İşlem</th>
                      </tr>
                    </thead>
                    <tbody>
                      {windowsServers.map((server) => (
                        <RemoteServerRow
                          key={server.id}
                          server={server}
                          selected={selectedId === server.id}
                          isAdmin={isAdmin && server.access_level === "admin"}
                          testing={testingId === server.id}
                          onSelect={() => setSelectedId(server.id)}
                          onTest={() => void runConnectionTest(server)}
                          onInstall={() => setInstallFor(server)}
                          onEdit={() => setEditing(server)}
                          onDelete={() => setDeleting(server)}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>

          {selectedId !== null && selectedLabel && (
            <Panel>
              <PanelHead
                title={
                  <span className="sp-row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span>{selectedLabel}</span>
                    {selectedId === "local" ? (
                      <Badge tone="info">Yerel</Badge>
                    ) : selectedRemote ? (
                      <Badge tone={STATUS_BADGE[selectedRemote.status].tone}>
                        {STATUS_BADGE[selectedRemote.status].label}
                      </Badge>
                    ) : null}
                  </span>
                }
                note={
                  selectedId === "local"
                    ? localServer?.host
                    : selectedRemote
                      ? `${selectedRemote.host}:${selectedRemote.port}${selectedRemote.os_info ? ` · ${selectedRemote.os_info}` : ""}`
                      : undefined
                }
              />
              <PanelBody>
                <div className="sp-stack">
                  {selectedRemote?.last_error && (
                    <Note tone="warn">Son bağlantı uyarısı: {selectedRemote.last_error}</Note>
                  )}
                  {selectedRemote && (
                    <div className="sp-row" style={{ gap: 16, flexWrap: "wrap" }}>
                      <span className="sp-hint">
                        Agent: <strong className="sp-mono">{selectedRemote.agent_version ?? "—"}</strong>
                      </span>
                      <span className="sp-hint">
                        Docker: <strong className="sp-mono">{selectedRemote.docker_version ?? "—"}</strong>
                      </span>
                      <span className="sp-hint">
                        Son görülme: <strong>{formatDateTime(selectedRemote.last_seen_at)}</strong>
                      </span>
                      {selectedRemote.web_status?.sites && (
                        <span className="sp-hint">
                          Alan adları: <strong>{selectedRemote.web_status.sites.length}</strong>
                          {selectedRemote.web_status.running === false && " · web sunucusu kapalı"}
                        </span>
                      )}
                      {selectedRemote.web_status?.error && <span className="sp-hint">Yayın: {selectedRemote.web_status.error}</span>}
                      {selectedRemote.notes && (
                        <span className="sp-hint">Not: {selectedRemote.notes}</span>
                      )}
                    </div>
                  )}

                  {selectedRemote?.platform === "windows" ? (
                    <WindowsServerWorkspace server={selectedRemote as unknown as WindowsServerSummary} />
                  ) : (
                    <>
                  <Tabs tabs={detailTabs} active={tab} onChange={setTab} label="Sunucu ayrıntı sekmeleri" />

                  <TabPanel id="metrics" active={tab === "metrics"}>
                    <ServerMetricsView
                      key={`metrics-${selectedId}`}
                      serverId={selectedId}
                      initialMetrics={
                        selectedId === "local"
                          ? localServer?.metrics ?? null
                          : selectedRemote?.last_metrics ?? null
                      }
                    />
                  </TabPanel>

                  <TabPanel id="services" active={tab === "services"}>
                    <ServerServicesView
                      key={`services-${selectedId}`}
                      serverId={selectedId}
                      canRestart={canRestartSelected}
                    />
                  </TabPanel>

                  <TabPanel id="logs" active={tab === "logs"}>
                    <ServerLogsView key={`logs-${selectedId}`} serverId={selectedId} serverLabel={selectedLabel} />
                  </TabPanel>

                  {showPermissionsTab && selectedRemote && (
                    <TabPanel id="permissions" active={tab === "permissions"}>
                      <ServerPermissionsView key={`perms-${selectedRemote.id}`} server={selectedRemote} />
                    </TabPanel>
                  )}
                    </>
                  )}
                </div>
              </PanelBody>
            </Panel>
          )}
        </div>
      )}

      {createOpen && (
        <CreateServerModal
          onClose={() => setCreateOpen(false)}
          onCreated={async (created) => {
            toast.ok("Sunucu eklendi", created.name);
            setCreateOpen(false);
            await loadServers(false);
            setSelectedId(created.id);
            setInstallFor(created);
          }}
        />
      )}

      {editing && (
        <EditServerModal
          server={editing}
          onClose={() => setEditing(null)}
          onSaved={async (updated) => {
            toast.ok("Sunucu güncellendi", updated.name);
            setEditing(null);
            await loadServers();
          }}
        />
      )}

      {installFor && (
        <InstallScriptModal
          server={installFor}
          onClose={() => setInstallFor(null)}
          onRotated={async () => {
            await loadServers();
          }}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => (deleting ? handleDelete(deleting) : undefined)}
        title="Sunucuyu sil"
        description={
          deleting
            ? `${deleting.name} (${deleting.host}:${deleting.port}) panel kaydından kaldırılacak. Uzak sunucudaki çalışan konteynerler ve servisler etkilenmez.`
            : ""
        }
        confirmLabel="Sunucuyu sil"
        confirmPhrase={deleting?.slug}
      />
    </>
  );
}

function LocalServerRow({
  server,
  selected,
  onSelect,
}: {
  server: LocalServerSummary;
  selected: boolean;
  onSelect: () => void;
}) {
  const { cpu, ram } = formatCpuRamSummary(server.metrics);
  const disk = server.metrics?.inodes
    ? `İnode: ${formatCount(server.metrics.inodes.used)} / ${formatCount(server.metrics.inodes.total)}`
    : null;
  return (
    <tr
      onClick={onSelect}
      style={{
        cursor: "pointer",
        background: selected ? "var(--sp-bg-subtle, rgba(128, 128, 128, 0.08))" : undefined,
      }}
    >
      <td style={{ minWidth: 190 }}>
        <div className="sp-row" style={{ gap: 6, flexWrap: "wrap" }}>
          <strong>Bu sunucu (yerel)</strong>
          <Badge tone="info">Linux · Yerel</Badge>
        </div>
        <div className="sp-hint">{server.os_info ?? "Linux Server"}</div>
      </td>
      <td data-label="Sağlık / Durum">
        <div className="sp-row" style={{ gap: 4, flexWrap: "wrap" }}>
          <Badge tone="ok">Sağlıklı</Badge>
          <Badge tone="ok">Hesap kabul ediyor</Badge>
        </div>
      </td>
      <td className="sp-mono" data-label="IP / Adres">
        {server.host || "localhost"}
      </td>
      <td data-label="Kaynaklar">
        <div>CPU: {cpu}</div>
        <div className="sp-hint">RAM: {ram}</div>
        {disk && <div className="sp-hint">Disk: {disk}</div>}
      </td>
      <td data-label="Alan Adı / Kapasite">
        <div>{formatCount(server.hosted_domains ?? 0)} alan adı</div>
        <div className="sp-hint">Kapasite: Sınırsız</div>
      </td>
      <td data-label="Teknolojiler">
        <div className="sp-tech-chips">
          <span className="sp-tech-chip">PHP</span>
          <span className="sp-tech-chip">Nginx</span>
          <span className="sp-tech-chip">MySQL</span>
          {server.apps_module && <span className="sp-tech-chip">Docker</span>}
        </div>
      </td>
      <td className="sp-cell-actions">
        <Button
          size="sm"
          variant={selected ? "secondary" : "ghost"}
          onClick={(event) => {
            event.stopPropagation();
            onSelect();
          }}
        >
          {selected ? "Seçili" : "İncele"}
        </Button>
      </td>
    </tr>
  );
}

function RemoteServerRow({
  server,
  selected,
  isAdmin,
  testing,
  onSelect,
  onTest,
  onInstall,
  onEdit,
  onDelete,
}: {
  server: ManagedServer;
  selected: boolean;
  isAdmin: boolean;
  testing: boolean;
  onSelect: () => void;
  onTest: () => void;
  onInstall: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const status = STATUS_BADGE[server.status] ?? { tone: "neutral" as const, label: server.status };
  const { cpu, ram } = formatCpuRamSummary(server.last_metrics);
  const compatDisk = server.last_compatibility as { disk_c_free_bytes?: number; disk_c_total_bytes?: number } | null | undefined;
  const disk =
    compatDisk?.disk_c_total_bytes && compatDisk.disk_c_free_bytes !== undefined
      ? `${formatBytes(compatDisk.disk_c_total_bytes - compatDisk.disk_c_free_bytes)} / ${formatBytes(compatDisk.disk_c_total_bytes)}`
      : server.last_metrics?.inodes
        ? `İnode: ${formatCount(server.last_metrics.inodes.used)} / ${formatCount(server.last_metrics.inodes.total)}`
        : null;
  const caps = (server.capabilities ?? {}) as Record<string, boolean | undefined>;
  const techList =
    server.platform === "windows"
      ? [
          caps.iis_static !== false ? "IIS" : null,
          caps.aspnet_core_bundle ? "ASP.NET Core" : null,
          caps.aspnet_framework_4x ? "ASP.NET 4.x" : null,
          caps.classic_asp ? "Classic ASP" : null,
          caps.url_rewrite ? "URL Rewrite" : null,
          caps.mssql_present ? "MSSQL" : null,
        ].filter((item): item is string => Boolean(item))
      : [server.docker_version ? `Docker ${server.docker_version}` : "Linux Agent", "Nginx"];
  const accepting = server.enabled && server.status === "online" && !server.maintenance_mode && server.accepting_accounts !== false;
  const capacityText =
    server.max_domains_capacity != null
      ? `${formatCount(server.hosted_domains ?? 0)} / ${formatCount(server.max_domains_capacity)} (boş: ${formatCount(server.available_capacity ?? 0)})`
      : `${formatCount(server.hosted_domains ?? 0)} alan adı · Sınırsız`;
  return (
    <tr
      onClick={onSelect}
      style={{
        cursor: "pointer",
        background: selected ? "var(--sp-bg-subtle, rgba(128, 128, 128, 0.08))" : undefined,
      }}
    >
      <td style={{ minWidth: 190 }}>
        <div className="sp-row" style={{ gap: 6, flexWrap: "wrap" }}>
          <strong>{server.name}</strong>
          {!server.enabled && <Badge tone="neutral">Devre dışı</Badge>}
          {server.maintenance_mode && <Badge tone="warn">Bakımda</Badge>}
        </div>
        <div className="sp-hint">{server.os_info ?? (server.platform === "windows" ? "Windows Server" : "Linux")}</div>
      </td>
      <td data-label="Sağlık / Durum">
        <div className="sp-row" style={{ gap: 4, flexWrap: "wrap" }}>
          <Badge tone={status.tone}>{status.label}</Badge>
          {accepting ? (
            <Badge tone="ok">Hesap kabul ediyor</Badge>
          ) : (
            <Badge tone="warn">{server.maintenance_mode ? "Bakım modu" : "Yeni hesap kapalı"}</Badge>
          )}
        </div>
        {server.last_error && (
          <div className="sp-hint" style={{ maxWidth: 220, overflowWrap: "anywhere" }}>
            {server.last_error}
          </div>
        )}
      </td>
      <td className="sp-mono" data-label="IP / Adres" style={{ overflowWrap: "anywhere" }}>
        <div>{server.public_ip ?? server.host}</div>
        <div className="sp-hint">
          {server.host}:{server.port}
          {server.latency_ms != null ? ` · ${server.latency_ms} ms` : ""}
        </div>
      </td>
      <td data-label="Kaynaklar">
        <div>CPU: {cpu}</div>
        <div className="sp-hint">RAM: {ram}</div>
        {disk && <div className="sp-hint">Disk: {disk}</div>}
      </td>
      <td data-label="Alan Adı / Kapasite">
        <div>{capacityText}</div>
      </td>
      <td data-label={server.platform === "windows" ? "Kurulu Modüller" : "Teknolojiler"}>
        <div className="sp-tech-chips">
          {techList.map((t) => (
            <span className="sp-tech-chip" key={t}>
              {t}
            </span>
          ))}
        </div>
      </td>
      <td className="sp-cell-actions">
        <Button
          size="sm"
          variant="ghost"
          loading={testing}
          aria-label={`${server.name} bağlantısını sına`}
          onClick={(event) => {
            event.stopPropagation();
            onTest();
          }}
        >
          <SignalIcon aria-hidden="true" />
          Bağlantıyı sına
        </Button>
        {isAdmin && (
          <>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`${server.name} kurulum komutu`}
              onClick={(event) => {
                event.stopPropagation();
                onInstall();
              }}
            >
              <CommandLineIcon aria-hidden="true" />
              Kurulum komutu
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`${server.name} sunucusunu düzenle`}
              onClick={(event) => {
                event.stopPropagation();
                onEdit();
              }}
            >
              <PencilSquareIcon aria-hidden="true" />
              Düzenle
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={`${server.name} sunucusunu sil`}
              onClick={(event) => {
                event.stopPropagation();
                onDelete();
              }}
            >
              <TrashIcon aria-hidden="true" />
            </Button>
          </>
        )}
      </td>
    </tr>
  );
}

function ServerMetricsView({
  serverId,
  initialMetrics,
}: {
  serverId: SelectedServerId;
  initialMetrics: HostMetrics | null;
}) {
  const [metrics, setMetrics] = useState<HostMetrics | null>(initialMetrics);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.serverMetrics(serverId);
      setMetrics(res.metrics);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Kaynak metrikleri okunamadı."));
    } finally {
      setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const cpuPercent = metrics?.cpu.percent ?? null;
  const cpuText =
    cpuPercent != null
      ? `%${cpuPercent.toFixed(1).replace(".", ",")}${metrics?.cpu.cores != null ? ` (${metrics.cpu.cores} çekirdek)` : ""}`
      : "ölçülemedi";

  const memPercent = metrics?.memory ? percentOf(metrics.memory.usedBytes, metrics.memory.totalBytes) : null;
  const memText = metrics?.memory
    ? `${formatBytes(metrics.memory.usedBytes)} / ${formatBytes(metrics.memory.totalBytes)}${memPercent != null ? ` (%${memPercent.toFixed(1).replace(".", ",")})` : ""}`
    : "ölçülemedi";

  const swapTotal = metrics?.swap?.totalBytes ?? null;
  const swapPercent =
    metrics?.swap && metrics.swap.totalBytes > 0 ? percentOf(metrics.swap.usedBytes, metrics.swap.totalBytes) : null;
  const swapText =
    metrics?.swap == null
      ? "ölçülemedi"
      : metrics.swap.totalBytes === 0
        ? "Kapalı (0 B)"
        : `${formatBytes(metrics.swap.usedBytes)} / ${formatBytes(metrics.swap.totalBytes)}${swapPercent != null ? ` (%${swapPercent.toFixed(1).replace(".", ",")})` : ""}`;

  const inodePercent = metrics?.inodes ? percentOf(metrics.inodes.used, metrics.inodes.total) : null;
  const inodeText = metrics?.inodes
    ? `${formatCount(metrics.inodes.used)} / ${formatCount(metrics.inodes.total)}${inodePercent != null ? ` (%${inodePercent.toFixed(1).replace(".", ",")})` : ""}`
    : "ölçülemedi";

  const loadText = metrics?.load
    ? metrics.load.map((value) => value.toFixed(2).replace(".", ",")).join(" · ")
    : "ölçülemedi";

  const uptimeText = metrics?.uptimeSeconds != null ? formatDuration(metrics.uptimeSeconds) : "ölçülemedi";

  const diskIoText =
    metrics?.diskIo.readBps != null || metrics?.diskIo.writeBps != null
      ? `Okuma: ${metrics.diskIo.readBps != null ? formatBytesPerSecond(metrics.diskIo.readBps) : "ölçülemedi"} · Yazma: ${metrics.diskIo.writeBps != null ? formatBytesPerSecond(metrics.diskIo.writeBps) : "ölçülemedi"}`
      : "ölçülemedi";

  const networkText =
    metrics?.network.rxBps != null || metrics?.network.txBps != null
      ? `Gelen: ${metrics.network.rxBps != null ? formatBytesPerSecond(metrics.network.rxBps) : "ölçülemedi"} · Giden: ${metrics.network.txBps != null ? formatBytesPerSecond(metrics.network.txBps) : "ölçülemedi"}`
      : "ölçülemedi";

  return (
    <div className="sp-stack">
      <div className="sp-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <span className="sp-hint">Gerçek zamanlı sunucu kaynak kullanımı (ölçülemeyen değerler uydurulmaz).</span>
        <Button size="sm" variant="secondary" onClick={() => void load()} loading={loading}>
          <ArrowPathIcon aria-hidden="true" />
          Yenile
        </Button>
      </div>

      {error && (
        <div role="alert">
          <Note tone="warn">{error}</Note>
        </div>
      )}

      {loading && !metrics ? (
        <LoadingRow label="Metrikler okunuyor" />
      ) : (
        <div className="sp-stack">
          <Meter label="İşlemci (CPU)" percent={cpuPercent} valueText={cpuText} threshold={thresholdOf(cpuPercent)} />
          <Meter label="Bellek (RAM)" percent={memPercent} valueText={memText} threshold={thresholdOf(memPercent)} />
          <Meter
            label="Takas (Swap)"
            percent={swapTotal === 0 ? 0 : swapPercent}
            valueText={swapText}
            threshold={thresholdOf(swapPercent)}
          />
          <Meter
            label="Disk düğümleri (Inode)"
            percent={inodePercent}
            valueText={inodeText}
            threshold={thresholdOf(inodePercent)}
          />

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: 12,
              paddingTop: 4,
            }}
          >
            <div>
              <div className="sp-label">Yük ortalaması (1 / 5 / 15 dk)</div>
              <div className="sp-mono">{loadText}</div>
            </div>
            <div>
              <div className="sp-label">Çalışma süresi (Uptime)</div>
              <div className="sp-mono">{uptimeText}</div>
            </div>
            <div>
              <div className="sp-label">Disk G/Ç</div>
              <div className="sp-mono">{diskIoText}</div>
            </div>
            <div>
              <div className="sp-label">Ağ trafiği</div>
              <div className="sp-mono">{networkText}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ServerServicesView({
  serverId,
  canRestart,
}: {
  serverId: SelectedServerId;
  canRestart: boolean;
}) {
  const toast = useToast();
  const [services, setServices] = useState<ServerService[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmService, setConfirmService] = useState<ServerService | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.serverServices(serverId);
      setServices(res.services);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Servis listesi okunamadı."));
    } finally {
      setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function restart(service: ServerService) {
    try {
      const res = await api.restartServerService(serverId, service.name);
      toast.ok(
        res.pending ? "Yeniden başlatma sıraya alındı" : "Servis yeniden başlatıldı",
        service.label,
      );
      await load();
    } catch (err) {
      toast.error("Servis yeniden başlatılamadı", errorMessage(err));
      throw err;
    }
  }

  return (
    <div className="sp-stack">
      <div className="sp-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <span className="sp-hint">Sunucudaki temel sistem servislerinin anlık durumu.</span>
        <Button size="sm" variant="secondary" onClick={() => void load()} loading={loading}>
          <ArrowPathIcon aria-hidden="true" />
          Yenile
        </Button>
      </div>

      {error && (
        <div role="alert">
          <Note tone="warn">{error}</Note>
        </div>
      )}

      {!services ? (
        !error && <LoadingRow label="Servisler okunuyor" />
      ) : services.length === 0 ? (
        <EmptyState icon={ShieldCheckIcon} title="Servis kaydı bulunamadı" text="Bu sunucudan raporlanan servis yok." />
      ) : (
        <div className="sp-table-wrap">
          <table className="sp-table sp-table--stack">
            <thead>
              <tr>
                <th>Servis</th>
                <th>Görev</th>
                <th>Durum</th>
                <th className="sp-cell-actions">İşlem</th>
              </tr>
            </thead>
            <tbody>
              {services.map((service) => (
                <tr key={service.name}>
                  <td>
                    <strong>{service.label}</strong>
                    <div className="sp-hint sp-mono">{service.name}</div>
                  </td>
                  <td data-label="Görev">{service.role}</td>
                  <td data-label="Durum">
                    {service.running === true ? (
                      <Badge tone="ok">Çalışıyor</Badge>
                    ) : service.running === false ? (
                      <Badge tone="err">Durdu</Badge>
                    ) : (
                      <Badge tone="neutral">Ölçülemedi</Badge>
                    )}
                  </td>
                  <td className="sp-cell-actions">
                    {service.restartable && canRestart ? (
                      <Button size="sm" variant="ghost" onClick={() => setConfirmService(service)}>
                        Yeniden başlat
                      </Button>
                    ) : (
                      <span className="sp-hint">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={confirmService !== null}
        onClose={() => setConfirmService(null)}
        onConfirm={() => (confirmService ? restart(confirmService) : undefined)}
        title={`${confirmService?.label ?? "Servisi"} yeniden başlat`}
        description={
          confirmService?.restart_note ??
          `${confirmService?.label ?? "Seçili servis"} kısa süreliğine kesintiye uğrayabilir.`
        }
        confirmLabel="Yeniden başlat"
        destructive={false}
      />
    </div>
  );
}

function ServerLogsView({
  serverId,
  serverLabel,
}: {
  serverId: SelectedServerId;
  serverLabel: string;
}) {
  const [source, setSource] = useState<LogSource>("agent");
  const loadLogs = useCallback(() => api.serverLogs(serverId, source), [serverId, source]);

  return (
    <div className="sp-stack">
      <div className="sp-row" style={{ gap: 8, flexWrap: "wrap" }} role="group" aria-label="Günlük kaynağı">
        {LOG_SOURCES.map((item) => (
          <Button
            key={item.id}
            size="sm"
            variant={source === item.id ? "primary" : "secondary"}
            onClick={() => setSource(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      <LogView
        key={`${serverId}-${source}`}
        label={`${serverLabel} · ${LOG_SOURCES.find((item) => item.id === source)?.label ?? source} günlüğü`}
        load={loadLogs}
      />
    </div>
  );
}

function ServerPermissionsView({ server }: { server: ManagedServer }) {
  const toast = useToast();
  const [permissions, setPermissions] = useState<ServerPermission[] | null>(null);
  const [users, setUsers] = useState<Array<{ id: number; username: string; email: string; role: Role }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedUserId, setSelectedUserId] = useState("");
  const [accessLevel, setAccessLevel] = useState<ServerAccessLevel>("viewer");
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.serverPermissions(server.id);
      setPermissions(res.permissions);
      const nonAdmins = res.users.filter((candidate) => candidate.role !== "admin");
      setUsers(nonAdmins);
      setSelectedUserId((prev) => {
        if (prev && nonAdmins.some((candidate) => String(candidate.id) === prev)) return prev;
        return nonAdmins[0] ? String(nonAdmins[0].id) : "";
      });
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Sunucu yetkileri okunamadı."));
    } finally {
      setLoading(false);
    }
  }, [server.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function grantPermission(event: FormEvent) {
    event.preventDefault();
    if (!selectedUserId) return;
    setSaving(true);
    try {
      await api.setServerPermission(server.id, {
        user_id: Number(selectedUserId),
        access_level: accessLevel,
      });
      toast.ok("Yetki kaydedildi", ACCESS_LABEL[accessLevel]);
      await load();
    } catch (err) {
      toast.error("Yetki kaydedilemedi", errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function revokePermission(entry: ServerPermission) {
    setRemovingId(entry.user_id);
    try {
      await api.deleteServerPermission(server.id, entry.user_id);
      toast.ok("Yetki kaldırıldı", entry.username);
      await load();
    } catch (err) {
      toast.error("Yetki kaldırılamadı", errorMessage(err));
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="sp-stack">
      <Note tone="info">
        Yöneticiler tüm sunuculara tam erişir. Aşağıdan bayi veya müşteri hesaplarına bu sunucu için{" "}
        <strong>Görüntüleyici</strong>, <strong>Operatör</strong> veya <strong>Dağıtıcı</strong> yetkisi
        tanımlayabilirsiniz.
      </Note>

      {error && (
        <div role="alert">
          <Note tone="warn">{error}</Note>
        </div>
      )}

      {users.length > 0 && (
        <form onSubmit={grantPermission} className="sp-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <Field label="Kullanıcı" className="sp-grow">
            <select
              className="sp-input"
              value={selectedUserId}
              onChange={(event) => setSelectedUserId(event.target.value)}
            >
              {users.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.username} ({candidate.email}) · {ROLE_LABEL[candidate.role]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Erişim düzeyi">
            <select
              className="sp-input"
              value={accessLevel}
              onChange={(event) => setAccessLevel(event.target.value as ServerAccessLevel)}
            >
              <option value="viewer">Görüntüleyici (salt okunur)</option>
              <option value="operator">Operatör (servis/konteyner kontrolü)</option>
              <option value="deployer">Dağıtıcı (uygulama dağıtımı dahil)</option>
            </select>
          </Field>
          <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!selectedUserId}>
            Yetki tanımla
          </Button>
        </form>
      )}

      {loading && !permissions ? (
        <LoadingRow label="Yetkiler okunuyor" />
      ) : !permissions || permissions.length === 0 ? (
        <EmptyState
          icon={ShieldCheckIcon}
          title="Ek kullanıcı yetkisi tanımlı değil"
          text={
            users.length === 0
              ? "Yetki verilebilecek yönetici dışı kullanıcı hesabı bulunmuyor."
              : "Yukarıdaki formdan bu sunucuya erişecek kullanıcıları ekleyebilirsiniz."
          }
        />
      ) : (
        <div className="sp-table-wrap">
          <table className="sp-table sp-table--stack">
            <thead>
              <tr>
                <th>Kullanıcı</th>
                <th>Hesap rolü</th>
                <th>Sunucu erişimi</th>
                <th className="sp-cell-actions">İşlem</th>
              </tr>
            </thead>
            <tbody>
              {permissions.map((entry) => (
                <tr key={entry.user_id}>
                  <td>
                    <strong>{entry.username}</strong>
                    <div className="sp-hint">{entry.email}</div>
                  </td>
                  <td data-label="Hesap rolü">{ROLE_LABEL[entry.role]}</td>
                  <td data-label="Sunucu erişimi">
                    <Badge tone={ACCESS_TONE[entry.access_level]}>{ACCESS_LABEL[entry.access_level]}</Badge>
                  </td>
                  <td className="sp-cell-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={removingId === entry.user_id}
                      onClick={() => void revokePermission(entry)}
                    >
                      Yetkiyi kaldır
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CreateServerModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (server: ManagedServer) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("9443");
  const [notes, setNotes] = useState("");
  const [publicIp, setPublicIp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedSlug = slug.trim();
    const trimmedHost = host.trim();
    const parsedPort = Number(port);
    if (!trimmedName || !trimmedSlug || !trimmedHost) {
      setError("Ad, kısa ad (slug) ve adres alanları zorunludur.");
      return;
    }
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65534) {
      setError("Port 1 ile 65534 arasında geçerli bir sayı olmalıdır.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { server } = await api.createServer({
        name: trimmedName,
        slug: trimmedSlug,
        host: trimmedHost,
        port: parsedPort,
        notes: notes.trim() || null,
        public_ip: publicIp.trim() || null,
      });
      await onCreated(server);
    } catch (err) {
      setError(errorMessage(err, "Sunucu eklenemedi."));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Sunucu ekle"
      locked={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Vazgeç
          </Button>
          <Button variant="primary" type="submit" form="create-server-form" loading={busy}>
            Sunucuyu ekle
          </Button>
        </>
      }
    >
      <form id="create-server-form" className="sp-stack" onSubmit={submit} noValidate>
        {error && (
          <div role="alert">
            <Note tone="warn">{error}</Note>
          </div>
        )}
        <Field label="Sunucu adı" hint="Panelde görünecek açıklayıcı ad (ör. Avrupa Uygulama 1).">
          <input
            className="sp-input"
            value={name}
            maxLength={80}
            placeholder="Avrupa Uygulama 1"
            onChange={(event) => {
              const nextName = event.target.value;
              setName(nextName);
              if (!slugTouched) setSlug(slugify(nextName));
            }}
          />
        </Field>
        <Field label="Kısa ad (slug)" hint="Küçük harf, rakam ve tire; kurulum betiğinde kimlik olarak kullanılır.">
          <input
            className="sp-input sp-mono"
            value={slug}
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            placeholder="avrupa-uygulama-1"
            onChange={(event) => {
              setSlugTouched(true);
              setSlug(event.target.value);
            }}
          />
        </Field>
        <Field label="Adres (IP veya alan adı)" hint="Panelin agent'a erişeceği IPv4/IPv6 adresi veya hostname.">
          <input
            className="sp-input sp-mono"
            value={host}
            maxLength={255}
            autoComplete="off"
            spellCheck={false}
            placeholder="203.0.113.10"
            onChange={(event) => setHost(event.target.value)}
          />
        </Field>
        <Field label="Agent portu" hint="Varsayılan mTLS agent portu 9443'tür.">
          <input
            className="sp-input sp-mono"
            inputMode="numeric"
            value={port}
            onChange={(event) => setPort(event.target.value)}
          />
        </Field>
        <PublicIpField value={publicIp} onChange={setPublicIp} />
        <Field label="Notlar (isteğe bağlı)">
          <textarea
            className="sp-textarea"
            rows={2}
            value={notes}
            maxLength={500}
            placeholder="Sağlayıcı, bölge veya bakım notu"
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>
      </form>
    </Modal>
  );
}

function EditServerModal({
  server,
  onClose,
  onSaved,
}: {
  server: ManagedServer;
  onClose: () => void;
  onSaved: (server: ManagedServer) => Promise<void>;
}) {
  const [name, setName] = useState(server.name);
  const [host, setHost] = useState(server.host);
  const [port, setPort] = useState(String(server.port));
  const [enabled, setEnabled] = useState(server.enabled);
  const [maintenanceMode, setMaintenanceMode] = useState(Boolean(server.maintenance_mode));
  const [acceptingAccounts, setAcceptingAccounts] = useState(server.accepting_accounts !== false);
  const [capacity, setCapacity] = useState(server.max_domains_capacity != null ? String(server.max_domains_capacity) : "");
  const [notes, setNotes] = useState(server.notes ?? "");
  const [publicIp, setPublicIp] = useState(server.public_ip ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedHost = host.trim();
    const parsedPort = Number(port);
    if (!trimmedName || !trimmedHost) {
      setError("Ad ve adres alanları zorunludur.");
      return;
    }
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65534) {
      setError("Port 1 ile 65534 arasında geçerli bir sayı olmalıdır.");
      return;
    }
    const parsedCap = capacity.trim() === "" ? null : Number(capacity.trim());
    if (parsedCap !== null && (!Number.isInteger(parsedCap) || parsedCap < 0 || parsedCap > 100_000)) {
      setError("Kapasite 0 ile 100.000 arasında bir tam sayı veya boş (sınırsız) olmalıdır.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { server: updated } = await api.updateServer(server.id, {
        name: trimmedName,
        host: trimmedHost,
        port: parsedPort,
        enabled,
        maintenance_mode: maintenanceMode,
        accepting_accounts: acceptingAccounts,
        max_domains_capacity: parsedCap,
        notes: notes.trim() || null,
        public_ip: publicIp.trim() || null,
      });
      await onSaved(updated);
    } catch (err) {
      setError(errorMessage(err, "Sunucu güncellenemedi."));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`${server.name} düzenle`}
      locked={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Vazgeç
          </Button>
          <Button variant="primary" type="submit" form="edit-server-form" loading={busy}>
            Kaydet
          </Button>
        </>
      }
    >
      <form id="edit-server-form" className="sp-stack" onSubmit={submit} noValidate>
        {error && (
          <div role="alert">
            <Note tone="warn">{error}</Note>
          </div>
        )}
        <Field label="Sunucu adı">
          <input className="sp-input" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Adres (IP veya alan adı)">
          <input
            className="sp-input sp-mono"
            value={host}
            maxLength={255}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setHost(event.target.value)}
          />
        </Field>
        <Field label="Agent portu">
          <input
            className="sp-input sp-mono"
            inputMode="numeric"
            value={port}
            onChange={(event) => setPort(event.target.value)}
          />
        </Field>
        <PublicIpField value={publicIp} onChange={setPublicIp} />
        <Field label="En fazla alan adı kapasitesi" hint="Boş bırakılırsa sınırsız kabul edilir. Otomatik sunucu seçimi bu kapasiteyi dikkate alır.">
          <input
            className="sp-input sp-mono"
            inputMode="numeric"
            placeholder="Sınırsız"
            value={capacity}
            onChange={(event) => setCapacity(event.target.value)}
          />
        </Field>
        <Field label="Notlar">
          <textarea
            className="sp-textarea"
            rows={2}
            value={notes}
            maxLength={500}
            onChange={(event) => setNotes(event.target.value)}
          />
        </Field>
        <label className="sp-row" style={{ gap: 8, cursor: "pointer" }}>
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>Sunucu etkin (hedef listesinde ve otomatik seçimde kullanılır)</span>
        </label>
        <label className="sp-row" style={{ gap: 8, cursor: "pointer" }}>
          <input type="checkbox" checked={acceptingAccounts} onChange={(event) => setAcceptingAccounts(event.target.checked)} />
          <span>Yeni hosting hesabı kabul et</span>
        </label>
        <label className="sp-row" style={{ gap: 8, cursor: "pointer" }}>
          <input type="checkbox" checked={maintenanceMode} onChange={(event) => setMaintenanceMode(event.target.checked)} />
          <span>Bakım modu (mevcut siteler çalışır; yeni alan adı yönlendirilmez)</span>
        </label>
      </form>
    </Modal>
  );
}

function PublicIpField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field
      label="Genel IPv4 adresi (isteğe bağlı)"
      hint="Alan adlarının DNS kayıtları bu adresi gösterir. Yukarıdaki adres zaten genel bir IPv4 ise boş bırakın."
    >
      <input
        className="sp-input sp-mono"
        value={value}
        maxLength={45}
        autoComplete="off"
        spellCheck={false}
        placeholder="203.0.113.10"
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function InstallScriptModal({
  server,
  onClose,
  onRotated,
}: {
  server: ManagedServer;
  onClose: () => void;
  onRotated: () => Promise<void>;
}) {
  const toast = useToast();
  const [script, setScript] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ host: string; port: number; slug: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.serverInstallScript(server.id);
      setScript(res.script);
      setSummary(res.env_summary);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Kurulum betiği alınamadı."));
    } finally {
      setLoading(false);
    }
  }, [server.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function copyScript() {
    if (!script) return;
    try {
      await navigator.clipboard.writeText(script);
      setCopied(true);
      toast.ok("Kurulum komutu kopyalandı");
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      toast.error("Kopyalanamadı", "Komutu manuel olarak seçip kopyalayın.");
    }
  }

  const fileName = `studio-panel-${server.slug}.sh`;
  function downloadScript() {
    if (!script) return;
    const url = URL.createObjectURL(new Blob([script], { type: "text/x-shellscript" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function rotateToken() {
    try {
      await api.rotateServerToken(server.id);
      toast.ok("Agent anahtarı yenilendi", "Yeni kurulum komutunu uzak sunucuda yeniden uygulayın.");
      await load();
      await onRotated();
    } catch (err) {
      toast.error("Anahtar yenilenemedi", errorMessage(err));
      throw err;
    }
  }

  return (
    <>
      <Modal
        open
        wide
        onClose={onClose}
        title={`Agent kurulum betiği · ${server.name}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmRotate(true)} disabled={loading}>
              <KeyIcon aria-hidden="true" />
              Anahtarı yenile
            </Button>
            <Button variant="primary" onClick={onClose}>
              Kapat
            </Button>
          </>
        }
      >
        <div className="sp-stack">
          <Note tone="info">
            <strong>mTLS ve çevrimdışı süreklilik:</strong> Panel ile agent arasındaki tüm iletişim karşılıklı TLS
            (mTLS) sertifikası ve sunucuya özel gizli anahtar ile doğrulanır. Kontrol paneli bakıma alınsa veya geçici
            olarak erişilemez olsa bile uzak sunucudaki konteynerler, uygulamalar ve sistem servisleri kesintisiz
            çalışmaya devam eder.
          </Note>

          {summary && (
            <div className="sp-row" style={{ gap: 16, flexWrap: "wrap" }}>
              <span className="sp-hint">
                Hedef: <strong className="sp-mono">{summary.host}:{summary.port}</strong>
              </span>
              <span className="sp-hint">
                Slug: <strong className="sp-mono">{summary.slug}</strong>
              </span>
            </div>
          )}

          {error && (
            <div role="alert">
              <Note tone="err">{error}</Note>
            </div>
          )}

          {loading ? (
            <LoadingRow label="Kurulum betiği hazırlanıyor" />
          ) : script ? (
            <div className="sp-stack">
              <div className="sp-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                <span className="sp-label">Uzak sunucuda root yetkisiyle çalıştırın</span>
                <div className="sp-row" style={{ gap: 8 }}>
                  <Button size="sm" variant="secondary" onClick={() => void copyScript()}>
                    {copied ? <CheckIcon aria-hidden="true" /> : <ClipboardDocumentIcon aria-hidden="true" />}
                    {copied ? "Kopyalandı" : "Kopyala"}
                  </Button>
                  <Button size="sm" variant="primary" onClick={downloadScript}>
                    Dosyayı indir
                  </Button>
                </div>
              </div>
              <p className="sp-hint">
                Dosyayı uzak sunucuya kopyalayıp <span className="sp-mono">sudo bash {fileName}</span> ile çalıştırın. Docker, agent ve web
                sunucusunu kurar; yeniden çalıştırmak günceller. Dosya gizli anahtar içerir, kurulumdan sonra silin.
              </p>
              <pre
                className="sp-code"
                style={{
                  maxHeight: "min(45vh, 380px)",
                  overflowY: "auto",
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                }}
              >
                {script.replace(/(<<'EOF_FILES'[^\n]*\n)[\s\S]*?(\nEOF_FILES)/, "$1… (agent ve kurulum dosyaları, kısaltıldı) …$2")}
              </pre>
            </div>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmRotate}
        onClose={() => setConfirmRotate(false)}
        onConfirm={rotateToken}
        title="Agent anahtarını yenile"
        description="Mevcut anahtar geçersiz olur ve yeni kurulum komutu uygulanana kadar panel bu sunucuya bağlanamaz. Uzak sunucudaki uygulamalar çalışmaya devam eder."
        confirmLabel="Anahtarı yenile"
      />
    </>
  );
}
