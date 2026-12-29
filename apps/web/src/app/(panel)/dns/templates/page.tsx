"use client";

import Link from "next/link";
import { useState } from "react";
import { dnsTemplates, parseTemplateLines, templateLines, type DnsTemplate } from "@/lib/dns";
import { FormModal } from "@/components/features/docker/shared";
import { seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

export default function DnsTemplatesPage() {
  const guard = useGuard(dnsTemplates.list, seconds(60));
  const [editing, setEditing] = useState<DnsTemplate | "new" | null>(null);
  const [removing, setRemoving] = useState<DnsTemplate | null>(null);
  return (
    <SecurityPage title="DNS şablonları" section={<Link href="/dns">DNS</Link>} guard={guard} actions={<Button size="sm" variant="primary" onClick={() => setEditing("new")}>Şablon ekle</Button>}>
      {({ templates }) => (
        <>
          <Note>Şablonlar DNS bölgeleri sayfasındaki &quot;Şablon uygula&quot; düğmesiyle kullanılır. Hangi kaydın değişeceği uygulanmadan önce gösterilir.</Note>
          {templates.map((item) => (
            <Panel key={item.id}>
              <PanelHead
                title={item.name}
                actions={item.builtin ? <Badge>Hazır</Badge> : <><Button size="sm" onClick={() => setEditing(item)}>Düzenle</Button><Button size="sm" variant="ghost" onClick={() => setRemoving(item)}>Sil</Button></>}
              />
              <PanelBody>
                <pre className="sp-mono" style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 12 }}>{templateLines(item.records)}</pre>
                {item.note && <p className="sp-hint" style={{ marginTop: 8 }}>{item.note}</p>}
              </PanelBody>
            </Panel>
          ))}
          {editing && <TemplateEditor template={editing === "new" ? null : editing} onClose={() => setEditing(null)} reload={guard.reload} />}
          {removing && (
            <FormModal title="Şablonu sil" submitLabel="Sil" onClose={() => setRemoving(null)} onSubmit={async () => { await dnsTemplates.remove(removing.id); await guard.reload(); }}>
              <p><strong>{removing.name}</strong> silinir. Bu şablonla eklenmiş kayıtlar değişmez.</p>
            </FormModal>
          )}
        </>
      )}
    </SecurityPage>
  );
}

function TemplateEditor({ template, onClose, reload }: { template: DnsTemplate | null; onClose: () => void; reload: () => Promise<void> }) {
  const [name, setName] = useState(template?.name ?? "");
  const [text, setText] = useState(template ? templateLines(template.records) : "");
  return (
    <FormModal title={template ? "Şablonu düzenle" : "Şablon ekle"} submitLabel="Kaydet" onClose={onClose} onSubmit={async () => { await dnsTemplates.save(name, parseTemplateLines(text)); await reload(); }}>
      <Field label="Ad"><input className="sp-input" required maxLength={80} readOnly={Boolean(template)} value={name} onChange={(event) => setName(event.target.value)} /></Field>
      <Field label="Kayıtlar" hint="Her satıra tür, ad ve değer. {domain} alan adının, {ip} bu sunucunun adresinin yerine geçer.">
        <textarea className="sp-input sp-mono" rows={8} required spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} placeholder={"A @ {ip}\nMX @ 10 mail.{domain}\nTXT @ v=spf1 mx -all"} />
      </Field>
    </FormModal>
  );
}
