"use client";

import { useState } from "react";
import { PlusIcon, UsersIcon } from "@heroicons/react/24/outline";
import { PASSWORD_HINT, passwordProblem } from "@studio-panel/shared";
import { members, type Credentials, type Member, type MemberList, type MemberScope } from "@/lib/accounts";
import type { MemberArea } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { CredentialsDialog } from "@/components/features/accounts/CredentialsDialog";
import { PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody } from "@/components/ui/Panel";
import { PasswordField } from "@/components/ui/PasswordField";

/** Bu iki merkez bir alan adına değil hesabın tamamına bakar. */
const WHOLE_ACCOUNT: MemberArea[] = ["wordpress", "apps"];
/** Sık istenen yetkiler tek tıkla; ayrıntısı altından değiştirilir. */
const PRESETS: Array<{ name: string; text: string; areas: MemberScope["areas"] }> = [
  { name: "Yazılımcı", text: "Dosya, veritabanı, FTP ve site ayarları", areas: { files: "write", databases: "write", ftp: "write", web: "write", ssl: "read", cron: "write", diagnose: "read", backups: "read" } },
  { name: "E-posta sorumlusu", text: "Yalnız posta kutuları ve kuralları", areas: { mail: "write" } },
  { name: "İzleyici", text: "Görür, hiçbir şeyi değiştiremez", areas: { files: "read", web: "read", dns: "read", mail: "read", databases: "read", ssl: "read", backups: "read", diagnose: "read" } },
];

