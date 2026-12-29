"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { accounts } from "@/lib/accounts";
import { formatCount, formatDateTime } from "@/lib/format";
import { license, type Entitlements, type License, type Provider } from "@/lib/license";
import { useAction, useResource } from "@/lib/useResource";
import { PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Loaded } from "@/components/ui/Loaded";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { SaveBar } from "@/components/ui/SaveBar";

const STATUS: Record<string, { text: string; tone: BadgeTone }> = { queued: { text: "Bekliyor", tone: "info" }, done: { text: "İşlendi", tone: "ok" }, failed: { text: "Başarısız", tone: "err" } };

/** Hesap ve alan adı açma hakkı. Çalışan hiçbir hizmeti etkilemez; gerçek bir ödeme sistemine bağlanmaz. */
export default function LicensePage() {
  const data = useResource(license.read);
  return (
    <>
      <PageHeader title="Lisans ve faturalama" breadcrumb={<><Link href="/tools">Araçlar ve ayarlar</Link><ChevronRightIcon aria-hidden="true" /><span aria-current="page">Lisans ve faturalama</span></>} />
      <Loaded resource={data} rows={6}>
        {(state) => (
          <div className="sp-stack">
            <Note>Bu bölüm kapalıyken panel sınırsız çalışır. Açık olsa bile yalnız yeni hesap ve alan adı açmayı sınırlar; var olan siteler, posta ve veritabanları hiçbir durumda durmaz.</Note>
            <Rights key={JSON.stringify([state.provider, state.entitlements])} state={state} onSaved={data.setData} />
            {state.test && <TestProvider key={JSON.stringify(state.test)} state={state} onSaved={data.setData} onEvent={data.reload} />}
            {state.provider !== "none" && <Events state={state} onChange={data.reload} />}
          </div>
        )}
      </Loaded>
    </>
  );
}

function EntitlementFields({ value, onChange }: { value: Entitlements; onChange: (value: Entitlements) => void }) {
  const number = (text: string) => (text.trim() === "" ? null : Math.max(0, Math.trunc(Number(text)) || 0));
  return (
    <div className="sp-form-grid">
      <Field label="Ad"><input className="sp-input" maxLength={80} value={value.label} onChange={(event) => onChange({ ...value, label: event.target.value })} /></Field>
      <Field label="En çok hesap"><input className="sp-input" type="number" min={0} placeholder="Sınırsız" value={value.max_accounts ?? ""} onChange={(event) => onChange({ ...value, max_accounts: number(event.target.value) })} /></Field>
      <Field label="En çok alan adı"><input className="sp-input" type="number" min={0} placeholder="Sınırsız" value={value.max_domains ?? ""} onChange={(event) => onChange({ ...value, max_domains: number(event.target.value) })} /></Field>
      <Field label="Geçerlilik bitişi" hint="Boşsa süresiz."><input className="sp-input" type="date" value={value.valid_until ?? ""} onChange={(event) => onChange({ ...value, valid_until: event.target.value || null })} /></Field>
    </div>
  );
}

