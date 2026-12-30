"use client";

import Link from "next/link";
import { ArrowTopRightOnSquareIcon, GlobeAltIcon, EllipsisHorizontalIcon, EyeIcon, LifebuoyIcon, PauseCircleIcon, PlayCircleIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import type { Domain, DomainDiskUsage } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { useShell } from "@/components/layout/AppShell";
import { Menu } from "@/components/ui/Menu";
import { DomainStatusBadges, runtimeText } from "./DomainStatus";

const diskText = (usage: DomainDiskUsage | undefined): string | null =>
  usage === undefined ? null : usage.error ? "disk ölçülemedi" : usage.missing ? "klasör yok" : formatBytes(usage.bytes ?? 0);

export function DomainRow({
  domain, disk, onPreview, onPublish, onSubdomain, onDelete,
}: {
  domain: Domain;
  disk: DomainDiskUsage | undefined;
  onPreview: () => void;
  onPublish: () => void;
  onSubdomain?: () => void;
  onDelete?: () => void;
}) {
  const { user } = useShell();
  const can = (area: "web" | "diagnose") => !user?.member || Boolean(user.member.areas[area]);
  const canPublish = !user?.member || user.member.areas.web === "write";
  const meta = [runtimeText(domain), user?.role !== "customer" && domain.customer_email, diskText(disk)].filter(Boolean) as string[];

  return (
    <li className="sp-site">
      <div className="sp-site-head">
        <GlobeAltIcon className="sp-site-globe" aria-hidden="true" />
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
          <Link className="sp-btn sp-btn--primary sp-btn--sm" href={`/domains/${domain.id}`} aria-label={`${domain.domain_name} yönet`}>Yönet</Link>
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
    </li>
  );
}
