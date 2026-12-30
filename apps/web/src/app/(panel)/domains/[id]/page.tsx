"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ArrowTopRightOnSquareIcon, ChevronRightIcon, EyeIcon, LifebuoyIcon } from "@heroicons/react/24/outline";
import { api, type BackupVersion, type Domain } from "@/lib/api";
import { DOMAIN_GROUPS, toolsFor, type DomainGroup, type DomainTab } from "@/lib/domain-tabs";
import { formatDate } from "@/lib/format";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { usePreview } from "@/components/domain/DomainDialogs";
import { DomainStatusBadges, pendingStep, runtimeText } from "@/components/domain/DomainStatus";
import { buildDomainTools } from "@/components/domain/domainTools";
import { ToolGrid } from "@/components/domain/ToolGrid";
import { EmptyState, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/Loaded";
import { Panel, PanelBody } from "@/components/ui/Panel";
import { Tabs, TabPanel, type TabDef } from "@/components/ui/Tabs";
import { BackupManager } from "@/components/features/BackupManager";
import { CronManager } from "@/components/features/CronManager";
import { CustomerAccessManager } from "@/components/features/CustomerAccessManager";
import { DatabaseManager } from "@/components/features/DatabaseManager";
import { SiteDiagnosis } from "@/components/features/diagnosis/SiteDiagnosis";
import { DnsManager } from "@/components/features/DnsManager";
import { FileManager } from "@/components/features/FileManager";
import { FtpManager } from "@/components/features/FtpManager";
import { MailImports } from "@/components/features/mail/MailImports";
import { MailRoutingPanel } from "@/components/features/mail/MailRoutingPanel";
import { MailRulesPanel } from "@/components/features/mail/MailRulesPanel";
import { MailTracePanel } from "@/components/features/mail/MailTracePanel";
import { MailManager } from "@/components/features/MailManager";
import { NginxPanel } from "@/components/features/NginxPanel";
import { RedisManager } from "@/components/features/RedisManager";
import { RuntimeManager } from "@/components/features/RuntimeManager";
import { SiteIsolation } from "@/components/features/SiteIsolation";
import { SiteLogs } from "@/components/features/SiteLogs";
import { SslManager } from "@/components/features/SslManager";
import { WebSettings } from "@/components/features/web/WebSettings";
import { WordPressSites } from "@/components/features/wordpress/WordPressSites";
import { WindowsDomainWorkspace } from "@/components/features/windows/WindowsDomainWorkspace";
import { Badge } from "@/components/ui/Bits";

function DomainWorkspace({ domain }: { domain: Domain }) {
  const { reloadDomains, user, serverIp } = useShell();
  const isAdmin = user?.role === "admin";
  const router = useRouter();
  const query = useSearchParams();
  const preview = usePreview();
  const [dns, setDns] = useState<number | undefined>();
  const [databases, setDatabases] = useState<number | undefined>();
  const [mail, setMail] = useState<number | undefined>();
  const [backup, setBackup] = useState<BackupVersion | null | undefined>();

  const isWindows = domain.hosting_platform === "windows";
  const tools = useMemo(() => toolsFor(user, domain), [user, domain]);
  const active: DomainTab = tools.find((tool) => tool.id === query.get("tab"))?.id ?? "panel";
  const group = tools.find((tool) => tool.id === active)!.group as DomainGroup;
  const inGroup = tools.filter((tool) => tool.group === group);

  // Seçili araç adreste durur: yenilenince ve bağlantı paylaşılınca aynı yer açılır.
  const open = useCallback(
    (tab: DomainTab) => {
      const next = new URLSearchParams(query.toString());
      if (tab === "panel") next.delete("tab");
      else next.set("tab", tab);
      const text = next.toString();
      router.replace(`/domains/${domain.id}${text ? `?${text}` : ""}`, { scroll: false });
    },
    [domain.id, router, query],
  );

  // Genel bakıştaki sayılar. Okunamayan sayı hiç yazılmaz; diğerleri etkilenmez.
  useEffect(() => {
    if (active !== "panel") return;
    let cancelled = false;
    const allowed = new Set(tools.map((tool) => tool.id));
    const put = <T,>(tab: DomainTab, read: () => Promise<T>, set: (value: T) => void) => {
      if (allowed.has(tab)) read().then((value) => !cancelled && set(value), () => undefined);
    };
    put("dns", () => api.listDnsRecords(domain.id), (value) => setDns(value.records.length));
    put("backups", () => api.listBackups(domain.id), (value) => setBackup(value.backups[0] ?? null));
    put("databases", () => api.listDatabases(domain.id), (value) => setDatabases(value.databases.length));
    put("mail", () => api.listMailAccounts(domain.id), (value) => setMail(value.accounts.length));
    return () => {
      cancelled = true;
    };
  }, [domain.id, active, tools]);

  const groups: TabDef<DomainGroup>[] = DOMAIN_GROUPS.filter((item) => tools.some((tool) => tool.group === item.id)).map((item) => ({ id: item.id, label: item.label }));
  const pending = isWindows ? null : pendingStep(domain);

  const views: Record<Exclude<DomainTab, "panel">, () => ReactNode> = {
    web: () => <WebSettings domain={domain} />,
    runtime: () => (
      <div className="sp-stack">
        <RuntimeManager domainId={domain.id} onChange={reloadDomains} />
        {isAdmin && <SiteIsolation domain={domain} onChange={reloadDomains} />}
      </div>
    ),
    iis: () => <WindowsDomainWorkspace domain={domain} section="iis" />,
    webconfig: () => <WindowsDomainWorkspace domain={domain} section="webconfig" />,
    mssql: () => <WindowsDomainWorkspace domain={domain} section="mssql" />,
    dns: () => <DnsManager domainId={domain.id} domainName={domain.domain_name} onCountChange={setDns} />,
    ssl: () => <SslManager domainId={domain.id} onChange={reloadDomains} />,
    nginx: () => <NginxPanel domain={domain} onGenerated={reloadDomains} />,
    files: () =>
      isWindows ? (
        <WindowsDomainWorkspace domain={domain} section="files" />
      ) : domain.directory_exists ? (
        <FileManager domainId={domain.id} rootLabel={domain.domain_name} />
      ) : (
        <Note tone="err">
          Site klasörü sunucuda bulunamadı: <span className="sp-mono">{domain.directory_path}</span>. Yedeklerden geri yükleyebilirsiniz.
        </Note>
      ),
    ftp: () => <FtpManager domainId={domain.id} />,
    databases: () => <DatabaseManager domainId={domain.id} />,
    backups: () => <BackupManager domain={domain} onChange={setBackup} />,
    mail: () => <MailManager domainId={domain.id} domainName={domain.domain_name} onCountChange={setMail} />,
    mailrules: () => <MailRulesPanel domain={domain} />,
    mailroute: () => <MailRoutingPanel domain={domain} />,
    mailtrace: () => <MailTracePanel domain={domain} />,
    mailimport: () => <MailImports domain={domain} />,
    wordpress: () => <WordPressSites domain={domain} />,
    cron: () => <CronManager domainId={domain.id} isAdmin={isAdmin} />,
    redis: () => <RedisManager domainId={domain.id} />,
    diagnosis: () => <SiteDiagnosis domain={domain} />,
    logs: () => (isWindows ? <WindowsDomainWorkspace domain={domain} section="logs" /> : <SiteLogs domainId={domain.id} />),
    access: () => <CustomerAccessManager domain={domain} onChange={reloadDomains} />,
  };

  return (
    <>
      <PageHeader
        title={<span translate="no">{domain.domain_name}</span>}
        breadcrumb={
          <>
            <Link href="/domains">Alan adları</Link>
            <ChevronRightIcon aria-hidden="true" />
            <span translate="no">{domain.domain_name}</span>
          </>
        }
        actions={
          <>
            {domain.nginx_deployed && (
              <Button loading={preview.busy} onClick={() => void preview.open(domain)}>
                <EyeIcon aria-hidden="true" />
                DNS&apos;siz önizle
              </Button>
            )}
            <a className="sp-btn sp-btn--secondary" href={`${domain.ssl_status ? "https" : "http"}://${domain.domain_name}`} target="_blank" rel="noreferrer noopener">
              <ArrowTopRightOnSquareIcon aria-hidden="true" />
              Siteyi aç
            </a>
          </>
        }
      />
      <div className="sp-stack">
        <Panel>
          <Tabs tabs={groups} active={group} onChange={(id) => open(tools.find((tool) => tool.group === id)!.id)} label="Alan adı yönetimi" />
          {inGroup.length > 1 && (
            <div role="tabpanel" id={`panel-${group}`} aria-labelledby={`tab-${group}`}>
              <Tabs sub tabs={inGroup.map(({ id, label, icon }) => ({ id, label, icon }))} active={active} onChange={open} label={DOMAIN_GROUPS.find((item) => item.id === group)!.label} />
            </div>
          )}
          {active === "panel" && (
            <TabPanel id="general" active>
              <div className="sp-site-facts sp-row">
                {isWindows ? <Badge tone="info">Windows Hosting (IIS)</Badge> : <DomainStatusBadges domain={domain} />}
                <dl className="sp-row" style={{ gap: "4px 24px", margin: 0 }}>
                  {!isWindows && <div><dt>Site klasörü</dt><dd className="sp-mono" translate="no">{domain.directory_path}</dd></div>}
                  <div><dt>Barındırma</dt><dd>{isWindows ? "Windows Server · Microsoft IIS" : runtimeText(domain)}</dd></div>
                  {serverIp && !isWindows && <div><dt>IP adresi</dt><dd className="sp-mono">{serverIp}</dd></div>}
                  <div><dt>Eklenme</dt><dd>{formatDate(domain.created_at)}</dd></div>
                </dl>
              </div>
              {(pending || domain.publish_paused) && (
                <div style={{ padding: "16px 16px 0" }}>
                  <Note tone="warn">
                    <div className="sp-row" style={{ justifyContent: "space-between" }}>
                      <span>{domain.publish_paused ? "Yayın durduruldu; ziyaretçiler bilgilendirme sayfası görüyor." : `${pending!.reason}.`}</span>
                      <Button size="sm" onClick={() => open(domain.publish_paused ? "nginx" : pending!.tab)}>{domain.publish_paused ? "Yayını yönet" : pending!.action}</Button>
                    </div>
                  </Note>
                </div>
              )}
              <ToolGrid sections={buildDomainTools(domain, user, { dns, databases, mail, backup })} />
            </TabPanel>
          )}
        </Panel>
        {active !== "panel" && (
          // key: site veya araç değişince eskisinin verisi bir an bile görünmez.
          <div role="tabpanel" id={`panel-${inGroup.length > 1 ? active : group}`} aria-labelledby={`tab-${inGroup.length > 1 ? active : group}`} tabIndex={-1} key={`${domain.id}-${active}`}>
            {views[active]()}
          </div>
        )}
        {active !== "panel" && active !== "diagnosis" && tools.some((tool) => tool.id === "diagnosis") && (
          <p className="sp-hint">
            <LifebuoyIcon aria-hidden="true" style={{ width: 16, height: 16, display: "inline", verticalAlign: "-3px", marginRight: 4 }} />
            Bir şey çalışmıyorsa{" "}
            <Link className="sp-link" href={`/domains/${domain.id}?tab=diagnosis`}>
              bu alan adını teşhis edin
            </Link>
            .
          </p>
        )}
      </div>
    </>
  );
}

export default function DomainDetailPage() {
  const { domains, domainsError, reloadDomains } = useShell();
  const id = Number(useParams<{ id: string }>().id);
  const domain = domains?.find((item) => item.id === id);
  if (domain) return <DomainWorkspace domain={domain} />;
  if (domains === null) {
    return (
      <>
        <PageHeader title="Alan adı" breadcrumb={<Link href="/domains">Alan adları</Link>} />
        <Panel>
          <PanelBody>
            {domainsError ? <EmptyState title="Alan adları okunamadı" text={domainsError} action={<Button onClick={() => void reloadDomains()}>Yeniden dene</Button>} /> : <Skeleton rows={6} />}
          </PanelBody>
        </Panel>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Alan adı bulunamadı" breadcrumb={<Link href="/domains">Alan adları</Link>} />
      <Panel>
        <PanelBody flush>
          <EmptyState title="Bu alan adı listenizde yok" text="Silinmiş olabilir veya hesabınızın buna erişimi yok." action={<Link className="sp-btn sp-btn--primary" href="/domains">Alan adlarına dön</Link>} />
        </PanelBody>
      </Panel>
    </>
  );
}
