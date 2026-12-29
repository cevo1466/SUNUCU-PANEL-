"use client";

import { useCallback, useEffect, useState } from "react";
import { ArchiveBoxIcon, ArrowDownTrayIcon, ArrowUturnLeftIcon, CheckBadgeIcon, TrashIcon } from "@heroicons/react/24/outline";
import { api, type BackupPolicy, type BackupVersion, type Domain } from "@/lib/api";
import { backupLabel, backups, describePolicy } from "@/lib/backups";
import { formatBytes, formatCount, formatDateTime, formatDuration } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { useElapsedSeconds } from "@/lib/useElapsedSeconds";
import { useShell } from "@/components/layout/AppShell";
import { BackupJobs } from "@/components/features/backup/BackupJobs";
import { plainPolicy, PolicyFields, policyValid } from "@/components/features/backup/PolicyForm";
import { RestoreView } from "@/components/features/backup/RestoreView";
import { Badge, EmptyState, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button, ButtonLink } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { SaveBar } from "@/components/ui/SaveBar";
import { useToast } from "@/components/ui/Toast";

/** Denenmemiş yedek yeşil gösterilmez: var olması değil, açılabildiğinin görülmüş olması güven verir. */
export function verifyBadge(backup: Pick<BackupVersion, "verify_status">): { text: string; tone: BadgeTone } {
  return backup.verify_status === "ok" ? { text: "Doğrulandı", tone: "ok" } : backup.verify_status === "failed" ? { text: "Doğrulama başarısız", tone: "err" } : { text: "Doğrulanmadı", tone: "neutral" };
}
const OFFSITE = { ok: { text: "Dış kopyası var", tone: "ok" }, failed: { text: "Dış kopya gönderilemedi", tone: "err" }, running: { text: "Dış kopya gönderiliyor", tone: "info" } } as const;

