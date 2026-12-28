"use client";

import { useEffect, useState, type ReactNode } from "react";
import { formatBytes, formatDateTime } from "@/lib/format";
import { explainSmtp, mailQueue, type QueueAction, type QueuedMessage, type QueueName } from "@/lib/mail-server";
import { errorText, FormModal } from "@/components/features/docker/shared";
import { seconds } from "@/components/features/security/shared";
import { Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

/** Kuyruk ve karantina sayfalarının ortak işlemleri. */
export const ACTIONS: Record<QueueAction, { label: string; done: string; effect: string; queues: QueueName[] }> = {
  retry: { label: "Yeniden dene", done: "Yeniden deneniyor", effect: "Teslimat şimdi yeniden denenir.", queues: ["deferred"] },
  hold: { label: "Beklet", done: "Bekletiliyor", effect: "Siz bırakana kadar gönderilmez, silinmez.", queues: ["active", "deferred", "incoming"] },
  release: { label: "Bekletmeyi kaldır", done: "Bekletme kaldırıldı", effect: "Gönderim yeniden başlar.", queues: ["hold"] },
  delete: { label: "Sil", done: "Silindi", effect: "İleti alıcıya ulaşmaz, gönderene haber verilmez ve geri getirilemez.", queues: ["active", "deferred", "hold", "incoming", "maildrop"] },
};
export const allowed = (action: QueueAction, items: QueuedMessage[]) => items.filter((item) => ACTIONS[action].queues.includes(item.queue));

export function MessageDetail({ message, onClose, onAct, children }: { message: QueuedMessage; children?: ReactNode; onClose: () => void; onAct: (action: QueueAction) => void }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    mailQueue.log(message.id).then((result) => setLines(result.lines), (err) => setError(errorText(err)));
  }, [message.id]);
  return (
    <Modal
      open
      onClose={onClose}
      title={`İleti ${message.id}`}
      footer={
        <>
          {(Object.keys(ACTIONS) as QueueAction[]).filter((action) => allowed(action, [message]).length > 0).map((action) => (
            <Button key={action} onClick={() => onAct(action)}>{ACTIONS[action].label}</Button>
          ))}
        </>
      }
    >
      <div className="sp-stack">
        <p style={{ overflowWrap: "anywhere" }}>
          <strong>{message.sender || "Boş gönderici (teslimat bildirimi)"}</strong> gönderdi, {formatBytes(message.size)}, {formatDateTime(seconds(message.at))}.{" "}
          {message.attempts > 0 && `${message.attempts} deneme başarısız. `}
          {message.next_at && `Sonraki deneme ${formatDateTime(seconds(message.next_at))}. `}
          {message.expires_at && message.queue !== "hold" && `Teslim edilemezse ${formatDateTime(seconds(message.expires_at))} sonrasında gönderene iade edilir.`}
        </p>
        {children}
        {message.recipients.map((one) => (
          <div key={one.address} style={{ overflowWrap: "anywhere" }}>
            <strong>{one.address}</strong>
            {one.reason && <p>{explainSmtp(one.reason) ?? "Sunucunun yanıtı:"}</p>}
            {one.reason && <p className="sp-mono sp-hint">{one.reason}</p>}
          </div>
        ))}
        {message.recipient_count > message.recipients.length && <p>ve {message.recipient_count - message.recipients.length} alıcı daha</p>}
        <details>
          <summary>Teknik günlük (adresler gizlenir)</summary>
          {error ? <Note tone="err">Günlük okunamadı: {error}</Note> : lines === null ? <LoadingRow /> : <pre className="sp-mono" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{lines.join("\n") || "Bu ileti için günlük satırı kalmamış."}</pre>}
        </details>
      </div>
    </Modal>
  );
}

export function ConfirmAction({ action, items, onClose, onDone }: { action: QueueAction; items: QueuedMessage[]; onClose: () => void; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const { label, done, effect } = ACTIONS[action];
  const strong = action === "delete" || items.length > 1;
  return (
    <FormModal
      title={`${items.length} ileti: ${label.toLocaleLowerCase("tr")}`}
      submitLabel={label}
      onClose={onClose}
      onSubmit={async () => {
        const result = await mailQueue.act(action, items, strong ? password : undefined);
        toast.ok(`${done}: ${result.done} ileti`, result.gone > 0 ? `${result.gone} ileti bu arada kuyruktan çıkmıştı.` : undefined);
        await onDone();
      }}
    >
      <Note tone={action === "delete" ? "warn" : undefined}>{effect}</Note>
      <ul style={{ maxHeight: 200, overflowY: "auto", overflowWrap: "anywhere" }}>
        {items.slice(0, 100).map((item) => (
          <li key={item.id}><span className="sp-mono">{item.id}</span> {item.sender || "-"} → {item.recipients[0]?.address ?? "-"}{item.recipient_count > 1 && ` ve ${item.recipient_count - 1} kişi`}</li>
        ))}
        {items.length > 100 && <li>ve {items.length - 100} ileti daha</li>}
      </ul>
      {strong && (
        <Field label="Panel parolanız">
          <input className="sp-input" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
        </Field>
      )}
    </FormModal>
  );
}
