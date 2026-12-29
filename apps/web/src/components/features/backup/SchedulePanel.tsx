"use client";

import { useState } from "react";
import { api, type BackupSchedule } from "@/lib/api";
import { describePolicy, timeZone } from "@/lib/backups";
import { useAction, useResource } from "@/lib/useResource";
import { Badge } from "@/components/ui/Bits";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { SaveBar } from "@/components/ui/SaveBar";
import { plainPolicy, PolicyFields, policyValid } from "./PolicyForm";

export function SchedulePanel({ defaultKeep }: { defaultKeep: number }) {
  const data = useResource(api.backupSchedule);
  return <Loaded resource={data} rows={4}>{(schedule) => <ScheduleForm key={JSON.stringify(schedule)} schedule={schedule} defaultKeep={defaultKeep} onSaved={data.setData} />}</Loaded>;
}

function ScheduleForm({ schedule, defaultKeep, onSaved }: { schedule: BackupSchedule; defaultKeep: number; onSaved: (value: BackupSchedule) => void }) {
  const [enabled, setEnabled] = useState(schedule.enabled);
  const [policy, setPolicy] = useState(plainPolicy(schedule.policy));
  const { busy, error, run } = useAction();
  const dirty = enabled !== schedule.enabled || JSON.stringify(policy) !== JSON.stringify(plainPolicy(schedule.policy));
  const verify = new Date();
  verify.setUTCDate(verify.getUTCDate() - verify.getUTCDay());
  verify.setUTCHours(4, 20, 0, 0);
  return (
    <Panel>
      <PanelHead title="Otomatik yedekleme" note={schedule.enabled ? describePolicy(schedule.policy) : undefined} actions={<Badge tone={schedule.enabled ? "ok" : "neutral"}>{schedule.enabled ? "Açık" : "Kapalı"}</Badge>} />
      <PanelBody>
        <div className="sp-stack">
          <label className="sp-check"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /><span>Siteleri, uygulamaları ve panel ayarlarını kendiliğinden yedekle</span></label>
          <PolicyFields value={policy} onChange={setPolicy} defaultKeep={defaultKeep} />
          <p className="sp-hint">Bu plan, kendi planı olmayan bütün siteler için geçerlidir. Verisi olan uygulama kopyalanırken kısa süre durur. Son yedekler her {verify.toLocaleDateString("tr-TR", { weekday: "long" })} {verify.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" })} ({timeZone()}) denenir.</p>
          <SaveBar dirty={dirty && policyValid(policy)} busy={busy !== null} error={error} onSave={() => void run(() => api.setBackupSchedule(enabled, policy), "Yedek planı kaydedildi").then((value) => value && onSaved(value))} onReset={() => { setEnabled(schedule.enabled); setPolicy(plainPolicy(schedule.policy)); }} />
        </div>
      </PanelBody>
    </Panel>
  );
}
