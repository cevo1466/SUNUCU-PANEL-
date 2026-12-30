"use client";

import { useState } from "react";
import { ChartBarIcon, ChevronDownIcon } from "@heroicons/react/24/outline";
import type { Domain, DomainOverview } from "@/lib/api";
import type { DomainTab } from "@/lib/domain-tabs";
import { formatBytes, formatDate, percentOf } from "@/lib/format";
import { DomainToolIcon, type DomainToolIconName } from "./DomainToolIcons";

interface SideShortcut {
  id: string;
  label: string;
  icon: DomainToolIconName;
  tab?: DomainTab;
  action?: "connect" | "usage";
  count?: number | null;
}

function MeterRow({
  label,
  usedBytes,
  limitBytes,
}: {
  label: string;
  usedBytes: number | null;
  limitBytes: number | null;
}) {
  const pct = usedBytes !== null && limitBytes !== null && limitBytes > 0 ? percentOf(usedBytes, limitBytes) : null;
  const tone = pct !== null ? (pct >= 100 ? "err" : pct >= 85 ? "warn" : "ok") : "ok";
  const pctLabel = pct !== null ? `${label} · %${pct.toFixed(1).replace(".", ",")}` : label;
  const valueText =
    usedBytes === null
      ? limitBytes !== null
        ? `Ölçülmedi / ${formatBytes(limitBytes)}`
        : "Henüz ölçülmedi"
      : limitBytes !== null
        ? `${formatBytes(usedBytes)} / ${formatBytes(limitBytes)}`
        : `${formatBytes(usedBytes)} · Sınırsız`;

  const ratio =
    pct !== null ? Math.min(100, Math.max(pct, usedBytes && usedBytes > 0 ? 3 : 0)) / 100 : 0;

  return (
    <div className="sp-dom-meter">
      <b className="sp-dom-meter-title">{pctLabel}</b>
      <div className="sp-dom-meter-track" aria-hidden="true">
        <i
          className="sp-dom-meter-fill"
          data-tone={tone}
          style={{ transform: `scaleX(${ratio})` }}
        />
      </div>
      <span className="sp-dom-meter-val">{valueText}</span>
    </div>
  );
}

