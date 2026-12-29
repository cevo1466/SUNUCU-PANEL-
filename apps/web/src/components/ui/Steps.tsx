import { CheckCircleIcon, ExclamationTriangleIcon, MinusCircleIcon } from "@heroicons/react/24/outline";

export interface StepRow { name: string; state: "running" | "done" | "partial" | "failed" | "skipped" | "pending"; detail?: string | null }
const TONE = { running: "info", done: "ok", partial: "warn", failed: "err", skipped: "idle", pending: "idle" } as const;
const TEXT = { running: "sürüyor", done: "tamamlandı", partial: "eksik tamamlandı", failed: "tamamlanamadı", skipped: "atlandı", pending: "bekliyor" } as const;

/** Uzun işin adımları: hangi adımda, ne oldu. */
export function Steps({ steps }: { steps: StepRow[] }) {
  return (
    <ol className="sp-feed">
      {steps.map((step, index) => (
        <li key={index} className="sp-feed-item" data-tone={TONE[step.state]}>
          {step.state === "running" ? <span className="sp-spinner" aria-hidden="true" /> : step.state === "done" ? <CheckCircleIcon aria-hidden="true" /> : step.state === "failed" || step.state === "partial" ? <ExclamationTriangleIcon aria-hidden="true" /> : <MinusCircleIcon aria-hidden="true" />}
          <div>
            <div>{step.name}<span className="sp-visually-hidden">: {TEXT[step.state]}</span></div>
            {step.detail && <div className="sp-feed-text">{step.detail}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}
