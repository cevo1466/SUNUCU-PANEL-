"use client";

import { useEffect, useState } from "react";
import { dnsChanges, dnsTemplates, recordValue, type DnsChange, type DnsChangeRequest, type DnsPreview, type DnsTemplate, type NewDnsRecord } from "@/lib/dns";
import { errorText, FormModal } from "@/components/features/docker/shared";
import { Badge, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

const LOCAL_HINT = "Bu sunucunun DNS'ini kullanıyorsanız yayına almak için bölgeyi yeniden uygulayın.";

/** Eklenen, silinen ve değişen kayıtlar. Renk dışında sözcükle de ayrılır. */
export function ChangeList({ changes }: { changes: DnsChange[] }) {
  const cell = (record: NewDnsRecord) => `${recordValue(record)}${record.proxied ? " (Cloudflare proxy)" : ""}`;
  return (
    <div className="sp-table-wrap" style={{ maxHeight: 360, overflowY: "auto" }}>
      <table className="sp-table sp-table--stack">
        <thead><tr><th>Değişiklik</th><th>Tür</th><th>Ad</th><th>Değer</th><th className="sp-num">TTL</th></tr></thead>
        <tbody>
          {changes.map(({ before, after }, index) => {
            const record = (after ?? before)!;
            return (
              <tr key={index}>
                <td>{!before ? <Badge tone="ok">Eklenir</Badge> : !after ? <Badge tone="err">Silinir</Badge> : <Badge tone="warn">Değişir</Badge>}</td>
                <td data-label="Tür">{record.record_type}</td>
                <td data-label="Ad" className="sp-mono" style={{ overflowWrap: "anywhere" }}>{record.name}</td>
                <td data-label="Değer" className="sp-mono" style={{ overflowWrap: "anywhere" }}>
                  {before && after && cell(before) !== cell(after) && <><del>{cell(before)}</del><br /></>}
                  {cell(record)}
                </td>
                <td data-label="TTL" className="sp-num">{before && after && before.ttl !== after.ttl ? <><del>{before.ttl}</del> {after.ttl}</> : record.ttl}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Uygulanmadan önce hangi kaydın ekleneceğini, silineceğini ve değişeceğini gösterir. */
export function ChangeDialog({ domainId, title, change, onClose, onDone }: { domainId: number; title: string; change: DnsChangeRequest; onClose: () => void; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [preview, setPreview] = useState<DnsPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    dnsChanges.preview(domainId, change).then((found) => !stale && setPreview(found), (err) => !stale && setError(errorText(err)));
    return () => { stale = true; };
  }, [domainId, change]);

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      const { applied, failed } = await dnsChanges.apply(domainId, change, preview!.revision);
      await onDone();
      if (failed.length) toast.error(`${failed.length} kayıt değiştirilmedi`, `Cloudflare kabul etmedi: ${failed[0].record}, ${failed[0].error}`);
      if (applied) toast.ok(`${applied} kayıt değişti`, LOCAL_HINT);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const count = preview?.changes.length ?? 0;
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      wide
      locked={busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>{count ? "Vazgeç" : "Kapat"}</Button>
          {count > 0 && <Button variant="primary" loading={busy} onClick={() => void apply()}>{count} değişikliği uygula</Button>}
        </>
      }
    >
      <div className="sp-stack">
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        {!preview && !error && <LoadingRow label="Değişiklikler hesaplanıyor" />}
        {preview && count === 0 && <Note tone="ok">Değişecek bir kayıt yok, bölge zaten bu durumda.</Note>}
        {count > 0 && preview?.warnings.map((text) => <Note key={text} tone="warn">{text}</Note>)}
        {preview && count > 0 && <ChangeList changes={preview.changes} />}
      </div>
    </Modal>
  );
}

export function TemplateForm({ onClose, onPick }: { onClose: () => void; onPick: (change: DnsChangeRequest) => void }) {
  const [templates, setTemplates] = useState<DnsTemplate[] | null>(null);
  const [picked, setPicked] = useState("web");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    dnsTemplates.list().then((found) => setTemplates(found.templates), (err) => setError(errorText(err)));
  }, []);
  const current = templates?.find((item) => item.id === picked);
  return (
    <FormModal title="Şablon uygula" submitLabel="Önizle" onClose={onClose} onSubmit={async () => onPick({ kind: "template", template: picked })}>
      {error && <Note tone="err">{error}</Note>}
      {!templates && !error && <LoadingRow label="Şablonlar okunuyor" />}
      {templates && (
        <Field label="Şablon">
          <select className="sp-select" value={picked} onChange={(event) => setPicked(event.target.value)}>
            {templates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </Field>
      )}
      {current?.note && <Note tone="warn">{current.note}</Note>}
    </FormModal>
  );
}

export function ImportForm({ onClose, onPick }: { onClose: () => void; onPick: (change: DnsChangeRequest) => void }) {
  const [zone, setZone] = useState("");
  const [replace, setReplace] = useState(false);
  return (
    <FormModal
      title="Bölge dosyası içe aktar"
      submitLabel="Önizle"
      onClose={onClose}
      onSubmit={async () => {
        if (!zone.trim()) throw new Error("Dosya seçin veya içeriğini yapıştırın.");
        onPick({ kind: "import", zone, replace });
      }}
    >
      <Field label="Dosya" hint="BIND biçimi. Cloudflare, cPanel ve Plesk'in dışa aktardığı dosyalar bu biçimdedir.">
        <input className="sp-input" type="file" accept=".txt,.zone,.db,text/plain" onChange={async (event) => setZone((await event.target.files?.[0]?.text()) ?? "")} />
      </Field>
      <Field label="İçerik">
        <textarea className="sp-input sp-mono" rows={8} spellCheck={false} value={zone} onChange={(event) => setZone(event.target.value)} placeholder={"www 3600 IN A 203.0.113.10"} />
      </Field>
      <label className="sp-row" style={{ alignItems: "flex-start" }}>
        <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />
        <span style={{ flex: 1 }}>Dosyada olmayan kayıtları sil<br /><span className="sp-hint">İşaretlemezseniz yalnız dosyadakilerle çakışan kayıtlar değişir.</span></span>
      </label>
    </FormModal>
  );
}

export function BulkForm({ ids, addresses, onClose, onPick }: { ids: number[]; addresses: string[]; onClose: () => void; onPick: (change: DnsChangeRequest) => void }) {
  const [kind, setKind] = useState<"ttl" | "content">(addresses.length ? "content" : "ttl");
  const [ttl, setTtl] = useState(300);
  const [from, setFrom] = useState(addresses[0] ?? "");
  const [to, setTo] = useState("");
  return (
    <FormModal title={`${ids.length} kaydı düzenle`} submitLabel="Önizle" onClose={onClose} onSubmit={async () => onPick(kind === "ttl" ? { kind, ids, ttl } : { kind, ids, from, to: to.trim() })}>
      <Field label="Ne değişsin">
        <select className="sp-select" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
          {addresses.length > 0 && <option value="content">IP adresi</option>}
          <option value="ttl">TTL</option>
        </select>
      </Field>
      {kind === "ttl" ? (
        <Field label="Yeni TTL (saniye)" hint="60 ile 86400 arası.">
          <input className="sp-input" type="number" min={60} max={86400} value={ttl} onChange={(event) => setTtl(Number(event.target.value))} />
        </Field>
      ) : (
        <>
          <Field label="Şu anki adres">
            <select className="sp-select" value={from} onChange={(event) => setFrom(event.target.value)}>{addresses.map((item) => <option key={item}>{item}</option>)}</select>
          </Field>
          <Field label="Yeni adres"><input className="sp-input sp-mono" value={to} onChange={(event) => setTo(event.target.value)} /></Field>
        </>
      )}
    </FormModal>
  );
}
