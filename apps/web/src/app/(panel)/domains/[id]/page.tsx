"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeftIcon,
  ArrowTopRightOnSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisVerticalIcon,
  EyeIcon,
  GlobeAltIcon,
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

type OverviewTab = "panel" | "group-hosting" | "group-mail" | "start";
type ViewTab = DomainTab | OverviewTab;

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
  const currentDomainIdRef = useRef(domain.id);
  currentDomainIdRef.current = domain.id;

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
    rawTab === "start" || rawTab === "group-hosting" || rawTab === "group-mail"
      ? rawTab
      : (tools.find((tool) => tool.id === rawTab)?.id ?? "panel");

  const isOverviewMode = active === "panel" || active === "group-hosting" || active === "group-mail" || active === "start";
  const activeTool = !isOverviewMode ? tools.find((tool) => tool.id === active) : undefined;
  const activeGroup = (activeTool?.group ?? "general") as DomainGroup;
  const inGroup = !isOverviewMode ? tools.filter((tool) => tool.group === activeGroup) : [];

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
    setRefreshing(false);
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
    const targetId = domain.id;
    setRefreshing(true);
    try {
      const [res] = await Promise.all([api.domainOverview(targetId, true), reloadDomains()]);
      if (currentDomainIdRef.current === targetId) setOverview(res);
    } catch {
      /* mevcut özet korunur */
    } finally {
      if (currentDomainIdRef.current === targetId) setRefreshing(false);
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
        : "Sertifika geçerli";

  const counts = overview?.counts;

  const tileById = useMemo<Record<string, OverviewTile | null>>(() => {
    const pick = (tab: DomainTab, tile: Omit<OverviewTile, "tab">): OverviewTile | null =>
      allowedTabs.has(tab) ? { ...tile, tab } : null;

    return {
      connect: { id: "connect", label: "Bağlantı bilgileri", subtitle: "FTP ve veritabanı", icon: "connect", action: "connect" },
      files: pick("files", { id: "files", label: "Dosyalar", icon: "files" }),
      databases: pick("databases", {
        id: "databases",
        label: "Veritabanları",
        subtitle: counts && counts.databases > 0 ? `${counts.databases} veritabanı` : undefined,
        icon: "databases",
      }),
      mssql: pick("mssql", {
        id: "mssql",
        label: "MSSQL Veritabanları",
        subtitle: counts && counts.databases > 0 ? `${counts.databases} veritabanı` : undefined,
        icon: "mssql",
      }),
      ftp: pick("ftp", {
        id: "ftp",
        label: "FTP hesapları",
        subtitle: counts && counts.ftp > 0 ? `${counts.ftp} hesap` : undefined,
        icon: "ftp",
      }),
      backups: pick("backups", {
        id: "backups",
        label: "Yedekle ve geri yükle",
        subtitle: counts && counts.backups != null && counts.backups > 0 ? `${counts.backups} yedek` : undefined,
        icon: "backups",
      }),
      wordpress: pick("wordpress", {
        id: "wordpress",
        label: "WordPress",
        subtitle: counts && counts.wordpress > 0 ? `${counts.wordpress} kurulum` : undefined,
        icon: "wordpress",
      }),
      runtime: pick("runtime", {
        id: "runtime",
        label: "PHP",
        subtitle: runtimeText(domain),
        icon: "runtime",
      }),
      iis: pick("iis", {
        id: "iis",
        label: "IIS ve Application Pool",
        subtitle: overview?.windows?.site_kind ? (WINDOWS_KIND_LABELS[overview.windows.site_kind] ?? overview.windows.site_kind) : "Microsoft IIS",
        icon: "iis",
      }),
      webconfig: pick("webconfig", { id: "webconfig", label: "web.config ve Ayarlar", icon: "webconfig" }),
      logs: pick("logs", { id: "logs", label: "Günlükler", icon: "logs" }),
      cron: pick("cron", {
        id: "cron",
        label: "Zamanlanmış görevler",
        subtitle: counts && counts.cron > 0 ? `${counts.cron} görev` : undefined,
        icon: "cron",
      }),
      web: pick("web", { id: "web", label: "Barındırma ayarları", icon: "web" }),
      nginx: pick("nginx", {
        id: "nginx",
        label: "Yayın ve Nginx",
        subtitle: domain.publish_paused ? "Durduruldu" : domain.nginx_deployed ? "Yayında" : "Hazır değil",
        icon: "nginx",
      }),
      redis: pick("redis", {
        id: "redis",
        label: "Redis önbelleği",
        subtitle: counts && counts.redis > 0 ? "Etkin" : undefined,
        icon: "redis",
      }),
      dns: pick("dns", {
        id: "dns",
        label: "DNS kayıtları",
        subtitle: counts ? `${counts.dns} kayıt` : undefined,
        icon: "dns",
      }),
      ssl: pick("ssl", { id: "ssl", label: "SSL/TLS sertifikaları", subtitle: sslSubtitle, icon: "ssl" }),
      diagnosis: pick("diagnosis", { id: "diagnosis", label: "Katvo Teşhis", icon: "diagnosis" }),
      access: pick("access", {
        id: "access",
        label: "Müşteri girişi",
        subtitle: domain.has_customer_account ? "Hesap bağlı" : undefined,
        icon: "access",
      }),
      mail: pick("mail", {
        id: "mail",
        label: "Posta kutuları",
        subtitle: counts && counts.mail > 0 ? `${counts.mail} hesap` : undefined,
        icon: "mail",
      }),
      mailrules: pick("mailrules", { id: "mailrules", label: "Yönlendirme ve filtreler", icon: "mailrules" }),
      mailroute: pick("mailroute", { id: "mailroute", label: "Posta yönü ve ayarları", icon: "mailroute" }),
      mailtrace: pick("mailtrace", { id: "mailtrace", label: "Teslimat takibi", icon: "mailtrace" }),
      mailimport: pick("mailimport", { id: "mailimport", label: "Kutu taşıma", icon: "mailimport" }),
    };
  }, [allowedTabs, counts, domain, overview?.windows?.site_kind, sslSubtitle]);

  const sectionsForOverviewTab = useMemo<OverviewGroup[]>(() => {
    const pickMany = (ids: string[]) => ids.map((id) => tileById[id]).filter((item): item is OverviewTile => Boolean(item));

    if (active === "group-hosting") {
      return [
        { id: "h-web", title: "Web sitesi", items: pickMany(isWindows ? ["iis", "webconfig", "logs"] : ["web", "runtime", "nginx"]) },
        { id: "h-dns", title: "Alan adı ve güvenlik", items: pickMany(["dns", "ssl", "diagnosis"]) },
        { id: "h-files", title: "Dosyalar ve erişim", items: pickMany(["files", "ftp", "access"]) },
      ].filter((g) => g.items.length > 0);
    }

    if (active === "group-mail") {
      return [
        { id: "m-main", title: "Posta yönetimi", items: pickMany(["mail", "mailrules", "mailroute"]) },
        { id: "m-tools", title: "Takip ve taşıma", items: pickMany(["mailtrace", "mailimport"]) },
      ].filter((g) => g.items.length > 0);
    }

    if (active === "start") {
      return [
        { id: "s-prep", title: "Siteyi hazırlayın", items: pickMany(isWindows ? ["iis", "files", "mssql"] : ["web", "files", "databases"]) },
        { id: "s-bind", title: "Alan adını bağlayın", items: pickMany(["dns", "ssl"]) },
        { id: "s-check", title: "Yayını kontrol edin", items: pickMany(["diagnosis", "backups"]) },
      ].filter((g) => g.items.length > 0);
    }

    // Varsayılan "Genel Bakış" — referans HTML'deki 3 kompakt grup
    return [
      {
        id: "files-db",
        title: "Dosyalar ve Veritabanları",
        items: pickMany(isWindows ? ["connect", "files", "mssql", "ftp", "backups"] : ["connect", "files", "databases", "ftp", "backups", "wordpress"]),
      },
      {
        id: "dev",
        title: "Geliştirici Araçları",
        items: pickMany(isWindows ? ["iis", "webconfig", "logs", "cron", "dns"] : ["runtime", "logs", "cron", "web", "redis", "dns"]),
      },
      {
        id: "security",
        title: "Güvenlik",
        items: pickMany(isWindows ? ["ssl", "diagnosis", "access"] : ["ssl", "diagnosis", "access", "nginx"]),
      },
    ].filter((g) => g.items.length > 0);
  }, [active, isWindows, tileById]);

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

  const overviewTabs = useMemo(() => {
    const list: Array<{ id: OverviewTab; label: string; selected: boolean }> = [
      { id: "panel", label: "Genel Bakış", selected: active === "panel" },
      ...(hostingTools.length > 0
        ? [{ id: "group-hosting" as const, label: "Barındırma ve DNS", selected: active === "group-hosting" || (!isOverviewMode && activeGroup === "hosting") }]
        : []),
      ...(mailTools.length > 0
        ? [{ id: "group-mail" as const, label: "E-posta", selected: active === "group-mail" || (!isOverviewMode && activeGroup === "mail") }]
        : []),
      { id: "start", label: "Başlarken", selected: active === "start" },
    ];
    return list;
  }, [active, activeGroup, hostingTools.length, isOverviewMode, mailTools.length]);

  const onTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const keys = ["ArrowRight", "ArrowLeft", "Home", "End"];
      if (!keys.includes(event.key)) return;
      const idx = overviewTabs.findIndex((t) => t.selected);
      const cur = idx >= 0 ? idx : 0;
      const nextIdx =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? overviewTabs.length - 1
            : (cur + (event.key === "ArrowRight" ? 1 : -1) + overviewTabs.length) % overviewTabs.length;
      event.preventDefault();
      const target = overviewTabs[nextIdx];
      open(target.id);
      const btn = event.currentTarget.querySelector<HTMLButtonElement>(`[data-dom-tab="${target.id}"]`);
      btn?.focus({ preventScroll: true });
    },
    [open, overviewTabs],
  );

  const hasSelectedOverviewTab = overviewTabs.some((item) => item.selected);

  const tabBar = (
    <div className="sp-dom-tabs-bar">
      <div className="sp-dom-tabs" role="tablist" aria-label="Araç grupları" onKeyDown={onTabKeyDown}>
        {overviewTabs.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-dom-tab={item.id}
            aria-selected={item.selected}
            tabIndex={item.selected || (!hasSelectedOverviewTab && index === 0) ? 0 : -1}
            className="sp-dom-tab"
            onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })}
            onClick={(event) => {
              event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
              open(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {otherTools.length > 0 && (
        <Menu
          label="Diğer araçlar"
          align="right"
          triggerClass="sp-dom-tabs-more"
          plain
          trigger={<EllipsisVerticalIcon aria-hidden="true" />}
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
    </div>
  );

  return (
    <div className="sp-dom-page">
      <nav className="sp-dom-crumb" aria-label="Bulunduğunuz yer">
        <Link href="/dashboard">Ana sayfa</Link>
        <ChevronRightIcon aria-hidden="true" />
        <Link href="/domains">Alan adları</Link>
      </nav>

      <header className="sp-dom-headline">
        {(domains?.length ?? 0) > 1 ? (
          <Menu
            label="Alan adı değiştir"
            triggerClass="sp-dom-title-trigger"
            plain
            wide
            visibleLabel
            onOpen={() => setSwitcherFilter("")}
            trigger={
              <>
                <h1 className="sp-dom-title" translate="no">{domain.domain_name}</h1>
                <ChevronDownIcon aria-hidden="true" className="sp-dom-title-caret" />
              </>
            }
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
        ) : (
          <h1 className="sp-dom-title" translate="no">{domain.domain_name}</h1>
        )}

        <span className="sp-dom-live" data-tone={statusTone}>
          <i className="sp-dot" data-state={statusTone} />
          <span>{statusText}</span>
        </span>

        {isWindows && <span className="sp-dom-platform-tag">Windows · IIS</span>}

        <Menu
          label="Alan adı işlemleri"
          triggerClass="sp-dom-head-icon"
          plain
          trigger={<EllipsisVerticalIcon aria-hidden="true" />}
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

        {isOverviewMode && (
          <button
            type="button"
            className="sp-dom-head-icon sp-dom-end sp-dom-side-toggle"
            onClick={toggleSide}
            aria-expanded={sideOpen}
            aria-label={sideOpen ? "Sağ bilgi sütununu gizle" : "Sağ bilgi sütununu göster"}
            title={sideOpen ? "Sağ bilgi sütununu gizle" : "Sağ bilgi sütununu göster"}
          >
            <ViewColumnsIcon aria-hidden="true" />
          </button>
        )}
      </header>

      {isOverviewMode ? (
        <div className={`sp-dom-area${sideOpen ? "" : " sp-dom-area--wide"}`}>
          <div className="sp-dom-card sp-dom-main">
            <div className="sp-dom-workspace">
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

              <div className="sp-dom-content">
                {tabBar}

                {(pending || domain.publish_paused || (!isWindows && !domain.directory_exists)) && (
                  <div className="sp-dom-inline-alert">
                    <Note tone={!isWindows && !domain.directory_exists ? "err" : "warn"}>
                      <div className="sp-row" style={{ justifyContent: "space-between" }}>
                        <span>
                          {!isWindows && !domain.directory_exists
                            ? "Site klasörü sunucuda bulunamadı. Yedeklerden geri yükleyebilir veya yeni dosya oluşturabilirsiniz."
                            : domain.publish_paused
                              ? "Yayın durduruldu; ziyaretçiler bilgilendirme sayfası görüyor."
                              : `${pending!.reason}.`}
                        </span>
                        {!isWindows && !domain.directory_exists && allowedTabs.has("backups") ? (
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

                <div className="sp-dom-sections">
                  {sectionsForOverviewTab.map((grp) => (
                    <section key={grp.id} className="sp-dom-section" aria-labelledby={`sp-dom-grp-${grp.id}`}>
                      <h2 id={`sp-dom-grp-${grp.id}`}>{grp.title}</h2>
                      <div className="sp-dom-grid">
                        {grp.items.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className="sp-dom-item"
                            onClick={() => {
                              if (item.action === "connect") setConnectOpen(true);
                              else if (item.tab) open(item.tab);
                            }}
                          >
                            <span className="sp-dom-tile">
                              <DomainToolIcon name={item.icon} size={26} />
                            </span>
                            <span className="sp-dom-item-text">
                              <span className="sp-dom-item-label">{item.label}</span>
                              {item.subtitle && <small className="sp-dom-item-sub">{item.subtitle}</small>}
                            </span>
                          </button>
                        ))}
                      </div>
                    </section>
                  ))}
                </div>
              </div>
            </div>

            <footer className="sp-dom-foot" aria-label="Site teknik özeti">
              <span>
                Site kökü{" "}
                {allowedTabs.has("files") ? (
                  <button type="button" className="sp-dom-foot-blue sp-mono" onClick={() => open("files")} translate="no">
                    {overview?.document_root ?? (isWindows ? "/wwwroot" : "/public")}
                  </button>
                ) : (
                  <b className="sp-mono" translate="no">{overview?.document_root ?? (isWindows ? "/wwwroot" : "/public")}</b>
                )}
              </span>

              {overview?.server_ip && (
                <span>
                  IP adresi <b className="sp-mono" translate="no">{overview.server_ip}</b>
                </span>
              )}

              {overview?.system_user && (
                <span>
                  {isWindows ? "Application Pool" : "Sistem kullanıcısı"}{" "}
                  <b className="sp-mono" translate="no">{overview.system_user}</b>
                </span>
              )}

              {!isWindows && domain.nginx_deployed ? (
                <button
                  type="button"
                  className="sp-dom-foot-blue sp-dom-end"
                  disabled={preview.busy}
                  onClick={() => void preview.open(domain)}
                >
                  Siteyi önizle
                </button>
              ) : (
                <a className="sp-dom-foot-blue sp-dom-end" href={siteUrl} target="_blank" rel="noreferrer noopener">
                  Siteyi aç
                </a>
              )}
            </footer>
          </div>

          <DomainSideColumn
            domain={domain}
            overview={overview}
            allowedTabs={allowedTabs}
            onOpenTab={open}
            onOpenConnect={() => setConnectOpen(true)}
            onOpenUsage={canShowUsage ? () => setUsageOpen(true) : undefined}
          />
        </div>
      ) : (
        <div className="sp-dom-card sp-dom-tool-shell">
          <div className="sp-dom-tool-head">
            {tabBar}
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
                    active={active as DomainTab}
                    onChange={open}
                    label={DOMAIN_GROUPS.find((item) => item.id === activeGroup)?.label ?? "Araçlar"}
                  />
                </div>
              )}
            </div>
          </div>

          <div
            className="sp-dom-tool-body"
            role={inGroup.length > 1 ? "tabpanel" : "region"}
            id={inGroup.length > 1 ? `panel-${active}` : undefined}
            aria-labelledby={inGroup.length > 1 ? `tab-${active}` : undefined}
            aria-label={inGroup.length > 1 ? undefined : (activeTool?.label ?? "Araç")}
            tabIndex={-1}
            key={`${domain.id}-${active}`}
          >
            {views[active as Exclude<DomainTab, "panel">]()}
          </div>

          {active !== "diagnosis" && allowedTabs.has("diagnosis") && (
            <p className="sp-hint sp-dom-tool-hint">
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
