"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowPathIcon, ClockIcon, LockClosedIcon, ServerStackIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type ServerHealth } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { PageHeader, ToolsCrumb } from "@/components/layout/AppShell";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Badge, EmptyState, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LogView } from "@/components/ui/LogView";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

/** Sunucu menüsündeki sayfaların ortak durumu: aynı ölçüm, aynı hata ve yetki davranışı. */
export function useServerHealth() {
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      setHealth(await api.serverHealth());
      setError(null);
    } catch (err) {
      setDenied(err instanceof ApiError && err.status === 403);
      setError(err instanceof ApiError ? err.message : "Sunucu durumu okunamadı.");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { health, error, denied, refreshing, load };
}

/** Sunucu menüsündeki sayfaların çerçevesi. */
export function ServerPageFrame({
  title,
  state,
  children,
}: {
  title: string;
  state: ReturnType<typeof useServerHealth>;
  children: React.ReactNode;
}) {
  if (state.denied) {
    return (
      <>
        <PageHeader title={title} breadcrumb={ToolsCrumb} />
        <Panel>
          <EmptyState
            icon={LockClosedIcon}
            title="Bu sayfa yalnız yöneticiye açık"
            text="Sunucu bilgileri diğer sitelerin adreslerini de içerir. Kendi sitelerinizin durumunu Alan adları sayfasında görebilirsiniz."
          />
        </Panel>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title={title}
        breadcrumb={ToolsCrumb}
        actions={
          <Button variant="secondary" size="sm" onClick={state.load} loading={state.refreshing}>
            <ArrowPathIcon aria-hidden="true" />
            Yenile
          </Button>
        }
      />
      <div className="sp-stack">
        {state.error && (
          <div role="alert">
            <Note tone="warn">{state.error}</Note>
          </div>
        )}
        {children}
      </div>
    </>
  );
}

/** Tek günlüğü pencerede gösterir; `log` boşsa kapalıdır. */
export function ServerLogModal({ log, onClose }: { log: { title: string; source: string } | null; onClose: () => void }) {
  const load = useCallback(() => api.serverLog(log?.source ?? ""), [log?.source]);
  return (
    <Modal open={log !== null} onClose={onClose} title={`${log?.title ?? ""} günlüğü`} wide>
      {log && <LogView label={`${log.title} günlüğü`} load={load} />}
    </Modal>
  );
}

type Service = ServerHealth["services"][number];

/**
 * Panelin kendisi yeniden başlarken istekler düşer; yanıt gelene kadar beklenir.
 * İlk saniyelerde yanıt veren hâlâ eski süreç olabilir: ya kesinti görülmeli ya
 * da 8 saniye geçmeli.
 */
async function waitForPanel(name: string): Promise<boolean> {
  let sawDown = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const { services } = await api.serverHealth();
      const running = services.find((service) => service.name === name)?.running === true;
      if (running && (sawDown || attempt >= 3)) return true;
      if (!running) sawDown = true;
    } catch {
      sawDown = true;
    }
  }
  return false;
}

