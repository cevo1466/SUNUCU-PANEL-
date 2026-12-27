"use client";

import { useEffect, useState } from "react";
import { api, type AccountPlan } from "@/lib/api";
import { formatBytes, percentOf, thresholdOf } from "@/lib/format";
import { Meter } from "@/components/ui/Bits";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

/** Müşterinin kendi paketi. Paketi yoksa sınır da yoktur, bölüm görünmez. */
export function PlanUsage() {
  const [data, setData] = useState<AccountPlan | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api.accountPlan().then(setData, () => setFailed(true));
  }, []);

  if (failed) {
    return (
      <Panel>
        <PanelHead title="Paketim" />
        <PanelBody>
          <p className="sp-hint">Paket bilgisi okunamadı. Sayfayı yenileyin.</p>
        </PanelBody>
      </Panel>
    );
  }
  if (!data?.plan) return null;
  const { plan, usage, disk } = data;
  const rows = [
    ["Domain", usage.domains, plan.max_domains],
    ["Veritabanı", usage.databases, plan.max_databases],
    ["E-posta hesabı", usage.mail, plan.max_mail_accounts],
    ["FTP hesabı", usage.ftp, plan.max_ftp_accounts],
    ["Zamanlanmış görev", usage.cron, plan.max_cron_jobs],
  ] as const;
  const diskLimit = plan.disk_mb && plan.disk_mb * 1024 * 1024;
  return (
    <Panel>
      <PanelHead title="Paketim" note={plan.name} />
      <PanelBody>
        <div className="sp-stack">
          {diskLimit && disk && (
            <Meter
              label="Disk"
              percent={percentOf(disk.bytes, diskLimit)}
              valueText={`${disk.complete ? "" : "En az "}${formatBytes(disk.bytes)} / ${formatBytes(diskLimit)}`}
              threshold={thresholdOf(percentOf(disk.bytes, diskLimit))}
            />
          )}
          {rows.map(([label, used, limit]) =>
            limit === null ? null : (
              // Sayılı haklarda dolmak hata değildir; uyarı rengi yalnız diskte.
              <Meter key={label} label={label} percent={limit ? percentOf(used, limit) : null} valueText={`${used} / ${limit}`} threshold="ok" />
            ),
          )}
        </div>
      </PanelBody>
    </Panel>
  );
}
