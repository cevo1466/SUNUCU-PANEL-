"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArchiveBoxIcon } from "@heroicons/react/24/outline";
import { api, type BackupVersion } from "@/lib/api";
import { backups } from "@/lib/backups";
import { formatBytes, formatDateTime } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { AppBackups } from "@/components/features/AppBackups";
import { verifyBadge } from "@/components/features/BackupManager";
import { OffsiteBackups } from "@/components/features/OffsiteBackups";
import { PanelBackup } from "@/components/features/PanelBackup";
import { RecoverDomains } from "@/components/features/RecoverDomains";
import { AccountBackups } from "@/components/features/backup/AccountBackups";
import { BackupJobs } from "@/components/features/backup/BackupJobs";
import { BackupOverviewPanel } from "@/components/features/backup/BackupOverviewPanel";
import { SchedulePanel } from "@/components/features/backup/SchedulePanel";
import { SecretBackup } from "@/components/features/backup/SecretBackup";
import { Badge, EmptyState } from "@/components/ui/Bits";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { TabPanel, Tabs } from "@/components/ui/Tabs";

const TABS = [{ id: "durum", label: "Durum" }, { id: "zamanlama", label: "Zamanlama" }, { id: "hesaplar", label: "Hesaplar" }, { id: "dis-depo", label: "Dış depo" }, { id: "kurtarma", label: "Panel ve kurtarma" }] as const;
type Tab = (typeof TABS)[number]["id"];

export default function BackupsPage() {
  const { user } = useShell();
  return (
    <>
      <PageHeader title="Yedekler" />
      {user?.role === "admin" ? <Suspense><AdminBackups /></Suspense> : <OwnBackups />}
    </>
  );
}

function AdminBackups() {
  const { domains } = useShell();
  const router = useRouter(), wanted = useSearchParams().get("tab");
  const active: Tab = TABS.find((tab) => tab.id === wanted)?.id ?? "durum";
  const [fast, setFast] = useState(false);
  const jobs = useResource(backups.allJobs, fast ? 3000 : 30_000);
  const running = jobs.data?.jobs.some((job) => job.status === "running") ?? false;
  useEffect(() => setFast(running), [running]);
  /** Dış depodan yedek alındıkça artar; kurtarma listeleri yeniden okunur. */
  const [fetched, setFetched] = useState(0);
  const overview = useResource(backups.overview);
  return (
    <>
      <Tabs tabs={[...TABS]} active={active} label="Yedek bölümleri" onChange={(tab) => router.replace(tab === "durum" ? "/backups" : `/backups?tab=${tab}`, { scroll: false })} />
      <TabPanel id="durum" active={active === "durum"}>
        <div className="sp-stack">
          <BackupOverviewPanel domains={domains ?? []} />
          {jobs.data && jobs.data.jobs.length > 0 && <Panel><PanelHead title="Son işler" /><PanelBody flush><BackupJobs jobs={jobs.data.jobs.slice(0, 10)} onChange={jobs.reload} showScope /></PanelBody></Panel>}
        </div>
      </TabPanel>
      <TabPanel id="zamanlama" active={active === "zamanlama"}><Loaded resource={overview} rows={4}>{(value) => <SchedulePanel defaultKeep={value.default_policy.keep} />}</Loaded></TabPanel>
      <TabPanel id="hesaplar" active={active === "hesaplar"}>
        <div className="sp-stack">
          <AccountBackups onStarted={jobs.reload} />
          {jobs.data && jobs.data.jobs.some((job) => job.kind !== "restore") && <Panel><PanelHead title="Hesap işleri" /><PanelBody flush><BackupJobs jobs={jobs.data.jobs.filter((job) => job.kind !== "restore")} onChange={jobs.reload} /></PanelBody></Panel>}
        </div>
      </TabPanel>
      <TabPanel id="dis-depo" active={active === "dis-depo"}><OffsiteBackups onFetched={() => setFetched((count) => count + 1)} /></TabPanel>
      <TabPanel id="kurtarma" active={active === "kurtarma"}>
        <div className="sp-stack">
          <RecoverDomains key={`domains-${fetched}`} />
          <AppBackups key={`apps-${fetched}`} />
          <PanelBackup key={`panel-${fetched}`} />
          <SecretBackup />
        </div>
      </TabPanel>
    </>
  );
}

/** Müşterinin siteleri: her birinin en yeni yedeği. Ayrıntı ve geri yükleme site sayfasındadır. */
function OwnBackups() {
  const { domains } = useShell();
  const list = domains ?? [], ids = list.map((domain) => domain.id).join(",");
  const data = useResource(useCallback(async () => {
    const found = await Promise.allSettled(ids.split(",").filter(Boolean).map((id) => api.listBackups(Number(id)).then((value) => [Number(id), value.backups[0] ?? null] as const)));
    return new Map<number, BackupVersion | null>(found.flatMap((item) => (item.status === "fulfilled" ? [item.value] : [])));
  }, [ids]));
  return (
    <Loaded resource={data} rows={4}>
      {(latest) => (
        <Panel>
          <PanelBody flush>
            {list.length === 0 ? <EmptyState icon={ArchiveBoxIcon} title="Alan adınız yok" text="Hesabınıza alan adı bağlandığında yedekleri burada görünür." /> : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead><tr><th>Alan adı</th><th>Son yedek</th><th>Durum</th><th className="sp-num">Boyut</th></tr></thead>
                  <tbody>
                    {list.map((domain) => {
                      const backup = latest.get(domain.id), badge = backup ? verifyBadge(backup) : null;
                      return (
                        <tr key={domain.id}>
                          <td style={{ overflowWrap: "anywhere" }}><Link className="sp-link" href={`/domains/${domain.id}?tab=backups`} translate="no">{domain.domain_name}</Link></td>
                          <td data-label="Son yedek">{backup ? formatDateTime(backup.created_at) : backup === null ? "Henüz yok" : "Okunamadı"}</td>
                          <td data-label="Durum">{badge ? <Badge tone={badge.tone}>{badge.text}</Badge> : <Badge tone="neutral">{backup === null ? "Yedek yok" : "Bilinmiyor"}</Badge>}</td>
                          <td data-label="Boyut" className="sp-num">{backup ? formatBytes(backup.size_bytes) : ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </PanelBody>
        </Panel>
      )}
    </Loaded>
  );
}
