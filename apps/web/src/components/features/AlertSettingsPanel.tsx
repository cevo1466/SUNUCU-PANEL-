"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BellAlertIcon } from "@heroicons/react/24/outline";
import { ALERT_METRICS, type AlertMetric, type AlertThresholds } from "@studio-panel/shared";
import { api, ApiError, type AlertSettings } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Badge, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/Toast";

const LABEL: Record<AlertMetric, { name: string; hint: string }> = {
  cpu: { name: "İşlemci", hint: "Barındırmanın işlemci kullanımı" },
  memory: { name: "Bellek", hint: "Sunucu veya barındırma belleğinden daha dolu olanı" },
  disk: { name: "Disk", hint: "Alan ve dosya sayısı (inode)" },
};

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Panele ulaşılamıyor.");

export function AlertSettingsPanel() {
  const toast = useToast();
  const [settings, setSettings] = useState<AlertSettings | null>(null);
  const [draft, setDraft] = useState<AlertThresholds | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.alerts();
      setSettings(next);
      setDraft(next.thresholds);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    try {
      await api.saveAlertThresholds(draft);
      toast.ok("Kaydedildi", "Alarm eşikleri");
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  const set = (metric: AlertMetric, field: "percent" | "minutes", value: number) =>
    setDraft((current) => current && { ...current, [metric]: { ...current[metric], [field]: value } });

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <BellAlertIcon aria-hidden="true" />
            Alarmlar
          </>
        }
      />
      <PanelBody>
        <div className="sp-stack">
          {error && (
            <div role="alert">
              <Note tone="err">{error}</Note>
            </div>
          )}
          {!settings || !draft ? (
            !error && <LoadingRow label="Alarm ayarları okunuyor" />
          ) : (
            <>
              <form className="sp-stack" onSubmit={save}>
                <p className="sp-hint">
                  Kullanım, eşiğin üstünde belirtilen süre boyunca kesintisiz kalırsa alarm verilir.{" "}
                  {settings.telegram
                    ? "Alarmlar burada listelenir ve Telegram'a gönderilir."
                    : "Telegram bağlı değil; alarmlar yalnız burada listelenir."}
                </p>
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Kaynak</th>
                        <th style={{ width: 120 }}>Eşik (%)</th>
                        <th style={{ width: 120 }}>Süre (dk)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ALERT_METRICS.map((metric) => (
                        <tr key={metric}>
                          <td data-label="Kaynak">
                            <strong>{LABEL[metric].name}</strong>
                            <div className="sp-hint">{LABEL[metric].hint}</div>
                          </td>
                          {(["percent", "minutes"] as const).map((field) => (
                            <td data-label="Eşik (%)" key={field}>
                              <input
                                className="sp-input"
                                type="number"
                                required
                                min={field === "percent" ? 50 : 1}
                                max={field === "percent" ? 99 : 60}
                                aria-label={field === "percent" ? `${LABEL[metric].name} eşiği, yüzde` : `${LABEL[metric].name} süresi, dakika`}
                                value={draft[metric][field] || ""}
                                onChange={(event) => set(metric, field, event.target.valueAsNumber || 0)}
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="sp-row">
                  <Button
                    type="submit"
                    variant="primary"
                    loading={saving}
                    disabled={JSON.stringify(draft) === JSON.stringify(settings.thresholds)}
                  >
                    Eşikleri kaydet
                  </Button>
                  {JSON.stringify(draft) !== JSON.stringify(settings.defaults) && (
                    <Button variant="ghost" onClick={() => setDraft(settings.defaults)}>
                      Varsayılana döndür
                    </Button>
                  )}
                </div>
              </form>

              {settings.events.length === 0 ? (
                <p className="sp-hint">Son 90 günde alarm yok.</p>
              ) : (
                <div className="sp-table-wrap" style={{ maxHeight: 320, overflowY: "auto" }}>
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th style={{ width: 120 }}>Durum</th>
                        <th>Alarm</th>
                        <th style={{ width: 170 }}>Zaman</th>
                      </tr>
                    </thead>
                    <tbody>
                      {settings.events.map((event) => (
                        <tr key={event.id}>
                          <td data-label="Durum">
                            <Badge tone={event.kind === "down" ? "err" : "ok"}>
                              {event.kind === "down" ? "Alarm" : "Düzeldi"}
                            </Badge>
                          </td>
                          <td data-label="Alarm">
                            <strong>{event.name}</strong>
                            <div className="sp-hint">{event.detail}</div>
                          </td>
                          <td data-label="Zaman" style={{ color: "var(--sp-ink-muted)" }}>{formatDateTime(event.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </PanelBody>
    </Panel>
  );
}
