"use client";

import { useState } from "react";
import { ArrowPathIcon, ArrowTopRightOnSquareIcon, ChartBarIcon, ChevronRightIcon, EyeIcon } from "@heroicons/react/24/outline";
import type { Domain, DomainOverview } from "@/lib/api";
import { formatBytes, formatCount, formatDateTime } from "@/lib/format";
import { runtimeText, sslDaysLeft } from "./DomainStatus";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Note } from "@/components/ui/Bits";

const WAVE_LAYERS = Array.from({ length: 24 }, (_, idx) => ({
  tx: 76 + idx * 4.4,
  ty: 162 - 22 * Math.sin(idx * 0.13),
  rot: idx * 4.8 - 38,
  scale: 1 + idx * 0.007,
}));

export function DomainPreviewColumn({
  domain,
  overview,
  loading,
  refreshing,
  previewBusy,
  onRefresh,
  onPreview,
  onOpenUsage,
}: {
  domain: Domain;
  overview: DomainOverview | null;
  loading: boolean;
  refreshing: boolean;
  previewBusy: boolean;
  onRefresh: () => void;
  onPreview: () => void;
  onOpenUsage?: () => void;
}) {
  const [statsOpen, setStatsOpen] = useState(false);
  const isWindows = domain.hosting_platform === "windows";
  const siteUrl = `${domain.ssl_status ? "https" : "http"}://${domain.domain_name}`;
  const days = sslDaysLeft(domain);

  const statusTone: "ok" | "warn" | "err" = domain.publish_paused
    ? "warn"
    : !isWindows && !domain.directory_exists
      ? "err"
      : isWindows
        ? overview?.windows?.status === "stopped"
          ? "warn"
          : "ok"
        : domain.nginx_deployed
          ? "ok"
          : "warn";

  const statusLabel = domain.publish_paused
    ? "Yayın durduruldu"
    : !isWindows && !domain.directory_exists
      ? "Klasör eksik"
      : isWindows
        ? overview?.windows?.status === "stopped"
          ? "IIS durduruldu"
          : "IIS yayında"
        : domain.nginx_deployed
          ? "Yayında"
          : "Yayın ayarı eksik";

  const sslLabel = !domain.ssl_status
    ? "SSL yok"
    : days !== null && days < 0
      ? "SSL süresi doldu"
      : days !== null && days < 21
        ? `SSL · ${days} gün`
        : "HTTPS etkin";

  const diskText = loading
    ? "Ölçülüyor…"
    : overview?.disk_bytes != null
      ? formatBytes(overview.disk_bytes)
      : "Henüz ölçülmedi";

  const trafficText = loading
    ? "Ölçülüyor…"
    : overview?.traffic_bytes != null
      ? formatBytes(overview.traffic_bytes)
      : "Henüz ölçülmedi";

  const openTarget = () => {
    if (!isWindows && domain.nginx_deployed) {
      onPreview();
    } else {
      window.open(siteUrl, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div className="sp-dom-left">
      <button
        type="button"
        className="sp-dom-preview"
        onClick={openTarget}
        disabled={previewBusy}
      >
        <svg className="sp-dom-preview-art" viewBox="0 0 280 210" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs>
            <linearGradient id={`sp-prev-g-${domain.id}`} x1="0" y1="0" x2="0.85" y2="1">
              <stop offset="0%" stopColor="#0B45F5" />
              <stop offset="45%" stopColor="#1E88E5" />
              <stop offset="100%" stopColor="#00DDB5" />
            </linearGradient>
          </defs>
          <g opacity="0.58">
            {WAVE_LAYERS.map((w, idx) => (
              <rect
                key={idx}
                x="-48"
                y="-40"
                width="96"
                height="80"
                rx="26"
                fill="none"
                stroke={`url(#sp-prev-g-${domain.id})`}
                strokeWidth="2.4"
                transform={`translate(${w.tx.toFixed(1)} ${w.ty.toFixed(1)}) rotate(${w.rot.toFixed(1)}) scale(${w.scale.toFixed(3)})`}
              />
            ))}
          </g>
        </svg>

        <span className="sp-dom-preview-top">
          <span className="sp-dom-preview-stack">{isWindows ? "Windows · IIS" : runtimeText(domain)}</span>
          <span className="sp-dom-preview-ssl">{sslLabel}</span>
        </span>

        <span className="sp-dom-preview-host" translate="no">{domain.domain_name}</span>

        <span className="sp-dom-preview-bottom">
          <span className="sp-dom-preview-state" data-tone={statusTone}>
            <i className="sp-dot" data-state={statusTone} />
            {statusLabel}
          </span>
          <span className="sp-dom-preview-cta" aria-hidden="true">
            {!isWindows && domain.nginx_deployed ? <EyeIcon /> : <ArrowTopRightOnSquareIcon />}
            <span>{!isWindows && domain.nginx_deployed ? "Önizle" : "Aç"}</span>
          </span>
        </span>
      </button>

      <section className="sp-dom-stats" aria-labelledby="sp-dom-stats-title">
        <div className="sp-dom-stats-head">
          <h2 id="sp-dom-stats-title">İstatistikler</h2>
          <div className="sp-dom-stats-tools">
            <button
              type="button"
              className="sp-dom-stats-ico"
              onClick={onRefresh}
              disabled={refreshing}
              aria-label="Site bilgilerini yenile"
              title="Site bilgilerini yenile"
            >
              <ArrowPathIcon aria-hidden="true" className={refreshing ? "sp-spin" : undefined} />
            </button>
            <button
              type="button"
              className="sp-dom-stats-ico"
              onClick={() => setStatsOpen(true)}
              aria-label="Kullanım ayrıntıları"
              title="Kullanım ayrıntıları"
            >
              <ChartBarIcon aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="sp-dom-stats-row">
          <span>Disk alanı</span>
          <span className="sp-dom-stats-val sp-mono">{diskText}</span>
        </div>
        <div className="sp-dom-stats-row">
          <span>Bu ayki trafik</span>
          <span className="sp-dom-stats-val sp-mono">{trafficText}</span>
        </div>

        <button type="button" className="sp-dom-stats-more" onClick={() => setStatsOpen(true)}>
          <span>Ayrıntıları göster</span>
          <ChevronRightIcon aria-hidden="true" />
        </button>
      </section>

      <Modal
        open={statsOpen}
        onClose={() => setStatsOpen(false)}
        title="Site istatistikleri"
        footer={
          <>
            {onOpenUsage && (
              <Button
                onClick={() => {
                  setStatsOpen(false);
                  onOpenUsage();
                }}
              >
                Abonelik kullanımı
              </Button>
            )}
            <Button variant="primary" onClick={() => setStatsOpen(false)}>
              Kapat
            </Button>
          </>
        }
      >
        <div className="sp-stack">
          <Note tone="info">
            Bu değerler yalnızca <strong translate="no">{domain.domain_name}</strong> alan adına aittir. Hesabınızın tüm sitelerini ve posta/veritabanı toplamlarını görmek için abonelik kullanımını açabilirsiniz.
          </Note>
          <dl className="sp-facts">
            <div>
              <dt>Site disk kullanımı</dt>
              <dd className="sp-mono">{diskText}</dd>
            </div>
            <div>
              <dt>Bu ayki site trafiği</dt>
              <dd className="sp-mono">{trafficText}</dd>
            </div>
            {overview?.traffic_requests != null && (
              <div>
                <dt>Bu ayki istek sayısı</dt>
                <dd className="sp-mono">{formatCount(overview.traffic_requests)}</dd>
              </div>
            )}
            <div>
              <dt>Kayıt özeti</dt>
              <dd>
                {overview
                  ? `DNS: ${overview.counts.dns} · Veritabanı: ${overview.counts.databases} · E-posta: ${overview.counts.mail} · FTP: ${overview.counts.ftp}`
                  : "Henüz yüklenmedi"}
              </dd>
            </div>
            {overview?.measured_at && (
              <div>
                <dt>Son kontrol</dt>
                <dd>{formatDateTime(overview.measured_at)}</dd>
              </div>
            )}
          </dl>
          <div>
            <Button size="sm" loading={refreshing} disabled={refreshing} onClick={onRefresh}>
              Yeniden ölç
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
