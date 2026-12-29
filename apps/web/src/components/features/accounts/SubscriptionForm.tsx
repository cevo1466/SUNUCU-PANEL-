"use client";

import { useState } from "react";
import { accounts, type AccountDetail, type Subscription } from "@/lib/accounts";
import type { PlanLimits } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { limitText, parseLimit, PLAN_FIELDS } from "@/lib/plans";
import { useAction } from "@/lib/useResource";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { SaveBar } from "@/components/ui/SaveBar";

const PERIODS = [[1, "1 ay"], [3, "3 ay"], [6, "6 ay"], [12, "1 yıl"], [24, "2 yıl"]] as const;
const base = (sub: Subscription) => ({ renews_at: sub.renews_at, period_months: sub.period_months, grace_days: sub.grace_days, notice_days: sub.notice_days, on_expiry: sub.on_expiry, note: sub.note });

/** Süre, uyarı ve süre dolunca ne olacağı. */
export function SubscriptionForm({ detail, onSaved }: { detail: AccountDetail; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [form, setForm] = useState(base(detail.subscription));
  const [months, setMonths] = useState(detail.subscription.period_months ?? 12);
  const dirty = JSON.stringify(form) !== JSON.stringify(base(detail.subscription));
  const number = (key: "grace_days" | "notice_days", max: number) => (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: Math.min(max, Math.max(0, Math.trunc(Number(event.target.value)) || 0)) });
  const renew = async () => {
    const result = await run(() => accounts.renew(detail.customer.id, months), (value) => `Yeni yenileme tarihi: ${formatDate(value.renews_at)}${value.resumed ? ". Askı kaldırıldı" : ""}`, "renew");
    if (result) await onSaved();
  };
  return (
    <Panel>
      <PanelHead title="Süre ve yenileme" note={detail.subscription.renews_at ? `Yenileme tarihi: ${formatDate(detail.subscription.renews_at)}` : "Süresiz"} />
      <PanelBody>
        <div className="sp-stack">
          <div className="sp-row" style={{ alignItems: "flex-end" }}>
            <Field label="Aboneliği uzat"><select className="sp-select" value={months} onChange={(event) => setMonths(Number(event.target.value))}>{PERIODS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></Field>
            <Button loading={busy === "renew"} disabled={dirty || busy !== null} onClick={() => void renew()}>Yenile</Button>
          </div>
          <p className="sp-hint">Süre {detail.subscription.renews_at ? "şimdiki yenileme tarihinden" : "bugünden"} başlar. Panel ödeme almaz; ödemeyi kendiniz takip edip yenileyin.</p>
          <div className="sp-form-grid">
            <Field label="Yenileme tarihi" hint="Boş bırakılırsa abonelik süresizdir."><input className="sp-input" type="date" value={form.renews_at ?? ""} onChange={(event) => setForm({ ...form, renews_at: event.target.value || null })} /></Field>
            <Field label="Kaç gün önce uyarılsın?"><input className="sp-input" type="number" min={0} max={180} value={form.notice_days} onChange={number("notice_days", 180)} /></Field>
            <Field label="Ek süre (gün)" hint="Yenileme tarihinden sonra hizmetin açık kaldığı gün."><input className="sp-input" type="number" min={0} max={365} value={form.grace_days} onChange={number("grace_days", 365)} /></Field>
            <Field label="Ek süre de dolunca" hint={form.on_expiry === "suspend" ? "Siteler kapanır, posta gönderimi durur; hiçbir veri silinmez." : "Hizmetler çalışmaya devam eder."}>
              <select className="sp-select" value={form.on_expiry} onChange={(event) => setForm({ ...form, on_expiry: event.target.value as "notify" })}><option value="notify">Yalnız bildir</option><option value="suspend">Hesabı askıya al</option></select>
            </Field>
          </div>
          <Field label="Not" hint="Yalnız yöneticiler görür."><textarea className="sp-input" rows={2} maxLength={2000} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></Field>
          <SaveBar dirty={dirty} busy={busy === "save"} error={error} onReset={() => setForm(base(detail.subscription))} onSave={async () => { if (await run(() => accounts.save(detail.customer.id, form), "Abonelik kaydedildi", "save")) await onSaved(); }} />
        </div>
      </PanelBody>
    </Panel>
  );
}

/** Paketin üstüne yalnız bu hesaba verilen sınırlar. */
export function OverridesForm({ detail, onSaved }: { detail: AccountDetail; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const { base_plan: plan, subscription } = detail;
  const [values, setValues] = useState<Partial<Record<keyof PlanLimits, string>>>(Object.fromEntries(Object.entries(subscription.overrides).map(([key, value]) => [key, value === null ? "" : String(value)])));
  const [adding, setAdding] = useState("");
  if (!plan) return null;
  const fields = PLAN_FIELDS.filter((field) => detail.overridable.includes(field.key));
  const chosen = fields.filter((field) => field.key in values), parsed = chosen.map((field) => ({ field, result: parseLimit(field, values[field.key] ?? "") }));
  const next = Object.fromEntries(parsed.flatMap(({ field, result }) => ("value" in result ? [[field.key, result.value]] : [])));
  const bad = parsed.some(({ result }) => "error" in result), dirty = bad || JSON.stringify(Object.entries(next).sort()) !== JSON.stringify(Object.entries(subscription.overrides).sort());
  return (
    <Panel>
      <PanelHead title="Bu hesaba özel sınırlar" note={chosen.length ? `${chosen.length} sınır` : "Paketin sınırları geçerli"} />
      <PanelBody>
        <div className="sp-stack">
          {parsed.map(({ field, result }) => (
            <div className="sp-row" key={field.key} style={{ alignItems: "flex-start" }}>
              <Field label={field.label} className="sp-field--grow" hint={<>Pakette: {limitText(field, plan[field.key])}. Boş bırakılırsa sınırsız.</>} error={"error" in result ? result.error : undefined}>
                <input className="sp-input" inputMode={field.decimal ? "decimal" : "numeric"} placeholder="Sınırsız" value={values[field.key] ?? ""} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} />
              </Field>
              <div style={{ paddingTop: 22 }}><Button variant="ghost" aria-label={`${field.label}: paketin sınırına dön`} onClick={() => setValues(Object.fromEntries(Object.entries(values).filter(([key]) => key !== field.key)))}>Pakete dön</Button></div>
            </div>
          ))}
          <div className="sp-row" style={{ alignItems: "flex-end" }}>
            <Field label="Sınır ekle"><select className="sp-select" value={adding} onChange={(event) => setAdding(event.target.value)}><option value="">Seçin</option>{fields.filter((field) => !(field.key in values)).map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}</select></Field>
            <Button disabled={!adding} onClick={() => { const key = adding as keyof PlanLimits; setValues({ ...values, [key]: plan[key] === null ? "" : String(plan[key]) }); setAdding(""); }}>Ekle</Button>
          </div>
          <Note>Özel sınır paketin önüne geçer. Paketi değiştirseniz de bu hesapta kalır.</Note>
          <SaveBar dirty={dirty && !bad} busy={busy !== null} error={error} onSave={async () => { if (await run(() => accounts.save(detail.customer.id, { ...base(subscription), overrides: next }), "Özel sınırlar kaydedildi")) await onSaved(); }} />
        </div>
      </PanelBody>
    </Panel>
  );
}
