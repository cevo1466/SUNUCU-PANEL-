"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { formatBytes, formatDateTime } from "@/lib/format";
import { explainSmtp, filterDeliveries, mailDeliveries, type Delivery, type DeliveryFilter } from "@/lib/mail-server";
import { seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const FILTERS: Array<[DeliveryFilter, string]> = [
  ["all", "Tümü"],
  ["problem", "Teslim edilmeyenler"],
  ["out", "Giden"],
  ["in", "Gelen"],
];
const STATES: Record<string, { label: string; tone: BadgeTone }> = {
  sent: { label: "Teslim edildi", tone: "ok" },
  deferred: { label: "Ertelendi", tone: "warn" },
  bounced: { label: "Geri döndü", tone: "err" },
  rejected: { label: "Kabul edilmedi", tone: "err" },
};
const stateOf = (state: string) => STATES[state] ?? { label: state, tone: "neutral" as const };
const senderText = (row: Delivery) => (row.sender === null ? "Bilinmiyor" : row.sender || "Teslimat bildirimi");

export default function DeliveriesPage() {
  const guard = useGuard(mailDeliveries, 30_000);
  const [filter, setFilter] = useState<DeliveryFilter>("all");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Delivery | null>(null);
  const shown = useMemo(() => filterDeliveries(guard.data?.deliveries ?? [], filter, search), [guard.data, filter, search]);
  return (
    <SecurityPage title="Teslimat günlükleri" section={<Link href="/mail">E-posta</Link>} guard={guard} actions={<Button size="sm" onClick={() => void guard.reload()}>Yenile</Button>}>
      {({ deliveries }) => (
        <>
          <Panel>
            <PanelHead title="Teslimat denemeleri" note={deliveries.length ? `Son ${deliveries.length}` : undefined} />
            <PanelBody>
              <div className="sp-row">
                <select className="sp-input" style={{ flex: "0 1 200px" }} aria-label="Göster" value={filter} onChange={(event) => setFilter(event.target.value as DeliveryFilter)}>
                  {FILTERS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
                <input className="sp-input" style={{ flex: "1 1 220px" }} type="search" placeholder="Adres, sunucu veya yanıt metni" aria-label="Ara" value={search} onChange={(event) => setSearch(event.target.value)} />
              </div>
            </PanelBody>
            <PanelBody flush>
              {shown.length === 0 ? <EmptyState title={deliveries.length === 0 ? "Günlükte teslimat yok" : "Bu aramaya uyan kayıt yok"} /> : <Deliveries rows={shown} onOpen={setOpen} />}
            </PanelBody>
          </Panel>
          {open && <Detail row={open} onClose={() => setOpen(null)} />}
        </>
      )}
    </SecurityPage>
  );
}

function Deliveries({ rows, onOpen }: { rows: Delivery[]; onOpen: (row: Delivery) => void }) {
  return (
    <div className="sp-table-wrap" style={{ maxHeight: 680, overflowY: "auto" }}>
      <table className="sp-table sp-table--stack">
        <thead><tr><th>Zaman</th><th>Yön</th><th>Gönderici</th><th>Alıcı</th><th>Sonuç</th><th /></tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.id}-${row.at}-${index}`}>
              <td>{formatDateTime(seconds(row.at))}</td>
              <td data-label="Yön">{row.direction === "out" ? "Giden" : "Gelen"}</td>
              <td data-label="Gönderici" style={{ overflowWrap: "anywhere" }}>{senderText(row)}</td>
              <td data-label="Alıcı" style={{ overflowWrap: "anywhere" }}>{row.recipient}</td>
              <td data-label="Sonuç"><Badge tone={stateOf(row.state).tone}>{stateOf(row.state).label}</Badge></td>
              <td className="sp-cell-actions"><Button size="sm" variant="ghost" onClick={() => onOpen(row)}>İncele</Button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Detail({ row, onClose }: { row: Delivery; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} title={stateOf(row.state).label} footer={<Button onClick={onClose}>Kapat</Button>}>
      <div className="sp-stack" style={{ overflowWrap: "anywhere" }}>
        <p>
          <strong>{senderText(row)}</strong> → <strong>{row.recipient}</strong>
          <br />
          {formatDateTime(seconds(row.at))}{row.size !== null && `, ${formatBytes(row.size)}`}
        </p>
        {row.state !== "sent" && <p>{explainSmtp(row.reason) ?? "Neden aşağıdaki yanıtta yazıyor."}</p>}
        {row.state === "sent" && row.direction === "out" && <p>Karşı sunucu iletiyi aldı. Gelen kutusuna mı spam klasörüne mi koyduğu buradan görülemez.</p>}
        {row.relay && <p>{row.direction === "out" ? "Karşı sunucu" : "Bağlanan"}: <span className="sp-mono">{row.relay}</span></p>}
        <p className="sp-mono sp-hint">{row.reason}</p>
      </div>
    </Modal>
  );
}
