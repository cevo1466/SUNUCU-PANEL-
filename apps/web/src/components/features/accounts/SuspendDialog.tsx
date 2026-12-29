"use client";

import { useCallback, useState } from "react";
import { accounts, type EffectKey, type Effects } from "@/lib/accounts";
import { useAction, useResource } from "@/lib/useResource";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";

const CHOICE: Record<string, string> = { open: "Açık kalsın", closed: "Kapansın", no_send: "Gönderim kapansın", readonly: "Yalnız görüntülesin" };
const OPTIONS: Record<EffectKey, string[]> = { web: ["closed", "open"], mail: ["no_send", "closed", "open"], ftp: ["closed", "open"], cron: ["closed", "open"], apps: ["closed", "open"], panel: ["readonly", "closed"] };

/** Askı uygulanmadan önce hangi hizmetin ne olacağı gerçek sayılarla görünür; seçim değişince yeniden okunur. */
export function SuspendDialog({ customer, onClose, onDone }: { customer: { id: number; username: string }; onClose: () => void; onDone: () => Promise<void> }) {
  const [effects, setEffects] = useState<Effects | undefined>();
  const data = useResource(useCallback(() => accounts.previewSuspension(customer.id, effects), [customer.id, effects]));
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction();
  // Seçim değişirken tablo yerinde kalsın; sayılar yeni önizlemeyle güncellenir.
  const [last, setLast] = useState(data.data);
  if (data.data && data.data !== last) setLast(data.data);
  const shown = data.data ?? last;
  const suspend = async () => {
    if (!shown) return;
    const result = await run(() => accounts.suspend(customer.id, effects ?? shown.effects, note.trim()), (value) => (value.problems.length ? `Hesap askıya alındı, ${value.problems.length} iş tamamlanamadı` : "Hesap askıya alındı"));
    if (result) { onClose(); await onDone(); }
  };
  return (
    <Modal open wide onClose={onClose} locked={busy !== null} title={`${customer.username} hesabını askıya al`} footer={<><Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button><Button variant="danger" loading={busy !== null} disabled={!shown || data.loading} onClick={() => void suspend()}>Hesabı askıya al</Button></>}>
      <div className="sp-stack">
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <Loaded resource={{ ...data, data: shown }} bare rows={6}>
          {(preview) => (
            <>
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead><tr><th>Hizmet</th><th>Seçim</th><th>Ne olur?</th><th className="sp-num">Etkilenen</th></tr></thead>
                  <tbody>
                    {preview.rows.map((row) => (
                      <tr key={row.key}>
                        <td><strong>{row.label}</strong></td>
                        <td data-label="Seçim"><select className="sp-select" aria-label={`${row.label} için seçim`} value={(effects ?? preview.effects)[row.key]} onChange={(event) => setEffects({ ...(effects ?? preview.effects), [row.key]: event.target.value })}>{OPTIONS[row.key].map((key) => <option key={key} value={key}>{CHOICE[key]}</option>)}</select></td>
                        <td data-label="Ne olur?">{row.text}</td>
                        <td data-label="Etkilenen" className="sp-num">{row.affected === null ? "Bütün girişler" : row.changes ? `${row.affected} ${row.unit}` : <Badge>Değişmez</Badge>}{row.already_closed ? <div className="sp-hint">{row.already_closed} tanesi zaten kapalı</div> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <details className="sp-details"><summary>Askının dokunmadıkları</summary><ul className="sp-plain">{preview.untouched.map((item) => <li key={item.key}><strong>{item.label}:</strong> {item.text}</li>)}</ul></details>
              <Field label="Müşteriye görünecek açıklama (isteğe bağlı)"><input className="sp-input" maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
              <Note>Hiçbir veri silinmez. Askıyı kaldırınca yalnız askının kapattıkları açılır; önceden kapattıklarınız kapalı kalır.</Note>
            </>
          )}
        </Loaded>
      </div>
    </Modal>
  );
}
