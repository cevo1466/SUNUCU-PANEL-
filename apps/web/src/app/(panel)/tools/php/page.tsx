"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRightIcon, MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { formatDate } from "@/lib/format";
import { matches } from "@/lib/search";
import { serverPhp, type PhpExtension, type PhpVersion } from "@/lib/server-php";
import { useAction, useResource } from "@/lib/useResource";
import { PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { TabPanel, Tabs } from "@/components/ui/Tabs";

const today = () => new Date().toISOString().slice(0, 10);
const support = (version: PhpVersion) =>
  !version.support ? { text: "Destek süresi bilinmiyor", tone: "neutral" as const } : version.support.security < today() ? { text: "Desteği bitti", tone: "err" as const } : version.support.bugfix < today() ? { text: "Yalnız güvenlik düzeltmesi", tone: "warn" as const } : { text: "Destekleniyor", tone: "ok" as const };

/** Sunucudaki PHP sürümleri ve eklentileri. Site bazlı ayarlar alan adı sayfasındadır. */
export default function PhpPage() {
  const data = useResource(serverPhp.read);
  const { busy, error, run } = useAction();
  const [active, setActive] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [closing, setClosing] = useState<{ version: PhpVersion; extension: PhpExtension } | null>(null);
  const change = async (key: string, work: () => Promise<unknown>, done: string) => { const ok = await run(work, done, key); await data.reload(); return ok; };
  return (
    <>
      <PageHeader title="PHP sürümleri ve eklentileri" breadcrumb={<><Link href="/tools">Araçlar ve ayarlar</Link><ChevronRightIcon aria-hidden="true" /><span>PHP</span></>} />
      <Loaded resource={data} rows={8}>
        {({ versions, default: standard }) => {
          const chosen = versions.find((item) => item.name === active) ?? versions.find((item) => item.name === standard) ?? versions[0];
          const shown = chosen.extensions.filter((item) => matches(query, item.name));
          return (
            <div className="sp-stack">
              {error && <div role="alert"><Note tone="err">{error}</Note></div>}
              <Panel>
                <PanelHead title="Sürümler" />
                <PanelBody flush>
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead><tr><th>Sürüm</th><th>Destek</th><th>Güvenlik desteği</th><th className="sp-num">Site</th><th>Durum</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                      <tbody>
                        {versions.map((version) => (
                          <tr key={version.id}>
                            <td><strong>PHP {version.name}</strong> <span className="sp-hint">{version.full}</span> {version.name === standard && <Badge tone="info">Varsayılan</Badge>}</td>
                            <td data-label="Destek"><Badge tone={support(version).tone}>{support(version).text}</Badge></td>
                            <td data-label="Güvenlik desteği">{version.support ? `${formatDate(version.support.security)} tarihine kadar` : "Bilinmiyor"}</td>
                            <td data-label="Site" className="sp-num">{version.sites.length}</td>
                            <td data-label="Durum">{version.enabled ? <Badge tone="ok">Açık</Badge> : <Badge>Kapalı</Badge>}</td>
                            <td className="sp-cell-actions">
                              <Button size="sm" loading={busy === version.name} disabled={version.enabled && (version.name === standard || version.sites.length > 0)} title={version.enabled && version.sites.length > 0 ? "Kullanan site varken kapatılamaz" : version.enabled && version.name === standard ? "Varsayılan sürüm kapatılamaz" : undefined}
                                onClick={() => void change(version.name, () => serverPhp.version(version.name, !version.enabled), version.enabled ? `PHP ${version.name} kapatıldı` : `PHP ${version.name} açıldı`)}>{version.enabled ? "Kapat" : "Aç"}</Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </PanelBody>
              </Panel>
              <Panel>
                <Tabs label="PHP sürümü" tabs={versions.map((version) => ({ id: version.name, label: `PHP ${version.name} eklentileri` }))} active={chosen.name} onChange={setActive} />
                <TabPanel id={chosen.name} active>
                  <PanelBody>
                    <div className="sp-toolbar">
                      <div className="sp-toolbar-search"><MagnifyingGlassIcon aria-hidden="true" /><input className="sp-input" type="search" aria-label="Eklenti ara" placeholder="Eklenti ara" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
                      <span className="sp-toolbar-end">{chosen.extensions.filter((item) => item.enabled).length} eklenti açık</span>
                    </div>
                  </PanelBody>
                  <PanelBody flush>
                    {shown.length === 0 ? <EmptyState title="Bu adla eklenti yok" /> : (
                      <ul className="sp-rule-list">
                        {shown.map((extension) => {
                          const key = `${chosen.name}/${extension.name}`;
                          return (
                            <li className="sp-rule" key={extension.name}>
                              <div className="sp-rule-text">
                                <strong className="sp-mono" translate="no">{extension.name}</strong> {extension.enabled ? <Badge tone="ok">Açık</Badge> : <Badge>{extension.installed ? "Kapalı" : "Kurulu değil"}</Badge>}
                                {extension.needed_by.length > 0 && <div className="sp-hint">Kullanan eklentiler: {extension.needed_by.join(", ")}</div>}
                              </div>
                              {extension.locked ? <span className="sp-hint">Panel için gerekli</span> : (
                                <Button size="sm" loading={busy === key} disabled={busy !== null} aria-label={`${extension.name} eklentisini ${extension.enabled ? "kapat" : "aç"}`} onClick={() => (extension.enabled && chosen.sites.length > 0 ? setClosing({ version: chosen, extension }) : void change(key, () => serverPhp.extension(chosen.name, extension.name, !extension.enabled), extension.enabled ? `${extension.name} kapatıldı` : `${extension.name} açıldı`))}>
                                  {extension.enabled ? "Kapat" : extension.installed ? "Aç" : "Kur ve aç"}
                                </Button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </PanelBody>
                  <PanelBody><p className="sp-hint">PHP içinde yerleşik gelenler: <span translate="no">{chosen.builtin.join(", ")}</span></p></PanelBody>
                </TabPanel>
              </Panel>
            </div>
          );
        }}
      </Loaded>
      {closing && <ConfirmDialog open onClose={() => setClosing(null)} title={`${closing.extension.name} kapatılsın mı?`} confirmLabel="Eklentiyi kapat" description={`PHP ${closing.version.name} kullanan ${closing.version.sites.length} site bu eklentisiz çalışır. Eklentiyi kullanan site hata verirse buradan yeniden açabilirsiniz.`}
        onConfirm={async () => { await change(`${closing.version.name}/${closing.extension.name}`, () => serverPhp.extension(closing.version.name, closing.extension.name, false), `${closing.extension.name} kapatıldı`); setClosing(null); }} />}
    </>
  );
}
