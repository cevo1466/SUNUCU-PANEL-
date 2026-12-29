"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowPathIcon, ArrowTopRightOnSquareIcon, ChevronRightIcon } from "@heroicons/react/24/outline";
import { formatBytes, formatDateTime } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { openAdmin, pendingUpdates, siteName, updateCount, wp, type WpJob, type WpSite } from "@/lib/wordpress";
import { JobCard } from "@/components/features/wordpress/JobCard";
import { StagingPanel } from "@/components/features/wordpress/Staging";
import { HealthBadge } from "@/components/features/wordpress/WordPressSites";
import { PageHeader } from "@/components/layout/AppShell";
import { taskStarted } from "@/components/layout/Feeds";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/Panel";
import { SaveBar } from "@/components/ui/SaveBar";
import { Tabs, TabPanel } from "@/components/ui/Tabs";

type Tab = "overview" | "plugins" | "themes" | "staging" | "history";

export default function WordPressSitePage() {
  const id = Number(useParams<{ id: string }>().id);
  const data = useResource(useCallback(() => wp.site(id), [id]));
  const running = data.data?.jobs.some((job) => job.state === "running") ?? false;
  const { reload } = data;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => !document.hidden && void reload(), 3000);
    return () => window.clearInterval(timer);
  }, [running, reload]);
  return (
    <>
      <PageHeader
        title={data.data ? <span translate="no">{siteName(data.data.site)}</span> : "WordPress"}
        breadcrumb={<><Link href="/wordpress">WordPress Merkezi</Link><ChevronRightIcon aria-hidden="true" /><span translate="no">{data.data?.site.domain_name}</span></>}
        actions={data.data && !data.data.site.unsupported_reason && <Actions site={data.data.site} />}
      />
      <Loaded resource={data} rows={8}>{({ site, jobs }) => (site.unsupported_reason ? <Note tone="warn">{site.unsupported_reason}</Note> : <Workspace site={site} jobs={jobs} reload={reload} />)}</Loaded>
    </>
  );
}

function Actions({ site }: { site: WpSite }) {
  const { busy, run } = useAction();
  const admins = site.inventory.admins ?? [];
  const [admin, setAdmin] = useState(admins[0]?.id ?? 0);
  if (!admins.length) return null;
  return (
    <>
      {admins.length > 1 && (
        <select className="sp-select" style={{ width: "auto" }} aria-label="Yönetici hesabı" value={admin} onChange={(event) => setAdmin(Number(event.target.value))}>
          {admins.map((item) => <option key={item.id} value={item.id} translate="no">{item.login}</option>)}
        </select>
      )}
      <Button variant="primary" loading={busy !== null} onClick={() => void run(() => openAdmin(site.id, admin))}>
        <ArrowTopRightOnSquareIcon aria-hidden="true" />
        WordPress&apos;e gir
      </Button>
    </>
  );
}

