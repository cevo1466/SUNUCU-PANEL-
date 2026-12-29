"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ChevronRightIcon,
  LockClosedIcon,
  MagnifyingGlassIcon,
  Squares2X2Icon,
} from "@heroicons/react/24/outline";
import { formatDateTime } from "@/lib/format";
import {
  ACTION_LABELS,
  filterModules,
  isJobActive,
  JOB_STATUS_META,
  modulesApi,
  needsAttention,
  STATE_LABELS,
  type ModuleAction,
  type ModuleFilter,
  type ModuleItem,
  type ModuleJob,
  type ModulesResponse,
} from "@/lib/modules";
import { errorText } from "@/components/features/docker/shared";
import { ModuleJobProgress } from "@/components/features/modules/ModuleJobProgress";
import { WindowsSetupWizard } from "@/components/features/windows/WindowsSetupWizard";
import { PageHeader, ToolsCrumb, useShell } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

const FILTERS: ReadonlyArray<{ id: ModuleFilter; label: string }> = [
  { id: "all", label: "Tümü" },
  { id: "installed", label: "Kurulu" },
  { id: "installable", label: "Kurulabilir" },
  { id: "updates", label: "Güncelleme var" },
  { id: "attention", label: "Müdahale gerekiyor" },
];

function formatResource(ramMb: number | null, diskMb: number | null): string | null {
  const parts: string[] = [];
  if (ramMb !== null) parts.push(`Bellek en az ${ramMb} MB`);
  if (diskMb !== null) {
    parts.push(diskMb >= 1024 ? `Disk en az ${Math.round(diskMb / 1024)} GB` : `Disk en az ${diskMb} MB`);
  }
  return parts.length ? parts.join(" · ") : null;
}

