"use client";

import { useCallback, useState } from "react";
import { ArrowUturnRightIcon, PencilSquareIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { looksLikeAddress, mailRules, splitAddresses, type Applied, type DomainFilters, type MailAlias, type RuledAccount, type Vacation } from "@/lib/mail-rules";
import { useAction, useResource } from "@/lib/useResource";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { SaveBar } from "@/components/ui/SaveBar";
import { FilterList } from "./FilterEditor";

export const applied = (text: string) => (result: Applied) => (result.reload.applied ? text : `${text}. Posta servisi kuralı henüz almadı: ${result.reload.error ?? "yeniden denenecek"}`);

/** Yönlendirme adresleri, kutu kuralları ve alan adının tümüne uygulanan filtreler. */
export function MailRulesPanel({ domain }: { domain: Domain }) {
  const data = useResource(useCallback(() => mailRules.read(domain.id), [domain.id]));
  return (
    <Loaded resource={data} rows={8}>
      {(rules) => (
        <div className="sp-stack">
          {rules.routing === "external" && <Note tone="warn">Bu alan adının postası dış sunucuda. Aşağıdaki kurallar yalnız posta bu sunucuya geldiğinde çalışır.</Note>}
          <Aliases domain={domain} aliases={rules.aliases} onChange={data.reload} />
          <Accounts domain={domain} accounts={rules.accounts} onChange={data.reload} />
          <DomainRules key={JSON.stringify(rules.filters)} domain={domain} filters={rules.filters} onChange={data.reload} />
        </div>
      )}
    </Loaded>
  );
}

function Aliases({ domain, aliases, onChange }: { domain: Domain; aliases: MailAlias[]; onChange: () => Promise<void> }) {
  const [editing, setEditing] = useState<MailAlias | "new" | null>(null);
  const [removing, setRemoving] = useState<MailAlias | null>(null);
  const { run } = useAction();
  const name = (alias: MailAlias) => (alias.local_part === "*" ? `Diğer tüm adresler (*@${domain.domain_name})` : `${alias.local_part}@${domain.domain_name}`);
  return (
    <Panel>
      <PanelHead title="Yönlendirme adresleri" note={aliases.length ? `${aliases.length} adres` : undefined} actions={<Button size="sm" onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" />Yönlendirme ekle</Button>} />
      <PanelBody flush>
        {aliases.length === 0 ? (
          <EmptyState icon={ArrowUturnRightIcon} title="Yönlendirme yok" text="Kutusu olmayan bir adrese gelen iletileri başka adreslere gönderebilirsiniz. Örneğin bilgi@ adresini iki kişiye dağıtın." />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Adres</th><th>Gideceği adresler</th><th>Durum</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>
                {aliases.map((alias) => (
                  <tr key={alias.id}>
                    <td style={{ overflowWrap: "anywhere" }}>{name(alias)}</td>
                    <td data-label="Gideceği adresler" style={{ overflowWrap: "anywhere" }} translate="no">{alias.targets.join(", ")}</td>
                    <td data-label="Durum">{alias.enabled ? <Badge tone="ok">Açık</Badge> : <Badge>Kapalı</Badge>}</td>
                    <td className="sp-cell-actions">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(alias)}><PencilSquareIcon aria-hidden="true" />Düzenle</Button>
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(alias)}><TrashIcon aria-hidden="true" />Sil</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
      {editing && <AliasDialog domain={domain} alias={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={onChange} />}
      {removing && (
        <ConfirmDialog
          open onClose={() => setRemoving(null)} title="Yönlendirme silinsin mi?" confirmLabel="Yönlendirmeyi sil"
          description={`${name(removing)} adresine gelen iletiler artık ${removing.targets.join(", ")} adresine gitmez. Aynı adla posta kutusu yoksa gönderene geri döner.`}
          onConfirm={async () => { if (await run(() => mailRules.removeAlias(domain.id, removing.id), applied("Yönlendirme silindi"))) { setRemoving(null); await onChange(); } }}
        />
      )}
    </Panel>
  );
}

function AliasDialog({ domain, alias, onClose, onSaved }: { domain: Domain; alias: MailAlias | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [all, setAll] = useState(alias?.local_part === "*");
  const [local, setLocal] = useState(alias && alias.local_part !== "*" ? alias.local_part : "");
  const [targets, setTargets] = useState(alias?.targets.join("\n") ?? "");
  const [enabled, setEnabled] = useState(alias?.enabled ?? true);
  const list = splitAddresses(targets), wrong = list.filter((item) => !looksLikeAddress(item));
  const ready = (all || local.trim()) && list.length > 0 && wrong.length === 0;
  async function save() {
    const done = await run(() => mailRules.saveAlias(domain.id, { local_part: all ? "*" : local.trim().toLowerCase(), targets: list, enabled }, alias?.id), applied("Yönlendirme kaydedildi"));
    if (!done) return;
    onClose();
    await onSaved();
  }
  return (
    <Modal open onClose={onClose} title={alias ? "Yönlendirmeyi düzenle" : "Yönlendirme ekle"} footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" type="submit" form="alias-form" loading={busy !== null} disabled={!ready}>Kaydet</Button></>}>
      <form id="alias-form" className="sp-stack" onSubmit={(event) => { event.preventDefault(); if (ready) void save(); }}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        {!all && (
          <Field label="Adres">
            <span className="sp-input-affix"><input className="sp-input" value={local} onChange={(event) => setLocal(event.target.value)} placeholder="bilgi" autoComplete="off" spellCheck={false} /><span className="sp-input-suffix sp-mono" translate="no">@{domain.domain_name}</span></span>
          </Field>
        )}
        <label className="sp-check"><input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} /><span>Kutusu ve yönlendirmesi olmayan bütün adresleri yakala. Çok sayıda spam getirebilir.</span></label>
        <Field label="Gideceği adresler" hint="Her satıra bir adres. Dış adreslere yönlendirilen spam, sunucunuzun gönderim itibarını düşürebilir." error={wrong.length ? `Geçersiz adres: ${wrong.join(", ")}` : undefined}>
          <textarea className="sp-input" rows={4} value={targets} onChange={(event) => setTargets(event.target.value)} spellCheck={false} />
        </Field>
        <label className="sp-check"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /><span>Yönlendirme açık</span></label>
      </form>
    </Modal>
  );
}

function Accounts({ domain, accounts, onChange }: { domain: Domain; accounts: RuledAccount[]; onChange: () => Promise<void> }) {
  const [editing, setEditing] = useState<RuledAccount | null>(null);
  return (
    <Panel>
      <PanelHead title="Posta kutularının kuralları" note="Yönlendirme, tatil yanıtı ve filtre" />
      <PanelBody flush>
        {accounts.length === 0 ? <EmptyState title="Posta kutusu yok" text="Önce Posta kutuları sekmesinden bir kutu oluşturun." /> : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Kutu</th><th>Yönlendirme</th><th>Tatil yanıtı</th><th>Filtre</th><th className="sp-cell-actions">İşlem</th></tr></thead>
              <tbody>
                {accounts.map((account) => (
                  <tr key={account.id}>
                    <td translate="no" style={{ overflowWrap: "anywhere" }}>{account.address}</td>
                    <td data-label="Yönlendirme">{account.rules.forward.length ? `${account.rules.forward.length} adres${account.rules.keep_copy ? "" : ", kopya kalmıyor"}` : "Yok"}</td>
                    <td data-label="Tatil yanıtı">{account.rules.vacation?.enabled ? <Badge tone="info">Açık</Badge> : "Kapalı"}</td>
                    <td data-label="Filtre">{account.rules.filters.length || "Yok"}</td>
                    <td className="sp-cell-actions"><Button size="sm" variant="ghost" onClick={() => setEditing(account)}><PencilSquareIcon aria-hidden="true" />Düzenle</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
      {editing && <AccountDialog domain={domain} account={editing} onClose={() => setEditing(null)} onSaved={onChange} />}
    </Panel>
  );
}

const NO_VACATION: Vacation = { enabled: false, subject: "", message: "", from: null, until: null, interval_days: 3 };
function AccountDialog({ domain, account, onClose, onSaved }: { domain: Domain; account: RuledAccount; onClose: () => void; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [forward, setForward] = useState(account.rules.forward.join("\n"));
  const [keep, setKeep] = useState(account.rules.keep_copy);
  const [vacation, setVacation] = useState(account.rules.vacation ?? NO_VACATION);
  const [filters, setFilters] = useState(account.rules.filters);
  const list = splitAddresses(forward), wrong = list.filter((item) => !looksLikeAddress(item));
  const empty = vacation.enabled && !vacation.message.trim(), reversed = Boolean(vacation.from && vacation.until && vacation.from > vacation.until);
  async function save() {
    const done = await run(() => mailRules.saveAccount(domain.id, account.id, { forward: list, keep_copy: keep, vacation: vacation.message.trim() ? vacation : null, filters }), applied("Kutu kuralları kaydedildi"));
    if (!done) return;
    onClose();
    await onSaved();
  }
  return (
    <Modal open wide onClose={onClose} title={`${account.address} kuralları`} footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" loading={busy !== null} disabled={wrong.length > 0 || empty || reversed} onClick={() => void save()}>Kaydet</Button></>}>
      <div className="sp-stack">
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <Field label="Şu adreslere de gönder" hint="Her satıra bir adres; en çok 10. Boş bırakırsanız yönlendirilmez." error={wrong.length ? `Geçersiz adres: ${wrong.join(", ")}` : undefined}>
          <textarea className="sp-input" rows={3} value={forward} onChange={(event) => setForward(event.target.value)} spellCheck={false} />
        </Field>
        {list.length > 0 && <label className="sp-check"><input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} /><span>Bu kutuda da bir kopya kalsın</span></label>}
        <fieldset className="sp-stack">
          <legend className="sp-label">Tatil yanıtı</legend>
          <label className="sp-check"><input type="checkbox" checked={vacation.enabled} onChange={(event) => setVacation({ ...vacation, enabled: event.target.checked })} /><span>Gelen iletilere otomatik yanıt ver</span></label>
          {vacation.enabled && (
            <>
              <Field label="Konu" hint="Boş bırakılırsa gelen iletinin konusu kullanılır."><input className="sp-input" maxLength={200} value={vacation.subject} onChange={(event) => setVacation({ ...vacation, subject: event.target.value })} /></Field>
              <Field label="Yanıt metni" error={empty ? "Yanıt metnini yazın." : undefined}><textarea className="sp-input" rows={4} maxLength={4000} value={vacation.message} onChange={(event) => setVacation({ ...vacation, message: event.target.value })} /></Field>
              <div className="sp-form-grid">
                <Field label="Başlangıç"><input className="sp-input" type="date" value={vacation.from ?? ""} onChange={(event) => setVacation({ ...vacation, from: event.target.value || null })} /></Field>
                <Field label="Bitiş" error={reversed ? "Bitiş başlangıçtan önce olamaz." : undefined}><input className="sp-input" type="date" value={vacation.until ?? ""} onChange={(event) => setVacation({ ...vacation, until: event.target.value || null })} /></Field>
                <Field label="Aynı kişiye en erken (gün)"><input className="sp-input" type="number" min={1} max={30} value={vacation.interval_days} onChange={(event) => setVacation({ ...vacation, interval_days: Math.min(30, Math.max(1, Number(event.target.value) || 1)) })} /></Field>
              </div>
            </>
          )}
        </fieldset>
        <fieldset className="sp-stack"><legend className="sp-label">Filtreler</legend><FilterList filters={filters} onChange={setFilters} /></fieldset>
      </div>
    </Modal>
  );
}

function DomainRules({ domain, filters, onChange }: { domain: Domain; filters: DomainFilters; onChange: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [form, setForm] = useState(filters);
  return (
    <Panel>
      <PanelHead title="Bütün kutulara uygulanan filtreler" note="Kutunun kendi kurallarından önce çalışır" />
      <PanelBody>
        <div className="sp-stack">
          <Field label="Spam olarak işaretlenen iletiler">
            <select className="sp-select" style={{ maxWidth: 320 }} value={form.spam} onChange={(event) => setForm({ ...form, spam: event.target.value as DomainFilters["spam"] })}>
              <option value="junk">Junk (spam) klasörüne gitsin</option>
              <option value="inbox">Gelen kutusunda kalsın</option>
            </select>
          </Field>
          <FilterList filters={form.filters} onChange={(next) => setForm({ ...form, filters: next })} />
          <SaveBar dirty={JSON.stringify(form) !== JSON.stringify(filters)} busy={busy !== null} error={error} onSave={async () => { if (await run(() => mailRules.saveFilters(domain.id, form), applied("Filtreler kaydedildi"))) await onChange(); }} onReset={() => setForm(filters)} />
        </div>
      </PanelBody>
    </Panel>
  );
}
