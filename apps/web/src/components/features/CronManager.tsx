"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ClockIcon, PencilSquareIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import { cronJobInputSchema } from "@studio-panel/shared";
import { api, ApiError, type CronJob, type CronJobs, type CronRun } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

const PRESETS = [
  { value: "*/5 * * * *", label: "5 dakikada bir" },
  { value: "*/15 * * * *", label: "15 dakikada bir" },
  { value: "0 * * * *", label: "Saat başı" },
  { value: "0 3 * * *", label: "Her gün 03:00" },
  { value: "0 3 * * 1", label: "Her pazartesi 03:00" },
  { value: "0 3 1 * *", label: "Her ayın 1'i 03:00" },
];

function message(error: unknown): string {
  return error instanceof ApiError ? error.message : "Sunucuya ulaşılamadı.";
}

function RunBadge({
  started,
  finished,
  code,
  active = false,
}: {
  started: string | null;
  finished: string | null;
  code: number | null;
  active?: boolean;
}) {
  if (active && (!started || finished)) return <Badge tone="neutral">Sırada</Badge>;
  if (!started) return <Badge tone="neutral">Çalışmadı</Badge>;
  if (!finished) return <Badge tone="neutral">Sürüyor</Badge>;
  if (code === null) return <Badge tone="warn">Yarıda kaldı</Badge>;
  if (code === 124) return <Badge tone="err">Süre doldu</Badge>;
  return <Badge tone={code === 0 ? "ok" : "err"}>{code === 0 ? "Başarılı" : `Hata (${code})`}</Badge>;
}

