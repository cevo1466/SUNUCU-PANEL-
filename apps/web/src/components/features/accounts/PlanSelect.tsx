"use client";

import type { HostingPlan } from "@/lib/api";
import { planSummary } from "@/lib/plans";
import { Field } from "@/components/ui/Bits";

export function PlanSelect({ plans, value, onChange }: { plans: HostingPlan[]; value: number | null; onChange: (id: number | null) => void }) {
  const current = plans.find((plan) => plan.id === value);
  return (
    <Field label="Paket" hint={current ? planSummary(current) : "Paketi olmayan hesap hiçbir sayıyla sınırlanmaz."}>
      <select className="sp-select" value={value ?? ""} onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}>
        <option value="">Sınırsız (paket yok)</option>
        {plans.map((plan) => <option key={plan.id} value={plan.id} translate="no">{plan.name}</option>)}
      </select>
    </Field>
  );
}