export default function MembersPage() {
  const data = useResource(members.list);
  const { run } = useAction();
  const [editing, setEditing] = useState<Member | "new" | null>(null);
  const [resetting, setResetting] = useState<Member | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [access, setAccess] = useState<Credentials | null>(null);
  const summary = (member: Member, list: MemberList) => Object.entries(member.scope.areas).map(([area, level]) => `${list.areas[area as MemberArea]}${level === "read" ? " (görür)" : ""}`).join(", ");
  return (
    <>
      <PageHeader title="Kullanıcılar" sub="Kendi parolanızı paylaşmadan başkasına yetki verin." actions={<Button variant="primary" disabled={!data.data} onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" />Kullanıcı ekle</Button>} />
      <Loaded resource={data}>
        {(list) => (
          <Panel>
            <PanelBody flush>
              {list.members.length === 0 ? <EmptyState icon={UsersIcon} title="Henüz ek kullanıcı yok" text="Yazılımcınıza dosyaları, çalışanınıza yalnız postayı açabilirsiniz. İstediğiniz an kaldırırsınız." /> : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead><tr><th>Kullanıcı</th><th>Yetkiler</th><th>Alan adları</th><th>İki adımlı giriş</th><th>Son görülme</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                    <tbody>
                      {list.members.map((member) => (
                        <tr key={member.id}>
                          <td style={{ overflowWrap: "anywhere" }}><strong translate="no">{member.username}</strong><div className="sp-hint" translate="no">{member.email}</div></td>
                          <td data-label="Yetkiler">{summary(member, list)}</td>
                          <td data-label="Alan adları">{member.scope.domains === null ? "Hepsi" : <span translate="no">{list.domains.filter((item) => member.scope.domains!.includes(item.id)).map((item) => item.domain_name).join(", ")}</span>}</td>
                          <td data-label="İki adımlı giriş">{member.two_factor ? <Badge tone="ok">Açık</Badge> : <Badge>Kapalı</Badge>}</td>
                          <td data-label="Son görülme">{member.last_seen_at ? formatDateTime(member.last_seen_at) : "Açık oturumu yok"}</td>
                          <td className="sp-cell-actions">
                            <Button size="sm" aria-label={`${member.username} yetkilerini düzenle`} onClick={() => setEditing(member)}>Yetkiler</Button>{" "}
                            <Button size="sm" variant="ghost" aria-label={`${member.username} parolasını sıfırla`} onClick={() => setResetting(member)}>Parola</Button>{" "}
                            <Button size="sm" variant="ghost" aria-label={`${member.username} kullanıcısını sil`} onClick={() => setRemoving(member)}>Sil</Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>
        )}
      </Loaded>
      {editing && data.data && <MemberForm list={data.data} member={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async (result) => { if (result) setAccess(result); await data.reload(); }} />}
      {resetting && <ResetDialog member={resetting} onClose={() => setResetting(null)} onSaved={async (result) => { setAccess(result); await data.reload(); }} />}
      {removing && <ConfirmDialog open onClose={() => setRemoving(null)} title={`${removing.username} silinsin mi?`} confirmLabel="Kullanıcıyı sil" description={`${removing.email} panele hemen giremez olur, açık oturumları kapanır. Yaptığı değişiklikler ve dosyalar kalır.`} onConfirm={async () => { if (await run(() => members.remove(removing.id), "Kullanıcı silindi")) { setRemoving(null); await data.reload(); } }} />}
      <CredentialsDialog title="Kullanıcının giriş bilgisi" text="Kullanıcı panele bu bilgilerle girer." access={access} onClose={() => setAccess(null)} />
    </>
  );
}

function MemberForm({ list, member, onClose, onSaved }: { list: MemberList; member: Member | null; onClose: () => void; onSaved: (result: Credentials | null) => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [form, setForm] = useState({ username: "", email: "", password: "", confirm: "" });
  const [areas, setAreas] = useState(member?.scope.areas ?? {});
  const [domains, setDomains] = useState<number[] | null>(member ? member.scope.domains : null);
  const [tried, setTried] = useState(false);
  const wrong = member ? {} : {
    username: form.username.trim().length < 3 ? "En az 3 karakter yazın." : undefined,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email.trim()) ? undefined : "Geçerli bir e-posta adresi yazın.",
    password: form.password ? passwordProblem(form.password) ?? undefined : undefined,
    confirm: form.confirm ? undefined : "Kendi parolanızı yazın.",
  };
  const problem = Object.keys(areas).length === 0 ? "En az bir alanda yetki verin." : domains?.length === 0 ? "En az bir alan adı seçin." : null;
  const level = (area: MemberArea, value: string) => setAreas((current) => { const next = { ...current }; if (value) next[area] = value as "read"; else delete next[area]; return next; });
  const limit = (next: number[] | null) => { setDomains(next); if (next) setAreas((current) => Object.fromEntries(Object.entries(current).filter(([area]) => !WHOLE_ACCOUNT.includes(area as MemberArea)))); };
  async function save() {
    setTried(true);
    if (problem || Object.values(wrong).some(Boolean)) return;
    const scope: MemberScope = { areas, domains };
    const result = member ? await run(() => members.save(member.id, scope).then(() => null), "Yetkiler kaydedildi") : await run(() => members.add({ username: form.username.trim(), email: form.email.trim(), password: form.password || undefined, confirm_password: form.confirm, scope }));
    if (result === undefined) return;
    onClose();
    await onSaved(result);
  }
  return (
    <Modal open wide onClose={onClose} locked={busy !== null} title={member ? `${member.username} yetkileri` : "Kullanıcı ekle"} footer={<><Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button><Button variant="primary" type="submit" form="member-form" loading={busy !== null}>{member ? "Yetkileri kaydet" : "Kullanıcıyı ekle"}</Button></>}>
      <form id="member-form" className="sp-stack" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        {!member && (
          <>
            <div className="sp-form-grid">
              <Field label="Kullanıcı adı" error={tried && wrong.username}><input className="sp-input" value={form.username} maxLength={100} autoComplete="off" onChange={(event) => setForm({ ...form, username: event.target.value })} /></Field>
              <Field label="E-posta" hint="Panele bu adresle girer." error={tried && wrong.email}><input className="sp-input" type="email" value={form.email} maxLength={255} autoComplete="off" onChange={(event) => setForm({ ...form, email: event.target.value })} /></Field>
            </div>
            <PasswordField label="Kullanıcının parolası" generate value={form.password} hint={`Boş bırakırsanız panel üretir. ${PASSWORD_HINT}`} error={tried && wrong.password} onChange={(password) => setForm({ ...form, password })} />
          </>
        )}
        <fieldset className="sp-stack">
          <legend className="sp-label">Hazır yetkiler</legend>
          <div className="sp-row">{PRESETS.map((preset) => <Button size="sm" key={preset.name} title={preset.text} onClick={() => setAreas(preset.areas)}>{preset.name}</Button>)}</div>
        </fieldset>
        <fieldset className="sp-stack">
          <legend className="sp-label">Yetkiler</legend>
          <div className="sp-form-grid">
            {(Object.entries(list.areas) as Array<[MemberArea, string]>).map(([area, label]) => {
              const blocked = domains !== null && WHOLE_ACCOUNT.includes(area);
              return <Field key={area} label={label} hint={blocked ? "Bütün alan adları seçiliyken verilebilir." : undefined}><select className="sp-select" value={areas[area] ?? ""} disabled={blocked} onChange={(event) => level(area, event.target.value)}><option value="">Yetki yok</option><option value="read">Yalnız görür</option><option value="write">Görür ve değiştirir</option></select></Field>;
            })}
          </div>
        </fieldset>
        <fieldset className="sp-stack">
          <legend className="sp-label">Alan adları</legend>
          <label className="sp-check"><input type="radio" name="scope" checked={domains === null} onChange={() => limit(null)} /><span>Bütün alan adları (sonradan eklenenler de)</span></label>
          <label className="sp-check"><input type="radio" name="scope" checked={domains !== null} onChange={() => limit([])} /><span>Yalnız seçtiklerim</span></label>
          {domains !== null && <div className="sp-form-grid">{list.domains.map((domain) => <label className="sp-check" key={domain.id}><input type="checkbox" checked={domains.includes(domain.id)} onChange={(event) => limit(event.target.checked ? [...domains, domain.id] : domains.filter((id) => id !== domain.id))} /><span translate="no">{domain.domain_name}</span></label>)}</div>}
        </fieldset>
        {tried && problem && <p className="sp-field-error" role="alert">{problem}</p>}
        {!member && <PasswordField label="Kendi parolanız" value={form.confirm} hint="Yeni giriş açmayı onaylamak için." error={tried && wrong.confirm} onChange={(confirm) => setForm({ ...form, confirm })} />}
      </form>
    </Modal>
  );
}

function ResetDialog({ member, onClose, onSaved }: { member: Member; onClose: () => void; onSaved: (result: Credentials) => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [confirm, setConfirm] = useState("");
  return (
    <Modal open onClose={onClose} title={`${member.username} parolasını sıfırla`} footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" type="submit" form="reset-form" loading={busy !== null} disabled={!confirm}>Yeni parola üret</Button></>}>
      <form id="reset-form" className="sp-stack" onSubmit={(event) => { event.preventDefault(); void run(() => members.reset(member.id, confirm)).then(async (result) => { if (result) { onClose(); await onSaved(result); } }); }}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <p>Yeni parola bir kez gösterilir. Kullanıcının açık oturumları ve iki adımlı girişi kapanır.</p>
        <PasswordField label="Kendi parolanız" value={confirm} onChange={setConfirm} />
      </form>
    </Modal>
  );
}
