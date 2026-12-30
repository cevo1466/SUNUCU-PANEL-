"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeftIcon,
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisHorizontalIcon,
  EyeIcon,
  GlobeAltIcon,
  InformationCircleIcon,
  LifebuoyIcon,
  LinkIcon,
  PauseCircleIcon,
  ViewColumnsIcon,
} from "@heroicons/react/24/outline";
import { api, type Domain, type DomainOverview } from "@/lib/api";
import { DOMAIN_GROUPS, toolsFor, type DomainGroup, type DomainTab } from "@/lib/domain-tabs";
import { matches } from "@/lib/search";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { ConnectionInfoModal } from "@/components/domain/ConnectionInfoModal";
import { usePreview } from "@/components/domain/DomainDialogs";
import { DomainPreviewColumn } from "@/components/domain/DomainPreviewColumn";
import { DomainSideColumn } from "@/components/domain/DomainSideColumn";
import { pendingStep, runtimeText, sslDaysLeft } from "@/components/domain/DomainStatus";
import { DomainToolIcon, type DomainToolIconName } from "@/components/domain/DomainToolIcons";
import { EmptyState, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/Loaded";
import { Menu } from "@/components/ui/Menu";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/Tabs";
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
import { UsageDetails } from "@/components/features/UsageDetails";
import { WebSettings } from "@/components/features/web/WebSettings";
import { WordPressSites } from "@/components/features/wordpress/WordPressSites";
import { WindowsDomainWorkspace } from "@/components/features/windows/WindowsDomainWorkspace";

type ViewTab = DomainTab | "start";

interface OverviewTile {
  id: string;
  label: string;
  subtitle?: string;
  icon: DomainToolIconName;
  tab?: DomainTab;
  action?: "connect";
}

interface OverviewGroup {
  id: string;
  title: string;
  items: OverviewTile[];
}

const SIDE_OPEN_KEY = "studio-panel:domain-side-open";
function readSideOpen(): boolean {
  try {
    return localStorage.getItem(SIDE_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

const WINDOWS_KIND_LABELS: Record<string, string> = {
  static: "Statik / HTML",
  aspnet_core: "ASP.NET Core",
  aspnet_framework: "ASP.NET Framework",
  classic_asp: "Classic ASP",
};

function DomainWorkspace({ domain }: { domain: Domain }) {
  const { domains, reloadDomains, selectDomain, user } = useShell();
  const isAdmin = user?.role === "admin";
  const router = useRouter();
  const query = useSearchParams();
  const preview = usePreview();

  const [overview, setOverview] = useState<DomainOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [sideOpen, setSideOpen] = useState(true);
  const [connectOpen, setConnectOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [switcherFilter, setSwitcherFilter] = useState("");

  useEffect(() => {
    setSideOpen(readSideOpen());
  }, []);

  const toggleSide = useCallback(() => {
    setSideOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDE_OPEN_KEY, next ? "1" : "0");
      } catch {
        /* oturum içi geçerli */
      }
      return next;
    });
  }, []);

  const isWindows = domain.hosting_platform === "windows";
  const tools = useMemo(() => toolsFor(user, domain), [user, domain]);
  const allowedTabs = useMemo(() => new Set<DomainTab>(tools.map((t) => t.id)), [tools]);

  const rawTab = query.get("tab");
  const active: ViewTab =
    rawTab === "start" ? "start" : (tools.find((tool) => tool.id === rawTab)?.id ?? "panel");
  const activeTool = active !== "start" ? tools.find((tool) => tool.id === active) : undefined;
  const activeGroup = (activeTool?.group ?? "general") as DomainGroup;
  const inGroup = active !== "panel" && active !== "start" ? tools.filter((tool) => tool.group === activeGroup) : [];

  const open = useCallback(
    (tab: ViewTab) => {
      const next = new URLSearchParams(query.toString());
      if (tab === "panel") next.delete("tab");
      else next.set("tab", tab);
      const text = next.toString();
      router.replace(`/domains/${domain.id}${text ? `?${text}` : ""}`, { scroll: false });
    },
    [domain.id, router, query],
  );

  // Domain değişince eski domainin özeti asla bir an bile görünmez.
  useEffect(() => {
    let cancelled = false;
    setOverview(null);
    setOverviewLoading(true);
    api
      .domainOverview(domain.id, false)
      .then((res) => {
        if (!cancelled) {
          setOverview(res);
          setOverviewLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setOverviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [domain.id]);

  const refreshOverview = useCallback(async () => {
    setRefreshing(true);
    try {
      const [res] = await Promise.all([api.domainOverview(domain.id, true), reloadDomains()]);
      setOverview(res);
    } catch {
      /* mevcut özet korunur */
    } finally {
      setRefreshing(false);
    }
  }, [domain.id, reloadDomains]);

  const hostingTools = useMemo(() => tools.filter((t) => t.group === "hosting"), [tools]);
  const mailTools = useMemo(() => tools.filter((t) => t.group === "mail"), [tools]);
  const otherTools = useMemo(
    () => tools.filter((t) => t.group === "data" || t.group === "apps" || t.group === "health"),
    [tools],
  );

  const sslDays = sslDaysLeft(domain);
  const sslSubtitle = !domain.ssl_status
    ? "Sertifika yok"
    : sslDays !== null && sslDays < 0
      ? "Süresi doldu"
      : sslDays !== null && sslDays < 21
        ? `${sslDays} gün kaldı`
        : "HTTPS etkin";

  const counts = overview?.counts;
  const overviewGroups = useMemo<OverviewGroup[]>(() => {
    const filesAndDb: OverviewTile[] = [
      { id: "connect", label: "Bağlantı bilgileri", icon: "connect", action: "connect" },
      ...(allowedTabs.has("files")
        ? [{ id: "files", label: "Dosyalar", subtitle: overview?.document_root, icon: "files" as const, tab: "files" as const }]
        : []),
      ...(allowedTabs.has("databases")
        ? [
            {
              id: "databases",
              label: "Veritabanları",
              subtitle: counts && counts.databases > 0 ? `${counts.databases} veritabanı` : undefined,
              icon: "databases" as const,
              tab: "databases" as const,
            },
          ]
        : []),
      ...(allowedTabs.has("mssql")
        ? [
            {
              id: "mssql",
              label: "MSSQL Veritabanları",
              subtitle: counts && counts.databases > 0 ? `${counts.databases} veritabanı` : undefined,
              icon: "mssql" as const,
              tab: "mssql" as const,
            },
          ]
        : []),
      ...(allowedTabs.has("ftp")
        ? [
            {
              id: "ftp",
              label: "FTP hesapları",
              subtitle: counts && counts.ftp > 0 ? `${counts.ftp} hesap` : undefined,
              icon: "ftp" as const,
              tab: "ftp" as const,
            },
          ]
        : []),
      ...(allowedTabs.has("backups")
        ? [
            {
              id: "backups",
              label: "Yedekler",
              subtitle: counts && counts.backups != null && counts.backups > 0 ? `${counts.backups} yedek` : undefined,
              icon: "backups" as const,
              tab: "backups" as const,
            },
          ]
        : []),
      ...(allowedTabs.has("wordpress")
        ? [
            {
              id: "wordpress",
              label: "WordPress",
              subtitle: counts && counts.wordpress > 0 ? `${counts.wordpress} kurulum` : undefined,
              icon: "wordpress" as const,
              tab: "wordpress" as const,
            },
          ]
        : []),
    ];

    const devTools: OverviewTile[] = [
      ...(allowedTabs.has("runtime")
        ? [{ id: "runtime", label: "PHP ve çalışma ortamı", subtitle: runtimeText(domain), icon: "runtime" as const, tab: "runtime" as const }]
        : []),
      ...(allowedTabs.has("iis")
        ? [
            {
              id: "iis",
              label: "IIS ve Application Pool",
              subtitle: overview?.windows?.site_kind ? (WINDOWS_KIND_LABELS[overview.windows.site_kind] ?? overview.windows.site_kind) : "Microsoft IIS",
              icon: "iis" as const,
              tab: "iis" as const,
            },
          ]
        : []),
      ...(allowedTabs.has("webconfig")
        ? [{ id: "webconfig", label: "web.config ve Ayarlar", icon: "webconfig" as const, tab: "webconfig" as const }]
        : []),
      ...(allowedTabs.has("web")
        ? [{ id: "web", label: "Barındırma ayarları", icon: "web" as const, tab: "web" as const }]
        : []),
      ...(allowedTabs.has("nginx")
        ? [
            {
              id: "nginx",
              label: "Yayın ve Nginx",
              subtitle: domain.publish_paused ? "Durduruldu" : domain.nginx_deployed ? "Yayında" : "Hazır değil",
              icon: "nginx" as const,
              tab: "nginx" as const,
            },
          ]
        : []),
      ...(allowedTabs.has("logs") ? [{ id: "logs", label: "Günlükler", icon: "logs" as const, tab: "logs" as const }] : []),
      ...(allowedTabs.has("cron")
        ? [
            {
              id: "cron",
              label: "Zamanlanmış görevler",
              subtitle: counts && counts.cron > 0 ? `${counts.cron} görev` : undefined,
              icon: "cron" as const,
              tab: "cron" as const,
            },
          ]
        : []),
      ...(allowedTabs.has("redis")
        ? [
            {
              id: "redis",
              label: "Redis önbelleği",
              subtitle: counts && counts.redis > 0 ? "Etkin" : undefined,
              icon: "redis" as const,
              tab: "redis" as const,
            },
          ]
        : []),
    ];

    const security: OverviewTile[] = [
      ...(allowedTabs.has("ssl")
        ? [{ id: "ssl", label: "SSL sertifikası", subtitle: sslSubtitle, icon: "ssl" as const, tab: "ssl" as const }]
        : []),
      ...(allowedTabs.has("dns")
        ? [
            {
              id: "dns",
              label: "DNS kayıtları",
              subtitle: counts ? `${counts.dns} kayıt` : undefined,
              icon: "dns" as const,
              tab: "dns" as const,
            },
          ]
        : []),
      ...(allowedTabs.has("diagnosis")
        ? [{ id: "diagnosis", label: "Studio Teşhis", icon: "diagnosis" as const, tab: "diagnosis" as const }]
        : []),
      ...(allowedTabs.has("access")
        ? [
            {
              id: "access",
              label: "Müşteri girişi",
              subtitle: domain.has_customer_account ? "Hesap bağlı" : "Bağlı değil",
              icon: "access" as const,
              tab: "access" as const,
            },
          ]
        : []),
    ];

    return [
      { id: "files-db", title: "Dosyalar ve Veritabanları", items: filesAndDb },
      { id: "dev", title: "Geliştirici Araçları", items: devTools },
      { id: "security", title: "Güvenlik", items: security },
    ].filter((grp) => grp.items.length > 0);
  }, [allowedTabs, counts, domain, overview?.document_root, overview?.windows?.site_kind, sslSubtitle]);

  const pending = isWindows ? null : pendingStep(domain);
  const siteUrl = `${domain.ssl_status ? "https" : "http"}://${domain.domain_name}`;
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
  const statusText = domain.publish_paused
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

  const canShowUsage = Boolean(overview?.subscription && !user?.member);
  const usageCustomerId =
    overview?.subscription && user && user.role !== "customer" && overview.subscription.owner_id !== user.id
      ? overview.subscription.owner_id
      : undefined;

  const switcherDomains = useMemo(() => {
    const list = domains ?? [];
    return list.filter((item) => matches(switcherFilter, item.domain_name, item.customer_email)).slice(0, 40);
  }, [domains, switcherFilter]);

  const startChecklist = useMemo(() => {
    const items: Array<{
      id: string;
      done: boolean;
      title: string;
      desc: string;
      actionLabel?: string;
      tab?: DomainTab;
    }> = [
      {
        id: "publish",
        done: isWindows ? overview?.windows?.status !== "stopped" : domain.nginx_deployed && !domain.publish_paused,
        title: isWindows ? "IIS web sitesi yayını" : "Web yayını etkinleştir",
        desc: isWindows
          ? "IIS web sitesi ve izole Application Pool durumunu denetleyin."
          : domain.publish_paused
            ? "Site yayını şu anda duraklatılmış durumda."
            : domain.nginx_deployed
              ? "Nginx yapılandırması uygulandı ve site yayında."
              : "Sitenin ziyaretçilere açılması için Nginx yapılandırmasını uygulayın.",
        actionLabel: isWindows ? "IIS ayarları" : "Yayını yönet",
        tab: isWindows ? (allowedTabs.has("iis") ? "iis" : undefined) : allowedTabs.has("nginx") ? "nginx" : undefined,
      },
      {
        id: "ssl",
        done: Boolean(domain.ssl_status && (sslDays === null || sslDays >= 0)),
        title: "HTTPS / SSL sertifikası",
        desc: domain.ssl_status
          ? "Sertifika kurulu ve HTTPS bağlantıları etkin."
          : "Ziyaretçi trafiğini şifrelemek için ücretsiz Let's Encrypt sertifikası alın.",
        actionLabel: "SSL yönetimi",
        tab: allowedTabs.has("ssl") ? "ssl" : undefined,
      },
      {
        id: "dns",
        done: (counts?.dns ?? 0) > 0,
        title: "DNS kayıtlarını doğrula",
        desc:
          counts && counts.dns > 0
            ? `Bu alan adı için ${counts.dns} DNS kaydı tanımlı.`
            : "A, CNAME ve MX kayıtlarını kontrol ederek alan adınızı sunucuya yönlendirin.",
        actionLabel: "DNS kayıtları",
        tab: allowedTabs.has("dns") ? "dns" : undefined,
      },
      {
        id: "files",
        done: isWindows ? true : domain.directory_exists,
        title: "Site dosyalarını yükle",
        desc: isWindows
          ? "Dosya yöneticisi veya FTP/FTPS ile uygulama dosyalarınızı yükleyin."
          : domain.directory_exists
            ? "Dosya yöneticisi veya FTP ile dosyalarınızı site köküne yükleyebilirsiniz."
            : "Site klasörü sunucuda bulunamadı; yedekten geri yükleyin veya yeni dosyalar ekleyin.",
        actionLabel: "Dosya yöneticisi",
        tab: allowedTabs.has("files") ? "files" : undefined,
      },
      {
        id: "backup",
        done: (counts?.backups ?? 0) > 0,
        title: "İlk yedeği oluştur",
        desc:
          counts && counts.backups != null && counts.backups > 0
            ? `Bu alan adı için ${counts.backups} yedek mevcut.`
            : "Önemli değişikliklerden önce geri dönülebilir bir yedek almanız önerilir.",
        actionLabel: "Yedekler",
        tab: allowedTabs.has("backups") ? "backups" : undefined,
      },
    ];
    return items;
  }, [allowedTabs, counts, domain.directory_exists, domain.nginx_deployed, domain.publish_paused, domain.ssl_status, isWindows, overview?.windows?.status, sslDays]);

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
    dns: () => <DnsManager domainId={domain.id} domainName={domain.domain_name} />,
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
    backups: () => <BackupManager domain={domain} />,
    mail: () => <MailManager domainId={domain.id} domainName={domain.domain_name} />,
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
    <div className="sp-dom-page">
      <header className="sp-dom-head">
        <nav className="sp-crumb" aria-label="Bulunduğunuz yer">
          <Link href="/dashboard">Ana sayfa</Link>
          <ChevronRightIcon aria-hidden="true" />
          <Link href="/domains">Alan adları</Link>
        </nav>

        <div className="sp-dom-title-row">
          <div className="sp-dom-title-main">
            <h1 className="sp-dom-title" translate="no">{domain.domain_name}</h1>

            {(domains?.length ?? 0) > 1 && (
              <Menu
                label="Alan adı değiştir"
                triggerClass="sp-dom-switcher-btn"
                plain
                wide
                onOpen={() => setSwitcherFilter("")}
                trigger={<ChevronDownIcon aria-hidden="true" />}
              >
                {(close) => (
                  <>
                    <input
                      className="sp-input sp-menu-filter"
                      type="search"
                      aria-label="Alan adlarında ara"
                      placeholder="Alan adı ara"
                      value={switcherFilter}
                      onChange={(event) => setSwitcherFilter(event.target.value)}
                    />
                    {switcherDomains.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="sp-menu-item"
                        aria-current={item.id === domain.id}
                        onClick={() => {
                          close();
                          selectDomain(item.id);
                        }}
                      >
                        <GlobeAltIcon aria-hidden="true" />
                        <span translate="no">{item.domain_name}</span>
                      </button>
                    ))}
                    {switcherDomains.length === 0 && <p className="sp-search-empty">Eşleşen alan adı yok.</p>}
                  </>
                )}
              </Menu>
            )}

            <span className="sp-dom-status" data-tone={statusTone}>
              <span className="sp-dot" data-state={statusTone} />
              <span>{statusText}</span>
            </span>

            {isWindows && <span className="sp-dom-platform-tag">Windows · IIS</span>}
          </div>

          <div className="sp-dom-head-actions">
            <Menu
              label="Alan adı işlemleri"
              align="right"
              triggerClass="sp-dom-icon-action"
              trigger={<EllipsisHorizontalIcon aria-hidden="true" />}
            >
              {(close) => (
                <>
                  <a
                    role="menuitem"
                    className="sp-menu-item"
                    href={siteUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    onClick={close}
                  >
                    <ArrowTopRightOnSquareIcon aria-hidden="true" />
                    <span>Siteyi aç</span>
                  </a>
                  {!isWindows && domain.nginx_deployed && (
                    <button
                      type="button"
                      role="menuitem"
                      className="sp-menu-item"
                      disabled={preview.busy}
                      onClick={() => {
                        close();
                        void preview.open(domain);
                      }}
                    >
                      <EyeIcon aria-hidden="true" />
                      <span>DNS&apos;siz önizle</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="sp-menu-item"
                    onClick={() => {
                      close();
                      setConnectOpen(true);
                    }}
                  >
                    <LinkIcon aria-hidden="true" />
                    <span>Bağlantı bilgileri</span>
                  </button>
                  {allowedTabs.has("diagnosis") && (
                    <button
                      type="button"
                      role="menuitem"
                      className="sp-menu-item"
                      onClick={() => {
                        close();
                        open("diagnosis");
                      }}
                    >
                      <LifebuoyIcon aria-hidden="true" />
                      <span>Teşhis et</span>
                    </button>
                  )}
                  {!isWindows && allowedTabs.has("nginx") && (
                    <button
                      type="button"
                      role="menuitem"
                      className="sp-menu-item"
                      onClick={() => {
                        close();
                        open("nginx");
                      }}
                    >
                      <PauseCircleIcon aria-hidden="true" />
                      <span>{domain.publish_paused ? "Yayını sürdür" : "Yayını yönet"}</span>
                    </button>
                  )}
                </>
              )}
            </Menu>

            {active === "panel" && (
              <button
                type="button"
                className="sp-dom-icon-action sp-dom-side-toggle"
                onClick={toggleSide}
                aria-expanded={sideOpen}
                aria-label={sideOpen ? "Sağ bilgi sütununu gizle" : "Sağ bilgi sütununu göster"}
                title={sideOpen ? "Sağ bilgi sütununu gizle" : "Sağ bilgi sütununu göster"}
              >
                <ViewColumnsIcon aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </header>

      <nav className="sp-dom-tabs" aria-label="Alan adı bölümleri">
        <button
          type="button"
          className="sp-dom-tab"
          aria-current={active === "panel" ? "page" : undefined}
          onClick={() => open("panel")}
        >
          Genel Bakış
        </button>

        {hostingTools.length > 0 && (
          <button
            type="button"
            className="sp-dom-tab"
            aria-current={active !== "panel" && active !== "start" && activeGroup === "hosting" ? "page" : undefined}
            onClick={() => open(hostingTools[0].id)}
          >
            Barındırma ve DNS
          </button>
        )}

        {mailTools.length > 0 && (
          <button
            type="button"
            className="sp-dom-tab"
            aria-current={active !== "panel" && active !== "start" && activeGroup === "mail" ? "page" : undefined}
            onClick={() => open(mailTools[0].id)}
          >
            E-posta
          </button>
        )}

        <button
          type="button"
          className="sp-dom-tab"
          aria-current={active === "start" ? "page" : undefined}
          onClick={() => open("start")}
        >
          Başlarken
        </button>

        {otherTools.length > 0 && (
          <Menu
            label="Diğer araçlar"
            triggerClass={`sp-dom-tab sp-dom-tab--menu${active !== "panel" && active !== "start" && activeGroup !== "hosting" && activeGroup !== "mail" ? " sp-dom-tab--active" : ""}`}
            plain
            trigger={
              <>
                <span>Diğer</span>
                <ChevronDownIcon aria-hidden="true" />
              </>
            }
          >
            {(close) => (
              <>
                {otherTools.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    role="menuitem"
                    className="sp-menu-item"
                    aria-current={active === tool.id}
                    onClick={() => {
                      close();
                      open(tool.id);
                    }}
                  >
                    <tool.icon aria-hidden="true" />
                    <span>{tool.label}</span>
                  </button>
                ))}
              </>
            )}
          </Menu>
        )}
      </nav>

      {active === "panel" && (
        <>
          {(pending || domain.publish_paused || (!isWindows && !domain.directory_exists)) && (
            <div className="sp-dom-alert">
              <Note tone={!isWindows && !domain.directory_exists ? "err" : "warn"}>
                <div className="sp-row" style={{ justifyContent: "space-between" }}>
                  <span>
                    {!isWindows && !domain.directory_exists
                      ? "Site klasörü sunucuda bulunamadı. Yedeklerden geri yükleyebilir veya yeni dosya oluşturabilirsiniz."
                      : domain.publish_paused
                        ? "Yayın durduruldu; ziyaretçiler bilgilendirme sayfası görüyor."
                        : `${pending!.reason}.`}
                  </span>
                  {(!isWindows && !domain.directory_exists && allowedTabs.has("backups")) ? (
                    <Button size="sm" onClick={() => open("backups")}>Yedekleri aç</Button>
                  ) : domain.publish_paused && allowedTabs.has("nginx") ? (
                    <Button size="sm" onClick={() => open("nginx")}>Yayını yönet</Button>
                  ) : pending && allowedTabs.has(pending.tab) ? (
                    <Button size="sm" onClick={() => open(pending.tab)}>{pending.action}</Button>
                  ) : null}
                </div>
              </Note>
            </div>
          )}

          <div className={`sp-dom-stage${sideOpen ? "" : " sp-dom-stage--no-side"}`}>
            <DomainPreviewColumn
              domain={domain}
              overview={overview}
              loading={overviewLoading}
              refreshing={refreshing}
              previewBusy={preview.busy}
              onRefresh={() => void refreshOverview()}
              onPreview={() => void preview.open(domain)}
              onOpenUsage={canShowUsage ? () => setUsageOpen(true) : undefined}
            />

            <div className="sp-dom-col-tools">
              {overviewGroups.map((grp) => (
                <section key={grp.id} className="sp-dom-group" aria-labelledby={`sp-dom-grp-${grp.id}`}>
                  <h2 id={`sp-dom-grp-${grp.id}`} className="sp-dom-group-title">{grp.title}</h2>
                  <div className="sp-dom-grid">
                    {grp.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="sp-dom-tile"
                        onClick={() => {
                          if (item.action === "connect") setConnectOpen(true);
                          else if (item.tab) open(item.tab);
                        }}
                      >
                        <span className="sp-dom-tile-ico">
                          <DomainToolIcon name={item.icon} size={24} />
                        </span>
                        <span className="sp-dom-tile-text">
                          <span className="sp-dom-tile-label">{item.label}</span>
                          {item.subtitle && <span className="sp-dom-tile-sub">{item.subtitle}</span>}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>

            {sideOpen && (
              <DomainSideColumn
                domain={domain}
                overview={overview}
                allowedTabs={allowedTabs}
                onOpenTab={open}
                onOpenConnect={() => setConnectOpen(true)}
                onOpenUsage={canShowUsage ? () => setUsageOpen(true) : undefined}
              />
            )}
          </div>

          <footer className="sp-dom-foot" aria-label="Site teknik özeti">
            <div className="sp-dom-foot-item">
              <span className="sp-dom-foot-label">Site kökü</span>
              {allowedTabs.has("files") ? (
                <button type="button" className="sp-dom-foot-link sp-mono" onClick={() => open("files")} translate="no">
                  {overview?.document_root ?? (isWindows ? "/wwwroot" : "/public")}
                </button>
              ) : (
                <span className="sp-mono" translate="no">{overview?.document_root ?? (isWindows ? "/wwwroot" : "/public")}</span>
              )}
            </div>

            {overview?.server_ip && (
              <div className="sp-dom-foot-item">
                <span className="sp-dom-foot-label">IP adresi</span>
                <span className="sp-mono" translate="no">{overview.server_ip}</span>
              </div>
            )}

            {overview?.system_user && (
              <div className="sp-dom-foot-item">
                <span className="sp-dom-foot-label">{isWindows ? "Application Pool" : "Sistem kullanıcısı"}</span>
                <span className="sp-mono" translate="no">{overview.system_user}</span>
              </div>
            )}

            <div className="sp-dom-foot-item sp-dom-foot-end">
              {!isWindows && domain.nginx_deployed ? (
                <button
                  type="button"
                  className="sp-dom-foot-link"
                  disabled={preview.busy}
                  onClick={() => void preview.open(domain)}
                >
                  <EyeIcon aria-hidden="true" />
                  <span>Siteyi önizle</span>
                </button>
              ) : (
                <a className="sp-dom-foot-link" href={siteUrl} target="_blank" rel="noreferrer noopener">
                  <ArrowTopRightOnSquareIcon aria-hidden="true" />
                  <span>Siteyi aç</span>
                </a>
              )}
            </div>
          </footer>
        </>
      )}

      {active === "start" && (
        <Panel>
          <PanelBody>
            <div className="sp-stack">
              <div>
                <h2 className="sp-section-title">Başlarken</h2>
                <p className="sp-hint">
                  <strong translate="no">{domain.domain_name}</strong> alan adını yayına hazırlamak için temel adımlar.
                </p>
              </div>
              <ul className="sp-dom-checklist">
                {startChecklist.map((step) => (
                  <li key={step.id} className="sp-dom-check-item" data-done={step.done}>
                    <span className="sp-dom-check-ico" aria-hidden="true">
                      {step.done ? <CheckCircleIcon /> : <InformationCircleIcon />}
                    </span>
                    <div className="sp-dom-check-body">
                      <strong>{step.title}</strong>
                      <p>{step.desc}</p>
                    </div>
                    {step.tab && step.actionLabel && (
                      <Button size="sm" variant={step.done ? "secondary" : "primary"} onClick={() => open(step.tab!)}>
                        {step.actionLabel}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </PanelBody>
        </Panel>
      )}

      {active !== "panel" && active !== "start" && (
        <div className="sp-stack">
          <div className="sp-dom-subbar">
            <button type="button" className="sp-dom-back-link" onClick={() => open("panel")}>
              <ArrowLeftIcon aria-hidden="true" />
              <span>Genel Bakışa dön</span>
            </button>
            {inGroup.length > 1 && (
              <div className="sp-dom-subtabs-wrap">
                <Tabs
                  sub
                  tabs={inGroup.map(({ id, label, icon }) => ({ id, label, icon }))}
                  active={active}
                  onChange={open}
                  label={DOMAIN_GROUPS.find((item) => item.id === activeGroup)?.label ?? "Araçlar"}
                />
              </div>
            )}
          </div>

          <div
            role="tabpanel"
            id={`panel-${active}`}
            tabIndex={-1}
            key={`${domain.id}-${active}`}
          >
            {views[active]()}
          </div>

          {active !== "diagnosis" && allowedTabs.has("diagnosis") && (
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
      )}

      <ConnectionInfoModal
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
        domain={domain}
        overview={overview}
        allowedTabs={allowedTabs}
        onOpenTab={open}
      />

      {canShowUsage && (
        <Modal
          open={usageOpen}
          onClose={() => setUsageOpen(false)}
          wide
          title="Abonelik kullanımı"
          footer={
            <Button variant="primary" onClick={() => setUsageOpen(false)}>
              Kapat
            </Button>
          }
        >
          <UsageDetails customerId={usageCustomerId} />
        </Modal>
      )}
    </div>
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
            {domainsError ? (
              <EmptyState
                title="Alan adları okunamadı"
                text={domainsError}
                action={<Button onClick={() => void reloadDomains()}>Yeniden dene</Button>}
              />
            ) : (
              <Skeleton rows={6} />
            )}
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
          <EmptyState
            title="Bu alan adı listenizde yok"
            text="Silinmiş olabilir veya hesabınızın buna erişimi yok."
            action={
              <Link className="sp-btn sp-btn--primary" href="/domains">
                Alan adlarına dön
              </Link>
            }
          />
        </PanelBody>
      </Panel>
    </>
  );
}