export function ServicesPanel({
  health,
  onLog,
  onChanged,
}: {
  health: ServerHealth | null;
  onLog: (title: string, source: string) => void;
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const [restarting, setRestarting] = useState<Service | null>(null);
  const down = health?.services.filter((service) => service.running === false) ?? [];

  async function restart(service: Service) {
    try {
      const { pending } = await api.restartService(service.name);
      if (pending && !(await waitForPanel(service.name))) {
        toast.error("Servis bir dakikada açılmadı", `${service.label} günlüğüne bakın.`);
      } else {
        toast.ok("Yeniden başlatıldı", service.label);
      }
    } catch (err) {
      toast.error("Yeniden başlatılamadı", err instanceof ApiError ? err.message : "Panele ulaşılamıyor.");
    }
    await onChanged();
  }

  return (
    <>
      <Panel>
        <PanelHead
          title={
            <>
              <ServerStackIcon aria-hidden="true" />
              Servisler
            </>
          }
          note={
            health
              ? down.length === 0
                ? `${health.services.length} servisin hepsi çalışıyor`
                : `${down.length} servis çalışmıyor`
              : undefined
          }
        />
        <PanelBody flush>
          {!health ? (
            <LoadingRow label="Servisler ölçülüyor" />
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th style={{ width: 150 }}>Durum</th>
                    <th>Servis</th>
                    <th>Ne işe yarar</th>
                    <th className="sp-num" style={{ width: 150 }}>
                      Adres
                    </th>
                    <th>
                      <span className="sr-only">İşlemler</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {health.services.map((service) => (
                    <tr key={service.name}>
                      <td>
                        <Badge tone={service.running === null ? "neutral" : service.running ? "ok" : "err"}>
                          {service.running === null ? "Ölçülemedi" : service.running ? "Çalışıyor" : "Çalışmıyor"}
                        </Badge>
                      </td>
                      <td>
                        <strong>{service.label}</strong>
                      </td>
                      <td style={{ color: "var(--sp-ink-muted)" }}>{service.role}</td>
                      <td className="sp-num sp-mono" style={{ color: "var(--sp-ink-muted)" }} data-label="Adres">
                        {service.port === null ? "—" : `${service.host}:${service.port}`}
                      </td>
                      <td className="sp-cell-actions">
                        {service.log && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`${service.label} günlüğü`}
                            onClick={() => onLog(service.label, service.log!)}
                          >
                            Günlük
                          </Button>
                        )}
                        {service.restart && (
                          <Button
                            size="sm"
                            aria-label={`${service.label} servisini yeniden başlat`}
                            onClick={() => setRestarting(service)}
                          >
                            Yeniden başlat
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PanelBody>
      </Panel>
      <ConfirmDialog
        open={restarting !== null}
        title={`${restarting?.label ?? "Servis"} yeniden başlatılsın mı?`}
        description={restarting?.restart}
        confirmLabel="Yeniden başlat"
        busyText="Yeniden başlatılıyor. Bir dakika kadar sürebilir, sayfayı kapatmayın."
        destructive={false}
        onConfirm={() => restart(restarting!)}
        onClose={() => setRestarting(null)}
      />
    </>
  );
}

/** İşin yazdığı dosya → günlük kaynağı. */
export const JOB_LOGS: Record<string, string> = { "backup.log": "backup", "watchdog.log": "watchdog", "ssl-renew.log": "ssl" };

export function JobsPanel({
  health,
  onLog,
}: {
  health: ServerHealth | null;
  onLog: (title: string, source: string) => void;
}) {
  return (
    <Panel>
      <PanelHead
        title={
          <>
            <ClockIcon aria-hidden="true" />
            Zamanlanmış işler
          </>
        }
        note={health ? `${health.jobs.length} iş` : undefined}
      />
      <PanelBody flush>
        {!health ? (
          <LoadingRow label="Zamanlanmış işler okunuyor" />
        ) : health.jobsError ? (
          <div style={{ padding: "12px 14px" }}>
            <Note tone="warn">Zamanlanmış işler okunamadı: {health.jobsError}</Note>
          </div>
        ) : health.jobs.length === 0 ? (
          <EmptyState
            icon={ClockIcon}
            title="Zamanlanmış iş yok"
            text="Yedekleme ve SSL yenilemesi çalışmıyor demektir."
          />
        ) : (
          <>
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>İş</th>
                    <th style={{ width: 130 }}>Zamanlama</th>
                    <th style={{ width: 210 }}>Son çıktı</th>
                    <th>
                      <span className="sr-only">Günlük</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {health.jobs.map((job) => (
                    <tr key={`${job.label}-${job.schedule}`}>
                      <td data-label="İş">
                        <strong>{job.label}</strong>
                        {!job.enabled && <span className="sp-hint"> (kapalı)</span>}
                        {job.quiet && (
                          <>
                            {" "}
                            <span className="sp-hint">(sessiz)</span>
                          </>
                        )}
                      </td>
                      <td data-label="Zamanlama" className="sp-mono" style={{ color: "var(--sp-ink-muted)" }}>
                        {job.schedule}
                      </td>
                      <td data-label="Son çıktı" style={{ color: "var(--sp-ink-muted)" }}>
                        {job.lastOutputAt ? formatDateTime(job.lastOutputAt) : "hiç yazmadı"}
                      </td>
                      <td className="sp-cell-actions">
                        {JOB_LOGS[job.logPath?.split("/").pop() ?? ""] && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`${job.label} günlüğü`}
                            onClick={() => onLog(job.label, JOB_LOGS[job.logPath!.split("/").pop()!])}
                          >
                            Günlük
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: "10px 14px 12px" }}>
              <Note>
                <strong>Son çıktı, son çalışma değildir.</strong> &quot;Sessiz&quot; işaretli
                gözetmenler her dakika çalışır ama yalnızca gerçekten müdahale ettiklerinde
                yazarlar. Uzun süre yazmamış olmaları iyiye işarettir — düzeltilecek bir şey
                çıkmamış demektir.
              </Note>
            </div>
          </>
        )}
      </PanelBody>
    </Panel>
  );
}
