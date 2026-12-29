"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { formatBytes, formatDateTime } from "@/lib/format";
import { mailQueue, spamFilter, spamReasons, type QueueAction, type QueuedMessage, type SpamResult } from "@/lib/mail-server";
import { ConfirmAction, MessageDetail } from "@/components/features/mail/queue";
import { seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { EmptyState, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const ALLOWED: QueueAction[] = ["release", "delete"];

export default function QuarantinePage() {
  const read = useCallback(async () => {
    const [queue, spam] = await Promise.all([mailQueue.list(), spamFilter.read()]);
    return { messages: queue.messages.filter((item) => item.spam), results: new Map(spam.recent.map((item) => [item.id, item])), installed: spam.installed };
  }, []);
  const guard = useGuard(read, 20_000);
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState<QueuedMessage | null>(null);
  const [asking, setAsking] = useState<{ action: QueueAction; items: QueuedMessage[] } | null>(null);
  const chosen = (guard.data?.messages ?? []).filter((item) => picked.includes(item.id));

  return (
    <SecurityPage title="Karantina" section={<Link href="/mail">E-posta</Link>} guard={guard} actions={<Button size="sm" onClick={() => void guard.reload()}>Yenile</Button>}>
      {({ messages, results, installed }) => (
        <>
          {!installed && <Note>Spam filtresi kurulu değil, yeni ileti karantinaya alınmaz. <Link href="/mail/spam">Spam yönetimi</Link></Note>}
          <Panel>
            <PanelHead title="Bekletilen spam" note={messages.length ? `${messages.length} ileti` : undefined} />
            {chosen.length > 0 && (
              <PanelBody>
                <div className="sp-row">
                  <strong style={{ flex: "1 1 100px" }}>{chosen.length} ileti seçili</strong>
                  {ALLOWED.map((action) => <Button key={action} size="sm" onClick={() => setAsking({ action, items: chosen })}>{action === "release" ? "Alıcıya teslim et" : "Sil"}</Button>)}
                </div>
              </PanelBody>
            )}
            <PanelBody flush>
              {messages.length === 0 ? (
                <EmptyState title="Karantina boş" text="Puanı yüksek iletiler alıcıya ulaşmadan burada bekler; siz karar verene kadar silinmez." />
              ) : (
                <Messages messages={messages} results={results} picked={picked} onPick={setPicked} onOpen={setOpen} />
              )}
            </PanelBody>
          </Panel>
          {open && (
            <MessageDetail message={open} onClose={() => setOpen(null)} onAct={(action) => { setAsking({ action, items: [open] }); setOpen(null); }}>
              <Reasons result={results.get(open.id)} />
            </MessageDetail>
          )}
          {asking && <ConfirmAction {...asking} onClose={() => setAsking(null)} onDone={async () => { setPicked([]); await guard.reload(); }} />}
        </>
      )}
    </SecurityPage>
  );
}

function Reasons({ result }: { result?: SpamResult }) {
  if (!result) return <Note>Bu iletinin puanı günlükte kalmamış.</Note>;
  return (
    <div>
      <p><strong>Spam puanı {result.score}</strong>, gönderen sunucu <span className="sp-mono">{result.ip}</span></p>
      <ul>{result.reasons.map((one) => <li key={one.name}><span className="sp-mono">{one.name}</span> {one.score}</li>)}</ul>
    </div>
  );
}

function Messages({ messages, results, picked, onPick, onOpen }: { messages: QueuedMessage[]; results: Map<string, SpamResult>; picked: string[]; onPick: (ids: string[]) => void; onOpen: (message: QueuedMessage) => void }) {
  const all = messages.every((item) => picked.includes(item.id));
  return (
    <div className="sp-table-wrap">
      <table className="sp-table sp-table--stack">
        <thead>
          <tr>
            <th><input type="checkbox" aria-label="Hepsini seç" checked={all} onChange={() => onPick(all ? [] : messages.map((item) => item.id))} /></th>
            <th>Gönderici</th>
            <th>Alıcı</th>
            <th>Puan</th>
            <th>Neden</th>
            <th>Boyut</th>
            <th>Geliş</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {messages.map((item) => {
            const result = results.get(item.id);
            return (
              <tr key={item.id}>
                <td><input type="checkbox" aria-label={`${item.sender || item.id} seç`} checked={picked.includes(item.id)} onChange={(event) => onPick(event.target.checked ? [...picked, item.id] : picked.filter((id) => id !== item.id))} /></td>
                <td data-label="Gönderici" style={{ overflowWrap: "anywhere" }}>{item.sender || "-"}</td>
                <td data-label="Alıcı" style={{ overflowWrap: "anywhere" }}>{item.recipients[0]?.address ?? "-"}{item.recipient_count > 1 && ` ve ${item.recipient_count - 1} kişi`}</td>
                <td data-label="Puan">{result?.score ?? "-"}</td>
                <td data-label="Neden" style={{ maxWidth: 260, overflowWrap: "anywhere" }}>{result ? spamReasons(result).slice(0, 3).join(", ") : "-"}</td>
                <td data-label="Boyut">{formatBytes(item.size)}</td>
                <td data-label="Geliş">{formatDateTime(seconds(item.at))}</td>
                <td className="sp-cell-actions"><Button size="sm" variant="ghost" onClick={() => onOpen(item)}>İncele</Button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
