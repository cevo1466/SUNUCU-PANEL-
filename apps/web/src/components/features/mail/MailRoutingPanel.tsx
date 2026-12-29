"use client";

import { useCallback, useState } from "react";
import type { Domain } from "@/lib/api";
import { mailRules, type ClientSettings, type PlannedRecord } from "@/lib/mail-rules";
import { useAction, useResource } from "@/lib/useResource";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/CopyButton";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { applied } from "./MailRulesPanel";

const RECORD: Record<PlannedRecord["action"], { text: string; tone: "ok" | "warn" | "neutral" }> = {
  ok: { text: "Yerinde", tone: "ok" }, add: { text: "Eklenmeli", tone: "warn" }, change: { text: "Değişmeli", tone: "warn" }, keep: { text: "Dokunulmaz", tone: "neutral" }, unknown: { text: "Bakılamadı", tone: "neutral" },
};
const PLACE = { local: "Bu sunucu", external: "Dış posta sunucusu" } as const;

/** Postanın nerede kabul edildiği, ona göre gereken DNS kayıtları ve posta programı ayarları. */
export function MailRoutingPanel({ domain }: { domain: Domain }) {
  const [shown, setShown] = useState<"local" | "external" | undefined>();
  const data = useResource(useCallback(() => mailRules.routing(domain.id, shown), [domain.id, shown]));
  const client = useResource(useCallback(() => mailRules.client(domain.id), [domain.id]));
  const [confirm, setConfirm] = useState(false);
  const { run } = useAction();
  return (
    <div className="sp-stack">
      <Loaded resource={data} rows={6}>
        {(state) => {
          const chosen = shown ?? state.routing, risky = chosen === "external" && ["here", "none"].includes(state.mx.provider);
          return (
            <Panel>
              <PanelHead title="Posta nereye gidiyor?" note={`Şu an: ${PLACE[state.routing]}`} />
              <PanelBody>
                <div className="sp-stack">
                  {state.warning && <Note tone="warn">{state.warning}</Note>}
                  <p>Yayındaki MX kaydı: <strong>{state.mx.label}</strong>{state.mx.hosts.length > 0 && <span className="sp-hint" translate="no"> ({state.mx.hosts.join(", ")})</span>}</p>
                  <div className="sp-form-grid" style={{ alignItems: "end" }}>
                    <Field label="Bu alan adının postası" hint={chosen === "external" ? "Sitenizin formlarından bu alan adına giden iletiler de dış sunucuya gönderilir." : "İletiler bu sunucudaki posta kutularına gelir."}>
                      <select className="sp-select" value={chosen} onChange={(event) => setShown(event.target.value as "local" | "external")}>
                        <option value="local">Bu sunucu</option>
                        <option value="external">Dış posta sunucusu (Google, Microsoft 365, Yandex…)</option>
                      </select>
                    </Field>
                    <div style={{ alignSelf: "start", paddingTop: 22 }}><Button variant="primary" disabled={chosen === state.routing} onClick={() => setConfirm(true)}>Seçimi uygula</Button></div>
                  </div>
                </div>
              </PanelBody>
              <PanelBody flush>
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <caption className="sp-visually-hidden">{PLACE[chosen]} için gereken DNS kayıtları</caption>
                    <thead><tr><th>Tür</th><th>Ad</th><th>Olması gereken</th><th>Durum</th></tr></thead>
                    <tbody>
                      {state.records.map((record) => (
                        <tr key={record.key}>
                          <td>{record.type}</td>
                          <td data-label="Ad" translate="no" style={{ overflowWrap: "anywhere" }}>{record.name}</td>
                          <td data-label="Olması gereken">
                            {record.wanted && <span className="sp-mono" translate="no" style={{ overflowWrap: "anywhere" }}>{record.wanted}</span>}
                            <div className="sp-hint">{record.note}</div>
                            {record.wanted && record.action !== "ok" && <CopyButton size="sm" variant="ghost" text={record.wanted} />}
                          </td>
                          <td data-label="Durum"><Badge tone={RECORD[record.action].tone}>{RECORD[record.action].text}</Badge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </PanelBody>
              <PanelBody><p className="sp-hint">Bu ekran DNS kayıtlarını değiştirmez. Kayıtları DNS sekmesinden veya alan adınızın yönetildiği yerden düzenleyin.</p></PanelBody>
              <ConfirmDialog
                open={confirm} onClose={() => setConfirm(false)} title={`Posta yönü: ${PLACE[chosen]}`} confirmLabel="Seçimi uygula" destructive={risky}
                description={chosen === "external"
                  ? `${domain.domain_name} için bu sunucu posta kabul etmeyi bırakır.${risky ? " MX kaydı henüz dış sunucuyu göstermiyor; kayıt düzelene kadar gelen iletiler gönderene geri döner." : ""} Buradaki kutular ve içlerindeki iletiler silinmez.`
                  : `${domain.domain_name} iletileri bu sunucudaki kutulara düşer. İnternetten gelen iletilerin buraya ulaşması için MX kaydının da bu sunucuyu göstermesi gerekir.`}
                onConfirm={async () => { if (await run(() => mailRules.setRouting(domain.id, chosen, risky), applied("Posta yönü değişti"))) { setConfirm(false); setShown(undefined); await data.reload(); } }}
              />
            </Panel>
          );
        }}
      </Loaded>
      <Loaded resource={client} rows={4}>{(settings) => <ClientPanel domain={domain} settings={settings} />}</Loaded>
    </div>
  );
}

function ClientPanel({ domain, settings }: { domain: Domain; settings: ClientSettings }) {
  const rows = [["Gelen posta (IMAP, önerilen)", settings.imap], ["Gelen posta (POP3)", settings.pop3], ["Giden posta (SMTP)", settings.smtp], ["Giden posta (SMTP, ikinci seçenek)", settings.smtp_starttls]] as const;
  const text = [`Kullanıcı adı: posta adresinizin tamamı (ornek@${domain.domain_name})`, ...rows.map(([name, row]) => `${name}: ${settings.host}, port ${row.port}, ${row.security}`)].join("\n");
  return (
    <Panel>
      <PanelHead title="Posta programı ayarları" actions={<CopyButton size="sm" text={text} label="Ayarları kopyala" />} />
      <PanelBody flush>
        <div className="sp-table-wrap">
          <table className="sp-table sp-table--stack">
            <thead><tr><th>Kullanım</th><th>Sunucu</th><th>Port</th><th>Güvenlik</th></tr></thead>
            <tbody>{rows.map(([name, row]) => <tr key={name}><td>{name}</td><td data-label="Sunucu" translate="no" className="sp-mono">{settings.host}</td><td data-label="Port">{row.port}</td><td data-label="Güvenlik">{row.security}</td></tr>)}</tbody>
          </table>
        </div>
      </PanelBody>
      <PanelBody><p className="sp-hint">Kullanıcı adı posta adresinin tamamıdır, parola kutunun parolasıdır. Outlook ve Thunderbird bu ayarları çoğu zaman adres yazılınca kendisi bulur.</p></PanelBody>
    </Panel>
  );
}
