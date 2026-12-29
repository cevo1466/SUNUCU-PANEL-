"use client";

import type { BackupPolicy } from "@/lib/api";
import { localHour, timeZone } from "@/lib/backups";
import { Field } from "@/components/ui/Bits";

/** Yedek planı alanları. Saat bu cihazın saat diliminde gösterilir, sunucuda UTC tutulur. */
export function PolicyFields({ value, onChange, defaultKeep }: { value: BackupPolicy; onChange: (value: BackupPolicy) => void; defaultKeep: number }) {
  const set = (part: Partial<BackupPolicy>) => onChange({ ...value, ...part });
  const off = value.frequency === "off";
  return (
    <div className="sp-form-grid">
      <Field label="Sıklık">
        <select className="sp-input" value={value.frequency} onChange={(event) => set({ frequency: event.target.value as BackupPolicy["frequency"] })}>
          <option value="off">Otomatik alma</option>
          <option value="6h">6 saatte bir</option>
          <option value="daily">Her gün</option>
          <option value="weekly">Haftada bir (pazar)</option>
        </select>
      </Field>
      <Field label={value.frequency === "6h" ? "İlk saat" : "Saat"} hint={`Saat dilimi: ${timeZone()}`}>
        <select className="sp-input" disabled={off} value={value.hour} onChange={(event) => set({ hour: Number(event.target.value) })}>
          {Array.from({ length: 24 }, (_, hour) => hour).sort((a, b) => localHour(a).localeCompare(localHour(b))).map((hour) => <option key={hour} value={hour}>{localHour(hour)}</option>)}
        </select>
      </Field>
      <Field label="Yedek türü" hint={value.mode === "incremental" ? "Yalnız değişen dosyalar saklanır; veritabanları her seferinde tam alınır." : "Her yedek tek başına geri yüklenebilir."}>
        <select className="sp-input" disabled={off} value={value.mode} onChange={(event) => set({ mode: event.target.value as BackupPolicy["mode"] })}>
          <option value="full">Tam</option>
          <option value="incremental">Artımlı</option>
        </select>
      </Field>
      {value.mode === "incremental" && (
        <Field label="Tam yedek aralığı" hint="Bu sayıda yedekte bir tam yedek alınır.">
          <input className="sp-input" type="number" min={2} max={31} disabled={off} value={value.full_every} onChange={(event) => set({ full_every: Number(event.target.value) })} />
        </Field>
      )}
      <Field label="Saklanacak sürüm" hint={`Boş bırakılırsa sunucu ayarı kullanılır: ${defaultKeep}.`}>
        <input className="sp-input" type="number" min={1} max={365} value={value.keep ?? ""} placeholder={String(defaultKeep)} onChange={(event) => set({ keep: event.target.value ? Number(event.target.value) : null })} />
      </Field>
    </div>
  );
}

export const policyValid = (policy: BackupPolicy): boolean =>
  Number.isInteger(policy.full_every) && policy.full_every >= 2 && policy.full_every <= 31 && (policy.keep === null || (Number.isInteger(policy.keep) && policy.keep >= 1 && policy.keep <= 365));
export const plainPolicy = ({ mode, full_every, keep, frequency, hour }: BackupPolicy): BackupPolicy => ({ mode, full_every, keep, frequency, hour });
