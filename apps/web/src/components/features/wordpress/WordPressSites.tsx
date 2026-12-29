"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { ArrowPathIcon, MagnifyingGlassIcon, PencilSquareIcon, PlusIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { matches } from "@/lib/search";
import { useAction, useResource } from "@/lib/useResource";
import { JOB_LABEL, siteName, updateCount, wp, type WpSite } from "@/lib/wordpress";
import { taskStarted } from "@/components/layout/Feeds";
import { Badge, EmptyState, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";
import { InstallWordPress } from "./InstallWordPress";

const BULK = { refresh: "Yeniden denetle", update: "Hepsini güncelle", maintenance_on: "Bakım kipini aç", maintenance_off: "Bakım kipini kapat" } as const;

export function HealthBadge({ site }: { site: WpSite }) {
  if (site.unsupported_reason) return <Badge>Yönetilemiyor</Badge>;
  const worst = site.health.find((item) => item.level === "err") ?? site.health.find((item) => item.level === "warn") ?? site.health[0];
  if (!worst) return <Badge tone="ok">Sağlıklı</Badge>;
  const label = worst.level === "err" ? "Sorun var" : worst.level === "warn" ? "Uyarı var" : "Bilinmiyor";
  return <Badge tone={worst.level === "err" ? "err" : worst.level === "warn" ? "warn" : "neutral"}>{label}</Badge>;
}

/** WordPress kurulumları. `domain` verilirse yalnız o alan adınınkiler. */
export function WordPressSites({ domain }: { domain?: Domain }) {
  const data = useResource(useCallback(() => wp.sites(), []), 30_000);
  const { busy, run } = useAction();
  const toast = useToast();
  const [installing, setInstalling] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [confirming, setConfirming] = useState<keyof typeof BULK | null>(null);
  const all = (data.data?.sites ?? []).filter((site) => !domain || site.domain_id === domain.id);
  const rows = all.filter((site) => matches(query, siteName(site), site.inventory.title));
  const pages = usePages(rows, 25, query);
  const selectable = pages.items.filter((site) => !site.unsupported_reason);

  async function discover() {
    const result = await run(() => wp.discover(domain?.id), undefined, "discover");
    if (!result) return;
    if (result.errors.length) toast.error("Bazı siteler taranamadı", result.errors.map((item) => `${item.domain}: ${item.error}`).join(" "));
    else toast.ok(result.sites.length ? `${result.sites.length} WordPress bulundu` : "WordPress bulunamadı");
    await data.reload();
  }
  async function bulk(action: keyof typeof BULK) {
    const result = await run(() => wp.bulk([...picked], action), undefined, "bulk");
    if (!result) return;
    const failed = result.results.filter((item) => !item.ok);
    if (failed.length) toast.error(`${failed.length} sitede yapılamadı`, failed.map((item) => `${item.domain ?? item.site_id}: ${item.error}`).join(" "));
    else toast.ok(action === "update" ? "Güncellemeler sıraya alındı" : "İşlem tamamlandı", action === "update" ? "Her site önce kendi kopyasında denenir." : undefined);
    setPicked(new Set());
    taskStarted();
    await data.reload();
  }

  return (
    <div className="sp-stack">
      <Panel>
        <PanelHead
          title={domain ? "WordPress kurulumları" : "Siteler"}
          note={data.data ? `${all.length} kurulum` : undefined}
          actions={
            <>
              <Button size="sm" loading={busy === "discover"} onClick={() => void discover()}><ArrowPathIcon aria-hidden="true" />Kurulumları tara</Button>
              <Button size="sm" onClick={() => setInstalling(true)}><PlusIcon aria-hidden="true" />WordPress kur</Button>
            </>
          }
        />
        <PanelBody flush>
          <Loaded resource={data} rows={4} bare>
            {() =>
              all.length === 0 ? (
                <EmptyState icon={PencilSquareIcon} title="WordPress kurulumu yok" text="Var olan kurulumları tarayın ya da yeni bir WordPress kurun." />
              ) : (
                <>
                  {!domain && all.length > 5 && (
                    <div className="sp-toolbar" style={{ padding: "12px 16px" }}>
                      <div className="sp-toolbar-search">
                        <MagnifyingGlassIcon aria-hidden="true" />
                        <input className="sp-input" type="search" placeholder="Site ara" aria-label="Site ara" value={query} onChange={(event) => setQuery(event.target.value)} />
                      </div>
                      <span className="sp-toolbar-end" role="status">{rows.length} site</span>
                    </div>
                  )}
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead>
                        <tr>
                          {!domain && <th style={{ width: 40 }}><input type="checkbox" aria-label="Görünen sitelerin hepsini seç" checked={selectable.length > 0 && selectable.every((site) => picked.has(site.id))} onChange={(event) => setPicked(event.target.checked ? new Set(selectable.map((site) => site.id)) : new Set())} /></th>}
                          <th>Site</th><th>Sürüm</th><th>Durum</th><th>Güncelleme</th><th>Son denetim</th><th className="sp-cell-actions">İşlem</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pages.items.map((site) => {
                          const updates = updateCount(site);
                          return (
                            <tr key={site.id}>
                              {!domain && <td><input type="checkbox" aria-label={`${siteName(site)} seç`} disabled={Boolean(site.unsupported_reason)} checked={picked.has(site.id)} onChange={(event) => setPicked((current) => { const next = new Set(current); if (event.target.checked) next.add(site.id); else next.delete(site.id); return next; })} /></td>}
                              <td data-label="Site">
                                <Link className="sp-link" href={`/wordpress/${site.id}`} translate="no">{siteName(site)}</Link>
                                {site.inventory.title && <div className="sp-hint" translate="no">{site.inventory.title}</div>}
                                {site.staging_of !== null && <Badge tone="info">Deneme kopyası</Badge>}
                              </td>
                              <td data-label="Sürüm">{site.inventory.version ?? "Bilinmiyor"}</td>
                              <td data-label="Durum">{site.running ? <Badge tone="info">{JOB_LABEL[site.running.kind as "update"]} sürüyor</Badge> : <HealthBadge site={site} />}</td>
                              <td data-label="Güncelleme">{site.unsupported_reason || !site.checked_at ? "Bilinmiyor" : updates ? <Badge tone="warn">{updates} güncelleme</Badge> : <Badge tone="ok">Güncel</Badge>}</td>
                              <td data-label="Son denetim">{site.checked_at ? formatDateTime(site.checked_at) : "Denetlenmedi"}</td>
                              <td className="sp-cell-actions"><Link className="sp-btn sp-btn--secondary sp-btn--sm" href={`/wordpress/${site.id}`}>Yönet</Link></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )
            }
          </Loaded>
        </PanelBody>
        {picked.size > 0 && (
          <PanelFoot>
            <div className="sp-row">
              <span role="status">{picked.size} site seçili</span>
              {(Object.keys(BULK) as Array<keyof typeof BULK>).map((action) => (
                <Button key={action} size="sm" disabled={busy !== null} onClick={() => (action === "refresh" ? void bulk(action) : setConfirming(action))}>{BULK[action]}</Button>
              ))}
            </div>
          </PanelFoot>
        )}
      </Panel>
      <Pager {...pages} />
      {domain && all.some((site) => site.unsupported_reason) && <Note tone="warn">{all.find((site) => site.unsupported_reason)!.unsupported_reason}</Note>}
      <InstallWordPress open={installing} domain={domain} onClose={() => setInstalling(false)} onInstalled={() => void discover()} />
      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        destructive={confirming === "maintenance_on"}
        title={`${picked.size} site: ${confirming ? BULK[confirming].toLocaleLowerCase("tr") : ""}`}
        confirmLabel={confirming ? BULK[confirming] : ""}
        description={
          confirming === "update"
            ? "Her site için yedek alınır, güncelleme önce kapalı bir kopyada denenir. Kopyada sorun çıkarsa canlı site değişmez."
            : confirming === "maintenance_on"
              ? "Ziyaretçiler bu sitelerde bakım sayfası görür. Mağaza ve formlar da kapanır."
              : "Siteler yeniden ziyaretçiye açılır."
        }
        onConfirm={async () => { if (confirming) await bulk(confirming); }}
      />
    </div>
  );
}
