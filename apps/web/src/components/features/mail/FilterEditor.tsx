"use client";

import { useState } from "react";
import { PencilSquareIcon, PlusIcon, TrashIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { ACTION_TEXT, describeFilter, emptyFilter, FIELD_TEXT, looksLikeAddress, OP_TEXT, type FilterAction, type FilterCondition, type MailFilter } from "@/lib/mail-rules";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";

/** Sıralı kural listesi. Kayıt çağıran ekrandadır; burada yalnız liste düzenlenir. */
export function FilterList({ filters, onChange, forwardAllowed = true }: { filters: MailFilter[]; onChange: (filters: MailFilter[]) => void; forwardAllowed?: boolean }) {
  const [editing, setEditing] = useState<number | "new" | null>(null);
  return (
    <div className="sp-stack">
      {filters.length > 0 && (
        <ol className="sp-rule-list">
          {filters.map((filter, index) => (
            <li key={index} className="sp-rule">
              <div className="sp-rule-text">
                <strong translate={filter.name ? "no" : undefined}>{filter.name || `Kural ${index + 1}`}</strong> {!filter.enabled && <Badge>Kapalı</Badge>}
                <div className="sp-hint">{describeFilter(filter)}</div>
              </div>
              <div className="sp-row">
                <Button size="sm" variant="ghost" onClick={() => setEditing(index)}><PencilSquareIcon aria-hidden="true" />Düzenle</Button>
                <Button size="sm" variant="ghost" onClick={() => onChange(filters.filter((_, at) => at !== index))}><TrashIcon aria-hidden="true" />Kaldır</Button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <div><Button size="sm" onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" />Kural ekle</Button></div>
      {editing !== null && (
        <FilterDialog
          initial={editing === "new" ? emptyFilter() : filters[editing]}
          forwardAllowed={forwardAllowed}
          onClose={() => setEditing(null)}
          onSave={(filter) => {
            onChange(editing === "new" ? [...filters, filter] : filters.map((item, index) => (index === editing ? filter : item)));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function problemOf(filter: MailFilter): string | null {
  if (filter.conditions.some((item) => String(item.value).trim() === "")) return "Her koşulda aranacak değeri yazın.";
  if (filter.conditions.some((item) => item.field === "header" && !/^[A-Za-z][A-Za-z0-9-]*$/.test(item.header ?? ""))) return "Başlık adını yazın, örneğin List-Id.";
  if ("folder" in filter.action && !filter.action.folder.trim()) return "Klasör adını yazın.";
  if ("address" in filter.action && !looksLikeAddress(filter.action.address)) return "Geçerli bir yönlendirme adresi yazın.";
  return null;
}

function FilterDialog({ initial, forwardAllowed, onClose, onSave }: { initial: MailFilter; forwardAllowed: boolean; onClose: () => void; onSave: (filter: MailFilter) => void }) {
  const [form, setForm] = useState(initial);
  const [tried, setTried] = useState(false);
  const problem = problemOf(form);
  const condition = (index: number, next: FilterCondition) => setForm({ ...form, conditions: form.conditions.map((item, at) => (at === index ? next : item)) });
  const pickField = (index: number, field: FilterCondition["field"]) => condition(index, field === "size" ? { field, op: "over", value: 10 } : { field, op: "contains", value: form.conditions[index].field === "size" ? "" : String(form.conditions[index].value), ...(field === "header" ? { header: "" } : {}) });
  const pickAction = (type: FilterAction["type"]) => setForm({ ...form, action: type === "move" || type === "copy" ? { type, folder: "Junk" } : type === "forward" ? { type, address: "" } : { type } });
  return (
    <Modal
      open wide onClose={onClose} title="Posta kuralı"
      footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" onClick={() => { setTried(true); if (!problem) onSave(form); }}>Listeye al</Button></>}
    >
      <div className="sp-stack">
        {tried && problem && <div role="alert"><Note tone="err">{problem}</Note></div>}
        <Field label="Kural adı (isteğe bağlı)"><input className="sp-input" value={form.name} maxLength={80} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label="Ne zaman çalışsın?">
          <select className="sp-select" value={form.match} onChange={(event) => setForm({ ...form, match: event.target.value as MailFilter["match"] })}>
            <option value="all">Koşulların hepsi sağlanınca</option>
            <option value="any">Koşullardan biri sağlanınca</option>
          </select>
        </Field>
        <fieldset className="sp-stack">
          <legend className="sp-label">Koşullar</legend>
          {form.conditions.map((item, index) => (
            <div className="sp-row" key={index}>
              <select className="sp-select" style={{ flex: "1 1 130px" }} aria-label={`${index + 1}. koşulun alanı`} value={item.field} onChange={(event) => pickField(index, event.target.value as FilterCondition["field"])}>
                {Object.entries(FIELD_TEXT).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
              </select>
              {item.field === "header" && <input className="sp-input" style={{ flex: "1 1 110px" }} aria-label="Başlık adı" placeholder="List-Id" value={item.header ?? ""} onChange={(event) => condition(index, { ...item, header: event.target.value })} />}
              <input className="sp-input" style={{ flex: "2 1 150px" }} aria-label={`${index + 1}. koşulda aranacak değer`} type={item.field === "size" ? "number" : "text"} min={1} max={1024} value={item.value} onChange={(event) => condition(index, item.field === "size" ? { ...item, value: Number(event.target.value) } : { ...item, value: event.target.value })} />
              <select className="sp-select" style={{ flex: "1 1 130px" }} aria-label={`${index + 1}. koşulun karşılaştırması`} value={item.op} onChange={(event) => condition(index, { ...item, op: event.target.value } as FilterCondition)}>
                {(item.field === "size" ? (["over", "under"] as const) : (["contains", "not_contains", "is", "starts", "ends"] as const)).map((op) => <option key={op} value={op}>{OP_TEXT[op]}</option>)}
              </select>
              {form.conditions.length > 1 && <Button size="sm" variant="ghost" aria-label={`${index + 1}. koşulu kaldır`} title="Koşulu kaldır" onClick={() => setForm({ ...form, conditions: form.conditions.filter((_, at) => at !== index) })}><XMarkIcon aria-hidden="true" /></Button>}
            </div>
          ))}
          <div><Button size="sm" disabled={form.conditions.length >= 20} onClick={() => setForm({ ...form, conditions: [...form.conditions, { field: "subject", op: "contains", value: "" }] })}><PlusIcon aria-hidden="true" />Koşul ekle</Button></div>
        </fieldset>
        <div className="sp-form-grid">
          <Field label="Yapılacak işlem">
            <select className="sp-select" value={form.action.type} onChange={(event) => pickAction(event.target.value as FilterAction["type"])}>
              {Object.entries(ACTION_TEXT).filter(([key]) => forwardAllowed || key !== "forward").map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            </select>
          </Field>
          {"folder" in form.action && <Field label="Klasör" hint="Yoksa oluşturulur. Alt klasör için Arşiv/2026 yazın."><input className="sp-input" value={form.action.folder} onChange={(event) => setForm({ ...form, action: { type: form.action.type as "move", folder: event.target.value } })} /></Field>}
          {"address" in form.action && <Field label="Adres"><input className="sp-input" type="email" value={form.action.address} onChange={(event) => setForm({ ...form, action: { type: "forward", address: event.target.value } })} /></Field>}
        </div>
        {form.action.type === "discard" && <Note tone="warn">Koşula uyan ileti hiçbir klasöre düşmeden silinir ve geri getirilemez. Emin değilseniz klasöre taşıyın.</Note>}
        <label className="sp-check"><input type="checkbox" checked={form.stop} onChange={(event) => setForm({ ...form, stop: event.target.checked })} /><span>Bu kural çalışınca sonraki kurallara bakma</span></label>
        <label className="sp-check"><input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} /><span>Kural açık</span></label>
      </div>
    </Modal>
  );
}
