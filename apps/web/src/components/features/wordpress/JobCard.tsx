"use client";

import { useState } from "react";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { formatDateTime } from "@/lib/format";
import { useAction } from "@/lib/useResource";
import { JOB_LABEL, JOB_STATE, wp, type UpdateInput, type WpJob, type WpSite } from "@/lib/wordpress";
import { taskStarted } from "@/components/layout/Feeds";
import { Badge, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Steps } from "@/components/ui/Steps";

/** Bir WordPress işi: adımları, sonucu, gerekiyorsa karar ve geri alma. */
export function JobCard({ job, site, onChange, compact = false }: { job: WpJob; site: WpSite; onChange: () => Promise<void>; compact?: boolean }) {
  const { busy, run } = useAction();
  const [reverting, setReverting] = useState(false);
  const [database, setDatabase] = useState(false);
  const state = JOB_STATE[job.state];
  const problems = job.result.problems ?? [];
  const start = async (work: () => Promise<unknown>, done: string) => {
    if ((await run(work, done)) === undefined) return;
    taskStarted();
    await onChange();
  };
  const steps = <Steps steps={job.steps} />;
  return (
    <section className="sp-panel" aria-label={JOB_LABEL[job.kind]}>
      <div className="sp-panel-body sp-stack">
        <div className="sp-row">
          <strong>{JOB_LABEL[job.kind]}</strong>
          <Badge tone={state.tone}>{state.label}</Badge>
          <span className="sp-hint">{formatDateTime(job.created_at)}</span>
        </div>
        {job.result.error && <Note tone="err">{job.result.error}</Note>}
        {job.result.note && <p className="sp-hint">{job.result.note}</p>}
        {problems.length > 0 && <ul className="sp-plain">{problems.map((item, index) => <li key={index}><Badge tone={item.level === "fail" ? "err" : "warn"}>{item.level === "fail" ? "Hata" : "Bakın"}</Badge> {item.page && <span className="sp-mono" translate="no">{item.page} </span>}{item.message}</li>)}</ul>}
        {job.state === "review" && (
          <div className="sp-stack">
            <p>Kopyada karar vermeniz gereken bir fark görüldü. Canlı site henüz değişmedi.</p>
            <div className="sp-row">
              <Button variant="primary" loading={busy !== null} onClick={() => void start(() => wp.update(site.id, { ...(job.input as unknown as UpdateInput), accept_review: true }), "Güncelleme yeniden başladı")}>Farkı kabul et ve güncelle</Button>
            </div>
          </div>
        )}
        {job.steps.length > 0 &&
          (compact ? (
            <details className="sp-details">
              <summary><ChevronRightIcon aria-hidden="true" />{job.steps.length} adım</summary>
              {steps}
            </details>
          ) : (
            steps
          ))}
        {job.revertible && job.state !== "running" && <div><Button size="sm" disabled={busy !== null} onClick={() => { setDatabase(false); setReverting(true); }}>Bu işi geri al</Button></div>}
      </div>
      <ConfirmDialog
        open={reverting}
        onClose={() => setReverting(false)}
        title={`${site.domain_name} önceki sürüme dönsün mü?`}
        confirmLabel="Geri al"
        description={
          <div className="sp-stack">
            <p>Dosyalar işten önceki hâline döner. Veritabanı varsayılan olarak yerinde kalır; o günden beri gelen sipariş, yorum ve yazılar korunur.</p>
            <label className="sp-check"><input type="checkbox" checked={database} onChange={(event) => setDatabase(event.target.checked)} /><span>Veritabanını da geri yükle. İşten sonra gelen sipariş, yorum ve yazılar silinir.</span></label>
          </div>
        }
        onConfirm={() => start(() => wp.revert(job.id, database), "Geri alma başladı")}
      />
    </section>
  );
}
