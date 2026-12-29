"use client";

import { useCallback, useState } from "react";
import { InboxArrowDownIcon, PlusIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { formatCount, formatDateTime } from "@/lib/format";
import { mailRules, type ImapFolder, type ImapSource, type MailImport } from "@/lib/mail-rules";
import { useAction, useResource } from "@/lib/useResource";
import { Badge, EmptyState, Field, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const STATES: Record<MailImport["status"]["state"], { label: string; tone: BadgeTone }> = { running: { label: "Sürüyor", tone: "info" }, done: { label: "Tamamlandı", tone: "ok" }, stopped: { label: "Durduruldu", tone: "neutral" }, failed: { label: "Tamamlanamadı", tone: "err" }, unknown: { label: "Durum bilinmiyor", tone: "neutral" } };

/** Başka sunucudaki kutuyu IMAP ile buraya kopyalar. Kaynak kutu değişmez. */
export function MailImports({ domain }: { domain: Domain }) {
  const data = useResource(useCallback(() => mailRules.imports(domain.id), [domain.id]), 5000);
  const { busy, run } = useAction();
  const [adding, setAdding] = useState(false);
  const [resuming, setResuming] = useState<MailImport | null>(null);
  const [forgetting, setForgetting] = useState<MailImport | null>(null);
  return (
    <Panel>
      <PanelHead title="Kutu taşıma" note="Google, Yandex, cPanel veya başka bir sunucudan" actions={<Button size="sm" variant="primary" onClick={() => setAdding(true)}><PlusIcon aria-hidden="true" />Kutu taşı</Button>} />
      <PanelBody flush>
        <Loaded resource={data} bare>
          {({ imports }) => imports.length === 0 ? (
            <EmptyState icon={InboxArrowDownIcon} title="Taşınan kutu yok" text="Eski sunucudaki iletiler klasörleriyle birlikte kopyalanır. Eski kutunuz olduğu gibi kalır." />
          ) : (
            <ul className="sp-rule-list">
              {imports.map((item) => {
                const { status } = item, total = status.total ?? 0, seen = (status.copied ?? 0) + (status.skipped ?? 0) + (status.failed ?? 0);
                return (
                  <li className="sp-rule" key={item.id}>
                    <div className="sp-rule-text">
                      <span translate="no"><strong>{item.username}</strong> ({item.host})</span> → <strong translate="no">{item.address}</strong> <Badge tone={STATES[status.state].tone}>{STATES[status.state].label}</Badge>
                      <div className="sp-hint">
                        {formatDateTime(item.created_at)}{item.since ? ` · ${item.since} tarihinden sonrası` : ""}
                        {status.state !== "unknown" && ` · ${formatCount(status.copied ?? 0)} kopyalandı, ${formatCount(status.skipped ?? 0)} zaten vardı${status.failed ? `, ${formatCount(status.failed)} alınamadı` : ""}`}
                        {status.state === "running" && status.phase ? ` · ${status.phase}` : ""}
                      </div>
                      {status.state === "running" && total > 0 && <progress className="sp-progress" value={seen} max={total} aria-label={`${total} iletiden ${seen} tanesi işlendi`} />}
                      {status.error && <div className="sp-field-error">{status.error}</div>}
                    </div>
                    <div className="sp-row">
                      {status.state === "running" ? <Button size="sm" loading={busy === item.id} onClick={() => void run(() => mailRules.stopImport(domain.id, item.id), "Durdurma isteği iletildi", item.id).then(data.reload)}>Durdur</Button> : (
                        <>
                          <Button size="sm" onClick={() => setResuming(item)}>{status.state === "done" ? "Yeni iletileri al" : "Sürdür"}</Button>
                          <Button size="sm" variant="ghost" onClick={() => setForgetting(item)}>Kaydı sil</Button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Loaded>
      </PanelBody>
      {adding && <ImportDialog domain={domain} onClose={() => setAdding(false)} onStarted={data.reload} />}
      {resuming && <ResumeDialog domain={domain} item={resuming} onClose={() => setResuming(null)} onStarted={data.reload} />}
      {forgetting && (
        <ConfirmDialog open onClose={() => setForgetting(null)} title="Taşıma kaydı silinsin mi?" confirmLabel="Kaydı sil" description={`${forgetting.address} kutusuna alınan iletiler kalır. Yalnız bu listedeki kayıt silinir; sonradan yeni iletileri almak için taşımayı baştan tanımlarsınız.`}
          onConfirm={async () => { if (await run(() => mailRules.forgetImport(domain.id, forgetting.id), "Taşıma kaydı silindi")) { setForgetting(null); await data.reload(); } }} />
      )}
    </Panel>
  );
}

function ResumeDialog({ domain, item, onClose, onStarted }: { domain: Domain; item: MailImport; onClose: () => void; onStarted: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [password, setPassword] = useState("");
  return (
    <Modal open onClose={onClose} title="Taşımayı sürdür" footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" type="submit" form="resume-form" loading={busy !== null} disabled={!password}>Sürdür</Button></>}>
      <form id="resume-form" className="sp-stack" onSubmit={(event) => { event.preventDefault(); void run(() => mailRules.resumeImport(domain.id, item.id, password), "Taşıma sürüyor").then(async (done) => { if (done) { onClose(); await onStarted(); } }); }}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <p>Daha önce alınan iletiler yeniden kopyalanmaz. Kaynak kutunun parolası panelde saklanmadığı için yeniden gerekir.</p>
        <Field label={`${item.username} parolası`}><input className="sp-input" type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} /></Field>
      </form>
    </Modal>
  );
}

const NEW: ImapSource = { host: "", port: 993, security: "tls", verify: true, username: "", password: "" };
function ImportDialog({ domain, onClose, onStarted }: { domain: Domain; onClose: () => void; onStarted: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const accounts = useResource(useCallback(() => mailRules.read(domain.id), [domain.id]));
  const [source, setSource] = useState(NEW);
  const [folders, setFolders] = useState<ImapFolder[] | null>(null);
  const [target, setTarget] = useState(0);
  const [since, setSince] = useState("");
  const list = accounts.data?.accounts ?? [], account = target || list[0]?.id || 0;
  const picked = folders?.filter((item) => item.selected) ?? [];
  const connect = async () => { const found = await run(() => mailRules.checkSource(domain.id, { ...source, host: source.host.trim(), username: source.username.trim() })); if (found) setFolders(found.folders); };
  const start = async () => {
    const done = await run(() => mailRules.startImport(domain.id, { ...source, host: source.host.trim(), username: source.username.trim(), account_id: account, since: since || null, folders: picked.map((item) => ({ source: item.source, target: item.target.trim() })) }), "Taşıma başladı. Bu sayfayı kapatabilirsiniz.");
    if (!done) return;
    onClose();
    await onStarted();
  };
  const ready = source.host.trim() && source.username.trim() && source.password;
  return (
    <Modal open wide onClose={onClose} title={folders ? "Taşınacak klasörler" : "Kaynak posta kutusu"}
      footer={folders ? <><Button onClick={() => setFolders(null)}>Geri</Button><Button variant="primary" loading={busy !== null} disabled={!account || picked.length === 0 || picked.some((item) => !item.target.trim())} onClick={() => void start()}>Taşımayı başlat</Button></> : <><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" type="submit" form="import-form" loading={busy !== null} disabled={!ready}>Bağlan ve klasörleri göster</Button></>}
    >
      {error && <div role="alert" style={{ marginBottom: 12 }}><Note tone="err">{error}</Note></div>}
      {!folders ? (
        <form id="import-form" className="sp-stack" onSubmit={(event) => { event.preventDefault(); if (ready) void connect(); }}>
          <div className="sp-form-grid">
            <Field label="IMAP sunucusu"><input className="sp-input" value={source.host} onChange={(event) => setSource({ ...source, host: event.target.value })} placeholder="imap.ornek.com" autoComplete="off" spellCheck={false} /></Field>
            <Field label="Güvenlik"><select className="sp-select" value={source.security} onChange={(event) => setSource({ ...source, security: event.target.value as ImapSource["security"], port: event.target.value === "tls" ? 993 : 143 })}><option value="tls">SSL/TLS</option><option value="starttls">STARTTLS</option></select></Field>
            <Field label="Port"><input className="sp-input" type="number" min={1} max={65535} value={source.port} onChange={(event) => setSource({ ...source, port: Number(event.target.value) })} /></Field>
          </div>
          <div className="sp-form-grid">
            <Field label="Kullanıcı adı"><input className="sp-input" value={source.username} onChange={(event) => setSource({ ...source, username: event.target.value })} placeholder={`ornek@${domain.domain_name}`} autoComplete="off" spellCheck={false} /></Field>
            <Field label="Parola" hint="Google ve Yandex hesapları uygulama parolası ister. Parola saklanmaz."><input className="sp-input" type="password" autoComplete="off" value={source.password} onChange={(event) => setSource({ ...source, password: event.target.value })} /></Field>
          </div>
          <label className="sp-check"><input type="checkbox" checked={!source.verify} onChange={(event) => setSource({ ...source, verify: !event.target.checked })} /><span>Sertifika hatasını yok say. Yalnız kendinize ait, sertifikası geçersiz eski sunucuda işaretleyin; parola araya giren birine görünebilir.</span></label>
        </form>
      ) : (
        <div className="sp-stack">
          <Loaded resource={accounts} bare rows={1}>
            {() => list.length === 0 ? <Note tone="warn">Önce bu alan adında hedef posta kutusunu oluşturun.</Note> : (
              <div className="sp-form-grid">
                <Field label="Hedef kutu"><select className="sp-select" value={account} onChange={(event) => setTarget(Number(event.target.value))}>{list.map((item) => <option key={item.id} value={item.id} translate="no">{item.address}</option>)}</select></Field>
                <Field label="Yalnız şu tarihten sonrası" hint="Boş bırakılırsa bütün iletiler alınır."><input className="sp-input" type="date" value={since} onChange={(event) => setSince(event.target.value)} /></Field>
              </div>
            )}
          </Loaded>
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead><tr><th>Klasör</th><th className="sp-num">İleti</th><th>Buradaki adı</th></tr></thead>
              <tbody>
                {folders.map((item, index) => (
                  <tr key={item.source}>
                    <td data-label="Klasör"><label className="sp-check"><input type="checkbox" checked={item.selected} onChange={(event) => setFolders(folders.map((row, at) => (at === index ? { ...row, selected: event.target.checked } : row)))} /><span translate="no">{item.source}</span></label></td>
                    <td data-label="İleti" className="sp-num">{formatCount(item.messages)}</td>
                    <td data-label="Buradaki adı"><input className="sp-input" aria-label={`${item.source} klasörünün buradaki adı`} value={item.target} disabled={!item.selected} onChange={(event) => setFolders(folders.map((row, at) => (at === index ? { ...row, target: event.target.value } : row)))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sp-hint">{picked.length} klasör, {formatCount(picked.reduce((sum, item) => sum + item.messages, 0))} ileti. Kaynak kutudan hiçbir şey silinmez.</p>
        </div>
      )}
    </Modal>
  );
}