function Rights({ state, onSaved }: { state: License; onSaved: (state: License) => void }) {
  const { busy, error, run } = useAction();
  const [provider, setProvider] = useState<Provider>(state.provider);
  const [rights, setRights] = useState(state.entitlements);
  const dirty = provider !== state.provider || (provider === "local" && JSON.stringify(rights) !== JSON.stringify(state.entitlements));
  const limit = (used: number, max: number | null) => `${formatCount(used)} / ${max === null ? "sınırsız" : formatCount(max)}`;
  return (
    <Panel>
      <PanelHead title="Haklar" note={state.providers[state.provider]} actions={state.provider === "test" && <Button size="sm" loading={busy === "check"} onClick={() => void run(license.check, "Haklar yeniden okundu", "check").then((next) => next && onSaved(next))}>Şimdi denetle</Button>} />
      <PanelBody>
        <div className="sp-stack">
          {state.error && <Note tone="warn">Sağlayıcıya ulaşılamadı: {state.error} Son bilinen haklar geçerli{state.ok_at && ` (${formatDateTime(state.ok_at)})`}.</Note>}
          {[...new Set([state.problems.accounts, state.problems.domains])].filter(Boolean).map((text) => <Note key={text} tone="warn">{text}</Note>)}
          {state.provider !== "none" && <p>Hesap: <strong>{limit(state.used.accounts, state.entitlements.max_accounts)}</strong>, alan adı: <strong>{limit(state.used.domains, state.entitlements.max_domains)}</strong></p>}
          <Field label="Kaynak" className="sp-field--half"><select className="sp-select" value={provider} onChange={(event) => setProvider(event.target.value as Provider)}>{Object.entries(state.providers).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></Field>
          {provider === "local" && <EntitlementFields value={rights} onChange={setRights} />}
          <SaveBar dirty={dirty} busy={busy === "save"} error={error} onSave={() => void run(() => license.save(provider, rights), "Lisans ayarı kaydedildi", "save").then((next) => next && onSaved(next))} />
        </div>
      </PanelBody>
    </Panel>
  );
}

function TestProvider({ state, onSaved, onEvent }: { state: License; onSaved: (state: License) => void; onEvent: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const people = useResource(accounts.report);
  const [remote, setRemote] = useState(state.test!.remote);
  const [down, setDown] = useState(state.test!.down);
  const [event, setEvent] = useState({ kind: Object.keys(state.inbound)[0], user: 0, months: 1 });
  const user = event.user || people.data?.accounts[0]?.id || 0;
  return (
    <Panel>
      <PanelHead title="Test sağlayıcısı" note="Bu sunucunun içinde çalışır, ödeme almaz" />
      <PanelBody>
        <div className="sp-stack">
          <EntitlementFields value={remote} onChange={setRemote} />
          <label className="sp-check"><input type="checkbox" checked={down} onChange={(change) => setDown(change.target.checked)} /><span>Kesintiyi dene: sağlayıcı yanıt vermesin</span></label>
          <SaveBar dirty={JSON.stringify([remote, down]) !== JSON.stringify([state.test!.remote, state.test!.down])} busy={busy === "remote"} error={error} label="Test haklarını uygula" onSave={() => void run(() => license.test(remote, down), "Test hakları uygulandı", "remote").then((next) => next && onSaved(next))} />
          <hr className="sp-divider" />
          <div className="sp-form-grid">
            <Field label="Gelen olay" hint={state.inbound[event.kind]}><select className="sp-select" value={event.kind} onChange={(change) => setEvent({ ...event, kind: change.target.value })}>{Object.keys(state.inbound).map((kind) => <option key={kind} value={kind} translate="no">{kind}</option>)}</select></Field>
            <Field label="Hesap"><select className="sp-select" value={user} onChange={(change) => setEvent({ ...event, user: Number(change.target.value) })}>{people.data?.accounts.map((item) => <option key={item.id} value={item.id} translate="no">{item.username}</option>)}</select></Field>
            <Field label="Ay"><input className="sp-input" type="number" min={1} max={120} value={event.months} onChange={(change) => setEvent({ ...event, months: Math.min(120, Math.max(1, Number(change.target.value) || 1)) })} /></Field>
          </div>
          <div><Button loading={busy === "event"} disabled={!user} onClick={() => void run(() => license.event({ id: `test-${crypto.randomUUID()}`, kind: event.kind, user_id: user, months: event.months }), (result) => result.error ?? "Olay işlendi", "event").then(onEvent)}>Olayı gönder</Button></div>
        </div>
      </PanelBody>
    </Panel>
  );
}

function Events({ state, onChange }: { state: License; onChange: () => Promise<void> }) {
  const { busy, run } = useAction();
  return (
    <Panel>
      <PanelHead title="Olaylar" note={`Son ${state.events.length}`} />
      <PanelBody flush>
        {state.events.length === 0 ? <EmptyState title="Henüz olay yok" text="Hesap açma, yenileme ve askı olayları burada görünür." /> : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Zaman</th><th>Yön</th><th>Olay</th><th>Hesap</th><th>Sonuç</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>
                {state.events.map((event) => (
                  <tr key={event.id}>
                    <td data-label="Zaman">{formatDateTime(event.created_at)}</td>
                    <td data-label="Yön">{event.direction === "in" ? "Gelen" : "Giden"}</td>
                    <td data-label="Olay" className="sp-mono" translate="no">{event.kind}</td>
                    <td data-label="Hesap" translate="no">{event.username ?? "—"}</td>
                    <td data-label="Sonuç"><Badge tone={STATUS[event.status]?.tone}>{STATUS[event.status]?.text ?? event.status}</Badge>{event.error && <div className="sp-hint">{event.error}</div>}</td>
                    <td className="sp-cell-actions">{event.status === "failed" && <Button size="sm" loading={busy === String(event.id)} onClick={() => void run(() => license.retry(event.id), "Olay yeniden işlendi", String(event.id)).then(onChange)}>Yeniden dene</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}
