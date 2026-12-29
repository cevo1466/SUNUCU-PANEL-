"use client";

import { backups, jobSteps, jobTitle, JOB_STATUS, type BackupJob } from "@/lib/backups";
import { formatDateTime } from "@/lib/format";
import { useAction } from "@/lib/useResource";
import { Badge } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Steps } from "@/components/ui/Steps";

/** Geri yükleme ve hesap yedeği işleri; süren iş açık, bitenler kapalı gelir. */
export function BackupJobs({ jobs, onChange, showScope = false }: { jobs: BackupJob[]; onChange: () => Promise<void>; showScope?: boolean }) {
  const { busy, run } = useAction();
  return (
    <ul className="sp-rule-list">
      {jobs.map((job) => {
        const status = JOB_STATUS[job.status], done = job.steps.filter((step) => step.state === "ok" || step.state === "partial").length;
        return (
          <li className="sp-rule" key={job.id}>
            <div className="sp-rule-text">
              <strong translate={job.kind === "restore" ? undefined : "no"}>{jobTitle(job)}</strong>{showScope && job.kind === "restore" && <span translate="no"> · {job.scope}</span>} <Badge tone={status.tone}>{status.label}</Badge>
              <div className="sp-hint">{formatDateTime(job.created_at)} · {job.steps.length} adımdan {done} tanesi tamam · <span translate="no">{job.actor}</span></div>
              {job.error && <div className="sp-field-error">{job.error}</div>}
              <details className="sp-details" open={job.status === "running" || undefined}>
                <summary>Adımlar</summary>
                <Steps steps={jobSteps(job)} />
              </details>
            </div>
            {job.status === "running" && job.domain_id !== null && (
              <Button size="sm" loading={busy === String(job.id)} disabled={job.cancel} onClick={() => void run(() => backups.cancel(job.domain_id!, job.id), (result) => result.message, String(job.id)).then(onChange)}>{job.cancel ? "Durduruluyor" : "Durdur"}</Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
