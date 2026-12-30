"use client";

import { useState } from "react";
import { ArrowPathIcon, ArrowTopRightOnSquareIcon, EyeIcon, GlobeAltIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import type { Domain, DomainOverview } from "@/lib/api";
import { formatBytes, formatCount, formatDateTime } from "@/lib/format";
import { runtimeText, sslDaysLeft } from "./DomainStatus";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Note } from "@/components/ui/Bits";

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
    <aside className="sp-dom-col-preview" aria-label="Site önizlemesi ve istatistikler">
      <div className="sp-dom-shot-card">
        <button
          type="button"
          className="sp-dom-shot"
          onClick={openTarget}
          disabled={previewBusy}
          aria-label={!isWindows && domain.nginx_deployed ? `${domain.domain_name} sitesini DNS'siz önizle` : `${domain.domain_name} sitesini yeni sekmede aç`}
        >
          <span className="sp-dom-shot-bar" aria-hidden="true">
            <span className="sp-dom-shot-dots">
              <i />
              <i />
              <i />
            </span>
            <span className="sp-dom-shot-addr" translate="no">
              {domain.ssl_status && <LockClosedIcon />}
              <span>{domain.domain_name}</span>
            </span>
          </span>

          <span className="sp-dom-shot-canvas">
            <span className="sp-dom-shot-platform">
              {isWindows ? "Windows · IIS" : runtimeText(domain)}
            </span>
            <span className="sp-dom-shot-host" translate="no">
              <GlobeAltIcon aria-hidden="true" />
              <span>{domain.domain_name}</span>
            </span>
            <span className="sp-dom-shot-badges">
              <span className="sp-dom-shot-pill" data-tone={statusTone}>
                <span className="sp-dot" data-state={statusTone} />
                {statusLabel}
              </span>
              <span className="sp-dom-shot-pill" data-tone={domain.ssl_status ? (days !== null && days < 0 ? "err" : "ok") : "warn"}>
                {sslLabel}
              </span>
            </span>
          </span>

          <span className="sp-dom-shot-hover" aria-hidden="true">
            {!isWindows && domain.nginx_deployed ? <EyeIcon /> : <ArrowTopRightOnSquareIcon />}
            <span>{!isWindows && domain.nginx_deployed ? "Önizlemeyi aç" : "Siteyi aç"}</span>
          </span>
        </button>

        <div className="sp-dom-shot-foot">
          <a
            href={siteUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="sp-dom-link-inline"
          >
            <ArrowTopRightOnSquareIcon aria-hidden="true" />
            <span>Siteyi aç</span>
          </a>
          <button
            type="button"
            className="sp-dom-shot-refresh"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="Site bilgilerini yenile"
            title="Site bilgilerini yenile"
          >
            <ArrowPathIcon aria-hidden="true" className={refreshing ? "sp-spin" : undefined} />
          </button>
        </div>
      </div>

      <section className="sp-dom-box" aria-labelledby="sp-dom-stats-title">
        <div className="sp-dom-box-head">
          <h2 id="sp-dom-stats-title" className="sp-dom-box-title">İstatistikler</h2>
        </div>
        <dl className="sp-dom-stat-list">
          <div className="sp-dom-stat-row">
            <dt>Disk kullanımı</dt>
            <dd className="sp-mono">{diskText}</dd>
          </div>
          <div className="sp-dom-stat-row">
            <dt>Aylık trafik</dt>
            <dd className="sp-mono">{trafficText}</dd>
          </div>
        </dl>
        <div className="sp-dom-box-foot">
          <button type="button" className="sp-dom-link-btn" onClick={() => setStatsOpen(true)}>
            Ayrıntıları göster
          </button>
        </div>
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
    </aside>
  );
}