export function DomainSideColumn({
  domain,
  overview,
  allowedTabs,
  onOpenTab,
  onOpenConnect,
  onOpenUsage,
}: {
  domain: Domain;
  overview: DomainOverview | null;
  allowedTabs: Set<DomainTab>;
  onOpenTab: (tab: DomainTab) => void;
  onOpenConnect: () => void;
  onOpenUsage?: () => void;
}) {
  const [subOpen, setSubOpen] = useState(true);
  const isWindows = domain.hosting_platform === "windows";
  const counts = overview?.counts;

  const candidates: SideShortcut[] = [
    ...(allowedTabs.has("backups")
      ? [{ id: "backups", label: "Yedekle ve geri yükle", icon: "backups" as const, tab: "backups" as const, count: counts?.backups ?? null }]
      : []),
    ...(allowedTabs.has("databases")
      ? [{ id: "databases", label: "Veritabanları", icon: "databases" as const, tab: "databases" as const, count: counts?.databases ?? null }]
      : []),
    ...(allowedTabs.has("mssql")
      ? [{ id: "mssql", label: "MSSQL veritabanları", icon: "mssql" as const, tab: "mssql" as const, count: counts?.databases ?? null }]
      : []),
    ...(allowedTabs.has("cron")
      ? [{ id: "cron", label: "Zamanlanmış görevler", icon: "cron" as const, tab: "cron" as const, count: counts?.cron ?? null }]
      : []),
    ...(allowedTabs.has("mailtrace")
      ? [{ id: "mailtrace", label: "Teslimat takibi", icon: "mailtrace" as const, tab: "mailtrace" as const }]
      : []),
    ...(allowedTabs.has("logs") ? [{ id: "logs", label: "Günlükler", icon: "logs" as const, tab: "logs" as const }] : []),
    ...(allowedTabs.has("diagnosis") ? [{ id: "diagnosis", label: "Katvo Teşhis", icon: "diagnosis" as const, tab: "diagnosis" as const }] : []),
    ...(onOpenUsage ? [{ id: "stats", label: "Kaynak kullanımı", icon: "stats" as const, action: "usage" as const }] : []),
    ...(allowedTabs.has("dns")
      ? [{ id: "dns", label: "DNS kayıtları", icon: "dns" as const, tab: "dns" as const, count: counts?.dns ?? null }]
      : []),
    ...(!isWindows && allowedTabs.has("wordpress")
      ? [{ id: "wordpress", label: "WordPress", icon: "wordpress" as const, tab: "wordpress" as const, count: counts?.wordpress ?? null }]
      : []),
    ...(isWindows && allowedTabs.has("iis")
      ? [{ id: "iis", label: "IIS ve Application Pool", icon: "iis" as const, tab: "iis" as const }]
      : []),
    { id: "connect", label: "Bağlantı bilgileri", icon: "connect", action: "connect" },
  ];

  const shortcuts = candidates.slice(0, 9);
  const sub = overview?.subscription ?? null;
  const diskLimitBytes = sub?.disk_limit_mb != null ? sub.disk_limit_mb * 1024 * 1024 : null;
  const trafficLimitBytes = sub?.traffic_limit_gb != null ? sub.traffic_limit_gb * 1024 * 1024 * 1024 : null;

  return (
    <aside className="sp-dom-rail" aria-label="Hızlı kısayollar ve abonelik bilgileri">
      <nav className="sp-dom-card sp-dom-quick" aria-label="Kısayollar">
        {shortcuts.map((item) => (
          <button
            key={item.id}
            type="button"
            className="sp-dom-quick-btn"
            onClick={() => {
              if (item.action === "connect") onOpenConnect();
              else if (item.action === "usage" && onOpenUsage) onOpenUsage();
              else if (item.tab) onOpenTab(item.tab);
            }}
          >
            <DomainToolIcon name={item.icon} size={18} />
            <span className="sp-dom-quick-label">{item.label}</span>
            {typeof item.count === "number" && item.count > 0 && (
              <span className="sp-dom-quick-count">{item.count}</span>
            )}
          </button>
        ))}
      </nav>

      {sub && (
        <section className="sp-dom-card sp-dom-sub" aria-labelledby="sp-dom-sub-title">
          <button
            type="button"
            className="sp-dom-sub-head"
            onClick={() => setSubOpen((open) => !open)}
            aria-expanded={subOpen}
            aria-controls="sp-dom-sub-info"
          >
            <span id="sp-dom-sub-title">Abonelik Bilgileri</span>
            <ChevronDownIcon aria-hidden="true" />
          </button>

          {subOpen && (
            <div id="sp-dom-sub-info" className="sp-dom-sub-info">
              <p>
                <span>Abonelik</span>{" "}
                <b translate="no">{sub.name}</b>
              </p>
              <p>
                <span>Durum</span>{" "}
                <span className="sp-dom-sub-live">
                  <i className="sp-dot" data-state={sub.status === "active" ? "ok" : "warn"} />
                  <b>{sub.status === "active" ? "Aktif" : "Askıda"}</b>
                </span>
              </p>
              {sub.plan_name && (
                <p>
                  <span>Hizmet paketi</span> <b>{sub.plan_name}</b>
                </p>
              )}
              {sub.owner_username && (
                <p>
                  <span>Hesap</span> <b translate="no">{sub.owner_username}</b>
                </p>
              )}
              {sub.renews_at && (
                <p>
                  <span>Yenileme</span> <b>{formatDate(sub.renews_at)}</b>
                </p>
              )}

              <MeterRow label="Disk alanı" usedBytes={sub.disk_used_bytes} limitBytes={diskLimitBytes} />
              <MeterRow label="Trafik" usedBytes={sub.traffic_used_bytes} limitBytes={trafficLimitBytes} />

              {onOpenUsage && (
                <button type="button" className="sp-dom-sub-usage" onClick={onOpenUsage}>
                  <ChartBarIcon aria-hidden="true" />
                  <span>Kullanım ayrıntıları</span>
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </aside>
  );
}
