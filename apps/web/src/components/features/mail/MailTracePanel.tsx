"use client";

import { useCallback, useState } from "react";
import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { looksLikeAddress, mailRules } from "@/lib/mail-rules";
import { explainSmtp } from "@/lib/mail-server";
import { useResource } from "@/lib/useResource";
import { Badge, EmptyState, Field, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const STATES: Record<string, { label: string; tone: BadgeTone }> = { sent: { label: "Teslim edildi", tone: "ok" }, deferred: { label: "Ertelendi", tone: "warn" }, bounced: { label: "Geri döndü", tone: "err" }, rejected: { label: "Kabul edilmedi", tone: "err" }, waiting: { label: "Sırada", tone: "info" } };

/** "İletim gitti mi?" sorusunun yanıtı: sırada bekleyenler ve son teslimat denemeleri. */
export function MailTracePanel({ domain }: { domain: Domain }) {
  const [text, setText] = useState("");
  const [address, setAddress] = useState("");
  const data = useResource(useCallback(() => mailRules.trace(domain.id, address), [domain.id, address]));
  const wrong = text.trim() !== "" && !looksLikeAddress(text.trim());
  const rows = [
    ...(data.data?.waiting ?? []).map((row) => ({ at: row.at, sender: row.sender, recipient: row.recipient, state: "waiting", reason: row.reason })),
    ...(data.data?.deliveries ?? []).map((row) => ({ at: row.at, sender: row.sender, recipient: row.recipient, state: row.state, reason: row.reason })),
  ];
  const pages = usePages(rows, 25, address);
  return (
    <Panel>
      <PanelHead title="Teslimat takibi" note={data.data ? `${rows.length} kayıt` : undefined} actions={<Button size="sm" loading={data.loading} onClick={() => void data.reload()}>Yenile</Button>} />
      <PanelBody>
        <form className="sp-row" style={{ alignItems: "flex-start" }} onSubmit={(event) => { event.preventDefault(); if (!wrong) setAddress(text.trim().toLowerCase()); }}>
          <Field label="Gönderen veya alıcı adresi" className="sp-field--grow" error={wrong ? "Adresi tam yazın." : undefined}><input className="sp-input" type="search" value={text} onChange={(event) => setText(event.target.value)} placeholder={`ornek@${domain.domain_name}`} /></Field>
          <div style={{ paddingTop: 22 }}><Button type="submit" disabled={wrong}><MagnifyingGlassIcon aria-hidden="true" />Ara</Button></div>
        </form>
      </PanelBody>
      <PanelBody flush>
        <Loaded resource={data} bare>
          {() => rows.length === 0 ? <EmptyState title="Kayıt yok" text={address ? "Bu adresle ilgili bir teslimat denemesi bulunamadı. İleti sunucuya hiç gelmemiş olabilir." : "Son günlüklerde bu alan adının iletisi yok."} /> : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead><tr><th>Zaman</th><th>Gönderen</th><th>Alıcı</th><th>Sonuç</th></tr></thead>
                <tbody>
                  {pages.items.map((row, index) => (
                    <tr key={`${row.at}-${index}`}>
                      <td>{formatDateTime(row.at * 1000)}</td>
                      <td data-label="Gönderen" translate="no" style={{ overflowWrap: "anywhere" }}>{row.sender || "Bilinmiyor"}</td>
                      <td data-label="Alıcı" translate="no" style={{ overflowWrap: "anywhere" }}>{row.recipient}</td>
                      <td data-label="Sonuç">
                        <Badge tone={STATES[row.state]?.tone}>{STATES[row.state]?.label ?? row.state}</Badge>
                        {row.state !== "sent" && row.reason && <div className="sp-hint" style={{ overflowWrap: "anywhere" }}>{explainSmtp(row.reason) ?? row.reason}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Loaded>
      </PanelBody>
      {pages.pages > 1 && <PanelBody><Pager {...pages} /></PanelBody>}
      <PanelBody><p className="sp-hint">&quot;Teslim edildi&quot; karşı sunucunun iletiyi aldığını gösterir. Gelen kutusuna mı spam klasörüne mi koyduğu buradan görülemez.</p></PanelBody>
    </Panel>
  );
}
