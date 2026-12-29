"use client";

import Link from "next/link";
import { ArrowTopRightOnSquareIcon, ChevronRightIcon, EllipsisHorizontalIcon, EyeIcon, LifebuoyIcon, PauseCircleIcon, PlayCircleIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import type { Domain, DomainDiskUsage } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";
import { useShell } from "@/components/layout/AppShell";
import { Menu } from "@/components/ui/Menu";
import { buildDomainTools } from "./domainTools";
import { DomainStatusBadges, runtimeText } from "./DomainStatus";
import { ToolGrid } from "./ToolGrid";

const diskText = (usage: DomainDiskUsage | undefined): string | null =>
  usage === undefined ? null : usage.error ? "disk ölçülemedi" : usage.missing ? "klasör yok" : formatBytes(usage.bytes ?? 0);

/** Alan adı satırı: kapalıyken durum ve sık işler, açılınca bütün araçlar. Kapalı içeriğin tamamı sayfada yer almaz. */
export function DomainRow({
  domain, disk, open, onToggle, onPreview, onPublish, onSubdomain, onDelete,
}: {
  domain: Domain;
  disk: DomainDiskUsage | undefined;
  open: boolean;
  onToggle: () => void;
  onPreview: () => void;
  onPublish: () => void;
  onSubdomain?: () => void;
  onDelete?: () => void;
}) {
  const { user, serverIp } = useShell();
  const bodyId = `site-${domain.id}`;
  const can = (area: "web" | "diagnose") => !user?.member || Boolean(user.member.areas[area]);
  const canPublish = !user?.member || user.member.areas.web === "write";
  const meta = [runtimeText(domain), user?.role !== "customer" && domain.customer_email, diskText(disk)].filter(Boolean) as string[];

  return (
    <li className="sp-site">
      <div className="sp-site-head">
        <button type="button" className="sp-site-toggle" aria-expanded={open} aria-controls={open ? bodyId : undefined} aria-label={`${domain.domain_name} araçları`} onClick={onToggle}>
          <ChevronRightIcon aria-hidden="true" />
        </button>
        <div className="sp-site-title">
          <h2 className="sp-site-name">
            <Link className="sp-domain-name" href={`/domains/${domain.id}`} translate="no">
              {domain.domain_name}
            </Link>
          </h2>
          <p>{meta.join(" · ")}</p>
        </div>
        <div className="sp-site-status">
          <DomainStatusBadges domain={domain} />
        </div>
        <div className="sp-site-actions">
          {can("diagnose") && (
            <Link className="sp-btn sp-btn--secondary sp-btn--sm" href={`/domains/${domain.id}?tab=diagnosis`}>
              <LifebuoyIcon aria-hidden="true" />
              Teşhis et
            </Link>
          )}
          <Menu label={`${domain.domain_name} için diğer işlemler`} align="right" trigger={<EllipsisHorizontalIcon aria-hidden="true" />}>
            {(close) => {
              const item = (label: string, Icon: typeof EyeIcon, action: () => void, danger = false) => (
                <button type="button" role="menuitem" className={`sp-menu-item${danger ? " sp-menu-item--danger" : ""}`} onClick={() => { close(); action(); }}>
                  <Icon aria-hidden="true" />
                  {label}
                </button>
              );
              return (
                <>
                  <a role="menuitem" className="sp-menu-item" href={`${domain.ssl_status ? "https" : "http"}://${domain.domain_name}`} target="_blank" rel="noreferrer noopener" onClick={close}>
                    <ArrowTopRightOnSquareIcon aria-hidden="true" />
                    Siteyi aç
                  </a>
                  {domain.nginx_deployed && can("web") && item("DNS'siz önizle", EyeIcon, onPreview)}
                  {onSubdomain && item("Alt alan adı ekle", PlusIcon, onSubdomain)}
                  {domain.nginx_deployed && canPublish && item(domain.publish_paused ? "Yayını sürdür" : "Yayını durdur", domain.publish_paused ? PlayCircleIcon : PauseCircleIcon, onPublish)}
                  {onDelete && (
                    <>
                      <div className="sp-menu-sep" role="separator" />
                      {item("Alan adını sil", TrashIcon, onDelete, true)}
                    </>
                  )}
                </>
              );
            }}
          </Menu>
        </div>
      </div>
      {open && (
        <div className="sp-site-body" id={bodyId}>
          <div>
            <dl className="sp-site-facts">
              <div><dt>Site klasörü</dt><dd className="sp-mono" translate="no">{domain.directory_path}</dd></div>
              {serverIp && <div><dt>IP adresi</dt><dd className="sp-mono">{serverIp}</dd></div>}
              <div><dt>Eklenme</dt><dd>{formatDate(domain.created_at)}</dd></div>
            </dl>
            <ToolGrid sections={buildDomainTools(domain, user)} />
          </div>
        </div>
      )}
    </li>
  );
}
