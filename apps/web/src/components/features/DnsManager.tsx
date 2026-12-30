"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CloudIcon, EllipsisHorizontalIcon, MagnifyingGlassIcon, PencilIcon, PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import { api, type CloudflareStatus, type DnsRecord } from "@/lib/api";
import { dnsChanges, RECORD_TYPES, recordValue, type DnsChangeRequest } from "@/lib/dns";
import { matches } from "@/lib/search";
import { useAction, useResource, type Resource } from "@/lib/useResource";
import { BulkForm, ChangeDialog, ImportForm, TemplateForm } from "@/components/features/dns/changes";
import { useShell } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { CopyButton } from "@/components/ui/CopyButton";
import { Loaded } from "@/components/ui/Loaded";
import { Menu } from "@/components/ui/Menu";
import { Modal } from "@/components/ui/Modal";
import { Pager, usePages } from "@/components/ui/Pager";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

type RecordType = DnsRecord["record_type"];
interface Draft { record_type: RecordType; name: string; content: string; ttl: number; priority: number; weight: number; port: number; proxied: boolean }
const EMPTY: Draft = { record_type: "A", name: "@", content: "", ttl: 3600, priority: 10, weight: 0, port: 443, proxied: false };
/** Her türün değer alanının adı, örneği ve kısa açıklaması. */
const TYPES: Record<RecordType, { value: string; example: string; hint: string }> = {
  A: { value: "IPv4 adresi", example: "203.0.113.10", hint: "Adı bir IPv4 sunucusuna yönlendirir." },
  AAAA: { value: "IPv6 adresi", example: "2001:db8::10", hint: "Adı bir IPv6 sunucusuna yönlendirir." },
  CNAME: { value: "Hedef ad", example: "ornek.com", hint: "Adı başka bir ada bağlar. Alan adının kendisinde kullanılamaz." },
  TXT: { value: "Metin", example: "v=spf1 mx -all", hint: "SPF, DKIM ve doğrulama metinleri." },
  MX: { value: "Posta sunucusu", example: "mail.ornek.com", hint: "Alan adının e-postasını alan sunucu. Küçük öncelik önce denenir." },
  SRV: { value: "Hedef sunucu", example: "sip.ornek.com", hint: "Bir hizmetin sunucusunu ve portunu bildirir." },
  CAA: { value: "Kural", example: '0 issue "letsencrypt.org"', hint: "Hangi kurumların sertifika verebileceğini sınırlar." },
  NS: { value: "Ad sunucusu", example: "ns1.ornek.com", hint: "Bir alt alan adını başka ad sunucularına devreder." },
};
const TTLS = [[300, "5 dakika"], [900, "15 dakika"], [3600, "1 saat"], [14400, "4 saat"], [86400, "1 gün"]] as const;
const ENV_FILE = "/opt/studio-panel-installer/.env";