export default function ModuleCenterPage() {
  const { user } = useShell();
  const toast = useToast();
  const [tab, setTab] = useState<"catalog" | "history">("catalog");
  const [serverId, setServerId] = useState<number | null>(null);
  const [filter, setFilter] = useState<ModuleFilter>("all");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<ModulesResponse | null>(null);
  const [jobs, setJobs] = useState<ModuleJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ModuleItem | null>(null);
  const [confirming, setConfirming] = useState<{ item: ModuleItem; action: ModuleAction } | null>(null);
  const [windowsWizardOpen, setWindowsWizardOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [withFail2ban, setWithFail2ban] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [catalog, history] = await Promise.all([modulesApi.list(serverId), modulesApi.jobs()]);
      setData(catalog);
      setJobs(history.jobs);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q");
    if (q) setQuery(q);
  }, []);

  useEffect(() => {
    if (user && user.role !== "admin") return;
    void load();
  }, [user, load]);

  // Aktif bir iş varsa 2.5 saniyede bir, yoksa 20 saniyede bir gerçek durumu yenile.
  const hasActiveJob = useMemo(
    () => Boolean(data?.modules.some((m) => isJobActive(m.active_job)) || jobs.some((j) => isJobActive(j))),
    [data, jobs],
  );
  useEffect(() => {
    if (user && user.role !== "admin") return;
    const ms = hasActiveJob ? 2_500 : 20_000;
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, ms);
    return () => window.clearInterval(timer);
  }, [user, hasActiveJob, load]);

  const counts = useMemo(() => {
    const list = data?.modules ?? [];
    return {
      all: list.length,
      installed: list.filter((m) => m.state === "installed_running" || m.state === "installed_stopped" || m.state === "partial").length,
      installable: list.filter((m) => m.state === "not_installed").length,
      updates: list.filter((m) => m.update_available).length,
      attention: list.filter((m) => needsAttention(m)).length,
    };
  }, [data]);

  const visible = useMemo(
    () => filterModules(data?.modules ?? [], filter, query),
    [data, filter, query],
  );

  async function executeAction(item: ModuleItem, action: ModuleAction, extra?: { password?: string; with_fail2ban?: boolean }) {
    setSubmitting(true);
    setModalError(null);
    try {
      const key = `${item.id}:${action}:${serverId ?? "local"}:${Math.floor(Date.now() / 10_000)}`;
      const res = await modulesApi.act(item.id, {
        action,
        server_id: serverId,
        options: item.id === "security-guard" && extra?.with_fail2ban ? { with_fail2ban: true } : undefined,
        password: extra?.password,
        idempotency_key: key,
      });
      toast.info(
        res.deduplicated ? "İşlem zaten sürüyor" : "Modül işlemi başlatıldı",
        `${item.name} · başka sayfaya geçebilirsiniz, işlem sunucuda sürer.`,
      );
      setConfirming(null);
      setPassword("");
      setWithFail2ban(false);
      await load();
    } catch (err) {
      const msg = errorText(err);
      setModalError(msg);
      if (!confirming) toast.error("İşlem başlatılamadı", msg);
    } finally {
      setSubmitting(false);
    }
  }

  function openAction(item: ModuleItem, action: ModuleAction) {
    if (item.id === "windows-hosting" && action === "install") {
      setWindowsWizardOpen(true);
      return;
    }
    setModalError(null);
    setPassword("");
    setWithFail2ban(false);
    if (
      item.reauth_actions.includes(action) ||
      (item.id === "security-guard" && action === "install") ||
      action === "remove" ||
      action === "disable"
    ) {
      setConfirming({ item, action });
      return;
    }
    void executeAction(item, action);
  }

  if (user && user.role !== "admin") {
    return (
      <>
        <PageHeader title="Modül Merkezi" breadcrumb={<>{ToolsCrumb}<ChevronRightIcon aria-hidden="true" /><span>Modül Merkezi</span></>} />
        <Panel>
          <EmptyState icon={LockClosedIcon} title="Bu sayfa yalnız yöneticiye açık" />
        </Panel>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Modül Merkezi"
        sub="Sunucu özelliklerini tek adımla kurun, güncelleyin veya kaldırın. Kullanmadığınız isteğe bağlı servisler kurulmaz."
        breadcrumb={<>{ToolsCrumb}<ChevronRightIcon aria-hidden="true" /><span>Modül Merkezi</span></>}
        actions={
          <Button size="sm" onClick={() => void load()} disabled={loading}>
            Durumu yenile
          </Button>
        }
      />

      <div className="sp-stack">
        <div className="sp-tabs" role="tablist" aria-label="Modül Merkezi görünümleri">
          <button
            type="button"
            role="tab"
            className="sp-tab"
            aria-selected={tab === "catalog"}
            onClick={() => setTab("catalog")}
          >
            Modüller <span className="sp-tab-count">{counts.all}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="sp-tab"
            aria-selected={tab === "history"}
            onClick={() => setTab("history")}
          >
            İşlem geçmişi <span className="sp-tab-count">{jobs.length}</span>
          </button>
        </div>

        {error && (
          <div role="alert">
            <Note tone="err">Modül envanteri okunamadı: {error}</Note>
          </div>
        )}

        {data && !data.runner.available && serverId === null && (
          <Note tone="warn">
            Sunucu tarafı görev yürütücüsü (`studio-panel-modules`) bu makinede henüz bağlı değil. Konteyner içi modüller kurulabilir; host modülleri için normal güncelleme veya kurulum tamamlandığında yürütücü kendiliğinden açılır.
          </Note>
        )}

        {tab === "catalog" ? (
          <>
            <div className="sp-toolbar" style={{ flexWrap: "wrap", gap: 10 }}>
              <div className="sp-toolbar-search">
                <MagnifyingGlassIcon aria-hidden="true" />
                <input
                  className="sp-input"
                  type="search"
                  aria-label="Modül ara"
                  placeholder="Modül, servis veya bağımlılık ara"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>

              {data && data.servers.length > 0 && (
                <select
                  className="sp-select"
                  aria-label="Hedef sunucu"
                  value={serverId === null ? "local" : String(serverId)}
                  onChange={(event) => setServerId(event.target.value === "local" ? null : Number(event.target.value))}
                  style={{ width: "auto", minWidth: 200 }}
                >
                  {data.servers.map((srv) => (
                    <option key={srv.id ?? "local"} value={srv.id === null ? "local" : String(srv.id)}>
                      {srv.name}
                    </option>
                  ))}
                </select>
              )}

              <div className="sp-row" role="group" aria-label="Durum süzgeci" style={{ gap: 6, flexWrap: "wrap" }}>
                {FILTERS.map((f) => (
                  <Button
                    key={f.id}
                    size="sm"
                    variant={filter === f.id ? "primary" : "ghost"}
                    aria-pressed={filter === f.id}
                    onClick={() => setFilter(f.id)}
                  >
                    {f.label} ({counts[f.id]})
                  </Button>
                ))}
              </div>
            </div>

            <Panel>
              <PanelHead
                title={data ? `${data.server.name} modülleri` : "Modüller"}
                note={
                  data?.runner.host_os
                    ? `${data.runner.host_os}${data.runner.free_ram_mb !== null ? ` · ${data.runner.free_ram_mb} MB boş bellek` : ""}`
                    : undefined
                }
              />
              <PanelBody flush>
                {loading && !data ? (
                  <LoadingRow label="Sunucu modülleri denetleniyor" />
                ) : visible.length === 0 ? (
                  <EmptyState
                    icon={Squares2X2Icon}
                    title="Bu süzgece uyan modül yok"
                    action={<Button size="sm" onClick={() => { setFilter("all"); setQuery(""); }}>Süzgeci temizle</Button>}
                  />
                ) : (
                  <ul className="sp-module-list">
                    {visible.map((item) => {
                      const stateMeta = STATE_LABELS[item.state];
                      const active = isJobActive(item.active_job);
                      const resources = formatResource(item.required_ram_mb, item.required_disk_mb);
                      const hostDisabled = item.target === "linux-host" && !data?.runner.available;
                      return (
                        <li key={item.id} className="sp-module-row">
                          <div className="sp-module-main">
                            <div className="sp-row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                              <strong className="sp-module-name">{item.name}</strong>
                              <Badge tone={stateMeta.tone}>{stateMeta.label}</Badge>
                              {item.update_available && <Badge tone="info">Güncelleme var</Badge>}
                              <Badge tone="neutral">{item.target_label}</Badge>
                            </div>
                            <p className="sp-module-desc">{item.description}</p>
                            <div className="sp-module-meta">
                              <span>Sürüm: {item.installed_version ? item.installed_version : `Katalog ${item.catalog_version}`}</span>
                              {item.dependencies.length > 0 && <span>Bağımlılık: {item.dependencies.join(", ")}</span>}
                              {resources && <span>{resources}</span>}
                              <span>Etki: {item.service_impact}</span>
                            </div>
                            {item.state_detail && item.state !== "installed_running" && (
                              <p className="sp-hint" style={{ marginTop: 6 }}>{item.state_detail}</p>
                            )}
                            {item.active_job && (
                              <div style={{ marginTop: 10 }}>
                                <ModuleJobProgress job={item.active_job} />
                              </div>
                            )}
                          </div>

                          <div className="sp-module-actions">
                            {item.primary_action && item.id !== "apps-account-runtime" && (
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={active || submitting || hostDisabled}
                                aria-busy={active}
                                onClick={() => openAction(item, item.primary_action!)}
                              >
                                {active ? "Sürüyor..." : ACTION_LABELS[item.primary_action]}
                              </Button>
                            )}
                            {item.manage_href && (item.state === "installed_running" || item.id === "apps-account-runtime") && (
                              <Link href={item.manage_href} className="sp-btn sp-btn--sm">
                                Yönet
                              </Link>
                            )}
                            <Button size="sm" variant="ghost" onClick={() => setDetail(item)}>
                              Ayrıntılar
                            </Button>
                            {item.allowed_actions.includes("remove") && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={active || submitting || hostDisabled}
                                onClick={() => openAction(item, "remove")}
                              >
                                Kaldır
                              </Button>
                            )}
                            {item.allowed_actions.includes("disable") && !item.allowed_actions.includes("remove") && item.id !== "apps-account-runtime" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={active || submitting || hostDisabled}
                                onClick={() => openAction(item, "disable")}
                              >
                                Devre dışı bırak
                              </Button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </PanelBody>
            </Panel>
          </>
        ) : (
          <Panel>
            <PanelHead title="Modül işlem geçmişi" note={jobs.length ? `Son ${jobs.length} işlem` : undefined} />
            <PanelBody flush>
              {jobs.length === 0 ? (
                <EmptyState title="Henüz modül işlemi yok" text="Başlatılan kurulum, güncelleme ve onarım işleri burada görünür." />
              ) : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Zaman</th>
                        <th>Modül</th>
                        <th>İşlem</th>
                        <th>Hedef</th>
                        <th>Durum</th>
                        <th>Aşama / Detay</th>
                        <th>Başlatan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {jobs.map((job) => {
                        const meta = JOB_STATUS_META[job.status];
                        const last = job.stages[job.stages.length - 1];
                        return (
                          <tr key={job.id}>
                            <td>{formatDateTime(job.created_at)}</td>
                            <td data-label="Modül" className="sp-mono">{job.module_id}</td>
                            <td data-label="İşlem">{ACTION_LABELS[job.action] ?? job.action}</td>
                            <td data-label="Hedef">{job.target_scope}</td>
                            <td data-label="Durum"><Badge tone={meta.tone}>{meta.label}</Badge></td>
                            <td data-label="Aşama / Detay" style={{ overflowWrap: "anywhere" }}>
                              {job.error ? job.error : last?.detail ?? job.stage}
                            </td>
                            <td data-label="Başlatan">{job.actor_email ?? "-"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>
        )}
      </div>

      {detail && (
        <Modal
          open
          onClose={() => setDetail(null)}
          title={detail.name}
          footer={<Button onClick={() => setDetail(null)}>Kapat</Button>}
        >
          <div className="sp-stack" style={{ gap: 10 }}>
            <p>{detail.description}</p>
            <dl className="sp-kv">
              <dt>Modül kimliği</dt>
              <dd className="sp-mono">{detail.id}</dd>
              <dt>Durum</dt>
              <dd><Badge tone={STATE_LABELS[detail.state].tone}>{STATE_LABELS[detail.state].label}</Badge></dd>
              <dt>Kurulum hedefi</dt>
              <dd>{detail.target_label}</dd>
              <dt>Sürüm</dt>
              <dd>{detail.installed_version ?? `Kurulu değil (katalog ${detail.catalog_version})`}</dd>
              <dt>Bağımlılıklar</dt>
              <dd>{detail.dependencies.length ? detail.dependencies.join(", ") : "Yok"}</dd>
              <dt>Kaynak gereksinimi</dt>
              <dd>{formatResource(detail.required_ram_mb, detail.required_disk_mb) ?? "Sabit ek sınır belirtilmemiş"}</dd>
              <dt>Servis etkisi</dt>
              <dd>{detail.service_impact}</dd>
            </dl>
            {detail.state_detail && <Note tone="info">{detail.state_detail}</Note>}
            {detail.availability === "catalog_only" && detail.availability_note && (
              <Note tone="info">{detail.availability_note}</Note>
            )}
          </div>
        </Modal>
      )}

      {confirming && (
        <Modal
          open
          onClose={() => { if (!submitting) setConfirming(null); }}
          title={`${confirming.item.name} · ${ACTION_LABELS[confirming.action]}`}
          locked={submitting}
          footer={
            <>
              <Button onClick={() => setConfirming(null)} disabled={submitting}>Vazgeç</Button>
              <Button
                variant={confirming.action === "remove" || confirming.action === "disable" ? "danger" : "primary"}
                loading={submitting}
                disabled={confirming.item.reauth_actions.includes(confirming.action) && !password}
                onClick={() => void executeAction(confirming.item, confirming.action, { password: password || undefined, with_fail2ban: withFail2ban })}
              >
                {ACTION_LABELS[confirming.action]}
              </Button>
            </>
          }
        >
          <div className="sp-stack" style={{ gap: 10 }}>
            {modalError && <div role="alert"><Note tone="err">{modalError}</Note></div>}
            <p>{confirming.item.service_impact}</p>
            {confirming.item.id === "security-guard" && confirming.action === "install" && (
              <label className="sp-check">
                <input type="checkbox" checked={withFail2ban} onChange={(event) => setWithFail2ban(event.target.checked)} />
                <span>
                  <strong>Fail2ban saldırı engellemeyi de kur (isteğe bağlı)</strong>
                  <br />
                  <span className="sp-hint">Güvenlik duvarı kuralları ve web terminali otomatik açılmaz; mevcut SSH bağlantınız ve siteler korunur.</span>
                </span>
              </label>
            )}
            {(confirming.action === "remove" || confirming.action === "disable") && (
              <Note tone="warn">
                Servis kapatılır veya kaldırılır. Önceden var olan paketler, site dosyaları ve müşteri verileri silinmez.
              </Note>
            )}
            {confirming.item.reauth_actions.includes(confirming.action) && (
              <Field label="Panel parolanız" hint="Hassas modül değişikliği için parolanızı yeniden doğrulayın.">
                <input
                  className="sp-input"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </Field>
            )}
          </div>
        </Modal>
      )}
      <WindowsSetupWizard
        open={windowsWizardOpen}
        onClose={() => setWindowsWizardOpen(false)}
        onFinished={load}
      />
    </>
  );
}
