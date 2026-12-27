"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUturnLeftIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type AppBackupRow, type RecoverableApp } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, Note } from "@/components/ui/Bits";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Panele ulaşılamadı.");

/** Uygulamaların panel arşivindeki yedekleri. Hiç uygulama ve yedek yoksa görünmez. */
export function AppBackups() {
  const router = useRouter();
  const toast = useToast();
  const [apps, setApps] = useState<AppBackupRow[]>([]);
  const [missing, setMissing] = useState<RecoverableApp[]>([]);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [target, setTarget] = useState<RecoverableApp | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Ayrı durur: liste yeniden okununca başarısız işlemin nedeni silinmesin.
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [current, recoverable] = await Promise.all([api.panelAppBackups(), api.recoverableDomains()]);
      setApps(current.apps);
      setMissing(recoverable.apps);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const archiveOf = (app: RecoverableApp) => app.backups.find((backup) => backup.name === chosen[app.name]) ?? app.backups[0];

  async function create(app: AppBackupRow) {
    setBusy(app.id);
    try {
      const { size_bytes } = await api.createPanelAppBackup(app.id);
      setError(null);
      toast.ok("Yedek alındı", `${app.name} · ${formatBytes(size_bytes)}`);
    } catch (err) {
      setError(`${app.name} yedeklenemedi: ${errorText(err)}`);
    } finally {
      setBusy(null);
      await load();
    }
  }

  async function recover() {
    if (!target) return;
    try {
      const result = await api.recoverApp(target.name, archiveOf(target).name);
      toast.ok(`${target.name} yeniden kuruluyor`, result.notes.join(" "));
      router.push(`/apps/${result.id}`);
    } catch (err) {
      setError(`${target.name} açılamadı: ${errorText(err)}`);
      await load();
    } finally {
      setTarget(null);
    }
  }

  if (!apps.length && !missing.length && !error && !loadError) return null;
  return (
    <>
      <Panel>
        <PanelHead title="Uygulama yedekleri" note="ayarları, gizli değişkenleri ve kalıcı verisi" />
        <PanelBody flush={!error && !loadError}>
          {(error || loadError) && (
            <div role="alert">
              <Note tone="err">{error ?? `Yedekler okunamadı: ${loadError}`}</Note>
            </div>
          )}
          {(apps.length > 0 || missing.length > 0) && (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Uygulama</th>
                    <th>Durum</th>
                    <th>Son yedek</th>
                    <th className="sp-cell-actions">İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {apps.map((app) => (
                    <tr key={app.id}>
                      <td>
                        <Link className="sp-link" href={`/apps/${app.id}`}>
                          {app.name}
                        </Link>
                      </td>
                      <td>
                        <div className="sp-row">
                          {!app.latest ? (
                            <Badge tone="neutral">Yedek yok</Badge>
                          ) : app.latest.verify_status === "ok" ? (
                            <Badge tone="ok">Doğrulandı</Badge>
                          ) : app.latest.verify_status === "failed" ? (
                            <Badge tone="err">Doğrulama başarısız</Badge>
                          ) : (
                            <Badge tone="warn">Doğrulanmadı</Badge>
                          )}
                          {app.latest?.offsite_status === "ok" && <Badge tone="ok">Dış kopyası var</Badge>}
                          {app.latest?.offsite_status === "failed" && <Badge tone="err">Dış kopya gönderilemedi</Badge>}
                        </div>
                      </td>
                      <td data-label="Son yedek" style={{ color: "var(--sp-ink-muted)" }}>
                        {app.latest ? `${formatDateTime(app.latest.created_at)} · ${formatBytes(app.latest.size_bytes)}` : "—"}
                      </td>
                      <td className="sp-cell-actions">
                        <Button
                          size="sm"
                          loading={busy === app.id}
                          disabled={busy !== null}
                          aria-label={`${app.name} için yedek al`}
                          onClick={() => void create(app)}
                        >
                          Yedek al
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {missing.map((app) => (
                    <tr key={app.name}>
                      <td>{app.name}</td>
                      <td>
                        <Badge tone="neutral">Panelde yok</Badge>
                      </td>
                      <td>
                        <select
                          className="sp-input"
                          style={{ minWidth: 200, maxWidth: 320 }}
                          aria-label={`${app.name} yedeği`}
                          value={archiveOf(app).name}
                          onChange={(event) => setChosen((current) => ({ ...current, [app.name]: event.target.value }))}
                        >
                          {app.backups.map((backup) => (
                            <option key={backup.name} value={backup.name}>
                              {formatDateTime(backup.created_at)} · {formatBytes(backup.size_bytes)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="sp-cell-actions">
                        <Button size="sm" aria-label={`${app.name} uygulamasını yeniden aç`} onClick={() => setTarget(app)}>
                          <ArrowUturnLeftIcon aria-hidden="true" />
                          Yeniden aç
                        </Button>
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
        open={target !== null}
        title="Uygulamayı yedekten aç"
        description={
          target
            ? `${target.name}, ${formatDateTime(archiveOf(target).created_at)} tarihli ayarları ve verisiyle yeniden kurulup yayınlanır. Bir alan adında çalışıyorsa önce o alan adı panelde olmalı.`
            : ""
        }
        confirmLabel="Yeniden aç"
        destructive={false}
        onConfirm={recover}
        onClose={() => setTarget(null)}
      />
    </>
  );
}
