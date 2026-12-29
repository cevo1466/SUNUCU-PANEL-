"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { PlusIcon, RocketLaunchIcon } from "@heroicons/react/24/outline";
import { api, ApiError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { AppShell, PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState, LoadingRow } from "@/components/ui/Bits";
import { Panel, PanelBody } from "@/components/ui/Panel";
import { AccessNotice, ReleaseBadge } from "@/components/features/apps/shared";
import { ListError, usePolled } from "@/components/features/docker/shared";

const NewLink = () => (
  <Link className="sp-btn sp-btn--primary" href="/apps/new">
    <PlusIcon aria-hidden="true" />
    Yeni uygulama
  </Link>
);

export default function AppsPage() {
  const [denied, setDenied] = useState(false);
  const read = useCallback(async () => {
    try {
      const [access, list] = await Promise.all([api.appAccess(), api.listApps()]);
      return {
        admin: access.admin,
        // Paketi sonradan kapatılan müşteri var olan uygulamalarını görmeye devam eder.
        allowed: access.admin || access.rights!.enabled,
        reason: access.rights?.reason ?? null,
        enabled: access.module_enabled || access.servers.length > 0,
        apps: list.apps,
      };
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      throw err;
    }
  }, []);
  const { data, error } = usePolled(read, 5000);

  return (
    <AppShell>
      <PageHeader title="Uygulamalarım" breadcrumb="Uygulamalar" actions={data?.enabled && data.allowed ? <NewLink /> : undefined} />
      {denied || (data && !data.apps.length && (!data.enabled || !data.allowed)) ? (
        <AccessNotice denied={denied || !data?.allowed} reason={data?.reason} />
      ) : (
        <Panel>
          <ListError error={error} />
          <PanelBody flush>
            {!data ? (
              !error && <LoadingRow label="Uygulamalar okunuyor" />
            ) : data.apps.length === 0 ? (
              <EmptyState
                icon={RocketLaunchIcon}
                title="Henüz uygulama yok"
                text="GitHub'daki Next.js, Node.js, statik veya Dockerfile projenizi buradan yayınlayabilirsiniz."
                action={<NewLink />}
              />
            ) : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Uygulama</th>
                      <th>Son yayınlama</th>
                      <th>Alan adı</th>
                      <th>Tarih</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.apps.map((app) => (
                      <tr key={app.id}>
                        <td style={{ minWidth: 160 }}>
                          <div className="sp-row" style={{ gap: 8, flexWrap: "wrap" }}>
                            <Link href={`/apps/${app.id}`}>
                              <strong>{app.name}</strong>
                            </Link>
                            {app.server_name && <Badge tone="info">{app.server_name}</Badge>}
                            {data.admin && app.runtime !== null && <Badge tone="info">Ayrı ortam</Badge>}
                            {data.admin && app.owner_name && <Badge>{app.owner_name}</Badge>}
                          </div>
                          <div className="sp-hint sp-mono" style={{ overflowWrap: "anywhere" }}>
                            {app.store_id ? "Mağazadan kuruldu" : `${app.repo} · ${app.branch}`}
                          </div>
                        </td>
                        <td data-label="Son yayınlama">
                          {app.last_release ? <ReleaseBadge release={app.last_release} /> : <Badge>Yayınlanmadı</Badge>}
                        </td>
                        <td data-label="Alan adı">
                          {app.domain_name ? (
                            <a href={`${app.ssl_status ? "https" : "http"}://${app.domain_name}`} target="_blank" rel="noreferrer">
                              {app.domain_name}
                            </a>
                          ) : (
                            "Bağlı değil"
                          )}
                        </td>
                        <td data-label="Tarih">{app.last_release ? formatDateTime(app.last_release.created_at) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PanelBody>
        </Panel>
      )}
    </AppShell>
  );
}