function Workspace({ site, jobs, reload }: { site: WpSite; jobs: WpJob[]; reload: () => Promise<void> }) {
  const [tab, setTab] = useState<Tab>("overview");
  const { busy, run } = useAction();
  const running = jobs.find((job) => job.state === "running");
  const latest = running ?? (jobs[0]?.state === "review" ? jobs[0] : undefined);
  const due = pendingUpdates(site);
  const locked = busy !== null || Boolean(running);
  const act = async (key: string, work: () => Promise<unknown>, done?: string) => {
    if ((await run(work, done, key)) === undefined) return;
    taskStarted();
    await reload();
  };
  return (
    <div className="sp-stack">
      {site.health.map((item) => <Note key={item.message} tone={item.level === "err" ? "err" : item.level === "warn" ? "warn" : "info"}>{item.message}</Note>)}
      {latest && <JobCard job={latest} site={site} onChange={reload} />}
      <Panel>
        <Tabs
          label="WordPress yönetimi"
          active={tab}
          onChange={setTab}
          tabs={[
            { id: "overview", label: "Genel bakış" },
            { id: "plugins", label: "Eklentiler", count: site.inventory.plugins?.length },
            { id: "themes", label: "Temalar", count: site.inventory.themes?.length },
            { id: "staging", label: site.staging_of === null ? "Kopya ve deneme" : "Canlıya aktar" },
            { id: "history", label: "Geçmiş", count: jobs.length },
          ]}
        />
        <TabPanel id="overview" active={tab === "overview"}>
          <PanelBody>
            <div className="sp-stack">
              <dl className="sp-facts">
                <div><dt>Adres</dt><dd>{site.inventory.url ? <a className="sp-link" href={site.inventory.url} target="_blank" rel="noreferrer noopener" translate="no">{site.inventory.url}</a> : "Bilinmiyor"}</dd></div>
                <div><dt>Durum</dt><dd><HealthBadge site={site} /></dd></div>
                <div><dt>WordPress</dt><dd>{site.inventory.version ?? "Bilinmiyor"}{site.inventory.core_update && <> <Badge tone="warn">{site.inventory.core_update} hazır</Badge></>}</dd></div>
                <div><dt>PHP</dt><dd>{site.inventory.php ?? "Bilinmiyor"}</dd></div>
                <div><dt>Veritabanı</dt><dd>{site.inventory.db_bytes === undefined ? "Bilinmiyor" : formatBytes(site.inventory.db_bytes)}</dd></div>
                <div><dt>Son denetim</dt><dd>{site.checked_at ? formatDateTime(site.checked_at) : "Denetlenmedi"}</dd></div>
              </dl>
              <div className="sp-row">
                <Button loading={busy === "refresh"} disabled={locked} onClick={() => void act("refresh", () => wp.refresh(site.id), "Site yeniden denetlendi")}><ArrowPathIcon aria-hidden="true" />Yeniden denetle</Button>
                <Button loading={busy === "maintenance"} disabled={locked} onClick={() => void act("maintenance", () => wp.maintenance(site.id, !site.inventory.maintenance), site.inventory.maintenance ? "Site ziyaretçiye açıldı" : "Bakım kipi açıldı")}>{site.inventory.maintenance ? "Bakım kipini kapat" : "Bakım kipini aç"}</Button>
              </div>
            </div>
          </PanelBody>
        </TabPanel>
        <TabPanel id="plugins" active={tab === "plugins"}><Components kind="plugin" site={site} locked={locked} act={act} /></TabPanel>
        <TabPanel id="themes" active={tab === "themes"}><Components kind="theme" site={site} locked={locked} act={act} /></TabPanel>
        <TabPanel id="staging" active={tab === "staging"}><PanelBody><StagingPanel site={site} locked={locked} onStarted={reload} /></PanelBody></TabPanel>
        <TabPanel id="history" active={tab === "history"}>
          <PanelBody>
            <div className="sp-stack">{jobs.length ? jobs.map((job) => <JobCard key={job.id} job={job} site={site} onChange={reload} compact />) : <p className="sp-hint">Bu sitede henüz güncelleme, kopyalama veya aktarma yapılmadı.</p>}</div>
          </PanelBody>
        </TabPanel>
      </Panel>
      {tab === "overview" && (
        <>
          <Panel>
            <PanelHead title="Güncellemeler" note={updateCount(site) ? `${updateCount(site)} güncelleme bekliyor` : undefined} />
            <PanelBody>
              {updateCount(site) === 0 ? (
                <p className="sp-hint">{site.checked_at ? "WordPress, eklentiler ve temalar güncel." : "Önce siteyi denetleyin."}</p>
              ) : (
                <div className="sp-stack">
                  <ul className="sp-plain">
                    {due.core && <li>WordPress {site.inventory.version} → {site.inventory.core_update}</li>}
                    {[...due.plugins, ...due.themes].map((item) => <li key={item.slug}><span translate="no">{item.name}</span> {item.version} → {item.update}</li>)}
                  </ul>
                  <p className="sp-hint">Yedek alınır, güncelleme e-postası ve dış bağlantısı kapalı bir kopyada denenir. Kopyada sorun çıkarsa canlı site değişmez.</p>
                  <div><Button variant="primary" loading={busy === "update"} disabled={locked} onClick={() => void act("update", () => wp.update(site.id, { core: due.core, plugins: due.plugins.map((item) => item.file), themes: due.themes.map((item) => item.slug) }), "Güvenli güncelleme başladı")}>Hepsini güvenle güncelle</Button></div>
                </div>
              )}
            </PanelBody>
          </Panel>
          <AutoUpdateForm key={JSON.stringify(site.auto_update)} site={site} onSaved={reload} />
        </>
      )}
    </div>
  );
}

