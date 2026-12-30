"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpCircleIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type PanelUpdateInfo } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { panelUpdateView } from "@/lib/panel-update";
import { useShell } from "@/components/layout/AppShell";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Badge, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

const POLL_MS = 3_000;

/** Panel özetinde yöneticiye tek satırlık "yeni sürüm var" bilgisi. */
export function PanelUpdateNotice() {
  const { user } = useShell();
  const [version, setVersion] = useState<string | null>(null);
  const isAdmin = user?.role === "admin";

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    api
      .panelUpdate()
      .then((info) => {
        if (cancelled) return;
        if (info.status?.development?.available) setVersion(info.status.development.version.slice(0, 11));
        else if (info.status?.update_available) setVersion(info.status.latest?.version ?? null);
      })
      // Özet sayfası bu bilgi olmadan da çalışır; hata Güncellemeler sayfasında görünür.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  if (!isAdmin) return null;
  return (
    <Note>
      {version && <strong>Yeni panel sürümü var: {version}. </strong>}
      <Link className="sp-link" href="/server/updates">
        Paneli güncelle
      </Link>
    </Note>
  );
}

/** Güncellemeler sayfasındaki sürüm kutusu ve Güncelle butonu. Yalnız yönetici görür. */
export function PanelUpdate() {
  const { user } = useShell();
  if (user?.role !== "admin") return null;
  return <PanelUpdateCard />;
}

