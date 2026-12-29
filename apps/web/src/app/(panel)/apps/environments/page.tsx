"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, type AccountRuntime } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { isJobActive, modulesApi, type ModuleJob } from "@/lib/modules";
import { PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { AccessNotice } from "@/components/features/apps/shared";
import { errorText, ListError, usePolled } from "@/components/features/docker/shared";
import { ModuleJobProgress } from "@/components/features/modules/ModuleJobProgress";
import { useToast } from "@/components/ui/Toast";

const STATES: Record<AccountRuntime["state"], { label: string; tone: "ok" | "neutral" | "err" }> = {
  on: { label: "Açık", tone: "ok" },
  off: { label: "Kapalı", tone: "neutral" },
  unreachable: { label: "Yanıt vermiyor", tone: "err" },
};

function Disk({ account }: { account: AccountRuntime }) {
  const { disk } = account;
  if (!disk) return <>—</>;
  const note = {
    enforced: disk.limit_mb ? `Çekirdek ${formatBytes(disk.limit_mb * 1024 * 1024)} sınırını uyguluyor` : "Pakette disk sınırı yok",
    off: "Yalnız ölçülüyor: dosya sisteminde proje kotası kapalı",
    error: `Sınır konamadı: ${disk.error ?? "bilinmeyen hata"}`,
  };
  return (
    <>
      {disk.bytes === null ? "Kontrol edilemedi" : formatBytes(disk.bytes)}
      <div className="sp-hint">{disk.quota ? note[disk.quota] : "İlk denetim birkaç dakika içinde yapılır"}</div>
    </>
  );
}

export default function EnvironmentsPage() {
  const toast = useToast();
  const read = useCallback(() => api.accountRuntimes(), []);
  const { data, error, reload } = usePolled(read, 15_000);
  const [target, setTarget] = useState<{ account: AccountRuntime; action: "enable" | "disable" } | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<ModuleJob | null>(null);

  useEffect(() => {
    if (!activeJob || !isJobActive(activeJob)) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await modulesApi.job(activeJob.id);
        setActiveJob(res.job);
        if (!isJobActive(res.job)) {
          if (res.job.status === "succeeded") toast.ok("Çalışma ortamı güncellendi");
          await reload();
        }
      } catch {
        /* polling sürer */
      }
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [activeJob, reload, toast]);

  async function runAccountAction() {
    if (!target) return;
    setBusy(true);
    setActionError(null);
    try {
      const key = `apps-account-runtime:${target.action}:${target.account.id}:${Math.floor(Date.now() / 10_000)}`;
      const res = await modulesApi.act("apps-account-runtime", {
        action: target.action,
        options: { account_id: target.account.id },
        password: target.action === "disable" ? password : undefined,
        idempotency_key: key,
      });
      setActiveJob(res.job);
      setTarget(null);
      setPassword("");
      toast.info(res.deduplicated ? "İşlem zaten sürüyor" : "İşlem başlatıldı", `${target.account.username} ayrı ortamı`);
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Çalışma ortamları" breadcrumb={<Link href="/apps">Uygulamalarım</Link>} />
      {data && !data.module_enabled ? (
        <AccessNotice denied={false} onReady={reload} />
      ) : (
        <div className="sp-stack">
          {activeJob && (
            <Panel>
              <PanelHead title="Ortam işlemi" />
              <PanelBody>
                <ModuleJobProgress job={activeJob} />
              </PanelBody>
            </Panel>
          )}
          <Panel>
            <PanelHead title="Müşteriler" note="Ayrı ortamda müşterinin kendi Linux kullanıcısı, Docker'ı ve disk sınırı olur" />
            <ListError error={error} />
            <PanelBody flush>
              {!data ? (
                !error && <LoadingRow label="Ortamlar okunuyor" />
              ) : data.accounts.length === 0 ? (
                <EmptyState title="Henüz müşteri yok" text="Yöneticinin uygulamaları ortak ortamda çalışır." />
              ) : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Müşteri</th>
                        <th>Ayrı ortam</th>
                        <th>Uygulamalar</th>
                        <th>Ortamın diski</th>
                        <th className="sp-cell-actions">İşlem</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.accounts.map((account) => (
                        <tr key={account.id}>
                          <td>
                            <strong>{account.username}</strong>
                            <div className="sp-hint">Hesap no {account.id}</div>
                          </td>
                          <td data-label="Ayrı ortam">
                            <Badge tone={STATES[account.state].tone}>{STATES[account.state].label}</Badge>
                          </td>
                          <td data-label="Uygulamalar">
                            {account.apps === 0 ? "Yok" : `${account.isolated} ayrı, ${account.apps - account.isolated} ortak`}
                          </td>
                          <td data-label="Ortamın diski">
                            <Disk account={account} />
                          </td>
                          <td className="sp-cell-actions">
                            {account.state !== "on" ? (
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={isJobActive(activeJob)}
                                onClick={() => { setActionError(null); setTarget({ account, action: "enable" }); }}
                              >
                                Ayrı ortamı aç
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={isJobActive(activeJob) || account.isolated > 0}
                                onClick={() => { setActionError(null); setPassword(""); setTarget({ account, action: "disable" }); }}
                              >
                                Kapat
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
        </div>
      )}
      <Modal
        open={target !== null}
        onClose={() => { if (!busy) setTarget(null); }}
        locked={busy}
        title={target?.action === "enable" ? `${target.account.username} için ayrı ortam aç` : `${target?.account.username ?? ""} ayrı ortamını kapat`}
        footer={
          <>
            <Button onClick={() => setTarget(null)} disabled={busy}>Vazgeç</Button>
            <Button
              variant={target?.action === "disable" ? "danger" : "primary"}
              loading={busy}
              disabled={target?.action === "disable" && !password}
              onClick={() => void runAccountAction()}
            >
              {target?.action === "enable" ? "Ayrı ortamı aç" : "Ortamı kapat"}
            </Button>
          </>
        }
      >
        {target && (
          <div className="sp-stack" style={{ gap: 10 }}>
            {actionError && <div role="alert"><Note tone="err">{actionError}</Note></div>}
            {target.action === "enable" ? (
              <>
                <p>
                  <strong>{target.account.username}</strong> için yalıtılmış Linux kullanıcısı, ayrı rootless Docker servisi ve proje disk kotası kurulur.
                  Var olan uygulamalar yerinde kalır; her birini kendi Ayarlar sekmesinden taşırsınız.
                </p>
                <Note>Her ayrı ortam, uygulamalardan bağımsız olarak sunucuda ek bellek kullanır.</Note>
              </>
            ) : (
              <>
                <Note tone="warn">Hesabın ayrı Docker servisi durdurulur; verileri ve dosyaları silinmez.</Note>
                <Field label="Panel parolanız">
                  <input
                    className="sp-input"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </Field>
              </>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