/** Bir alan adının DNS kayıtları. Kayıtların nereye yazıldığı (bu sunucu, Cloudflare ya da yalnız panel) hep görünür. */
export function DnsManager({ domainId, domainName, onCountChange }: { domainId: number; domainName: string; onCountChange?: (count: number) => void }) {
  const admin = useShell().user?.role === "admin";
  const data = useResource(useCallback(() => api.listDnsRecords(domainId).then((value) => value.records), [domainId]));
  const cloud = useResource(useCallback(() => api.cloudflareStatus(domainId), [domainId]));
  const [query, setQuery] = useState("");
  const [type, setType] = useState<RecordType | "">("");
  const [picked, setPicked] = useState<number[]>([]);
  const [editing, setEditing] = useState<DnsRecord | "new" | null>(null);
  const [form, setForm] = useState<"template" | "import" | "bulk" | null>(null);
  const [change, setChange] = useState<DnsChangeRequest | null>(null);
  const [asking, setAsking] = useState<"push" | "clear" | DnsRecord | null>(null);
  const toast = useToast();
  const { busy, run } = useAction();
  const records = data.data ?? [], linked = cloud.data?.status === "ok";
  useEffect(() => { if (data.data) onCountChange?.(data.data.length); }, [data.data, onCountChange]);

  const shown = records.filter((record) => (!type || record.record_type === type) && (!query.trim() || matches(query, record.name, record.record_type, recordValue(record))));
  const pages = usePages(shown, 50, `${query}${type}`);
  const chosen = records.filter((record) => picked.includes(record.id)), unsent = records.filter((record) => !record.cloudflare_id).length;
  const addresses = [...new Set(chosen.filter((record) => record.record_type === "A" || record.record_type === "AAAA").map((record) => record.content))];

  async function exportZone() {
    const file = await run(() => dnsChanges.exportZone(domainId));
    if (!file) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([file.zone], { type: "text/plain" }));
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(link.href);
  }
  async function pull() {
    const result = await run(() => api.pullDnsFromCloudflare(domainId), undefined, "pull");
    if (result) toast.ok("Cloudflare kayıtları okundu", `${result.pulled} kayıt panelde güncellendi.`);
    await data.reload();
  }
  async function push() {
    const result = await run(() => api.pushDnsToCloudflare(domainId), undefined, "push");
    const failed = result && result.status !== "not_configured" && result.status !== "zone_not_found" ? result.results.filter((item) => !item.ok).length : null;
    if (failed === 0) toast.ok("Kayıtlar Cloudflare'e yazıldı");
    else if (failed) toast.error("Bazı kayıtlar yazılamadı", `${failed} kayıt Cloudflare'de değişmedi.`);
    await data.reload();
  }

  return (
    <>
      <Panel>
        <PanelHead title="Kayıtlar" note={data.data ? `${records.length} kayıt` : undefined}
          actions={
            <>
              <Button size="sm" variant="primary" onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" />Kayıt ekle</Button>
              <Menu label="Diğer DNS işlemleri" align="right" trigger={<EllipsisHorizontalIcon aria-hidden="true" />}>
                {(close) => {
                  const item = (label: string, action: () => void, options: { danger?: boolean; off?: boolean } = {}) => <button type="button" role="menuitem" className={`sp-menu-item${options.danger ? " sp-menu-item--danger" : ""}`} disabled={options.off} onClick={() => { close(); action(); }}>{label}</button>;
                  return (
                    <>
                      {item("Şablon uygula", () => setForm("template"))}
                      {item("Bölge dosyası içe aktar", () => setForm("import"))}
                      {item("Bölge dosyası indir", () => void exportZone(), { off: !records.length })}
                      <Link role="menuitem" className="sp-menu-item" href={`/dns/history?domain=${domainId}`}>Değişiklik geçmişi</Link>
                      {linked && item("Cloudflare'deki kayıtları oku", () => void pull())}
                      {linked && item(`Cloudflare'e yaz (${unsent})`, () => setAsking("push"), { off: !unsent })}
                      {item("Bütün kayıtları panelden sil", () => setAsking("clear"), { danger: true, off: !records.length })}
                    </>
                  );
                }}
              </Menu>
            </>
          } />
        <PanelBody flush>
          <div className="sp-toolbar" style={{ padding: "12px 16px" }}>
            {chosen.length > 0 ? (
              <>
                <strong>{chosen.length} kayıt seçili</strong>
                <Button size="sm" onClick={() => setForm("bulk")}>Düzenle</Button>
                <Button size="sm" variant="danger" onClick={() => setChange({ kind: "delete", ids: picked })}>Sil</Button>
                <Button size="sm" variant="ghost" onClick={() => setPicked([])}>Seçimi kaldır</Button>
              </>
            ) : (
              <>
                <label className="sp-toolbar-search"><MagnifyingGlassIcon aria-hidden="true" /><span className="sp-visually-hidden">Kayıtlarda ara</span><input className="sp-input" type="search" placeholder="Ad veya değer ara" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
                <select className="sp-input" style={{ width: "auto" }} aria-label="Kayıt türü" value={type} onChange={(event) => setType(event.target.value as typeof type)}><option value="">Bütün türler</option>{RECORD_TYPES.map((name) => <option key={name}>{name}</option>)}</select>
                <span className="sp-toolbar-end"><CloudBadge status={cloud} /></span>
              </>
            )}
          </div>
          <Loaded resource={data} bare rows={6}>
            {() => shown.length === 0 ? <EmptyState icon={CloudIcon} title={records.length ? "Eşleşen kayıt yok" : "Henüz DNS kaydı yok"} text={records.length ? "Aramayı veya türü değiştirin." : "Kayıt ekleyin ya da hazır bir şablon uygulayın."} /> : (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack sp-dns-table">
                  <thead><tr><th className="sp-dns-pick"><input type="checkbox" aria-label="Görünen kayıtları seç" checked={shown.every((record) => picked.includes(record.id))} onChange={(event) => setPicked(event.target.checked ? shown.map((record) => record.id) : [])} /></th><th className="sp-dns-name">Ad</th><th className="sp-dns-ttl">TTL</th><th className="sp-dns-type">Tür</th><th>Değer</th><th className="sp-cell-actions">İşlem</th></tr></thead>
                  <tbody>
                    {pages.items.map((record) => {
                      const value = recordValue(record), title = `${record.record_type} ${record.name}`;
                      return (
                        <tr key={record.id}>
                          <td><input type="checkbox" aria-label={`${title} kaydını seç`} checked={picked.includes(record.id)} onChange={() => setPicked(picked.includes(record.id) ? picked.filter((id) => id !== record.id) : [...picked, record.id])} /></td>
                          <td data-label="Ad" className="sp-dns-text" translate="no">{record.name}</td>
                          <td data-label="TTL">{record.ttl}</td>
                          <td data-label="Tür"><Badge tone="neutral">{record.record_type}</Badge></td>
                          <td data-label="Değer"><DnsValue text={value} />{linked && <div className="sp-hint">{record.cloudflare_id ? `Cloudflare'de${record.proxied ? ", vekil açık" : ""}` : "Cloudflare'e yazılmadı"}</div>}</td>
                          <td className="sp-cell-actions"><div className="sp-row"><Button variant="ghost" size="icon" title="Düzenle" aria-label={`${title} kaydını düzenle`} onClick={() => setEditing(record)}><PencilIcon aria-hidden="true" /></Button><Button variant="ghost" size="icon" title="Sil" aria-label={`${title} kaydını sil`} onClick={() => setAsking(record)}><TrashIcon aria-hidden="true" /></Button></div></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Loaded>
          <Pager {...pages} />
        </PanelBody>
      </Panel>
      <CloudHelp status={cloud.data} admin={admin} />
      <LocalDnsPanel domainId={domainId} admin={admin} onRecordAdded={data.reload} />

      {editing && <RecordForm domainId={domainId} domainName={domainName} record={editing === "new" ? null : editing} cloud={linked} onClose={() => setEditing(null)} onSaved={data.reload} />}
      {form === "template" && <TemplateForm onClose={() => setForm(null)} onPick={setChange} />}
      {form === "import" && <ImportForm onClose={() => setForm(null)} onPick={setChange} />}
      {form === "bulk" && <BulkForm ids={picked} addresses={addresses} onClose={() => setForm(null)} onPick={setChange} />}
      {change && <ChangeDialog domainId={domainId} title="Değişiklikleri gözden geçirin" change={change} onClose={() => setChange(null)} onDone={async () => { setPicked([]); await data.reload(); }} />}
      <ConfirmDialog open={asking === "push"} onClose={() => setAsking(null)} title="Kayıtlar Cloudflare'e yazılsın mı?" confirmLabel="Cloudflare'e yaz" destructive={false} description={`${unsent} kayıt gerçek Cloudflare hesabınıza yazılır ve canlı DNS'i değiştirir.`} onConfirm={push} />
      <ConfirmDialog open={asking === "clear"} onClose={() => setAsking(null)} title="Bütün kayıtlar silinsin mi?" confirmLabel="Kayıtları sil" confirmPhrase={domainName}
        description={`${domainName} için paneldeki ${records.length} kayıt silinir. Cloudflare'deki kayıtlara dokunulmaz. Değişiklik geçmişinden geri alabilirsiniz.`}
        onConfirm={async () => { await run(() => api.deleteAllDnsRecords(domainId), (result) => `${result.deletedCount} kayıt silindi`); setPicked([]); await data.reload(); }} />
      <ConfirmDialog open={asking !== null && typeof asking === "object"} onClose={() => setAsking(null)} title="DNS kaydı silinsin mi?" confirmLabel="Kaydı sil"
        description={typeof asking === "object" && asking ? <><span className="sp-mono" translate="no" style={{ overflowWrap: "anywhere" }}>{asking.record_type} {asking.name} {recordValue(asking)}</span><br />{asking.cloudflare_id ? "Yalnız panelden silinir; Cloudflare'deki kayıt durur." : "Bu adı kullanan hizmetler çalışmayabilir."}</> : ""}
        onConfirm={async () => { if (typeof asking === "object" && asking) { await run(() => api.deleteDnsRecord(domainId, asking.id), "DNS kaydı silindi"); await data.reload(); } }} />
      {busy === "pull" && <span className="sp-visually-hidden" role="status">Cloudflare kayıtları okunuyor</span>}
    </>
  );
}

/** Uzun değerler (DKIM) iki satırda kesilir; tamamı açılıp kopyalanabilir. */
function DnsValue({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 90;
  return (
    <>
      <span className={`sp-dns-text${long && !open ? " sp-dns-text--cut" : ""}`} translate="no">{text}</span>
      {long && <span className="sp-row" style={{ marginTop: 2 }}><Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Kısalt" : "Tümünü göster"}</Button><CopyButton size="sm" variant="ghost" text={text} /></span>}
    </>
  );
}

function RecordForm({ domainId, domainName, record, cloud, onClose, onSaved }: { domainId: number; domainName: string; record: DnsRecord | null; cloud: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const [draft, setDraft] = useState<Draft>(record ? { ...EMPTY, record_type: record.record_type, name: record.name, content: record.content, ttl: record.ttl, priority: record.priority ?? 10, weight: record.weight ?? 0, port: record.port ?? 443, proxied: record.proxied } : EMPTY);
  const { busy, error, run } = useAction();
  const set = (part: Partial<Draft>) => setDraft({ ...draft, ...part }), type = TYPES[draft.record_type];
  const mx = draft.record_type === "MX", srv = draft.record_type === "SRV", proxy = draft.record_type === "A" || draft.record_type === "AAAA" || draft.record_type === "CNAME";
  const number = (label: string, key: "priority" | "weight" | "port") => <Field label={label}><input className="sp-input" type="number" min={0} max={65535} required value={draft[key]} onChange={(event) => set({ [key]: Number(event.target.value) })} /></Field>;

  async function save() {
    const { priority, weight, port, proxied, ...rest } = draft;
    const input = { ...rest, name: rest.name.trim() || "@", content: rest.content.trim(), ...(mx || srv ? { priority } : {}), ...(srv ? { weight, port } : {}), ...(proxy ? { proxied } : {}) };
    const done = await run(async () => { if (record) await api.updateDnsRecord(domainId, record.id, input); else await api.createDnsRecord(domainId, input); return true; }, record ? "DNS kaydı güncellendi" : "DNS kaydı eklendi");
    if (done) { onClose(); await onSaved(); }
  }
  return (
    <Modal open onClose={onClose} locked={busy !== null} title={record ? "DNS kaydını düzenle" : "DNS kaydı ekle"} footer={<><Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button><Button type="submit" form="dns-record" variant="primary" loading={busy !== null}>{record ? "Kaydet" : "Kaydı ekle"}</Button></>}>
      <form id="dns-record" className="sp-stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <div className="sp-form-grid">
          <Field label="Tür" hint={type.hint}><select className="sp-input" value={draft.record_type} onChange={(event) => set({ record_type: event.target.value as RecordType })}>{RECORD_TYPES.map((name) => <option key={name}>{name}</option>)}</select></Field>
          <Field label="Ad" hint={`@ yazarsanız ${domainName} olur.`}><input className="sp-input sp-mono" required autoCapitalize="none" spellCheck={false} value={draft.name} onChange={(event) => set({ name: event.target.value })} /></Field>
        </div>
        <Field label={type.value} hint={`Örnek: ${type.example}`}>
          {draft.record_type === "TXT" ? <textarea className="sp-input sp-mono" rows={3} required spellCheck={false} value={draft.content} onChange={(event) => set({ content: event.target.value })} /> : <input className="sp-input sp-mono" required autoCapitalize="none" spellCheck={false} value={draft.content} onChange={(event) => set({ content: event.target.value })} />}
        </Field>
        <div className="sp-form-grid">
          {(mx || srv) && number("Öncelik", "priority")}
          {srv && number("Ağırlık", "weight")}
          {srv && number("Port", "port")}
          <Field label="Önbellek süresi (TTL)"><select className="sp-input" value={draft.ttl} onChange={(event) => set({ ttl: Number(event.target.value) })}>{!TTLS.some(([seconds]) => seconds === draft.ttl) && <option value={draft.ttl}>{draft.ttl} saniye</option>}{TTLS.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}</select></Field>
        </div>
        {cloud && proxy && <label className="sp-check"><input type="checkbox" checked={draft.proxied} onChange={(event) => set({ proxied: event.target.checked })} /><span>Cloudflare vekilinden geçir (turuncu bulut)</span></label>}
      </form>
    </Modal>
  );
}

function CloudBadge({ status }: { status: Resource<CloudflareStatus> }) {
  if (status.error) return <Badge tone="warn">Cloudflare durumu okunamadı</Badge>;
  if (!status.data || status.data.status === "not_configured") return null;
  if (status.data.status === "ok") return <Badge tone="ok">Cloudflare bağlı</Badge>;
  if (status.data.status === "zone_not_found") return <Badge tone="neutral">Cloudflare&apos;de bu alan adı yok</Badge>;
  return <Badge tone="err">{status.data.reason === "permission" ? "Cloudflare izni yetersiz" : "Cloudflare'e ulaşılamıyor"}</Badge>;
}
function CloudHelp({ status, admin }: { status: CloudflareStatus | null; admin: boolean }) {
  if (status?.status === "error")
    return status.reason === "permission" ? (
      <Note tone="warn"><strong>Cloudflare anahtarının DNS izni yok.</strong> Cloudflare hesabınızda API Tokens sayfasından anahtara <span className="sp-mono" translate="no">Zone / DNS / Edit</span> izni verin ve alan adının anahtar kapsamında olduğunu denetleyin. Yanıt: {status.message}</Note>
    ) : <Note tone="warn">Cloudflare&apos;e ulaşılamıyor: {status.message}. Aşağıdaki kayıtlar panelde duruyor; bağlantı dönünce yeniden okuyun.</Note>;
  if (status?.status === "not_configured" && admin)
    return <details className="sp-details"><summary>Kayıtları Cloudflare&apos;de yönetmek</summary><p>Sunucuda <span className="sp-mono" translate="no">{ENV_FILE}</span> dosyasına <span className="sp-mono" translate="no">CLOUDFLARE_API_TOKEN</span> satırını ekleyin ve aynı klasörde <span className="sp-mono" translate="no">sudo docker compose up -d</span> çalıştırın.</p></details>;
  if (status?.status === "not_configured" && !admin)
    return <Note>Kendi Cloudflare hesabınızı bağlamak için <Link className="sp-link" href="/account">Hesap güvenliği</Link> sayfasından kapsamı sınırlı bir Cloudflare API anahtarı ekleyebilirsiniz.</Note>;
  return null;
}

/** Bu sunucunun kendi ad sunucusu: kayıtlardan bölge üretir ve yayınlar. */
function LocalDnsPanel({ domainId, admin, onRecordAdded }: { domainId: number; admin: boolean; onRecordAdded: () => Promise<void> }) {
  const data = useResource(useCallback(() => api.localDnsStatus(domainId), [domainId]));
  const { busy, run } = useAction();
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.applyLocalDns>> | null>(null);
  return (
    <Panel>
      <PanelHead title="Bu sunucunun ad sunucusu" note="Alan adının NS kayıtları bu sunucuyu gösteriyorsa kullanın"
        actions={data.data && <Badge tone={data.data.zone_deployed ? "ok" : "neutral"}>{data.data.zone_deployed ? "Yayında" : "Yayında değil"}</Badge>} />
      <PanelBody>
        <Loaded resource={data} bare>
          {(status) => (
            <div className="sp-stack">
              <p>Yukarıdaki kayıtlar bu sunucunun DNS hizmetinden yayınlanır. DNS&apos;i Cloudflare&apos;de veya alan adı firmasında yönetiyorsanız gerekmez.</p>
              {result?.warnings.map((text) => <Note key={text} tone="warn">{text}</Note>)}
              {result && !result.applied && <div role="alert"><Note tone="err">Bölge yayınlanamadı: {result.apply_error ?? "neden bildirilmedi"}</Note></div>}
              <div className="sp-row">
                <Button loading={busy === "apply"} disabled={busy !== null} onClick={() => void run(() => api.applyLocalDns(domainId), undefined, "apply").then((value) => { if (value) { setResult(value); void data.reload(); } })}>{status.zone_deployed ? "Bölgeyi yeniden yayınla" : "Bölgeyi yayınla"}</Button>
                {status.server_ip && <Button variant="ghost" loading={busy === "point"} disabled={busy !== null} onClick={() => void run(() => api.createDnsRecord(domainId, { record_type: "A", name: "@", content: status.server_ip!, ttl: 3600 }), "A kaydı eklendi", "point").then(onRecordAdded)}>Alan adını bu sunucuya yönlendir</Button>}
                {result?.applied && <span role="status">Bölge yayınlandı.</span>}
              </div>
              {!status.server_ip && admin && <Note>Sunucunun genel IP adresi tanımlı değil. <span className="sp-mono" translate="no">{ENV_FILE}</span> dosyasına <span className="sp-mono" translate="no">SERVER_PUBLIC_IP</span> satırını ekleyin.</Note>}
            </div>
          )}
        </Loaded>
      </PanelBody>
    </Panel>
  );
}
