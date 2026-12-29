"use client";

import { useState } from "react";
import { ChevronRightIcon, ExclamationTriangleIcon, InformationCircleIcon, WrenchScrewdriverIcon } from "@heroicons/react/24/outline";
import { repair, repairPreview, SERVICE_LABEL, type DiagnosisRun, type Finding, type Incident, type RepairPreview } from "@/lib/diagnosis";
import { formatDateTime } from "@/lib/format";
import { useAction } from "@/lib/useResource";
import { Badge, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Loaded";
import { useToast } from "@/components/ui/Toast";

const TONE = { critical: "err", warning: "warn", info: "info" } as const;

/** Bulgu: ne olduğu, ne yapılacağı; ölçüm ayrıntısı istenince açılır. */
export function FindingCard({ finding, history, onRepair }: { finding: Finding; history?: Incident["history"]; onRepair?: () => void }) {
  const Icon = finding.severity === "info" ? InformationCircleIcon : ExclamationTriangleIcon;
  return (
    <article className="sp-finding" data-tone={TONE[finding.severity]}>
      <Icon aria-hidden="true" />
      <div>
        <div className="sp-row">
          <h3 className="sp-finding-title">{finding.title}</h3>
          <Badge>{SERVICE_LABEL[finding.service]}</Badge>
          <Badge tone={finding.certainty === "certain" ? "info" : "neutral"}>{finding.certainty === "certain" ? "Kesin bulgu" : "Muhtemel neden"}</Badge>
        </div>
        <p>{finding.action}</p>
        {finding.next_check && <p className="sp-hint">Sonraki kontrol: {finding.next_check}</p>}
        <div className="sp-row">
          {finding.repair && onRepair && (
            <Button size="sm" onClick={onRepair}>
              <WrenchScrewdriverIcon aria-hidden="true" />
              {finding.repair.label}
            </Button>
          )}
        </div>
        <details className="sp-details">
          <summary>
            <ChevronRightIcon aria-hidden="true" />
            Ölçüm ve kanıt
          </summary>
          <dl className="sp-facts">
            <div><dt>Beklenen</dt><dd>{finding.expected}</dd></div>
            <div><dt>Ölçülen</dt><dd>{finding.actual}</dd></div>
            <div><dt>Dayanak</dt><dd>{finding.confidence}</dd></div>
            {finding.evidence.map((item, index) => (
              <div key={index}>
                <dt>{item.source}</dt>
                <dd>
                  <span className="sp-mono" translate="no">{item.text}</span>
                  <br />
                  <span className="sp-hint">{item.vantage}, {formatDateTime(item.at)}</span>
                </dd>
              </div>
            ))}
            {history?.map((entry, index) => (
              <div key={`h${index}`}><dt>{formatDateTime(entry.at)}</dt><dd>{entry.text}</dd></div>
            ))}
          </dl>
        </details>
      </div>
    </article>
  );
}

/** Onarım önce ne değişeceğini gösterir; bitince panel aynı ölçümü yineler ve sonucu söyler. */
export function RepairDialog({ incident, onClose, onDone }: { incident: Incident | null; onClose: () => void; onDone: (run: DiagnosisRun) => void }) {
  if (!incident) return null;
  return <RepairBody key={incident.id} incident={incident} onClose={onClose} onDone={onDone} />;
}
function RepairBody({ incident, onClose, onDone }: { incident: Incident; onClose: () => void; onDone: (run: DiagnosisRun) => void }) {
  const { busy, error, run } = useAction();
  const toast = useToast();
  const [plan, setPlan] = useState<RepairPreview | null>(null);
  const [asked, setAsked] = useState(false);
  if (!asked) {
    setAsked(true);
    void run(() => repairPreview(incident.domain_id, incident.id), undefined, "plan").then((value) => value && setPlan(value));
  }
  return (
    <Modal
      open
      onClose={onClose}
      locked={busy === "repair"}
      title={incident.finding.repair?.label ?? "Onarım"}
      footer={
        <>
          <Button onClick={onClose} disabled={busy === "repair"}>Vazgeç</Button>
          <Button
            variant="primary"
            disabled={!plan}
            loading={busy === "repair"}
            onClick={async () => {
              const result = await run(() => repair(incident.domain_id, incident.id), undefined, "repair");
              if (!result) return;
              if (result.outcome === "fixed") toast.ok("Sorun giderildi", result.message);
              else toast.error(result.outcome === "reverted" ? "Onarım geri alındı" : "Sorun sürüyor", result.message);
              onDone(result.run);
              onClose();
            }}
          >
            Onar ve yeniden ölç
          </Button>
        </>
      }
    >
      <div className="sp-stack">
        <p><strong translate="no">{incident.domain_name}</strong>: {incident.title}</p>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        {plan ? (
          <dl className="sp-facts">
            <div><dt>Değişecek</dt><dd>{plan.changes.map((text) => <div key={text}>{text}</div>)}</dd></div>
            <div><dt>Dokunulmayacak</dt><dd>{plan.keeps.map((text) => <div key={text}>{text}</div>)}</dd></div>
            <div><dt>Kesinti</dt><dd>{plan.interruption}</dd></div>
            <div><dt>Geri dönüş</dt><dd>{plan.rollback}</dd></div>
          </dl>
        ) : (
          !error && <Skeleton rows={4} />
        )}
        {busy === "repair" && <p role="status" className="sp-hint">Onarım yapılıyor, ardından aynı ölçüm yinelenecek.</p>}
      </div>
    </Modal>
  );
}