export function CronManager({ domainId, isAdmin }: { domainId: number; isAdmin: boolean }) {
  const toast = useToast();
  const [data, setData] = useState<CronJobs | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CronJob | "new" | null>(null);
  const [deleting, setDeleting] = useState<CronJob | null>(null);
  const [history, setHistory] = useState<CronJob | null>(null);
  const [starting, setStarting] = useState<number | null>(null);
  /** Bu ekrandan başlatılan görevler: id → başlatmadan önceki son çalışma. Bitince haber verilir. */
  const started = useRef(new Map<number, string | null>());

  const load = useCallback(async () => {
    try {
      setData(await api.listCronJobs(domainId));
      setLoadError(null);
    } catch (error) {
      setLoadError(message(error));
    }
  }, [domainId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Süren bir görev varken sonucu kendiliğinden gelsin.
  const busy = data?.jobs.some((job) => job.active) ?? false;
  useEffect(() => {
    if (!busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      timer = setTimeout(async () => {
        // Görünmeyen sekme için istek atılmaz.
        if (!document.hidden) await load();
        if (!cancelled) arm();
      }, 3000);
    };
    arm();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [busy, load]);

  useEffect(() => {
    for (const job of data?.jobs ?? []) {
      const previous = started.current.get(job.id);
      if (previous === undefined || job.active || job.last_started_at === previous) continue;
      started.current.delete(job.id);
      if (job.last_exit_code === 0) toast.ok("Görev bitti", job.name);
      else toast.error("Görev hata verdi", `${job.name}: ayrıntısı Geçmiş'te.`);
    }
  }, [data, toast]);

  async function act(run: () => Promise<unknown>, done: string, failed: string, detail: string) {
    try {
      await run();
      toast.ok(done, detail);
    } catch (error) {
      toast.error(failed, message(error));
    }
    await load();
  }

  const blocked = data?.blocked ?? null;
  // Zamanlama sunucu saatiyle, "Sonraki" tarayıcı saatiyle yazılır; farklıysa belirtilir.
  const otherZone =
    data && data.timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone ? data.timezone : null;

  return (
    <>
      <Panel>
        <PanelHead
          title={
            <>
              <ClockIcon aria-hidden="true" />
              Zamanlanmış görevler
            </>
          }
          actions={
            data && blocked !== "not_isolated" ? (
              <Button size="sm" variant="primary" onClick={() => setEditing("new")}>
                <PlusIcon aria-hidden="true" />
                Görev ekle
              </Button>
            ) : undefined
          }
        />
        {(blocked || loadError) && (
          <div style={{ padding: "12px 14px 0" }} role={loadError ? "alert" : undefined}>
            <Note tone="warn">
              {loadError
                ? `Görevler alınamadı: ${loadError}`
                : blocked === "paused"
                  ? "Site durdurulduğu için görevler çalışmıyor. Site yeniden açılınca kaldığı yerden sürer."
                  : blocked === "unpublished"
                  ? "Sitenin yeni ayarı henüz yayında değil. Siteyi yeniden yayınlayınca görevler çalışmaya başlar."
                  : isAdmin
                    ? "Görevler yalnız kendi kullanıcısıyla çalışan PHP sitelerinde kullanılabilir. Runtime sekmesinden siteyi PHP'ye geçirin veya izolasyonu açın."
                    : "Bu sitede zamanlanmış görev şu anda kullanılamıyor. Siteniz PHP ile çalışıyorsa yöneticinizden site izolasyonunu açmasını isteyin."}
            </Note>
          </div>
        )}
        <PanelBody flush>
          {data === null ? (
            !loadError && <LoadingRow label="Görevler okunuyor" />
          ) : data.jobs.length === 0 && blocked === "not_isolated" ? (
            <div style={{ height: 12 }} />
          ) : data.jobs.length === 0 ? (
            <EmptyState
              icon={ClockIcon}
              title="Henüz görev yok"
              text="Bir PHP dosyasını veya komutu belirli aralıklarla çalıştırabilirsiniz."
            />
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Görev</th>
                    <th>Zamanlama</th>
                    <th>Son çalışma</th>
                    <th>Sonraki</th>
                    <th className="sp-cell-actions">İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {data.jobs.map((job) => (
                    <tr key={job.id}>
                      <td style={{ minWidth: 160 }}>
                        <strong>{job.name}</strong>
                        <div className="sp-hint sp-mono" style={{ overflowWrap: "anywhere" }}>
                          {job.command}
                        </div>
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        {PRESETS.find((preset) => preset.value === job.schedule)?.label ?? (
                          <span className="sp-mono">{job.schedule}</span>
                        )}
                        {otherZone && <div className="sp-hint">{otherZone} saatiyle</div>}
                      </td>
                      <td style={{ minWidth: 100 }} data-label="Son çalışma">
                        <RunBadge
                          started={job.last_started_at}
                          finished={job.last_finished_at}
                          code={job.last_exit_code}
                          active={job.active}
                        />
                        {job.last_started_at && <div className="sp-hint">{formatDateTime(job.last_started_at)}</div>}
                      </td>
                      <td style={{ minWidth: 100 }} data-label="Sonraki">
                        {job.next_run_at ? formatDateTime(job.next_run_at) : job.enabled ? "—" : "Duraklatıldı"}
                      </td>
                      <td className="sp-cell-actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={blocked !== null || job.active}
                          loading={starting === job.id}
                          aria-label={`${job.name} görevini şimdi çalıştır`}
                          onClick={async () => {
                            setStarting(job.id);
                            await act(
                              async () => {
                                await api.runCronJob(domainId, job.id);
                                started.current.set(job.id, job.last_started_at);
                              },
                              "Görev başlatıldı",
                              "Görev başlatılamadı",
                              job.name,
                            );
                            setStarting(null);
                          }}
                        >
                          Çalıştır
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`${job.name} geçmişi`}
                          onClick={() => setHistory(job)}
                        >
                          Geçmiş
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={job.enabled ? `${job.name} görevini duraklat` : `${job.name} görevini sürdür`}
                          onClick={() =>
                            void act(
                              () =>
                                api.updateCronJob(domainId, job.id, {
                                  name: job.name,
                                  schedule: job.schedule,
                                  command: job.command,
                                  enabled: !job.enabled,
                                }),
                              job.enabled ? "Görev duraklatıldı" : "Görev sürdürülüyor",
                              "Görev değiştirilemedi",
                              job.enabled && job.active ? `${job.name}: süren çalışma tamamlanır.` : job.name,
                            )
                          }
                        >
                          {job.enabled ? "Duraklat" : "Sürdür"}
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`${job.name} görevini düzenle`}
                          onClick={() => setEditing(job)}
                        >
                          <PencilSquareIcon aria-hidden="true" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`${job.name} görevini sil`}
                          onClick={() => setDeleting(job)}
                        >
                          <TrashIcon aria-hidden="true" />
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

      {editing && (
        <JobForm
          job={editing === "new" ? null : editing}
          timezone={data?.timezone ?? "UTC"}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            if (editing === "new") await api.createCronJob(domainId, input);
            else await api.updateCronJob(domainId, editing.id, input);
            toast.ok(editing === "new" ? "Görev eklendi" : "Görev kaydedildi", input.name);
            await load();
          }}
        />
      )}
      {history && (
        <RunHistory
          domainId={domainId}
          job={data?.jobs.find((job) => job.id === history.id) ?? history}
          onClose={() => setHistory(null)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() =>
          deleting
            ? act(() => api.deleteCronJob(domainId, deleting.id), "Görev silindi", "Görev silinemedi", deleting.name)
            : undefined
        }
        title="Görevi sil"
        description={`${deleting?.name ?? ""} görevi ve çalışma geçmişi silinecek. Site dosyaları silinmez.`}
        confirmLabel="Görevi sil"
      />
    </>
  );
}

function JobForm({
  job,
  timezone,
  onClose,
  onSave,
}: {
  job: CronJob | null;
  timezone: string;
  onClose: () => void;
  onSave: (input: { name: string; schedule: string; command: string; enabled: boolean }) => Promise<void>;
}) {
  const [name, setName] = useState(job?.name ?? "");
  const [command, setCommand] = useState(job?.command ?? "");
  const [schedule, setSchedule] = useState(job?.schedule ?? "*/15 * * * *");
  const [custom, setCustom] = useState(job ? !PRESETS.some((preset) => preset.value === job.schedule) : false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = cronJobInputSchema.safeParse({ name, schedule, command, enabled: job?.enabled ?? true });
    if (!parsed.success) {
      // Alan başına ilk sorun: boş komutta "tek satır olmalı" değil "gerekli" yazsın.
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message]).reverse()));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await onSave(parsed.data);
      onClose();
    } catch (error) {
      setErrors({ form: message(error) });
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={job ? "Görevi düzenle" : "Görev ekle"}
      locked={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Vazgeç
          </Button>
          <Button variant="primary" type="submit" form="cron-form" loading={busy}>
            {job ? "Kaydet" : "Ekle"}
          </Button>
        </>
      }
    >
      <form id="cron-form" className="sp-stack" onSubmit={submit} noValidate>
        {errors.form && (
          <div role="alert">
            <Note tone="warn">{errors.form}</Note>
          </div>
        )}
        <Field label="Görev adı" error={errors.name}>
          <input className="sp-input" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field
          label="Komut"
          hint="Domain klasöründe, sitenin kendi kullanıcısıyla çalışır. Örnek: php public/wp-cron.php"
          error={errors.command}
        >
          <input
            className="sp-input sp-mono"
            value={command}
            maxLength={1000}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setCommand(event.target.value)}
          />
        </Field>
        <Field label="Ne zaman" hint={`Saatler sunucu saatidir (${timezone}). Listedeki "Sonraki" sizin saatinizle gösterilir.`} error={custom ? undefined : errors.schedule}>
          <select
            className="sp-select"
            value={custom ? "custom" : schedule}
            onChange={(event) => {
              setCustom(event.target.value === "custom");
              if (event.target.value !== "custom") setSchedule(event.target.value);
            }}
          >
            {PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>
                {preset.label}
              </option>
            ))}
            <option value="custom">Özel zamanlama</option>
          </select>
        </Field>
        {custom && (
          <Field label="Cron zamanlaması" hint="Dakika, saat, gün, ay, haftanın günü" error={errors.schedule}>
            <input
              className="sp-input sp-mono"
              value={schedule}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setSchedule(event.target.value)}
            />
          </Field>
        )}
        <p className="sp-hint">Bir çalışma en çok 30 dakika sürer. Önceki çalışma bitmeden yenisi başlamaz.</p>
      </form>
    </Modal>
  );
}