/** Sitenin yedekleri: al, dene, indir ve parça parça geri yükle. */
export function BackupManager({ domain, onChange }: { domain: Domain; onChange?: (latest: BackupVersion | null) => void }) {
  const admin = useShell().user?.role === "admin";
  const data = useResource(useCallback(() => api.listBackups(domain.id), [domain.id]));
  const [active, setActive] = useState(false);
  const jobs = useResource(useCallback(() => backups.jobs(domain.id), [domain.id]), active ? 2500 : 30_000);
  const [mode, setMode] = useState<BackupPolicy["mode"]>("full");
  const [restoring, setRestoring] = useState<BackupVersion | null>(null);
  const [deleting, setDeleting] = useState<BackupVersion | null>(null);
  const toast = useToast();
  const { busy, error, run } = useAction();
  const elapsed = useElapsedSeconds(busy === "create");
  const running = jobs.data?.jobs.some((job) => job.status === "running") ?? false;
  const latest = data.data?.backups[0];

  useEffect(() => setActive(running), [running]);
  useEffect(() => { if (data.data) onChange?.(latest ?? null); }, [data.data, latest, onChange]);
  // İş bitince güvenlik yedeği de listeye girmiş olur.
  const { reload } = data;
  useEffect(() => { if (!running) void reload(); }, [running, reload]);

  async function create() {
    const result = await run(() => api.createBackup(domain.id, mode), undefined, "create");
    if (result?.complete) toast.ok("Yedek alındı", `${formatBytes(result.size_bytes)}${result.mode === "incremental" ? `, ${formatCount(result.changed_files ?? 0)} değişen dosya` : ""}`);
    else if (result) toast.error("Yedek eksik alındı", result.warnings.join(" · "));
    await data.reload();
  }
  async function verify(backup: BackupVersion) {
    const result = await run(() => api.verifyBackup(domain.id, backup.name), undefined, backup.name);
    if (result?.ok) toast.ok("Yedek doğrulandı", `${result.detail.parts_checked} parça sağlam, ${result.detail.databases_loaded.length} veritabanı deneme olarak açıldı.`);
    else if (result) toast.error("Doğrulama başarısız", result.error ?? "Bu yedek geri yüklenemeyebilir.");
    await data.reload();
  }

  if (restoring) return <RestoreView domain={domain} backup={restoring} onBack={() => setRestoring(null)} onStarted={async () => { await Promise.all([jobs.reload(), data.reload()]); }} />;
  return (
    <div className="sp-stack">
      {running && jobs.data && <Panel><PanelHead title="Süren geri yükleme" /><PanelBody flush><BackupJobs jobs={jobs.data.jobs.filter((job) => job.status === "running")} onChange={jobs.reload} /></PanelBody></Panel>}
      <Panel>
        <PanelHead title="Yedekler" note={data.data ? `Son ${data.data.retention} sürüm tutulur. En son doğrulanan yedek silinmez.` : undefined}
          actions={
            <div className="sp-row">
              <select className="sp-input" aria-label="Yedek türü" value={mode} disabled={busy === "create"} onChange={(event) => setMode(event.target.value as BackupPolicy["mode"])}><option value="full">Tam yedek</option><option value="incremental">Artımlı yedek</option></select>
              <Button variant="primary" size="sm" onClick={() => void create()} loading={busy === "create"} disabled={busy !== null}>{busy === "create" ? `Alınıyor ${elapsed >= 10 ? formatDuration(elapsed) : ""}` : "Yedek al"}</Button>
            </div>
          } />
        <PanelBody flush>
          {error && <div role="alert" style={{ padding: 16 }}><Note tone="err">{error}</Note></div>}
          <Loaded resource={data} bare rows={4}>
            {({ backups: list }) => list.length === 0 ? <EmptyState icon={ArchiveBoxIcon} title="Henüz yedek yok" text="Yedek; dosyaları, veritabanlarını, posta ve FTP hesaplarını, DNS kayıtlarını ve SSL sertifikalarını birlikte saklar." /> : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead><tr><th>Tarih</th><th>Tür</th><th className="sp-num">Boyut</th><th>İçerik</th><th>Durum</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                  <tbody>
                    {list.map((backup) => {
                      const badge = verifyBadge(backup), offsite = backup.offsite_status ? OFFSITE[backup.offsite_status] : null;
                      return (
                        <tr key={backup.name}>
                          <td>{formatDateTime(backup.created_at)}</td>
                          <td data-label="Tür">{backup.mode === "full" ? "Tam" : `Artımlı${backup.changed_files !== null ? `, ${formatCount(backup.changed_files)} dosya` : ""}`}</td>
                          <td data-label="Boyut" className="sp-num">{formatBytes(backup.size_bytes)}</td>
                          <td data-label="İçerik">{[backup.file_count === null ? null : `${formatCount(backup.file_count)} dosya`, backup.databases.length ? `${backup.databases.length} veritabanı` : null].filter(Boolean).join(", ") || "Bilinmiyor"}</td>
                          <td data-label="Durum">
                            <div className="sp-row" style={{ gap: 6 }}><Badge tone={badge.tone}>{badge.text}</Badge>{backup.complete === false && <Badge tone="warn">Eksik</Badge>}{offsite && <Badge tone={offsite.tone}>{offsite.text}</Badge>}</div>
                            {backup.warnings.length > 0 && <div className="sp-hint">{backup.warnings.join(" · ")}</div>}
                            {backup.verify_error && <div className="sp-field-error">{backup.verify_error}</div>}
                          </td>
                          <td className="sp-cell-actions">
                            <div className="sp-row" style={{ justifyContent: "flex-end" }}>
                              <Button size="sm" disabled={running} onClick={() => setRestoring(backup)}><ArrowUturnLeftIcon aria-hidden="true" />Geri yükle</Button>
                              <Button size="sm" variant="ghost" loading={busy === backup.name} disabled={busy !== null} title="Yedeği geçici bir yere açıp dener; siteye dokunmaz" onClick={() => void verify(backup)}><CheckBadgeIcon aria-hidden="true" />Doğrula</Button>
                              <ButtonLink size="sm" variant="ghost" href={api.backupDownloadUrl(domain.id, backup.name)} title="İndir" aria-label={`${backupLabel(backup)} yedeğini indir`}><ArrowDownTrayIcon aria-hidden="true" /></ButtonLink>
                              <Button size="sm" variant="ghost" title="Sil" aria-label={`${backupLabel(backup)} yedeğini sil`} onClick={() => setDeleting(backup)}><TrashIcon aria-hidden="true" /></Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Loaded>
        </PanelBody>
      </Panel>
      {data.data && (admin ? <DomainPolicy key={JSON.stringify(data.data.policy)} domain={domain} policy={data.data.policy} retention={data.data.retention} onSaved={data.reload} /> : <Note>{describePolicy(data.data.policy)}. Planı sunucu yöneticisi belirler.</Note>)}
      {jobs.data && jobs.data.jobs.some((job) => job.status !== "running") && <Panel><PanelHead title="Geçmiş geri yüklemeler" /><PanelBody flush><BackupJobs jobs={jobs.data.jobs.filter((job) => job.status !== "running").slice(0, 10)} onChange={jobs.reload} /></PanelBody></Panel>}
      {deleting && (
        <ConfirmDialog open onClose={() => setDeleting(null)} title="Yedek silinsin mi?" confirmLabel="Yedeği sil" description={`${backupLabel(deleting)} yedeği (${formatBytes(deleting.size_bytes)}) bu sunucudan kalıcı olarak silinir. Siteye dokunulmaz.`}
          onConfirm={async () => { await run(() => api.deleteBackup(domain.id, deleting.name), "Yedek silindi", "delete"); await data.reload(); }} />
      )}
    </div>
  );
}

function DomainPolicy({ domain, policy, retention, onSaved }: { domain: Domain; policy: BackupPolicy & { inherited: boolean }; retention: number; onSaved: () => Promise<void> }) {
  const [own, setOwn] = useState(!policy.inherited);
  const [value, setValue] = useState(plainPolicy(policy));
  const { busy, error, run } = useAction();
  const dirty = own === policy.inherited || (own && JSON.stringify(value) !== JSON.stringify(plainPolicy(policy)));
  return (
    <Panel>
      <PanelHead title="Otomatik yedek planı" note={describePolicy(policy)} />
      <PanelBody>
        <div className="sp-stack">
          <label className="sp-check"><input type="checkbox" checked={own} onChange={(event) => setOwn(event.target.checked)} /><span>Bu site için ayrı plan kullan</span></label>
          {own && <PolicyFields value={value} onChange={setValue} defaultKeep={retention} />}
          <SaveBar dirty={dirty && (!own || policyValid(value))} busy={busy !== null} error={error} onSave={() => void run(() => backups.setPolicy(domain.id, own ? value : null), "Yedek planı kaydedildi").then((done) => { if (done) void onSaved(); })} onReset={() => { setOwn(!policy.inherited); setValue(plainPolicy(policy)); }} note="Plan yalnız sunucuda otomatik yedekleme açıkken çalışır." />
        </div>
      </PanelBody>
    </Panel>
  );
}
