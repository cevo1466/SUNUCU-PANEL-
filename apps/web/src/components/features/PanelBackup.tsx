"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowUturnLeftIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type PanelBackupVersion, type SettingsResult } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, LoadingRow, Note } from "@/components/ui/Bits";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Panele ulaşılamadı.");

/** Domain yedeklerinde olmayanlar: panel hesapları, işlem geçmişi ve ayarlar. */
export function PanelBackup() {
  const toast = useToast();
  const [backups, setBackups] = useState<PanelBackupVersion[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<SettingsResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setBackups((await api.panelBackups()).backups);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = backups?.find((backup) => backup.name === chosen) ?? backups?.[0];

  async function create() {
    setCreating(true);
    try {
      await api.createPanelBackup();
      setChosen("");
      toast.ok("Yedek alındı", "Panel hesapları ve ayarları");
    } catch (err) {
      toast.error("Yedek alınamadı", errorText(err));
    } finally {
      await load();
      setCreating(false);
    }
  }

  async function restore() {
    if (!selected) return;
    try {
      setOutcome(await api.restorePanelBackup(selected.name));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setConfirming(false);
    }
  }

  return (
    <>
      <Panel>
        <PanelHead
          title="Panel hesapları ve ayarları"
          actions={
            <Button size="sm" onClick={create} loading={creating}>
              Yedek al
            </Button>
          }
        />
        <PanelBody>
          <div className="sp-stack">
            {(error || loadError) && (
              <div role="alert">
                <Note tone="err">
                  {error ? `Geri yüklenemedi: ${error}` : `Yedekler okunamadı: ${loadError}`}
                </Note>
              </div>
            )}
            <p className="sp-hint">
              Yönetici ve müşteri girişleri ile işlem geçmişi site yedeklerinde bulunmaz, burada ayrıca saklanır.
              Otomatik yedekleme açıksa her gece alınır.
            </p>
            {!backups && !loadError && <LoadingRow label="Yedekler okunuyor" />}
            {backups?.length === 0 && <p>Henüz yedek yok.</p>}
            {selected && (
              <>
                <div className="sp-row">
                  <select
                    className="sp-input"
                    style={{ flex: "1 1 200px", minWidth: 0, maxWidth: 320 }}
                    aria-label="Panel yedeği"
                    value={selected.name}
                    onChange={(event) => setChosen(event.target.value)}
                  >
                    {backups!.map((backup) => (
                      <option key={backup.name} value={backup.name}>
                        {formatDateTime(backup.created_at)} · {formatBytes(backup.size_bytes)}
                      </option>
                    ))}
                  </select>
                  <Button size="sm" onClick={() => setConfirming(true)}>
                    <ArrowUturnLeftIcon aria-hidden="true" />
                    Geri yükle
                  </Button>
                </div>
                <div className="sp-row">
                  {selected.verify_status === "ok" ? (
                    <Badge tone="ok">Doğrulandı</Badge>
                  ) : selected.verify_status === "failed" ? (
                    <Badge tone="err">Doğrulama başarısız</Badge>
                  ) : (
                    <Badge tone="neutral">Doğrulanmadı</Badge>
                  )}
                  {selected.offsite_status === "ok" && <Badge tone="ok">Dış kopyası var</Badge>}
                  {selected.offsite_status === "failed" && <Badge tone="err">Dış kopya gönderilemedi</Badge>}
                  {selected.content && <span className="sp-hint">{selected.content}</span>}
                </div>
              </>
            )}
          </div>
        </PanelBody>
      </Panel>

      <ConfirmDialog
        open={confirming}
        title="Hesapları ve ayarları geri yükle"
        description="Yedekteki hesaplardan bu panelde olmayanlar eski parolaları ve iki adımlı girişleriyle eklenir. Var olan hesaplar değişmez. Müşterilerin eklenmesi için alan adlarının panelde olması gerekir; önce alan adlarını açın."
        confirmLabel="Geri yükle"
        destructive={false}
        onConfirm={restore}
        onClose={() => setConfirming(false)}
      />

      <Modal
        open={Boolean(outcome)}
        onClose={() => setOutcome(null)}
        title={outcome?.failed.length ? "Bazı hesaplar eklenemedi" : "Geri yüklendi"}
        footer={
          <Button variant="primary" onClick={() => setOutcome(null)}>
            Kapat
          </Button>
        }
      >
        {outcome && (
          <div className="sp-stack">
            {outcome.failed.map((item) => (
              <Note key={item.name} tone="err">
                <strong>{item.name}</strong> eklenemedi: {item.error}
              </Note>
            ))}
            {outcome.notes.map((note) => (
              <Note key={note} tone="warn">
                {note}
              </Note>
            ))}
            <p>
              {outcome.restored.length
                ? `Geri gelenler: ${outcome.restored.join(", ")}.`
                : "Yeni bir kayıt eklenmedi."}
            </p>
          </div>
        )}
      </Modal>
    </>
  );
}
