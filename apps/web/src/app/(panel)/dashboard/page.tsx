"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircleIcon, ExclamationTriangleIcon, GlobeAltIcon, PlusIcon, SignalIcon } from "@heroicons/react/24/outline";
import { api, type Domain } from "@/lib/api";
import { formatBytes, percentOf, percentText } from "@/lib/format";
import { ONBOARDING, readOnboarding, skipStep } from "@/lib/onboarding";
import { listNotices, listTasks } from "@/lib/tasks";
import { useMetricsHistory } from "@/lib/useMetricsHistory";
import { useAction, useResource } from "@/lib/useResource";
import { ResourceCharts } from "@/components/chart/ResourceCharts";
import { pendingStep, sslDaysLeft } from "@/components/domain/DomainStatus";
import { PanelUpdateNotice } from "@/components/features/PanelUpdate";
import { PlanUsage } from "@/components/features/PlanUsage";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { TaskItem } from "@/components/layout/Feeds";
import { useSimpleMenu } from "@/components/layout/simpleView";
import { Badge, EmptyState, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const GIB = 1024 ** 3;
interface Alert { key: string; tone: "warn" | "err"; title: string; text: string; href?: string; action?: string }

/** Sertifika bitişi ve site klasörü: sahibinin hemen bilmesi gereken site sorunları. */
function siteAlerts(domains: Domain[]): Alert[] {
  const missing = domains.filter((domain) => !domain.directory_exists);
  const expiring = domains.map((domain) => ({ domain, days: sslDaysLeft(domain) })).filter((item): item is { domain: Domain; days: number } => item.days !== null && item.days < 21).sort((a, b) => a.days - b.days);
  return [
    ...missing.map((domain): Alert => ({ key: `dir${domain.id}`, tone: "err", title: `${domain.domain_name}: site klasörü bulunamadı`, text: "Dosyalar silinmiş veya taşınmış olabilir. Yedekten geri yükleyebilirsiniz.", href: `/domains/${domain.id}?tab=backups`, action: "Yedeklere git" })),
    ...expiring.map(({ domain, days }): Alert => ({ key: `ssl${domain.id}`, tone: days < 7 ? "err" : "warn", title: days < 0 ? `${domain.domain_name}: SSL sertifikasının süresi doldu` : `${domain.domain_name}: SSL sertifikasının bitmesine ${days} gün kaldı`, text: "Otomatik yenileme olmadı. Alan adının DNS kaydı bu sunucuyu göstermiyor olabilir.", href: `/domains/${domain.id}?tab=ssl`, action: "Sertifikayı yenile" })),
  ];
}

export default function DashboardPage() {
  const { domains, domainsError, user, serverIp } = useShell();
  const isAdmin = user?.role === "admin";
  const canCreateDomain = isAdmin || (!user?.member && user?.rights?.domain_create === true);
  const { on: simple } = useSimpleMenu();
  const { history, latest, error } = useMetricsHistory("30m", isAdmin);

  const disk = latest?.disk, full = disk ? percentOf(disk.usedBytes, disk.totalBytes) : null;
  const alerts: Alert[] = domains ? siteAlerts(domains) : [];
  // Yüzde küçük diskte erken, büyük diskte geç uyarır; boş alan da ayrıca bakılır.
  if (isAdmin && disk && full !== null && (full >= 90 || disk.availableBytes < 5 * GIB)) {
    alerts.unshift({ key: "disk", tone: full >= 95 || disk.availableBytes < 2 * GIB ? "err" : "warn", title: `Sunucu diskinde ${formatBytes(disk.availableBytes)} boş yer kaldı`, text: `Disk ${percentText(full)} dolu. Disk dolarsa siteler, posta ve veritabanları durur.`, href: "/server", action: "Diski incele" });
  }

  return (
    <>
      <PageHeader
        title="Panel özeti"
        sub={isAdmin && serverIp ? <>Sunucu adresi <span className="sp-mono" translate="no">{serverIp}</span></> : undefined}
        actions={canCreateDomain && <Link className="sp-btn sp-btn--primary" href="/domains?new=1"><PlusIcon aria-hidden="true" />Alan adı ekle</Link>}
      />
      <div className="sp-stack">
        <PanelUpdateNotice />
        {domainsError && <Note tone="err">{domainsError}</Note>}
        <Alerts items={alerts} />
        {isAdmin && <FirstSteps simple={simple} />}
        {domains?.length === 0 && !isAdmin && (
          <Panel>
            <EmptyState
              icon={GlobeAltIcon}
              title="Henüz alan adınız yok"
              text={
                user?.member
                  ? "Hesap sahibi size bir site açtığında burada görünür."
                  : canCreateDomain
                    ? "İlk alan adınızı ekleyin; klasör, DNS bölgesi ve barındırma ayarları birlikte hazırlanır."
                    : "Hosting sağlayıcınız size bir alan adı bağladığında burada görünür."
              }
              action={
                canCreateDomain ? (
                  <Link className="sp-btn sp-btn--primary" href="/domains?new=1">
                    <PlusIcon aria-hidden="true" />
                    Alan adı ekle
                  </Link>
                ) : undefined
              }
            />
          </Panel>
        )}
        <div className="sp-grid-2">
          <div className="sp-stack">
            {domains && domains.length > 0 && <SiteSummary domains={domains} />}
            {isAdmin && <Uptime />}
          </div>
          <div className="sp-stack">
            <NoticePanel />
            <RecentTasks />
            {user && !user.member && user.role !== "admin" && <PlanUsage />}
          </div>
        </div>
        {isAdmin && (
          <>
            {error && <Note tone="warn">{error}</Note>}
            <ResourceCharts history={history} latest={latest} range="30m" onRangeChange={() => undefined} compact />
          </>
        )}
      </div>
    </>
  );
}

function Alerts({ items }: { items: Alert[] }) {
  if (items.length === 0) return null;
  return (
    <Panel>
      <PanelHead title="Dikkat isteyenler" note={`${items.length} uyarı`} />
      <PanelBody flush>
        <ul className="sp-feed">
          {items.slice(0, 6).map((item) => (
            <li key={item.key} className="sp-feed-item" data-tone={item.tone}>
              <ExclamationTriangleIcon aria-hidden="true" />
              <div style={{ flex: 1 }}><div className="sp-feed-title">{item.title}</div><div className="sp-feed-text">{item.text}</div></div>
              {item.href && <Link className="sp-btn sp-btn--secondary sp-btn--sm" href={item.href}>{item.action}</Link>}
            </li>
          ))}
        </ul>
      </PanelBody>
      {items.length > 6 && <PanelBody><Link className="sp-link" href="/domains">Kalan {items.length - 6} uyarıyı alan adları listesinde görün</Link></PanelBody>}
    </Panel>
  );
}

/** Kurulum adımları gerçek durumdan okunur. Hepsi bitince veya atlanınca kart kalkar. */
function FirstSteps({ simple }: { simple: boolean }) {
  const data = useResource(readOnboarding);
  const { busy, run } = useAction();
  if (!data.data || data.data.complete) return null;
  // Kişisel görünümde müşteri ve paket adımı istenmez.
  const steps = data.data.steps.filter((step) => !simple || (step.key !== "plan" && step.key !== "customer")), left = steps.filter((step) => !step.done && !step.skipped);
  if (left.length === 0) return null;
  return (
    <Panel>
      <PanelHead title="Sunucuyu kullanıma hazırlayın" note={`${steps.length} adımdan ${steps.length - left.length} tanesi tamam`} />
      <PanelBody flush>
        <ol className="sp-rule-list">
          {left.map((step) => {
            const item = ONBOARDING[step.key];
            return (
              <li className="sp-rule" key={step.key}>
                <div className="sp-rule-text"><strong>{item.title}</strong><div className="sp-hint">{item.text}</div></div>
                <div className="sp-row">
                  <Link className="sp-btn sp-btn--secondary sp-btn--sm" href={item.href}>{item.action}</Link>
                  <Button size="sm" variant="ghost" loading={busy === step.key} aria-label={`${item.title}: adımı atla`} onClick={() => void run(() => skipStep(step.key, true), undefined, step.key).then(data.reload)}>Atla</Button>
                </div>
              </li>
            );
          })}
        </ol>
      </PanelBody>
    </Panel>
  );
}

function SiteSummary({ domains }: { domains: Domain[] }) {
  const pending = domains.map((domain) => ({ domain, step: pendingStep(domain) })).filter((item): item is { domain: Domain; step: NonNullable<ReturnType<typeof pendingStep>> } => item.step !== null);
  const live = domains.filter((domain) => domain.nginx_deployed && !domain.publish_paused).length, paused = domains.filter((domain) => domain.publish_paused).length;
  return (
    <Panel>
      <PanelHead title="Alan adları" note={`${domains.length} alan adı, ${live} yayında${paused ? `, ${paused} durduruldu` : ""}`} actions={<Link className="sp-link" href="/domains">Tümünü gör</Link>} />
      <PanelBody flush>
        {pending.length === 0 ? (
          <div className="sp-row" style={{ padding: "12px 16px" }}><Badge tone="ok" icon={CheckCircleIcon}>Hazır</Badge><span className="sp-hint">Bütün alan adlarının yayını ve sertifikası tamam.</span></div>
        ) : (
          <ul className="sp-rule-list" aria-label="Kurulumu tamamlanmayan alan adları">
            {pending.slice(0, 6).map(({ domain, step }) => (
              <li className="sp-rule" key={domain.id}>
                <div className="sp-rule-text"><Link className="sp-link" href={`/domains/${domain.id}`} translate="no">{domain.domain_name}</Link><div className="sp-hint">{step.reason}</div></div>
                <Link className="sp-btn sp-btn--secondary sp-btn--sm" href={`/domains/${domain.id}?tab=${step.tab}`} aria-label={`${domain.domain_name}: ${step.action}`}>{step.action}</Link>
              </li>
            ))}
          </ul>
        )}
      </PanelBody>
      {pending.length > 6 && <PanelBody><Link className="sp-link" href="/domains?durum=pending">Bekleyen {pending.length - 6} alan adı daha</Link></PanelBody>}
    </Panel>
  );
}

function RecentTasks() {
  const data = useResource(listTasks, 10_000);
  return (
    <Panel>
      <PanelHead title="Son işler" note={data.data?.running ? `${data.data.running} iş sürüyor` : undefined} />
      <PanelBody flush>
        <Loaded resource={data} bare rows={3}>
          {({ tasks }) => tasks.length === 0 ? <EmptyState title="Henüz iş yok" text="Yedek, geri yükleme, güncelleme ve taşıma işleri burada görünür." /> : <ul className="sp-feed">{tasks.slice(0, 6).map((task) => <TaskItem key={task.id} task={task} />)}</ul>}
        </Loaded>
      </PanelBody>
    </Panel>
  );
}

function NoticePanel() {
  const data = useResource(listNotices);
  const unread = data.data?.notices.filter((notice) => !notice.read_at) ?? [];
  const [open, setOpen] = useState(false);
  if (unread.length === 0) return null;
  return (
    <Panel>
      <PanelHead title="Okunmamış bildirimler" note={String(unread.length)} />
      <PanelBody flush>
        <ul className="sp-feed">
          {unread.slice(0, open ? 20 : 3).map((notice) => (
            <li key={notice.id} className="sp-feed-item" data-tone={notice.level === "info" ? "info" : notice.level === "warning" ? "warn" : "err"}>
              <ExclamationTriangleIcon aria-hidden="true" /><div><div className="sp-feed-title">{notice.title}</div>{notice.body && <div className="sp-feed-text">{notice.body}</div>}</div>
            </li>
          ))}
        </ul>
      </PanelBody>
      {unread.length > 3 && !open && <PanelBody><Button size="sm" onClick={() => setOpen(true)}>Tümünü göster</Button></PanelBody>}
    </Panel>
  );
}

/** Yalnız HetrixTools anahtarı bağlıysa görünür. */
function Uptime() {
  const data = useResource(api.uptimeMetrics), state = data.data;
  if (!state || state.status === "not_configured") return null;
  return (
    <Panel>
      <PanelHead title={<><SignalIcon aria-hidden="true" />Dış izleme</>} note="HetrixTools" actions={<Link className="sp-link" href="/server">Tümünü gör</Link>} />
      {state.status === "error" ? <PanelBody><Note tone="warn">HetrixTools yanıt vermedi: {state.message}</Note></PanelBody> : state.monitors.length === 0 ? <PanelBody><p className="sp-hint">HetrixTools hesabınızda monitör yok.</p></PanelBody> : (
        <PanelBody flush>
          <ul className="sp-rule-list">
            {state.monitors.slice(0, 5).map((monitor) => {
              const running = ["up", "online"].includes(monitor.uptime_status.toLowerCase());
              return <li className="sp-rule" key={monitor.id}><div className="sp-rule-text" translate="no">{monitor.name}<div className="sp-hint">{monitor.target}</div></div><Badge tone={running ? "ok" : "warn"}>{running ? "Çalışıyor" : "Yanıt yok"}</Badge></li>;
            })}
          </ul>
        </PanelBody>
      )}
    </Panel>
  );
}
