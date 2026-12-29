"use client";

import { useState } from "react";
import Link from "next/link";
import { ArchiveBoxIcon, MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { api, type Domain } from "@/lib/api";
import { backups, describePolicy, type OverviewScope } from "@/lib/backups";
import { formatBytes, formatDateTime, formatDuration, percentOf, thresholdOf } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { verifyBadge } from "@/components/features/BackupManager";
import { Badge, EmptyState, Meter, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody } from "@/components/ui/Panel";

const kindOf = (scope: string) => (scope === "_panel" ? "panel" : scope.startsWith("_app-") ? "app" : "site");
const nameOf = (scope: string) => (scope === "_panel" ? "Panel hesapları ve ayarları" : scope.replace(/^_app-/, ""));
/** Dikkat isteyen: yedeği hiç olmayan, son denemesi başarısız olan veya doğrulanamayan. */
const needsWork = (item: OverviewScope) => item.count === 0 || item.last_status === "failed" || item.verify_status === "failed";

/** Bütün yedeklerin durumu: neyin yedeği yok, sıradaki tura yer var mı, geri yükleme ne kadar sürer. */
export function BackupOverviewPanel({ domains }: { domains: Domain[] }) {
  const data = useResource(backups.overview, 60_000);
  const { busy, run } = useAction();
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState(false);
  const rows = (data.data?.scopes ?? []).filter((item) => (!only || needsWork(item)) && nameOf(item.scope).toLocaleLowerCase("tr").includes(query.trim().toLocaleLowerCase("tr")));
  const pages = usePages(rows, 25, `${query}${only}`);
  const attention = data.data?.scopes.filter(needsWork).length ?? 0;
  return (
    <Loaded resource={data} rows={6}>
      {({ disk }) => {
        const used = disk.total_bytes !== null && disk.free_bytes !== null ? disk.total_bytes - disk.free_bytes : null;
        return (
          <div className="sp-stack">
            {disk.enough === false && <Note tone="err">Sıradaki yedek turu için yeterli boş alan yok: yaklaşık {formatBytes(disk.next_run_bytes)} gerekiyor, {formatBytes(disk.free_bytes ?? 0)} boş. Saklanacak sürüm sayısını azaltın veya eski yedekleri silin.</Note>}
            <dl className="sp-figures">
              <div><dt>Yedeklerin boyutu</dt><dd>{formatBytes(disk.used_bytes)}</dd></div>
              <div><dt>Boş disk</dt><dd>{disk.free_bytes === null ? "Ölçülemedi" : formatBytes(disk.free_bytes)}</dd></div>
              <div><dt>Sıradaki tur (tahmin)</dt><dd>{formatBytes(disk.next_run_bytes)}</dd></div>
              <div><dt>İlgi isteyen</dt><dd>{attention}</dd></div>
            </dl>
            {used !== null && <Meter label="Yedek diski" percent={percentOf(used, disk.total_bytes)} valueText={`${formatBytes(used)} / ${formatBytes(disk.total_bytes!)}`} threshold={thresholdOf(percentOf(used, disk.total_bytes))} />}
            <Panel>
              <PanelBody flush>
                <div className="sp-toolbar" style={{ padding: "12px 16px" }}>
                  <label className="sp-toolbar-search"><MagnifyingGlassIcon aria-hidden="true" /><span className="sp-visually-hidden">Yedeklerde ara</span><input className="sp-input" type="search" placeholder="Site veya uygulama ara" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
                  <label className="sp-check"><input type="checkbox" checked={only} onChange={(event) => setOnly(event.target.checked)} /><span>Yalnız ilgi isteyenler</span></label>
                  <span className="sp-toolbar-end sp-hint" role="status">{rows.length} kayıt</span>
                </div>
                {rows.length === 0 ? <EmptyState icon={ArchiveBoxIcon} title={only || query ? "Eşleşen kayıt yok" : "Yedeklenecek bir şey yok"} text={only || query ? "Aramayı veya süzgeci değiştirin." : "Alan adı eklediğinizde yedekleri burada görünür."} /> : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead><tr><th>Ne</th><th>Son başarılı yedek</th><th>Durum</th><th className="sp-num">Sürüm</th><th className="sp-num">Boyut</th><th>Plan</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                      <tbody>
                        {pages.items.map((item) => {
                          const kind = kindOf(item.scope), domain = kind === "site" ? domains.find((entry) => entry.domain_name === item.scope) : undefined, badge = verifyBadge(item);
                          return (
                            <tr key={item.scope}>
                              <td style={{ overflowWrap: "anywhere" }}>{domain ? <Link className="sp-link" href={`/domains/${domain.id}?tab=backups`} translate="no">{item.scope}</Link> : <span translate={kind === "panel" ? undefined : "no"}>{nameOf(item.scope)}</span>} {kind === "app" && <Badge tone="info">Uygulama</Badge>}</td>
                              <td data-label="Son yedek">{item.last_ok_at ? formatDateTime(item.last_ok_at) : "Hiç alınmadı"}</td>
                              <td data-label="Durum"><div className="sp-row" style={{ gap: 6 }}>{item.last_status === "failed" && <Badge tone="err">Son deneme başarısız</Badge>}{item.count > 0 ? <Badge tone={badge.tone}>{badge.text}</Badge> : <Badge tone="warn">Yedek yok</Badge>}</div>{item.verify_ms !== null && <div className="sp-hint">Deneme geri yüklemesi {item.verify_ms < 1000 ? "1 saniyeden kısa" : formatDuration(item.verify_ms / 1000)} sürdü</div>}</td>
                              <td data-label="Sürüm" className="sp-num">{item.count}</td>
                              <td data-label="Boyut" className="sp-num">{formatBytes(item.bytes)}</td>
                              <td data-label="Plan">{describePolicy(item.policy)}</td>
                              <td className="sp-cell-actions">{domain && <Button size="sm" loading={busy === item.scope} disabled={busy !== null} aria-label={`${item.scope} için yedek al`} onClick={() => void run(() => api.createBackup(domain.id), (result) => (result.complete ? "Yedek alındı" : `Yedek eksik alındı: ${result.warnings.join(" · ")}`), item.scope).then(data.reload)}>Yedek al</Button>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                <Pager {...pages} />
              </PanelBody>
            </Panel>
          </div>
        );
      }}
    </Loaded>
  );
}
