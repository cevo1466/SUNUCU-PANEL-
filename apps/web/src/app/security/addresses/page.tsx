"use client";

import { useState } from "react";
import { PlusIcon } from "@heroicons/react/24/outline";
import { security, type AddressRow } from "@/lib/security";
import { formatDateTime } from "@/lib/format";
import { FormModal } from "@/components/features/docker/shared";
import { PendingBanner, seconds, SecurityPage, useFirewallChange, useGuard } from "@/components/features/security/shared";
import { EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const DURATIONS: Array<[number, string]> = [
  [60, "1 saat"],
  [1_440, "1 gün"],
  [10_080, "1 hafta"],
  [43_200, "30 gün"],
  [0, "Süresiz"],
];

export default function AddressesPage() {
  const guard = useGuard(security.firewall);
  const { propose, proposeNow, dialog } = useFirewallChange(guard.reload);
  const [form, setForm] = useState<{ list: "block" | "trust"; address: string; note: string; minutes: number } | null>(null);
  const open = (list: "block" | "trust") => setForm({ list, address: "", note: "", minutes: 0 });

  return (
    <SecurityPage title="IP yönetimi" guard={guard}>
      {(status) => (
        <>
          <PendingBanner pending={status.pending} reload={guard.reload} />
          {!status.enabled && <Note tone="warn">Güvenlik duvarı kapalı. Buradaki engeller, duvarı açana kadar uygulanmaz. Güvenilir listesi Fail2ban için şimdiden geçerlidir.</Note>}
          <AddressList
            title="Engellenen adresler"
            empty="Engellenen adres yok"
            text="Engellenen adres sunucudaki hiçbir servise ulaşamaz."
            action="Adres engelle"
            rows={status.blocks}
            timed
            locked={Boolean(status.pending)}
            onAdd={() => open("block")}
            onRemove={(id) => proposeNow({ kind: "block_remove", data: { id } })}
          />
          <AddressList
            title="Güvenilir adresler"
            empty="Güvenilir adres yok"
            text="Güvenilir adres güvenlik duvarına takılmaz ve Fail2ban onu engellemez. Kendi sabit IP adresinizi ekleyebilirsiniz."
            action="Güvenilir adres ekle"
            rows={status.trusted}
            locked={Boolean(status.pending)}
            onAdd={() => open("trust")}
            onRemove={(id) => proposeNow({ kind: "trust_remove", data: { id } })}
          />
          {form && (
            <FormModal
              title={form.list === "block" ? "Adres engelle" : "Güvenilir adres ekle"}
              submitLabel="Devam"
              onClose={() => setForm(null)}
              onSubmit={() =>
                propose(
                  form.list === "block"
                    ? { kind: "block_add", data: { address: form.address.trim(), note: form.note, minutes: form.minutes || null } }
                    : { kind: "trust_add", data: { address: form.address.trim(), note: form.note } },
                )
              }
            >
              <Field label="IP adresi veya aralık" hint="203.0.113.5, 203.0.113.0/24 veya IPv6">
                <input className="sp-input sp-mono" value={form.address} autoComplete="off" spellCheck={false} onChange={(event) => setForm({ ...form, address: event.target.value })} />
              </Field>
              {form.list === "block" && (
                <Field label="Süre">
                  <select className="sp-select" value={form.minutes} onChange={(event) => setForm({ ...form, minutes: Number(event.target.value) })}>
                    {DURATIONS.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label="Açıklama" hint="İsteğe bağlı">
                <input className="sp-input" maxLength={200} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
              </Field>
            </FormModal>
          )}
          {dialog}
        </>
      )}
    </SecurityPage>
  );
}

function AddressList({
  title,
  empty,
  text,
  action,
  rows,
  timed = false,
  locked,
  onAdd,
  onRemove,
}: {
  title: string;
  empty: string;
  text: string;
  action: string;
  rows: AddressRow[];
  timed?: boolean;
  locked: boolean;
  onAdd: () => void;
  onRemove: (id: string) => void;
}) {
  return (
    <Panel>
      <PanelHead
        title={title}
        note={rows.length > 0 ? String(rows.length) : undefined}
        actions={
          <Button size="sm" onClick={onAdd} disabled={locked}>
            <PlusIcon aria-hidden="true" />
            {action}
          </Button>
        }
      />
      <PanelBody flush>
        {rows.length === 0 ? (
          <EmptyState title={empty} text={text} />
        ) : (
          <div className="sp-table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}>
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Adres</th>
                  <th>Açıklama</th>
                  <th>Ekleyen</th>
                  {timed && <th>Bitiş</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="sp-mono">{row.address}</td>
                    <td data-label="Açıklama">{row.note || "-"}</td>
                    <td data-label="Ekleyen">{row.actor}<span className="sp-hint"> {formatDateTime(seconds(row.created_at))}</span></td>
                    {timed && <td data-label="Bitiş">{row.expires_at ? formatDateTime(seconds(row.expires_at)) : "Süresiz"}</td>}
                    <td className="sp-cell-actions">
                      <Button size="sm" variant="ghost" disabled={locked} onClick={() => onRemove(row.id)}>Kaldır</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}
