"use client";

import { CheckCircleIcon, ExclamationTriangleIcon, XCircleIcon } from "@heroicons/react/24/outline";
import { JOB_STAGE_ORDER, JOB_STATUS_META, isJobActive, type ModuleJob } from "@/lib/modules";
import { Badge, Note } from "@/components/ui/Bits";

/**
 * Gerçek çok aşamalı kurulum izi:
 * Ön kontrol → İndiriliyor → Doğrulanıyor → Kuruluyor → Sağlık kontrolü → Hazır.
 * Sahte yüzde üretmez; yalnız sunucudan gelen aşamaları gösterir.
 */
export function ModuleJobProgress({ job }: { job: ModuleJob }) {
  const active = isJobActive(job);
  const meta = JOB_STATUS_META[job.status];
  const currentIdx = JOB_STAGE_ORDER.findIndex((s) => s.id === job.stage);
  const lastEntry = job.stages[job.stages.length - 1];
  const completedStages = new Set(job.stages.map((s) => s.stage));

  return (
    <div className="sp-module-progress" aria-live="polite" role="status">
      <div className="sp-row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span className="sp-row" style={{ gap: 8, alignItems: "center" }}>
          {active && <span className="sp-spinner" aria-hidden="true" />}
          <strong>{lastEntry?.detail || "İşlem sürüyor"}</strong>
        </span>
        <Badge tone={meta.tone}>{meta.label}</Badge>
      </div>

      <ol className="sp-stepper" aria-label="Kurulum adımları">
        {JOB_STAGE_ORDER.map((step, index) => {
          const isCurrent = active && step.id === job.stage;
          const isDone =
            job.status === "succeeded" ||
            (job.status === "partial" && step.id === "ready") ||
            (currentIdx >= 0 && index < currentIdx) ||
            (!active && completedStages.has(step.id) && step.id !== job.stage);
          const isFailed = !active && (job.status === "failed" || job.status === "rolled_back") && step.id === job.stage;
          const isPartial = job.status === "partial" && step.id === "ready";
          const stateAttr = isFailed ? "err" : isPartial ? "warn" : isCurrent ? "active" : isDone ? "done" : "pending";
          return (
            <li key={step.id} className="sp-stepper-item" data-state={stateAttr} aria-current={isCurrent ? "step" : undefined}>
              <span className="sp-stepper-dot" aria-hidden="true">
                {isDone && !isPartial ? (
                  <CheckCircleIcon />
                ) : isFailed ? (
                  <XCircleIcon />
                ) : isPartial ? (
                  <ExclamationTriangleIcon />
                ) : isCurrent ? (
                  <span className="sp-spinner sp-spinner--xs" />
                ) : (
                  <span className="sp-stepper-num">{index + 1}</span>
                )}
              </span>
              <span className="sp-stepper-label">{step.label}</span>
            </li>
          );
        })}
      </ol>

      {job.error && (
        <div role="alert" style={{ marginTop: 8 }}>
          <Note tone={job.status === "partial" ? "warn" : "err"}>{job.error}</Note>
        </div>
      )}
    </div>
  );
}
