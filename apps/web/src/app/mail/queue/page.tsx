"use client";

import { useEffect, useMemo, useState } from "react";
import { formatBytes, formatDateTime } from "@/lib/format";
import { explainSmtp, filterQueue, mailQueue, type QueueAction, type QueuedMessage, type QueueName } from "@/lib/mail-server";
import { errorText, FormModal } from "@/components/features/docker/shared";
import { seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, LoadingRow, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

const QUEUES: Record<QueueName, { label: string; tone: BadgeTone }> = {
  active: { label: "Gönderiliyor", tone: "info" },
  deferred: { label: "Ertelendi", tone: "warn" },
  hold: { label: "Bekletiliyor", tone: "neutral" },
  incoming: { label: "Yeni geldi", tone: "info" },
  maildrop: { label: "Yeni geldi", tone: "info" },
};
const FILTERS: Array<[QueueName | "all", string]> = [
  ["all", "Tümü"],
  ["active", "Etkin"],
  ["deferred", "Ertelenmiş"],
  ["hold", "Bekletilen"],
];
const ACTIONS: Record<QueueAction, { label: string; done: string; effect: string; queues: QueueName[] }> = {
  retry: { label: "Yeniden dene", done: "Yeniden deneniyor", effect: "Teslimat şimdi yeniden denenir.", queues: ["deferred"] },
  hold: { label: "Beklet", done: "Bekletiliyor", effect: "Siz bırakana kadar gönderilmez, silinmez.", queues: ["active", "deferred", "incoming"] },
  release: { label: "Bekletmeyi kaldır", done: "Bekletme kaldırıldı", effect: "Gönderim yeniden başlar.", queues: ["hold"] },
  delete: { label: "Sil", done: "Silindi", effect: "İleti alıcıya ulaşmaz, gönderene haber verilmez ve geri getirilemez.", queues: ["active", "deferred", "hold", "incoming", "maildrop"] },
};
const allowed = (action: QueueAction, items: QueuedMessage[]) => items.filter((item) => ACTIONS[action].queues.includes(item.queue));

export default function MailQueuePage() {
  const guard = useGuard(mailQueue.list, 15_000);
  const [queue, setQueue] = useState<QueueName | "all">("all");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState<QueuedMessage | null>(null);
  const [asking, setAsking] = useState<{ action: QueueAction; items: QueuedMessage[] } | null>(null);
  const shown = useMemo(() => filterQueue(guard.data?.messages ?? [], queue, search), [guard.data, queue, search]);
  const chosen = shown.filter((item) => picked.includes(item.id));

  return (
    <SecurityPage title="Mail kuyruğu" section="E-posta" guard={guard} actions={<Button size="sm" onClick={() => void guard.reload()}>Yenile</Button>}>
      {(data) => (
        <>
          <Panel>
            <PanelHead title="Bekleyen iletiler" note={data.total > data.messages.length ? `${data.total} iletinin en yeni ${data.messages.length} tanesi` : String(data.total)} />
            <PanelBody>
              <div className="sp-row">
                <select className="sp-input" style={{ flex: "0 1 180px" }} aria-label="Durum" value={queue} onChange={(event) => setQueue(event.target.value as QueueName | "all")}>
                  {FILTERS.map(([key, label]) => (
                    <option key={key} value={key}>{label} ({key === "all" ? data.total : (data.counts[key] ?? 0)})</option>
                  ))}
                </select>
                <input className="sp-input" style={{ flex: "1 1 220px" }} type="search" placeholder="Adres, hata metni veya kuyruk numarası" aria-label="Ara" value={search} onChange={(event) => setSearch(event.target.value)} />
              </div>
              {chosen.length > 0 && (
                <div className="sp-row" style={{ marginTop: 10 }}>
                  <strong style={{ flex: "1 1 100px" }}>{chosen.length} ileti seçili</strong>
                  {(Object.keys(ACTIONS) as QueueAction[]).map((action) => {
                    const items = allowed(action, chosen);
                    return items.length > 0 && <Button key={action} size="sm" onClick={() => setAsking({ action, items })}>{ACTIONS[action].label} ({items.length})</Button>;
                  })}
                </div>
              )}
            </PanelBody>
            <PanelBody flush>
              {shown.length === 0 ? (
                <EmptyState title={data.total === 0 ? "Kuyruk boş" : "Bu aramaya uyan ileti yok"} text={data.total === 0 ? "Bütün iletiler teslim edildi." : undefined} />
              ) : (
                <QueueTable messages={shown} picked={picked} onPick={setPicked} onOpen={setOpen} />
              )}
            </PanelBody>
          </Panel>
          {open && <Detail message={open} onClose={() => setOpen(null)} onAct={(action) => { setAsking({ action, items: [open] }); setOpen(null); }} />}
          {asking && <Confirm {...asking} onClose={() => setAsking(null)} onDone={async () => { setPicked([]); await guard.reload(); }} />}
        </>
      )}
    </SecurityPage>
  );
}

function QueueTable({ messages, picked, onPick, onOpen }: { messages: QueuedMessage[]; picked: string[]; onPick: (ids: string[]) => void; onOpen: (message: QueuedMessage) => void }) {
  const all = messages.every((item) => picked.includes(item.id));
  return (
    <div className="sp-table-wrap">
      <table className="sp-table sp-table--stack">
        <thead>
          <tr>
            <th><input type="checkbox" aria-label="Görünen iletilerin hepsini seç" checked={all} onChange={() => onPick(all ? [] : messages.map((item) => item.id))} /></th>
            <th>Numara</th>
            <th>Gönderici</th>
            <th>Alıcı</th>
            <th>Boyut</th>
            <th>Geliş</th>
            <th>Durum</th>
            <th>Son hata</th>
            <th>Sonraki deneme</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {messages.map((item) => {
            const reason = item.recipients.find((one) => one.reason)?.reason ?? "";
            return (
              <tr key={item.id}>
                <td><input type="checkbox" aria-label={`${item.id} seç`} checked={picked.includes(item.id)} onChange={(event) => onPick(event.target.checked ? [...picked, item.id] : picked.filter((id) => id !== item.id))} /></td>
                <td data-label="Numara" className="sp-mono">{item.id}</td>
                <td data-label="Gönderici" style={{ overflowWrap: "anywhere" }}>{item.sender || "-"}</td>
                <td data-label="Alıcı" style={{ overflowWrap: "anywhere" }}>{item.recipients[0]?.address ?? "-"}{item.recipient_count > 1 && ` ve ${item.recipient_count - 1} kişi`}</td>
                <td data-label="Boyut">{formatBytes(item.size)}</td>
                <td data-label="Geliş">{formatDateTime(seconds(item.at))}</td>
                <td data-label="Durum"><Badge tone={QUEUES[item.queue].tone}>{QUEUES[item.queue].label}</Badge></td>
                <td data-label="Son hata" style={{ overflowWrap: "anywhere", maxWidth: 260 }}>{explainSmtp(reason) ?? (reason ? reason.slice(0, 120) : "-")}</td>
                <td data-label="Sonraki deneme">{item.next_at ? formatDateTime(seconds(item.next_at)) : "-"}</td>
                <td className="sp-cell-actions"><Button size="sm" variant="ghost" onClick={() => onOpen(item)}>İncele</Button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Detail({ message, onClose, onAct }: { message: QueuedMessage; onClose: () => void; onAct: (action: QueueAction) => void }) {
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
          {message.expires_at && `Teslim edilemezse ${formatDateTime(seconds(message.expires_at))} sonrasında gönderene iade edilir.`}
        </p>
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

function Confirm({ action, items, onClose, onDone }: { action: QueueAction; items: QueuedMessage[]; onClose: () => void; onDone: () => Promise<void> }) {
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