function PanelUpdateCard() {
  const toast = useToast();
  const [info, setInfo] = useState<PanelUpdateInfo | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [target, setTarget] = useState<{ version: string; maintenance: boolean } | null>(null);
  const [requesting, setRequesting] = useState(false);
  const sawUpdate = useRef(false);

  const load = useCallback(async () => {
    try {
      const next = await api.panelUpdate();
      setInfo(next);
      setUnreachable(false);
      if (next.status?.state === "updating") {
        sawUpdate.current = true;
      } else if (sawUpdate.current && next.status?.last_update?.status === "success") {
        // Açık sekme eski sürümün dosyalarını kullanıyor; yenisini yükle.
        window.location.reload();
      }
    } catch {
      // Güncelleme sırasında panel birkaç dakika kapanır; bu bir hata değil.
      setUnreachable(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const view = panelUpdateView(info, unreachable);
  const waiting = view.kind === "busy" || view.kind === "restarting";

  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  async function send(run: () => Promise<unknown>, failure: string) {
    setRequesting(true);
    try {
      await run();
      await load();
    } catch (err) {
      toast.error(failure, err instanceof ApiError ? err.message : "Sunucuya ulaşılamadı.");
    } finally {
      setRequesting(false);
    }
  }

  const status = info?.status ?? null;
  const latest = status?.latest ?? null;
  const dev = status?.development;
  const last = status?.last_update ?? null;

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <ArrowUpCircleIcon aria-hidden="true" />
            Panel sürümü
          </>
        }
        note={status?.checked_at ? `Son denetim: ${formatDateTime(status.checked_at)}` : undefined}
        actions={
          view.kind === "ready" ? (
            <Button
              variant="secondary"
              size="sm"
              loading={requesting}
              onClick={() => send(api.checkPanelUpdate, "Denetim başlatılamadı")}
            >
              Şimdi denetle
            </Button>
          ) : undefined
        }
      />
      <PanelBody>
        {view.kind === "loading" && <LoadingRow label="Sürüm bilgisi okunuyor" />}

        {view.kind === "error" && <Note tone="warn">Sürüm bilgisi okunamadı. Sayfayı yenileyin.</Note>}

        {view.kind === "not-installed" && (
          <Note>
            Panelden güncelleme bu sunucuda henüz açık değil. Bir kez sunucuda şu komutu çalıştırın:{" "}
            <span className="sp-mono">
              sudo bash -c &apos;cd /opt/studio-panel-installer &amp;&amp; git pull --ff-only origin main
              &amp;&amp; bash update.sh&apos;
            </span>
          </Note>
        )}

        {waiting && (
          <div role="status" aria-live="polite">
            <LoadingRow
              label={
                view.kind === "restarting"
                  ? "Panel yeniden başlıyor. Sayfa kendiliğinden yenilenecek."
                  : view.kind === "busy"
                    ? view.label
                    : ""
              }
            />
          </div>
        )}

        {view.kind === "ready" && status && (
          <div className="sp-stack">
            <div className="sp-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span>
                Kurulu sürüm:{" "}
                <strong className="sp-mono">
                  {status.current?.version ?? `etiketsiz (${status.current?.commit ?? "bilinmiyor"})`}
                </strong>
              </span>
              {status.update_available || dev?.available ? (
                <Badge tone="warn">Yeni sürüm var</Badge>
              ) : (
                latest && !status.check_error && !dev && !status.development_error && <Badge tone="ok">Güncel</Badge>
              )}
            </div>

            {status.development_error && <Note tone="warn">{status.development_error}</Note>}
            {dev && (
              <section className="sp-stack">
                <div><strong>Geliştirme sürümü</strong> · <code>gelistirme/katvo</code> · <code>{dev.version.slice(4, 11)}</code></div>
                <p>{dev.subject}</p>
                <div>
                  {dev.available ? (
                    <Button variant="primary" onClick={() => setTarget(dev)} loading={requesting}>GitHub’dan güncelle</Button>
                  ) : (
                    <div className="sp-row" style={{ gap: 8, flexWrap: "wrap" }}>
                      <Button variant="secondary" loading={requesting} onClick={() => send(api.checkPanelUpdate, "Denetim başlatılamadı")}>GitHub’dan güncelle</Button>
                      <Badge tone="ok">GitHub ile aynı sürüm</Badge>
                    </div>
                  )}
                </div>
              </section>
            )}
            <strong>Kararlı sürüm{latest ? " · " + latest.version : ""}</strong>
            {status.check_error && <Note tone="warn">{status.check_error}</Note>}

            {last && last.status !== "success" && (
              <Note tone={last.status === "broken" ? "err" : "warn"}>
                {last.message} <span className="sp-hint">({formatDateTime(last.finished_at)})</span>
              </Note>
            )}

            {status.infra && status.infra.packages > 0 && (
              <Note>
                <strong>Altyapı güncellemesi bekliyor:</strong> Nginx, PHP, veritabanı ve posta gibi {status.infra.packages}{" "}
                paketin yenisi var. Kurulum siteleri ve e-postayı kısa süre kapatır; bakım saatinde sunucuda çalıştırın:{" "}
                <span className="sp-mono" style={{ overflowWrap: "anywhere" }}>
                  {status.infra.command}
                </span>
              </Note>
            )}

            {status.update_available && latest && (
              <>
                <div>
                  <strong>{latest.name}</strong>
                  {latest.notes && (
                    <div
                      className="sp-hint"
                      style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 220, overflow: "auto", marginTop: 6 }}
                    >
                      {latest.notes}
                    </div>
                  )}
                </div>
                <div>
                  <Button variant="primary" onClick={() => setTarget({ version: latest.version, maintenance: status.maintenance })} loading={requesting}>
                    {latest.version} sürümüne güncelle
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </PanelBody>

      {target && (
        <ConfirmDialog
          open
          onClose={() => setTarget(null)}
          onConfirm={() => send(() => api.installPanelUpdate(target.version), "Güncelleme başlatılamadı")}
          title={`Panel ${target.version.slice(0, 11)} sürümüne güncellensin mi?`}
          description={
            <>
              {target.version.startsWith("dev-") && <>Geliştirme sürümü henüz kararlı olarak yayınlanmadı. </>}
              {target.maintenance ? (
                <>
                  Bu sürüm altyapıyı da yeniliyor. Hazırlık sırasında her şey çalışmaya devam eder; ardından panel, bu
                  sunucudaki <strong>siteler ve e-posta kısa süre kapanır</strong>. Bakım saatinde başlatın.{" "}
                </>
              ) : (
                <>
                  Yalnız panel yenilenir; siteler, e-posta, FTP ve veritabanları çalışmaya devam eder.{" "}
                </>
              )}
              Veritabanları önce yedeklenir. Yeni sürüm sağlıklı açılmazsa eski sürüme dönülür; bu sırada yazılan
              veriler korunur.
            </>
          }
          confirmLabel="Güncelle"
          destructive={false}
        />
      )}
    </Panel>
  );
}