function RunHistory({ domainId, job, onClose }: { domainId: number; job: CronJob; onClose: () => void }) {
  const [runs, setRuns] = useState<CronRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listCronRuns(domainId, job.id)
      .then((result) => {
        if (cancelled) return;
        setRuns(result.runs);
        setError(null);
      })
      .catch((err) => !cancelled && setError(message(err)));
    return () => {
      cancelled = true;
    };
    // Görev açıkken başlar veya biterse geçmiş yeniden okunur.
  }, [domainId, job.id, job.last_started_at, job.last_finished_at]);

  return (
    <Modal open onClose={onClose} title={`${job.name} geçmişi`} wide>
      {error ? (
        <div role="alert">
          <Note tone="warn">Geçmiş alınamadı: {error}</Note>
        </div>
      ) : !runs ? (
        <LoadingRow label="Geçmiş okunuyor" />
      ) : runs.length === 0 ? (
        <p className="sp-hint">Bu görev henüz çalışmadı.</p>
      ) : (
        <div className="sp-stack">
          {runs.map((run) => (
            <div key={run.id}>
              <div className="sp-row" style={{ marginBottom: 6 }}>
                <RunBadge started={run.started_at} finished={run.finished_at} code={run.exit_code} />
                <span className="sp-hint">{formatDateTime(run.started_at)}</span>
              </div>
              {run.output.trim() ? (
                <pre className="sp-code" style={{ maxHeight: 220, overflowY: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} tabIndex={0}>
                  {run.output}
                </pre>
              ) : (
                run.finished_at && <p className="sp-hint">Çıktı yok.</p>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
