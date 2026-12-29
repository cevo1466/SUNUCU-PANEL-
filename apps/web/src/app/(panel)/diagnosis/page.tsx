"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircleIcon, LifebuoyIcon } from "@heroicons/react/24/outline";
import { diagnosisCenter, runDiagnosis, SERVICE_LABEL, SYMPTOMS } from "@/lib/diagnosis";
import { formatDateTime } from "@/lib/format";
import { matches } from "@/lib/search";
import { useAction, useResource } from "@/lib/useResource";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { DomainGate } from "@/components/domain/DomainPicker";
import { Badge, EmptyState, Field } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

export default function DiagnosisPage() {
  const { domains, domain } = useShell();
  return (
    <>
      <PageHeader title="Teşhis Merkezi" sub="Belirtiyi seçin; panel ölçer, nedeni ve yapılacak işi söyler." />
      <DomainGate domains={domains}>{(list) => <Center key={domain?.id} initial={domain?.id ?? list[0].id} />}</DomainGate>
    </>
  );
}

function Center({ initial }: { initial: number }) {
  const router = useRouter();
  const { domains } = useShell();
  const data = useResource(diagnosisCenter, 60_000);
  const { busy, run } = useAction();
  const [site, setSite] = useState(initial);
  const [symptom, setSymptom] = useState<string>("site_down");
  const [query, setQuery] = useState("");
  const rows = (data.data?.domains ?? []).filter((item) => matches(query, item.domain_name));
  const pages = usePages(rows, 25, query);

  return (
    <div className="sp-stack">
      <Panel>
        <PanelHead title="Yeni teşhis" />
        <PanelBody>
          <div className="sp-form-grid" style={{ alignItems: "end" }}>
            <Field label="Alan adı">
              <select className="sp-select" value={site} onChange={(event) => setSite(Number(event.target.value))}>
                {domains!.map((item) => <option key={item.id} value={item.id} translate="no">{item.domain_name}</option>)}
              </select>
            </Field>
            <Field label="Belirti">
              <select className="sp-select" value={symptom} onChange={(event) => setSymptom(event.target.value)}>
                {SYMPTOMS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </select>
            </Field>
            <div>
              <Button variant="primary" loading={busy !== null} onClick={async () => { if (await run(() => runDiagnosis(site, symptom))) router.push(`/domains/${site}?tab=diagnosis`); }}>
                <LifebuoyIcon aria-hidden="true" />
                Teşhis et
              </Button>
            </div>
          </div>
          <p className="sp-hint" role="status">{busy ? "Site ölçülüyor. Genelde 5 ile 30 saniye sürer." : ""}</p>
        </PanelBody>
      </Panel>
      <Loaded resource={data} rows={6}>
        {({ incidents }) => {
          const open = incidents.filter((item) => !item.closed_at), closed = incidents.filter((item) => item.closed_at);
          return (
            <>
              <Panel>
                <PanelHead title="Açık olaylar" note={open.length ? `${open.length} olay` : undefined} />
                <PanelBody flush>
                  {open.length === 0 ? (
                    <EmptyState icon={CheckCircleIcon} title="Açık olay yok" text="Siteler her gün kendiliğinden kontrol edilir; sorun bulunursa burada görünür." />
                  ) : (
                    <div className="sp-table-wrap">
                      <table className="sp-table sp-table--stack">
                        <thead><tr><th>Olay</th><th>Alan adı</th><th>Önem</th><th>Son ölçüm</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                        <tbody>
                          {open.map((item) => (
                            <tr key={item.id}>
                              <td data-label="Olay">{item.title}</td>
                              <td data-label="Alan adı" translate="no">{item.domain_name}</td>
                              <td data-label="Önem"><Badge tone={item.severity === "critical" ? "err" : item.severity === "warning" ? "warn" : "info"}>{item.severity === "critical" ? "Kritik" : item.severity === "warning" ? "Uyarı" : "Bilgi"}</Badge></td>
                              <td data-label="Son ölçüm">{formatDateTime(item.last_at)}</td>
                              <td className="sp-cell-actions"><Link className="sp-btn sp-btn--secondary sp-btn--sm" href={`/domains/${item.domain_id}?tab=diagnosis`}>İncele</Link></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </PanelBody>
              </Panel>
              <Panel>
                <PanelHead title="Alan adları" actions={<input className="sp-input" type="search" aria-label="Alan adı ara" placeholder="Alan adı ara" value={query} onChange={(event) => setQuery(event.target.value)} />} />
                <PanelBody flush>
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead><tr><th>Alan adı</th><th>Son kontrol</th><th>Açık olay</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                      <tbody>
                        {pages.items.map((item) => {
                          const count = open.filter((incident) => incident.domain_id === item.id).length;
                          return (
                            <tr key={item.id}>
                              <td data-label="Alan adı" translate="no">{item.domain_name}</td>
                              <td data-label="Son kontrol">{item.checked_at ? formatDateTime(item.checked_at) : <span>Henüz ölçülmedi</span>}</td>
                              <td data-label="Açık olay">{count ? <Badge tone="warn">{count} olay</Badge> : item.checked_at ? <Badge tone="ok">Yok</Badge> : <Badge>Bilinmiyor</Badge>}</td>
                              <td className="sp-cell-actions"><Link className="sp-btn sp-btn--secondary sp-btn--sm" href={`/domains/${item.id}?tab=diagnosis`}>Teşhis et</Link></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </PanelBody>
              </Panel>
              <Pager {...pages} />
              {closed.length > 0 && (
                <Panel>
                  <PanelHead title="Son yedi günde kapananlar" />
                  <PanelBody flush>
                    <div className="sp-table-wrap">
                      <table className="sp-table sp-table--stack">
                        <thead><tr><th>Olay</th><th>Alan adı</th><th>Alan</th><th>Kapandı</th></tr></thead>
                        <tbody>{closed.map((item) => <tr key={item.id}><td data-label="Olay">{item.title}</td><td data-label="Alan adı" translate="no">{item.domain_name}</td><td data-label="Alan">{SERVICE_LABEL[item.service]}</td><td data-label="Kapandı">{formatDateTime(item.closed_at)}</td></tr>)}</tbody>
                      </table>
                    </div>
                  </PanelBody>
                </Panel>
              )}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}
