"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleStackIcon } from "@heroicons/react/24/outline";
import { api, ApiError } from "@/lib/api";
import { isJobActive, modulesApi, type ModuleJob } from "@/lib/modules";
import { ModuleJobProgress } from "@/components/features/modules/ModuleJobProgress";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { useToast } from "@/components/ui/Toast";

/**
 * Adminer, domain'e bağlı değil — sunucuda panel-geneli tek bir servis
 * olarak çalışır (bkz. ops/scripts/service.sh "adminer"). Bu yüzden bu ayar
 * domain seçiciden bağımsız, /databases sayfasının üstünde bir kez gösterilir.
 */
/**
 * `php84` gibi ham bir dosya adını okunur hale getirir: "PHP 8.4 (php84)".
 *
 * NEDEN: Alpine paketi aynı ikiliye üç ad bırakıyor — `php`, `php8.4`,
 * `php84` — ve listede bunlar olduğu gibi görünüyordu. Kullanıcı haklı
 * olarak "php84 ne demek" diye sordu: seçim kutusunda bir dosya adı
 * görmek, bir sürüm seçtiğini sanan kişiye hiçbir şey anlatmıyor.
 * Sürüm öne çıkarılıyor, dosya adı parantezde kanıt olarak kalıyor
 * (operatör sunucuda hangi ikilinin çalıştığını görebilmeli).
 */
export function phpBinaryLabel(binary: string): string {
  // "php84" -> 8.4 | "php8.4" -> 8.4 | "php" -> sürüm bilgisi yok
  const match = /^php(\d)\.?(\d+)$/.exec(binary);
  if (match) return `PHP ${match[1]}.${match[2]} (${binary})`;
  if (binary === "php") return `Sistem varsayılanı (${binary})`;
  return binary;
}

export function AdminerSettings() {
  const toast = useToast();
  const [installed, setInstalled] = useState<boolean | null>(null);
  const [available, setAvailable] = useState<string[]>([]);
  const [selected, setSelected] = useState("");
  const [drivers, setDrivers] = useState<{ postgres: boolean; mysql: boolean } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [installJob, setInstallJob] = useState<ModuleJob | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.adminerStatus();
      setInstalled(result.installed);
      setAvailable(result.availablePhpBinaries);
      setSelected(result.selectedPhpBin ?? result.availablePhpBinaries[0] ?? "");
      setDrivers(result.drivers);
      setNote(result.note);
    } catch (err) {
      toast.error("Adminer durumu alınamadı", err instanceof ApiError ? err.message : "Sunucuya ulaşılamadı.");
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!installJob || !isJobActive(installJob)) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await modulesApi.job(installJob.id);
        setInstallJob(res.job);
        if (!isJobActive(res.job)) {
          if (res.job.status === "succeeded") toast.ok("Adminer kuruldu");
          await load();
        }
      } catch {
        /* polling sürer */
      }
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [installJob, load, toast]);

  async function installAdminer() {
    setBusy(true);
    try {
      const res = await modulesApi.act("adminer", {
        action: "install",
        idempotency_key: `adminer:install:${Math.floor(Date.now() / 10_000)}`,
      });
      setInstallJob(res.job);
      toast.info("Adminer kurulumu başladı");
    } catch (err) {
      toast.error("Adminer kurulamadı", err instanceof ApiError ? err.message : "İşlem tamamlanmadı.");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    try {
      await api.setAdminerPhpVersion(selected);
      toast.ok("Kaydedildi", `Adminer "${selected}" ile yeniden başlatıldı.`);
      await load();
    } catch (err) {
      toast.error("Kaydedilemedi", err instanceof ApiError ? err.message : "İşlem tamamlanmadı.");
    } finally {
      setBusy(false);
    }
  }

  if (installed === null) {
    return (
      <Panel>
        <PanelBody>
          <LoadingRow label="Adminer durumu okunuyor" />
        </PanelBody>
      </Panel>
    );
  }

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <CircleStackIcon aria-hidden="true" />
            Adminer
          </>
        }
      />
      <PanelBody>
        <div className="sp-stack">
          {!installed && (
            <div className="sp-stack" style={{ gap: 10 }}>
              <Note tone="warn">
                Adminer henüz kurulu değil. Tek tıkla kurup PostgreSQL ve MariaDB veritabanlarınızı tarayıcıdan yönetebilirsiniz.
              </Note>
              {installJob && <ModuleJobProgress job={installJob} />}
              <div>
                <Button size="sm" variant="primary" loading={busy} disabled={isJobActive(installJob)} onClick={() => void installAdminer()}>
                  {isJobActive(installJob) ? "Kuruluyor..." : "Adminer'ı kur"}
                </Button>
              </div>
            </div>
          )}

          {/*
            Sürücü durumu. Adminer'ın "kurulu" olması giriş yapılabileceği
            anlamına GELMEZ: PHP'de pgsql/mysqli eklentisi yoksa giriş formu
            açılır ama her deneme başarısız olur. Panel bunu artık gizlemiyor.
          */}
          {installed && note && <Note tone="warn">{note}</Note>}

          {installed && drivers && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Badge tone={drivers.postgres ? "ok" : "err"}>
                PostgreSQL sürücüsü: {drivers.postgres ? "var" : "yok"}
              </Badge>
              <Badge tone={drivers.mysql ? "ok" : "err"}>
                MySQL sürücüsü: {drivers.mysql ? "var" : "yok"}
              </Badge>
            </div>
          )}

          {/* Adminer tek dosyalık bir PHP uygulamasıdır; buradaki sürüm yalnız onu başlatır, siteleri etkilemez. */}
          <Field
            label="Adminer'ın kullandığı PHP sürümü"
            hint={
              available.length > 0
                ? "Yalnız Adminer'ı etkiler. Sitelerin sürümü her sitenin PHP ve çalışma ortamı sayfasından seçilir."
                : "Sunucuda PHP bulunamadığı için Adminer başlatılamaz."
            }
          >
            {available.length > 0 ? (
              <select className="sp-select" value={selected} onChange={(event) => setSelected(event.target.value)}>
                {available.map((bin) => (
                  <option key={bin} value={bin}>
                    {phpBinaryLabel(bin)}
                  </option>
                ))}
              </select>
            ) : (
              <input className="sp-input sp-mono" value={selected} disabled placeholder="php8.4" />
            )}
          </Field>

          <div>
            <Button size="sm" onClick={save} loading={busy} disabled={!selected}>
              Kaydet ve yeniden başlat
            </Button>
          </div>
        </div>
      </PanelBody>
    </Panel>
  );
}