function Components({ kind, site, locked, act }: { kind: "plugin" | "theme"; site: WpSite; locked: boolean; act: (key: string, work: () => Promise<unknown>, done?: string) => Promise<void> }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<{ slug: string; name: string } | null>(null);
  const items = kind === "plugin" ? (site.inventory.plugins ?? []).map((item) => ({ ...item, key: item.file, parent: false })) : (site.inventory.themes ?? []).map((item) => ({ ...item, key: item.slug, requires_php: null }));
  const change = (slug: string, action: "activate" | "deactivate" | "delete") => (kind === "plugin" ? wp.plugin(site.id, slug, action) : wp.theme(site.id, slug, action as "activate" | "delete"));
  return (
    <>
      <PanelBody flush>
        {items.length === 0 ? (
          <p className="sp-hint" style={{ padding: 16 }}>{site.checked_at ? "Kayıt yok." : "Önce siteyi denetleyin."}</p>
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead><tr><th style={{ width: 40 }}><span className="sp-visually-hidden">Seç</span></th><th>Ad</th><th>Sürüm</th><th>Durum</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.key}>
                    <td>{item.update && item.package && <input type="checkbox" aria-label={`${item.name} güncellemesini seç`} checked={picked.has(item.key)} onChange={(event) => setPicked((current) => { const next = new Set(current); if (event.target.checked) next.add(item.key); else next.delete(item.key); return next; })} />}</td>
                    <td data-label="Ad" translate="no">{item.name}</td>
                    <td data-label="Sürüm">{item.version}{item.update && <> <Badge tone="warn">{item.update} hazır</Badge></>}{item.update && !item.package && <div className="sp-hint">Lisanslı; güncellemesini WordPress içinden yapın.</div>}</td>
                    <td data-label="Durum">{item.active ? <Badge tone="ok">Etkin</Badge> : item.parent ? <Badge tone="info">Üst tema</Badge> : <Badge>Kapalı</Badge>}</td>
                    <td className="sp-cell-actions">
                      <div className="sp-row-actions">
                        {(kind === "plugin" || !item.active) && <Button size="sm" variant="ghost" disabled={locked} onClick={() => void act(item.key, () => change(item.slug, item.active ? "deactivate" : "activate"), `${item.name} ${item.active ? "kapatıldı" : "etkinleştirildi"}`)}>{item.active ? "Kapat" : "Etkinleştir"}</Button>}
                        {!item.active && !item.parent && <Button size="sm" variant="ghost" disabled={locked} onClick={() => setRemoving(item)}>Sil</Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
      {picked.size > 0 && (
        <PanelFoot>
          <Button variant="primary" size="sm" disabled={locked} onClick={() => void act("update", () => wp.update(site.id, { core: false, plugins: kind === "plugin" ? [...picked] : [], themes: kind === "theme" ? [...picked] : [] }), "Güvenli güncelleme başladı").then(() => setPicked(new Set()))}>Seçilen {picked.size} güncellemeyi yap</Button>
        </PanelFoot>
      )}
      <ConfirmDialog open={removing !== null} onClose={() => setRemoving(null)} title={`${removing?.name} silinsin mi?`} confirmLabel={kind === "plugin" ? "Eklentiyi sil" : "Temayı sil"} description={kind === "plugin" ? "Eklentinin dosyaları silinir; bazı eklentiler kendi verisini de temizler. Gerekirse yedekten geri yükleyebilirsiniz." : "Temanın dosyaları silinir. Gerekirse yedekten geri yükleyebilirsiniz."} onConfirm={async () => { if (removing) await act(removing.slug, () => change(removing.slug, "delete"), `${removing.name} silindi`); }} />
    </>
  );
}

function AutoUpdateForm({ site, onSaved }: { site: WpSite; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [form, setForm] = useState(site.auto_update);
  const names = site.inventory.plugins ?? [];
  return (
    <Panel>
      <PanelHead title="Otomatik güncelleme" note="Her gece, aynı güvenli yolla" />
      <PanelBody>
        <div className="sp-stack">
          <Field label="WordPress" className="sp-field--narrow">
            <select className="sp-select" value={form.core} onChange={(event) => setForm({ ...form, core: event.target.value as typeof form.core })}>
              <option value="off">Elle güncellenir</option>
              <option value="minor">Yalnız güvenlik ve bakım sürümleri</option>
              <option value="all">Bütün sürümler</option>
            </select>
          </Field>
          <label className="sp-check"><input type="checkbox" checked={form.plugins} onChange={(event) => setForm({ ...form, plugins: event.target.checked })} /><span>Eklentileri güncelle</span></label>
          <label className="sp-check"><input type="checkbox" checked={form.themes} onChange={(event) => setForm({ ...form, themes: event.target.checked })} /><span>Temaları güncelle</span></label>
          {form.plugins && names.length > 0 && (
            <fieldset className="sp-radio-group">
              <legend className="sp-label">Dışarıda bırakılan eklentiler</legend>
              {names.map((item) => (
                <label key={item.file} className="sp-check"><input type="checkbox" checked={form.exclude.includes(item.slug)} onChange={(event) => setForm({ ...form, exclude: event.target.checked ? [...form.exclude, item.slug] : form.exclude.filter((slug) => slug !== item.slug) })} /><span translate="no">{item.name}</span></label>
              ))}
            </fieldset>
          )}
          <SaveBar dirty={JSON.stringify(form) !== JSON.stringify(site.auto_update)} busy={busy !== null} error={error} onReset={() => setForm(site.auto_update)} onSave={async () => { if (await run(() => wp.autoUpdate(site.id, form), "Otomatik güncelleme ayarı kaydedildi")) await onSaved(); }} />
        </div>
      </PanelBody>
    </Panel>
  );
}
