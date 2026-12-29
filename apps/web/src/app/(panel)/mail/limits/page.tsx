"use client";

import Link from "next/link";
import { useState } from "react";
import { formatDateTime } from "@/lib/format";
import { mailLimits, type LimitConfig, type MailLimits, type SendLimit } from "@/lib/mail-server";
import { FormModal } from "@/components/features/docker/shared";
import { seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const REASONS: Record<string, string> = {
  "account-hour": "Saatlik hesap limiti",
  "account-day": "Günlük hesap limiti",
  "domain-hour": "Saatlik alan adı limiti",
  "domain-day": "Günlük alan adı limiti",
  "own-domain": "Başka alan adından gönderme",
};
const senderName = (name: string) => (name.startsWith("php:") ? `${name.slice(4)} (site, PHP mail)` : name);
const limitText = (limit: SendLimit) => [limit.hour ? `saatte ${limit.hour}` : "", limit.day ? `günde ${limit.day}` : ""].filter(Boolean).join(", ") || "sınırsız";
const limitOf = (config: LimitConfig, name: string, kind: "account" | "domain") => config.overrides[name] ?? config[kind];

export default function MailLimitsPage() {
  const guard = useGuard(mailLimits.read, 20_000);
  const [editing, setEditing] = useState(false);
  return (
    <SecurityPage title="Gönderim limitleri" section={<Link href="/mail">E-posta</Link>} guard={guard} actions={<Button size="sm" onClick={() => setEditing(true)}>Ayarla</Button>}>
      {(data) => (
        <>
          <Summary data={data} />
          <Usage title="Alan adları, son 24 saat" rows={data.domains} config={data.config} kind="domain" />
          <Usage title="Hesaplar, son 24 saat" rows={data.accounts} config={data.config} kind="account" />
          <Refused rows={data.refused} />
          <AuthFailures rows={data.auth_failures} />
          {editing && <LimitForm config={data.config} onClose={() => setEditing(false)} reload={guard.reload} />}
        </>
      )}
    </SecurityPage>
  );
}

function Summary({ data }: { data: MailLimits }) {
  const { config } = data;
  if (!config.enabled) {
    return <Note tone="warn">Limitler kapalı. Parolası çalınan bir hesap veya ele geçirilen bir site sınırsız ileti gönderip sunucunuzu kara listeye düşürebilir.</Note>;
  }
  if (!data.attached) return <Note tone="err">Limitler açık ama posta sunucusu denetimi kullanmıyor. Ayarı yeniden kaydedin.</Note>;
  return (
    <Note tone="ok">
      Hesap başına {limitText(config.account)}, alan adı başına {limitText(config.domain)} alıcı. {Object.keys(config.overrides).length > 0 && `${Object.keys(config.overrides).length} özel limit var. `}
      {config.own_domain && "Hesaplar yalnız kendi alan adından gönderebilir."}
    </Note>
  );
}

function Usage({ title, rows, config, kind }: { title: string; rows: MailLimits["accounts"]; config: LimitConfig; kind: "account" | "domain" }) {
  if (!config.enabled) return null;
  return (
    <Panel>
      <PanelHead title={title} />
      <PanelBody flush>
        {rows.length === 0 ? (
          <EmptyState title="Gönderim yok" />
        ) : (
          <div className="sp-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>{kind === "domain" ? "Alan adı" : "Hesap"}</th>
                  <th>Son 1 saat</th>
                  <th>Son 24 saat</th>
                  <th>Limit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const php = row.name.startsWith("php:");
                  const limit = limitOf(config, row.name, kind);
                  const full = !php && ((limit.hour > 0 && row.hour >= limit.hour) || (limit.day > 0 && row.day >= limit.day));
                  return (
                    <tr key={row.name}>
                      <td style={{ overflowWrap: "anywhere" }}><strong>{senderName(row.name)}</strong></td>
                      <td data-label="Son 1 saat">{row.hour}</td>
                      <td data-label="Son 24 saat">{row.day}</td>
                      <td data-label="Limit">{php ? "Alan adı limiti" : limitText(limit)} {full && <Badge tone="err">Doldu</Badge>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}

function Refused({ rows }: { rows: MailLimits["refused"] }) {
  if (rows.length === 0) return null;
  return (
    <Panel>
      <PanelHead title="Durdurulan gönderimler" note="Son 7 gün" />
      <PanelBody flush>
        <div className="sp-table-wrap">
          <table className="sp-table sp-table--stack">
            <thead><tr><th>Gönderen</th><th>Neden</th><th>Sayı</th><th>Son</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.account}-${row.reason}`}>
                  <td style={{ overflowWrap: "anywhere" }}><strong>{senderName(row.account)}</strong></td>
                  <td data-label="Neden">{REASONS[row.reason] ?? row.reason}</td>
                  <td data-label="Sayı">{row.count}</td>
                  <td data-label="Son">{formatDateTime(seconds(row.at))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </PanelBody>
    </Panel>
  );
}

function AuthFailures({ rows }: { rows: MailLimits["auth_failures"] }) {
  return (
    <Panel>
      <PanelHead title="Tutmayan SMTP girişleri" note="Elde kalan günlükten" />
      <PanelBody flush>
        {rows.length === 0 ? (
          <EmptyState title="Başarısız giriş yok" />
        ) : (
          <div className="sp-table-wrap" style={{ maxHeight: 320, overflowY: "auto" }}>
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Hesap</th><th>Adres</th><th>Deneme</th><th>Son</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.account}-${row.address}`}>
                    <td style={{ overflowWrap: "anywhere" }}>{row.account || "Bilinmiyor"}</td>
                    <td data-label="Adres" className="sp-mono">{row.address}</td>
                    <td data-label="Deneme">{row.count}</td>
                    <td data-label="Son">{row.last}</td>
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

function LimitInputs({ label, hint, value, onChange }: { label: string; hint?: string; value: SendLimit; onChange: (value: SendLimit) => void }) {
  return (
    <Field label={label} hint={hint}>
      <div className="sp-row">
        {(["hour", "day"] as const).map((period) => (
          <label key={period} className="sp-row" style={{ flex: "1 1 130px" }}>
            <span>{period === "hour" ? "Saatte" : "Günde"}</span>
            <input className="sp-input" style={{ width: 90 }} type="number" min={0} max={100000} value={value[period]} onChange={(event) => onChange({ ...value, [period]: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })} />
          </label>
        ))}
      </div>
    </Field>
  );
}

function LimitForm({ config, onClose, reload }: { config: LimitConfig; onClose: () => void; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState<LimitConfig>(config);
  const [name, setName] = useState("");
  const set = (change: Partial<LimitConfig>) => setDraft({ ...draft, ...change });
  const add = () => {
    const key = name.trim().toLowerCase();
    if (!key) return;
    set({ overrides: { ...draft.overrides, [key]: draft.overrides[key] ?? draft[key.includes("@") ? "account" : "domain"] } });
    setName("");
  };
  return (
    <FormModal title="Gönderim limitleri" submitLabel="Kaydet" onClose={onClose} onSubmit={async () => { await mailLimits.save(draft); await reload(); }}>
      <label className="sp-check">
        <input type="checkbox" checked={draft.enabled} onChange={(event) => set({ enabled: event.target.checked })} />
        <span><strong>Limitleri uygula</strong><br />Limit dolunca gönderim geçici olarak durur; pencere açılınca kendiliğinden sürer.</span>
      </label>
      <LimitInputs label="Hesap başına" hint="Alıcı sayılır: bir iletinin 10 alıcısı varsa 10 sayılır. 0 sınırsız demektir." value={draft.account} onChange={(account) => set({ account })} />
      <LimitInputs label="Alan adı başına" hint="Hesapların toplamı ile sitenin PHP mail() gönderimini kapsar. PHP gönderimi dakikada bir sayılır." value={draft.domain} onChange={(domain) => set({ domain })} />
      <label className="sp-check">
        <input type="checkbox" checked={draft.own_domain} onChange={(event) => set({ own_domain: event.target.checked })} />
        <span><strong>Yalnız kendi alan adından gönderme</strong><br />a.com hesabı, gönderen olarak b.com yazamaz. Başka alan adı adına ileti gönderen müşteriniz varsa açmayın.</span>
      </label>
      {Object.entries(draft.overrides).map(([key, value]) => (
        <div key={key}>
          <LimitInputs label={key} value={value} onChange={(next) => set({ overrides: { ...draft.overrides, [key]: next } })} />
          <Button size="sm" variant="ghost" onClick={() => set({ overrides: Object.fromEntries(Object.entries(draft.overrides).filter(([other]) => other !== key)) })}>Özel limiti kaldır</Button>
        </div>
      ))}
      <Field label="Özel limit ekle" hint="Bülten gönderen bir hesap veya alan adı için.">
        <div className="sp-row">
          <input className="sp-input" style={{ flex: 1 }} placeholder="bulten@ornek.com veya ornek.com" value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
          <Button onClick={add}>Ekle</Button>
        </div>
      </Field>
    </FormModal>
  );
}
