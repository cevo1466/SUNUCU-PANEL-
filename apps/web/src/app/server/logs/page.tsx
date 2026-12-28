"use client";

import { useCallback, useState } from "react";
import { DocumentTextIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import { api } from "@/lib/api";
import { AppShell, PageHeader, useShell } from "@/components/layout/AppShell";
import { LogView } from "@/components/ui/LogView";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { EmptyState } from "@/components/ui/Bits";

/** API'nin okuyabildiği günlükler (`apps/api/src/lib/server-logs.ts`). */
const LOGS = [
  { source: "nginx", label: "Nginx" },
  { source: "php", label: "PHP-FPM" },
  { source: "mail", label: "E-posta (Postfix, Dovecot)" },
  { source: "dns", label: "DNS (BIND)" },
  { source: "ftp", label: "FTP" },
  { source: "mariadb", label: "MariaDB" },
  { source: "postgres", label: "PostgreSQL" },
  { source: "docker", label: "Docker" },
  { source: "api", label: "Panel API" },
  { source: "web", label: "Panel arayüzü" },
  { source: "adminer", label: "Adminer" },
  { source: "cron", label: "Zamanlanmış işler" },
  { source: "backup", label: "Yedekleme" },
  { source: "ssl", label: "SSL yenileme" },
  { source: "watchdog", label: "Gözetmen" },
];

/** Sunucu günlükleri: seçilen kaynağın son satırları. */
export default function ServerLogsPage() {
  return (
    <AppShell>
      <PageHeader title="Sistem günlükleri" breadcrumb="Sunucu" />
      <Content />
    </AppShell>
  );
}

function Content() {
  const { user } = useShell();
  const [source, setSource] = useState(LOGS[0].source);
  const load = useCallback(() => api.serverLog(source), [source]);
  const label = LOGS.find((log) => log.source === source)!.label;

  if (user && user.role !== "admin") {
    return (
      <Panel>
        <EmptyState icon={LockClosedIcon} title="Bu sayfa yalnız yöneticiye açık" />
      </Panel>
    );
  }
  return (
    <Panel>
      <PanelHead
        title={
          <>
            <DocumentTextIcon aria-hidden="true" />
            {label}
          </>
        }
        actions={
          <select
            className="sp-input"
            aria-label="Günlük kaynağı"
            value={source}
            onChange={(event) => setSource(event.target.value)}
          >
            {LOGS.map((log) => (
              <option key={log.source} value={log.source}>
                {log.label}
              </option>
            ))}
          </select>
        }
      />
      <PanelBody>
        <LogView label={`${label} günlüğü`} load={load} />
      </PanelBody>
    </Panel>
  );
}
