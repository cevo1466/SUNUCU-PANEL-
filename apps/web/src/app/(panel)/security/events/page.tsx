"use client";

import Link from "next/link";
import { useState } from "react";
import { security, type SecurityEvent, type SecurityEvents } from "@/lib/security";
import { formatCount, formatDateTime } from "@/lib/format";
import { useAction } from "@/components/features/docker/shared";
import { seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const LEVELS: Array<{ label: string; tone: BadgeTone }> = [
  { label: "Bilgilendirme", tone: "neutral" },
  { label: "Düşük", tone: "info" },
  { label: "Orta", tone: "warn" },
  { label: "Yüksek", tone: "err" },
  { label: "Kritik", tone: "err" },
];
const state = (event: SecurityEvent) => (event.closed_at ? "Kapandı" : event.seen_at ? "Görüldü" : event.ongoing ? "Sürüyor" : "Yeni");

export default function EventsPage() {
  const guard = useGuard(security.events, seconds(60));
  const act = useAction(guard.reload);
  const [closed, setClosed] = useState(false);
  const [level, setLevel] = useState(0);
  const [openId, setOpenId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setBusy(true);
    await act(security.refreshEvents, "Kaynaklar okundu", "Kaynaklar okunamadı", "");
    setBusy(false);
  }

  return (
    <SecurityPage title="Güvenlik olayları" guard={guard} actions={<Button size="sm" disabled={busy} onClick={() => void refresh()}>{busy ? "Denetleniyor" : "Şimdi denetle"}</Button>}>
      {(status) => {
        const rows = status.events.filter((event) => Boolean(event.closed_at) === closed && event.level >= level);
        const open = status.events.find((event) => event.id === openId);
        return (
          <>
            {status.failed.map((source) => (
              <Note key={source.label} tone="warn">{source.label} kontrol edilemedi: {source.error}</Note>
            ))}
            <Panel>
              <PanelHead
                title={closed ? "Kapanan olaylar" : "Açık olaylar"}
                note={status.checked_at ? `Son denetim ${formatDateTime(status.checked_at)}` : "Henüz denetlenmedi"}
                actions={
                  <>
                    <select className="sp-select" aria-label="En düşük seviye" style={{ width: "auto" }} value={level} onChange={(event) => setLevel(Number(event.target.value))}>
                      <option value={0}>Bütün seviyeler</option>
                      {LEVELS.slice(1).map((item, index) => (
                        <option key={item.label} value={index + 1}>{index === 3 ? item.label : `${item.label} ve üstü`}</option>
                      ))}
                    </select>
                    <Button size="sm" onClick={() => setClosed(!closed)}>{closed ? "Açık olaylar" : "Kapananlar"}</Button>
                  </>
                }
              />
              <PanelBody flush>
                {rows.length === 0 ? (
                  <EmptyState
                    title={closed ? "Kapanan olay yok" : "Açık olay yok"}
                    text={closed ? undefined : "Hatalı girişler, engeller, WAF, tarama, posta, SSL, DNS ve servis kesintileri beş dakikada bir denetlenir."}
                  />
                ) : (
                  <div className="sp-table-wrap">
                    <table className="sp-table sp-table--stack">
                      <thead>
                        <tr>
                          <th>Seviye</th>
                          <th>Olay</th>
                          <th>Sayı</th>
                          <th>Son görülme</th>
                          <th>Durum</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((event) => (
                          <tr key={event.id}>
                            <td><Badge tone={LEVELS[event.level].tone}>{LEVELS[event.level].label}</Badge></td>
                            <td data-label="Olay">
                              <strong>{event.label}</strong>
                              <div style={{ overflowWrap: "anywhere" }}>{event.detail}</div>
                            </td>
                            <td data-label="Sayı">{event.ongoing ? "-" : formatCount(event.count)}</td>
                            <td data-label="Son görülme">{formatDateTime(event.last_at)}</td>
                            <td data-label="Durum">{state(event)}</td>
                            <td className="sp-cell-actions">
                              <Button size="sm" variant="ghost" onClick={() => setOpenId(event.id)}>İncele</Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
            <Notifications status={status} onSave={(value) => act(() => security.saveNotifyLevel(value), "Bildirim seviyesi kaydedildi", "Kaydedilemedi", "")} />
            {open && (
              <Detail
                event={open}
                onClose={() => setOpenId(null)}
                onChange={async (action) => {
                  await act(() => security.changeEvent(open.id, action), action === "seen" ? "Görüldü olarak işaretlendi" : "Olay kapatıldı", "İşaretlenemedi", "");
                  if (action === "close") setOpenId(null);
                }}
              />
            )}
          </>
        );
      }}
    </SecurityPage>
  );
}

function Notifications({ status, onSave }: { status: SecurityEvents; onSave: (level: number | null) => void }) {
  return (
    <Panel>
      <PanelHead title="Telegram bildirimi" />
      <PanelBody>
        <Field label="Bildirilecek olaylar" hint="Olay ilk açıldığında ve seviyesi yükseldiğinde bir kez bildirilir. Tarama, gönderim limiti ve kesinti bildirimleri kendi ayarlarıyla gider.">
          <select className="sp-select" value={status.notify_level ?? ""} onChange={(event) => onSave(event.target.value === "" ? null : Number(event.target.value))}>
            {LEVELS.map((item, index) => (
              <option key={item.label} value={index}>{index === 0 ? "Hepsi" : index === 4 ? "Yalnız kritik" : `${item.label} ve üstü`}</option>
            ))}
            <option value="">Bildirme</option>
          </select>
        </Field>
        {!status.telegram && <Note>Telegram bağlı değil. Sunucudaki .env dosyasına TELEGRAM_BOT_TOKEN ve TELEGRAM_CHAT_ID eklenince bildirimler başlar.</Note>}
      </PanelBody>
    </Panel>
  );
}

function Detail({ event, onClose, onChange }: { event: SecurityEvent; onClose: () => void; onChange: (action: "seen" | "close") => Promise<void> }) {
  const facts: Array<[string, string]> = [
    ["Seviye", LEVELS[event.level].label],
    ["Durum", state(event)],
    ...(event.domain ? [["Alan adı", event.domain] as [string, string]] : []),
    ...(event.subject ? [["Kaynak", event.subject] as [string, string]] : []),
    ["İlk görülme", formatDateTime(event.first_at)],
    ["Son görülme", formatDateTime(event.last_at)],
  ];
  return (
    <Modal
      open
      title={event.label}
      onClose={onClose}
      footer={
        !event.closed_at && (
          <>
            {!event.seen_at && <Button onClick={() => void onChange("seen")}>Görüldü</Button>}
            {!event.ongoing && <Button variant="primary" onClick={() => void onChange("close")}>Olayı kapat</Button>}
          </>
        )
      }
    >
      <div className="sp-stack">
        <p style={{ overflowWrap: "anywhere" }}>{event.detail}</p>
        <dl className="sp-facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div><strong>Muhtemel etki</strong><p>{event.impact}</p></div>
        <div><strong>Önerilen çözüm</strong><p>{event.advice}</p></div>
        <p><Link className="sp-link" href={event.href}>İlgili sayfayı aç</Link></p>
        {event.history.length > 0 && (
          <div>
            <strong>İşlem geçmişi</strong>
            {event.history.map((row) => (
              <p key={row.at} className="sp-hint">{formatDateTime(row.at)}: {row.actor}, {row.text.toLocaleLowerCase("tr")}</p>
            ))}
          </div>
        )}
        {event.ongoing && !event.closed_at && <p className="sp-hint">Sorun giderilince olay kendiliğinden kapanır.</p>}
      </div>
    </Modal>
  );
}
