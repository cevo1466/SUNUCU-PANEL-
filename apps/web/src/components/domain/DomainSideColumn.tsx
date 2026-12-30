"use client";

import { useState } from "react";
import { ChevronDownIcon, ChevronUpIcon } from "@heroicons/react/24/outline";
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
  const valueText =
    usedBytes === null
      ? limitBytes !== null
        ? `Ölçülmedi / ${formatBytes(limitBytes)}`
        : "Henüz ölçülmedi"
      : limitBytes !== null
        ? `${formatBytes(usedBytes)} / ${formatBytes(limitBytes)}`
        : `${formatBytes(usedBytes)} · Sınırsız`;

  return (
    <div className="sp-dom-meter">
      <div className="sp-dom-meter-head">
        <span>{label}</span>
        <span className="sp-mono">{valueText}</span>
      </div>
      <div className="sp-dom-meter-track" aria-hidden="true">
        <span
          className="sp-dom-meter-fill"
          data-tone={tone}
          style={{ width: pct !== null ? `${Math.min(100, Math.max(pct, usedBytes && usedBytes > 0 ? 3 : 0))}%` : "0%" }}
        />
      </div>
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
    { id: "connect", label: "Bağlantı bilgileri", icon: "connect", action: "connect" },
    ...(allowedTabs.has("files") ? [{ id: "files", label: "Dosya yöneticisi", icon: "files" as const, tab: "files" as const }] : []),
    ...(allowedTabs.has("databases")
      ? [{ id: "databases", label: "Veritabanları", icon: "databases" as const, tab: "databases" as const, count: counts?.databases ?? null }]
      : []),
    ...(allowedTabs.has("mssql")
      ? [{ id: "mssql", label: "MSSQL veritabanları", icon: "mssql" as const, tab: "mssql" as const, count: counts?.databases ?? null }]
      : []),
    ...(allowedTabs.has("backups")
      ? [{ id: "backups", label: "Yedekleme yöneticisi", icon: "backups" as const, tab: "backups" as const, count: counts?.backups ?? null }]
      : []),
    ...(allowedTabs.has("ssl") ? [{ id: "ssl", label: "SSL sertifikaları", icon: "ssl" as const, tab: "ssl" as const }] : []),
    ...(allowedTabs.has("dns")
      ? [{ id: "dns", label: "DNS kayıtları", icon: "dns" as const, tab: "dns" as const, count: counts?.dns ?? null }]
      : []),
    ...(isWindows
      ? allowedTabs.has("iis")
        ? [{ id: "iis", label: "IIS ve Application Pool", icon: "iis" as const, tab: "iis" as const }]
        : []
      : allowedTabs.has("runtime")
        ? [{ id: "runtime", label: "PHP ayarları", icon: "runtime" as const, tab: "runtime" as const }]
        : []),
    ...(allowedTabs.has("logs") ? [{ id: "logs", label: "Günlükler", icon: "logs" as const, tab: "logs" as const }] : []),
    ...(allowedTabs.has("cron")
      ? [{ id: "cron", label: "Zamanlanmış görevler", icon: "cron" as const, tab: "cron" as const, count: counts?.cron ?? null }]
      : []),
    ...(allowedTabs.has("diagnosis") ? [{ id: "diagnosis", label: "Studio Teşhis", icon: "diagnosis" as const, tab: "diagnosis" as const }] : []),
  ];

  const shortcuts = candidates.slice(0, 9);
  const sub = overview?.subscription ?? null;
  const diskLimitBytes = sub?.disk_limit_mb != null ? sub.disk_limit_mb * 1024 * 1024 : null;
  const trafficLimitBytes = sub?.traffic_limit_gb != null ? sub.traffic_limit_gb * 1024 * 1024 * 1024 : null;

  return (
    <aside className="sp-dom-col-side" aria-label="Hızlı kısayollar ve abonelik bilgileri">
      <nav className="sp-dom-box" aria-label="Hızlı kısayollar">
        <ul className="sp-dom-shortcuts">
          {shortcuts.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="sp-dom-shortcut"
                onClick={() => {
                  if (item.action === "connect") onOpenConnect();
                  else if (item.action === "usage" && onOpenUsage) onOpenUsage();
                  else if (item.tab) onOpenTab(item.tab);
                }}
              >
                <span className="sp-dom-shortcut-ico">
                  <DomainToolIcon name={item.icon} size={18} />
                </span>
                <span className="sp-dom-shortcut-label">{item.label}</span>
                {typeof item.count === "number" && item.count > 0 && (
                  <span className="sp-dom-shortcut-count">{item.count}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      {sub && (
        <section className="sp-dom-box" aria-labelledby="sp-dom-sub-title">
          <button
            type="button"
            className="sp-dom-sub-toggle"
            onClick={() => setSubOpen((open) => !open)}
            aria-expanded={subOpen}
          >
            <span id="sp-dom-sub-title" className="sp-dom-box-title">Abonelik Bilgileri</span>
            {subOpen ? <ChevronUpIcon aria-hidden="true" /> : <ChevronDownIcon aria-hidden="true" />}
          </button>

          {subOpen && (
            <div className="sp-dom-sub-body">
              <div className="sp-dom-sub-status">
                <span className="sp-dot" data-state={sub.status === "active" ? "ok" : "warn"} />
                <span>{sub.status === "active" ? "Etkin" : "Askıda"}</span>
              </div>

              <dl className="sp-dom-sub-facts">
                <div>
                  <dt>Abonelik</dt>
                  <dd translate="no">{sub.name}</dd>
                </div>
                {sub.plan_name && (
                  <div>
                    <dt>Hizmet paketi</dt>
                    <dd>{sub.plan_name}</dd>
                  </div>
                )}
                {sub.owner_username && (
                  <div>
                    <dt>Hesap</dt>
                    <dd translate="no">{sub.owner_username}</dd>
                  </div>
                )}
                {sub.renews_at && (
                  <div>
                    <dt>Yenileme</dt>
                    <dd>{formatDate(sub.renews_at)}</dd>
                  </div>
                )}
              </dl>

              <div className="sp-dom-meters">
                <MeterRow label="Disk alanı" usedBytes={sub.disk_used_bytes} limitBytes={diskLimitBytes} />
                <MeterRow label="Trafik" usedBytes={sub.traffic_used_bytes} limitBytes={trafficLimitBytes} />
              </div>

              {onOpenUsage && (
                <div className="sp-dom-sub-foot">
                  <button type="button" className="sp-dom-link-btn" onClick={onOpenUsage}>
                    Kullanım ayrıntıları
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </aside>
  );
}
