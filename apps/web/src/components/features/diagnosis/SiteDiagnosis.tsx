"use client";

import { useCallback, useState } from "react";
import { ChatBubbleLeftRightIcon, CheckCircleIcon, ExclamationTriangleIcon, InformationCircleIcon, LifebuoyIcon, QuestionMarkCircleIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { diagnosisRun, diagnosisTexts, REASON_LABEL, runDiagnosis, SERVICE_LABEL, siteDiagnosis, SYMPTOMS, type Check, type DiagnosisRun, type Incident, type Service } from "@/lib/diagnosis";
import { formatDateTime } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { Badge, EmptyState, Field } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/CopyButton";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { FindingCard, RepairDialog } from "./Finding";

const STATE = {
  ok: { label: "Sağlıklı", tone: "ok", icon: CheckCircleIcon },
  problem: { label: "Sorun", tone: "err", icon: ExclamationTriangleIcon },
  warning: { label: "Uyarı", tone: "warn", icon: ExclamationTriangleIcon },
  unknown: { label: "Kontrol edilemedi", tone: "neutral", icon: QuestionMarkCircleIcon },
  info: { label: "Bilgi", tone: "info", icon: InformationCircleIcon },
} as const;
const ORDER: Check["state"][] = ["problem", "warning", "unknown", "info", "ok"];

/** Belirtiyi sor, ölç, nedeni ve yapılacağı söyle. */
export function SiteDiagnosis({ domain }: { domain: Domain }) {
  const data = useResource(useCallback(() => siteDiagnosis(domain.id), [domain.id]));
  const { busy, run } = useAction();
  const [shown, setShown] = useState<DiagnosisRun | null>(null);
  const [repairing, setRepairing] = useState<Incident | null>(null);
  const [reply, setReply] = useState<string | null>(null);

  async function measure(symptom: string) {
    const result = await run(() => runDiagnosis(domain.id, symptom), undefined, symptom);
    if (!result) return;
    setShown(result);
    void data.reload();
  }

  return (
    <div className="sp-stack">
      <Panel>
        <PanelHead title="Ne sorun var?" note="Ölçüm siteyi değiştirmez" />
        <PanelBody>
          <div className="sp-row" role="group" aria-label="Belirti">
            {SYMPTOMS.map((item) => (
              <Button key={item.key} variant={item.key === "full" ? "primary" : "secondary"} loading={busy === item.key} disabled={busy !== null} onClick={() => void measure(item.key)}>
                {item.label}
              </Button>
            ))}
          </div>
          <p className="sp-hint" role="status" style={{ marginTop: 8, minHeight: 18 }}>{busy && SYMPTOMS.some((item) => item.key === busy) ? "Siteniz sunucudan ve dışarıdan ölçülüyor. Genelde 5 ile 30 saniye sürer." : ""}</p>
        </PanelBody>
      </Panel>
      <Loaded resource={data} rows={6}>
        {({ latest, runs, incidents }) => {
          const current = shown ?? latest;
          const open = incidents.filter((item) => !item.closed_at), closed = incidents.filter((item) => item.closed_at);
          if (!current) return <Panel><PanelBody flush><EmptyState icon={LifebuoyIcon} title="Bu alan adı henüz ölçülmedi" text="Yaşadığınız belirtiyi seçin ya da tam kontrol başlatın." /></PanelBody></Panel>;
          return (
            <>
              <Panel>
                <PanelHead
                  title={current.findings.length ? `${current.findings.length} bulgu` : "Sorun bulunmadı"}
                  note={`${current.symptom_label}, ${formatDateTime(current.created_at)} (${REASON_LABEL[current.reason]})`}
                  actions={
                    <>
                      <CopyButton size="sm" label="Teknik raporu kopyala" text={async () => (await diagnosisTexts(domain.id, current.id)).technical} />
                      <Button size="sm" loading={busy === "reply"} onClick={async () => { const texts = await run(() => diagnosisTexts(domain.id, current.id), undefined, "reply"); if (texts) setReply(texts.reply); }}>
                        <ChatBubbleLeftRightIcon aria-hidden="true" />
                        Müşteri yanıtı hazırla
                      </Button>
                    </>
                  }
                />
                {current.findings.length > 0 ? (
                  <PanelBody>
                    <div className="sp-stack">
                      {current.findings.map((finding) => {
                        const incident = open.find((item) => item.cause === finding.cause);
                        return <FindingCard key={finding.cause} finding={finding} history={incident?.history} onRepair={incident ? () => setRepairing(incident) : undefined} />;
                      })}
                    </div>
                  </PanelBody>
                ) : (
                  <PanelBody>
                    <p className="sp-hint">
                      {current.checks.some((check) => check.state === "unknown") ? "Yapılabilen kontrollerde sorun görülmedi; bazı kontroller tamamlanamadı. Aşağıda işaretli." : "Bakılan kontrollerin hepsi sağlıklı."}
                    </p>
                  </PanelBody>
                )}
              </Panel>
              <CheckList checks={current.checks} />
              {current.changes.length > 0 && (
                <Panel>
                  <PanelHead title="Son üç gündeki değişiklikler" />
                  <PanelBody>
                    <ul className="sp-plain">{current.changes.map((change, index) => <li key={index}><span className="sp-hint">{formatDateTime(change.at)}</span> {change.label}</li>)}</ul>
                  </PanelBody>
                </Panel>
              )}
              {closed.length > 0 && (
                <Panel>
                  <PanelHead title="Kapanan olaylar" />
                  <PanelBody flush>
                    <div className="sp-table-wrap">
                      <table className="sp-table sp-table--stack">
                        <thead><tr><th>Olay</th><th>Alan</th><th>Açıldı</th><th>Kapandı</th></tr></thead>
                        <tbody>{closed.map((item) => <tr key={item.id}><td data-label="Olay">{item.title}</td><td data-label="Alan">{SERVICE_LABEL[item.service]}</td><td data-label="Açıldı">{formatDateTime(item.opened_at)}</td><td data-label="Kapandı">{formatDateTime(item.closed_at)}</td></tr>)}</tbody>
                      </table>
                    </div>
                  </PanelBody>
                </Panel>
              )}
              {runs.length > 1 && (
                <Panel>
                  <PanelHead title="Önceki ölçümler" />
                  <PanelBody flush>
                    <div className="sp-table-wrap">
                      <table className="sp-table sp-table--stack">
                        <thead><tr><th>Zaman</th><th>Kontrol</th><th>Neden</th><th>Sonuç</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                        <tbody>
                          {runs.map((item) => (
                            <tr key={item.id} aria-current={item.id === current.id || undefined}>
                              <td data-label="Zaman">{formatDateTime(item.created_at)}</td>
                              <td data-label="Kontrol">{item.symptom_label}</td>
                              <td data-label="Neden">{REASON_LABEL[item.reason]}</td>
                              <td data-label="Sonuç">{item.problems ? <Badge tone="warn">{item.problems} sorun</Badge> : <Badge tone="ok">Sorun yok</Badge>}</td>
                              <td className="sp-cell-actions">
                                <Button size="sm" variant="ghost" disabled={item.id === current.id} loading={busy === item.id} onClick={async () => { const value = await run(() => diagnosisRun(domain.id, item.id), undefined, item.id); if (value) setShown(value); }}>Göster</Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </PanelBody>
                </Panel>
              )}
            </>
          );
        }}
      </Loaded>
      <RepairDialog incident={repairing} onClose={() => setRepairing(null)} onDone={(value) => { setShown(value); void data.reload(); }} />
      <Modal
        open={reply !== null}
        onClose={() => setReply(null)}
        wide
        title="Müşteri yanıtı"
        footer={<><Button onClick={() => setReply(null)}>Kapat</Button><CopyButton variant="primary" text={reply ?? ""} /></>}
      >
        <Field label="Taslak" hint="Yalnız ölçülmüş ve paylaşılabilir bulgular yazılır. Panel bu metni kimseye göndermez; düzenleyip kendiniz gönderin.">
          <textarea className="sp-textarea" rows={12} value={reply ?? ""} onChange={(event) => setReply(event.target.value)} />
        </Field>
      </Modal>
    </div>
  );
}

function CheckList({ checks }: { checks: Check[] }) {
  const services = [...new Set(checks.map((check) => check.service))] as Service[];
  if (!checks.length) return null;
  return (
    <Panel>
      <PanelHead title="Yapılan kontroller" note={`${checks.filter((check) => check.state === "ok").length} / ${checks.length} sağlıklı`} />
      <PanelBody flush>
        <div className="sp-table-wrap">
          <table className="sp-table sp-table--stack">
            <thead><tr><th>Kontrol</th><th>Durum</th><th>Ayrıntı</th></tr></thead>
            {services.map((service) => (
              <tbody key={service}>
                <tr className="sp-table-group"><th colSpan={3} scope="rowgroup">{SERVICE_LABEL[service]}</th></tr>
                {checks.filter((check) => check.service === service).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)).map((check) => {
                  const state = STATE[check.state];
                  return (
                    <tr key={check.key}>
                      <td data-label="Kontrol">{check.label}</td>
                      <td data-label="Durum"><Badge tone={state.tone} icon={state.icon}>{state.label}</Badge></td>
                      <td data-label="Ayrıntı" title={`${check.source}, ${check.vantage}`}>{check.detail}</td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      </PanelBody>
    </Panel>
  );
}
