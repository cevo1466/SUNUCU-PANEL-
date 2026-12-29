"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { LockClosedIcon, SignalIcon } from "@heroicons/react/24/outline";
import { api, type ServerHealth, type UptimeMetrics } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Badge, EmptyState, LoadingRow, Note } from "@/components/ui/Bits";
import { QuotaOverview } from "@/components/features/QuotaOverview";
import { RedisOverview } from "@/components/features/RedisOverview";
import { PanelUpdateNotice } from "@/components/features/PanelUpdate";
import { ServerPageFrame, useServerHealth } from "@/components/features/server/Services";

/**
 * Sunucu sağlığı: sertifikaların tamamı, kota, Redis ve dış izleme. Servisler ve
 * zamanlanmış işler Servis yönetimi sayfasında; duran servis burada da uyarılır.
 *
 * NEDEN KAYNAK GRAFİĞİ YOK: bu sayfa daha önce Panel özeti'ndeki `ResourceCharts`
 * bileşenini birebir tekrar ediyordu; kullanıcı haklı olarak "ikisi aynı
 * görünüyor" dedi. Grafikler artık yalnızca Panel özeti'nde.
 */
/** Sertifika bitişine kalan gün: 30 altı uyarı, 10 altı hata. */
function certTone(daysLeft: number): "ok" | "warn" | "err" {
  if (daysLeft < 10) return "err";
  if (daysLeft < 30) return "warn";
  return "ok";
}

function CertificatesPanel({ health }: { health: ServerHealth | null }) {
  return (
    <Panel>
      <PanelHead
        title={
          <>
            <LockClosedIcon aria-hidden="true" />
            Sertifikalar
          </>
        }
        note={health ? `${health.certificates.length} sertifika` : undefined}
      />
      <PanelBody flush>
        {!health ? (
          <LoadingRow label="Sertifikalar okunuyor" />
        ) : health.certificateError ? (
          // Okunamayan listeyi "sertifika yok" diye göstermek, bu panelde
          // tekrar eden hata: kaydın yokluğunu gerçeğin yokluğu sanmak.
          <div style={{ padding: "12px 14px" }}>
            <Note tone="warn">Sertifika listesi okunamadı: {health.certificateError}</Note>
          </div>
        ) : health.certificates.length === 0 ? (
          <EmptyState icon={LockClosedIcon} title="Sunucuda sertifika yok" />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th style={{ width: 150 }}>Kalan süre</th>
                  <th>Sertifika</th>
                  <th>Kapsadığı adresler</th>
                  <th style={{ width: 130 }}>Bitiş</th>
                </tr>
              </thead>
              <tbody>
                {health.certificates.map((cert) => (
                  <tr key={cert.name}>
                    <td data-label="Kalan süre">
                      <Badge tone={certTone(cert.daysLeft)}>{cert.daysLeft} gün</Badge>
                    </td>
                    <td data-label="Sertifika" className="sp-mono">{cert.name}</td>
                    <td data-label="Kapsadığı adresler" style={{ color: "var(--sp-ink-muted)" }}>
                      {cert.domains.join(", ") || "—"}
                    </td>
                    <td data-label="Bitiş" style={{ color: "var(--sp-ink-muted)" }}>{formatDate(cert.expiresAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}

/** HetrixTools durum metnini panelin diline çevirir. */
function uptimeTone(status: string): { tone: "ok" | "err" | "warn" | "neutral"; label: string } {
  const value = status.toLowerCase();
  if (value === "up" || value === "online") return { tone: "ok", label: "Çalışıyor" };
  if (value === "down" || value === "offline") return { tone: "err", label: "Erişilemiyor" };
  if (value === "maintenance") return { tone: "warn", label: "Bakımda" };
  return { tone: "neutral", label: status };
}

function UptimePanel() {
  const [uptime, setUptime] = useState<UptimeMetrics | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .uptimeMetrics()
      .then((result) => !cancelled && setUptime(result))
      .catch(() => !cancelled && setUptime({ status: "error", httpStatus: 0, message: "İstek başarısız." }));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <SignalIcon aria-hidden="true" />
            Uptime izleme
          </>
        }
        note="HetrixTools"
      />
      <PanelBody flush>
        {uptime === null ? (
          <LoadingRow label="Monitörler okunuyor" />
        ) : uptime.status === "not_configured" ? (
          <div style={{ padding: 14 }}>
            <Note>
              HetrixTools bağlanmadı. VDS&apos;deki{" "}
              <span className="sp-mono">/opt/studio-panel-installer/.env</span> dosyasına kendi{" "}
              <span className="sp-mono">HETRIX_API_KEY</span> anahtarınızı ekleyin. Ardından kurulum
              dizininde <span className="sp-mono">sudo docker compose --env-file .env up -d</span>{" "}
              çalıştırın.
            </Note>
          </div>
        ) : uptime.status === "error" ? (
          <div style={{ padding: 14 }}>
            <Note tone="warn">HetrixTools yanıt vermedi: {uptime.message}</Note>
          </div>
        ) : uptime.monitors.length === 0 ? (
          <EmptyState
            icon={SignalIcon}
            title="Tanımlı monitör yok"
            text="HetrixTools hesabınızda bu sunucu için bir monitör oluşturun."
          />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Monitör</th>
                  <th>Hedef</th>
                  <th style={{ width: 140 }}>Durum</th>
                </tr>
              </thead>
              <tbody>
                {uptime.monitors.map((monitor) => {
                  const { tone, label } = uptimeTone(monitor.uptime_status);
                  return (
                    <tr key={monitor.id}>
                      <td data-label="Monitör">{monitor.name}</td>
                      <td data-label="Hedef" className="sp-mono" style={{ color: "var(--sp-ink-muted)" }}>
                        {monitor.target}
                      </td>
                      <td data-label="Durum">
                        <Badge tone={tone}>{label}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}

export default function ServerPage() {
  const state = useServerHealth();
  const { health, error } = state;
  const down = health?.services.filter((service) => service.running === false) ?? [];
  const expiring = health?.certificates.filter((cert) => cert.daysLeft < 30) ?? [];

  return (
    <ServerPageFrame title="Sunucu sağlığı" state={state}>
      <PanelUpdateNotice />
      {health && down.length === 0 && (
        <Note>
          {health.services.filter((service) => service.running).length} servis çalışıyor.{" "}
          <Link className="sp-link" href="/server/services">
            Servisleri yönet
          </Link>
        </Note>
      )}
      {down.length > 0 && (
        <Note tone="err">
          <strong>{down.length} servis çalışmıyor:</strong> {down.map((service) => service.label).join(", ")}. Gözetmen
          duran servisleri bir dakika içinde yeniden açmayı dener; düzelmezse{" "}
          <Link className="sp-link" href="/server/services">
            servisin günlüğüne bakın
          </Link>
          .
        </Note>
      )}
      {expiring.length > 0 && (
        <Note tone="warn">
          {expiring.length} sertifikanın süresi 30 günden az kaldı:{" "}
          {expiring.map((cert) => `${cert.name} (${cert.daysLeft} gün)`).join(", ")}. Yenileme
          gecelik çalışır; beklemeden yenilemek için{" "}
          <span className="sp-mono">sudo /opt/panel-template/ops/scripts/root.sh ssl-renew.sh</span>.
        </Note>
      )}
      {/* Durum hiç okunamadıysa sonsuza dek "ölçülüyor" yazmasın; hata yukarıda. */}
      {(health || !error) && (
        <>
          <CertificatesPanel health={health} />
          <QuotaOverview />
          <RedisOverview />
        </>
      )}
      <UptimePanel />
    </ServerPageFrame>
  );
}
