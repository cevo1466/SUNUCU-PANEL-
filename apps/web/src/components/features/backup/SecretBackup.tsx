"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { api, request, type SettingsResult } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { useAction, useResource } from "@/lib/useResource";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/CopyButton";
import { Loaded } from "@/components/ui/Loaded";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

interface KeyStatus { exists: boolean; id: string | null; created_at: number | null; saved_at: number | null }
interface Inspection {
  encrypted: boolean; created_at: number | null; parts: string[];
  dns: { zones: Array<{ domain: string; action: "install" | "keep" | "wait" | "manual" | "failed"; why: string }>; broken: string[] } | null;
}
const post = <T,>(path: string, body: unknown = {}) => request<T>(`/api/backups/${path}`, { method: "POST", body: JSON.stringify(body) });
const ZONES = { install: "Anahtar yüklenecek", keep: "Bugünkü anahtar kalacak", wait: "Beklemede", manual: "Elle işlem gerekiyor", failed: "Yüklenemedi" } as const;

/** Panel yedeğinin şifreli bölümü. Çalışan sunucunun DNS zincirini ve erişimini değiştirebildiği için hesaplardan ayrı yüklenir. */
export function SecretBackup() {
  const data = useResource(useCallback(async () => {
    const [key, list] = await Promise.all([request<KeyStatus>("/api/backups/recovery-key"), api.panelBackups()]);
    return { key, list: list.backups };
  }, []));
  const [asking, setAsking] = useState<"key" | "restore" | null>(null);
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [oldKey, setOldKey] = useState("");
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [outcome, setOutcome] = useState<(SettingsResult & { firewall_pending: unknown }) | null>(null);
  const { busy, error, run, clear } = useAction();
  const chosen = name || data.data?.list[0]?.name || "", body = { name: chosen, key: oldKey.trim() || null };
  const close = () => { setAsking(null); setPassword(""); clear(); };
  return (
    <Panel>
      <PanelHead title="Güvenlik ayarları ve anahtarlar" note="Panel yedeğinin şifreli bölümü" />
      <PanelBody>
        <Loaded resource={data} bare>
          {({ key, list }) => (
            <div className="sp-stack">
              <p className="sp-hint">DNSSEC anahtarları ve güvenlik kuralları panel yedeğinde şifreli durur. Sunucuyu kaybederseniz bu bölümü yalnız kurtarma anahtarıyla açabilirsiniz.</p>
              <div className="sp-row">
                {!key.exists ? <Badge tone="neutral">Anahtar ilk panel yedeğinde oluşur</Badge> : key.saved_at ? <Badge tone="ok">Anahtar saklandı: {formatDateTime(key.saved_at * 1000)}</Badge> : <Badge tone="warn">Anahtar henüz saklanmadı</Badge>}
                <Button size="sm" disabled={!key.exists} onClick={() => setAsking("key")}>Kurtarma anahtarını göster</Button>
              </div>
              {list.length > 0 && (
                <>
                  <div className="sp-form-grid">
                    <Field label="Panel yedeği"><select className="sp-input" value={chosen} onChange={(event) => { setName(event.target.value); setInspection(null); }}>{list.map((item) => <option key={item.name} value={item.name}>{formatDateTime(item.created_at)} · {formatBytes(item.size_bytes)}</option>)}</select></Field>
                    <Field label="Kurtarma anahtarı" hint="Yalnız yedek başka sunucudan geldiyse yazın."><input className="sp-input sp-mono" autoComplete="off" value={oldKey} onChange={(event) => { setOldKey(event.target.value); setInspection(null); }} /></Field>
                  </div>
                  {error && !asking && <div role="alert"><Note tone="err">{error}</Note></div>}
                  {inspection && (
                    <div className="sp-stack" role="status">
                      {inspection.encrypted ? <p>Bu yedekte: {inspection.parts.join(", ") || "yüklenecek ayar yok"}.</p> : <Note>Bu yedek şifreli bölüm olmadan alınmış; geri yüklenecek anahtar veya kural yok.</Note>}
                      {inspection.dns && inspection.dns.zones.length > 0 && <ul className="sp-plain">{inspection.dns.zones.map((zone) => <li key={zone.domain}><strong translate="no">{zone.domain}</strong>: {ZONES[zone.action]}{zone.why ? `. ${zone.why}` : ""}</li>)}</ul>}
                      {inspection.dns && inspection.dns.broken.length > 0 && <Note tone="err">Alan adı firmasında DNSSEC kaydı olup bu sunucuda anahtarı bulunmayanlar: <span translate="no">{inspection.dns.broken.join(", ")}</span>. Anahtar dönmeden veya kayıt silinmeden bu adlar açılmaz.</Note>}
                    </div>
                  )}
                  <div className="sp-row">
                    <Button loading={busy === "inspect"} disabled={busy !== null} onClick={() => void run(() => post<Inspection>("panel/inspect", body), undefined, "inspect").then((value) => value && setInspection(value))}>İçindekileri göster</Button>
                    {inspection?.encrypted && <Button variant="danger" disabled={busy !== null} onClick={() => setAsking("restore")}>Güvenlik ayarlarını geri yükle</Button>}
                  </div>
                </>
              )}
            </div>
          )}
        </Loaded>
      </PanelBody>
      <Modal open={asking !== null} onClose={close} locked={busy !== null} title={asking === "key" ? "Kurtarma anahtarı" : "Güvenlik ayarlarını geri yükle"}
        footer={<><Button onClick={close} disabled={busy !== null}>Vazgeç</Button><Button type="submit" form="secret-form" variant={asking === "key" ? "primary" : "danger"} loading={busy !== null} disabled={!password}>{asking === "key" ? "Anahtarı göster" : "Geri yükle"}</Button></>}>
        <form id="secret-form" className="sp-stack" onSubmit={(event) => {
          event.preventDefault();
          if (asking === "key") void run(() => post<{ key: string }>("recovery-key", { password }), undefined, "ask").then((value) => { if (value) { close(); setShown(value.key); } });
          else void run(() => post<SettingsResult & { firewall_pending: unknown }>("panel/restore-security", { ...body, password }), undefined, "ask").then((value) => { if (value) { close(); setOutcome(value); setInspection(null); } });
        }}>
          {error && <div role="alert"><Note tone="err">{error}</Note></div>}
          {asking === "restore" && <Note tone="warn">DNSSEC anahtarları, güvenlik duvarı ve saldırı engelleme kuralları yedekteki hâline döner. Güvenlik duvarı kuralları 3 dakika içinde onaylanmazsa kendiliğinden eski hâline geçer.</Note>}
          <Field label="Panel parolanız"><input className="sp-input" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></Field>
        </form>
      </Modal>
      <Modal open={shown !== null} onClose={() => setShown(null)} title="Kurtarma anahtarı" footer={<><Button onClick={() => setShown(null)}>Kapat</Button><Button variant="primary" loading={busy === "saved"} onClick={() => void run(() => post("recovery-key/saved"), "Anahtarın saklandığı kaydedildi", "saved").then((done) => { if (done) { setShown(null); void data.reload(); } })}>Güvenli bir yere kaydettim</Button></>}>
        <div className="sp-stack">
          <p>Bu anahtarı sunucunun dışında, parola yöneticinizde saklayın.</p>
          <div className="sp-row"><code className="sp-code" style={{ overflowWrap: "anywhere" }}>{shown}</code>{shown && <CopyButton text={shown} label="Kopyala" />}</div>
        </div>
      </Modal>
      <Modal open={outcome !== null} onClose={() => setOutcome(null)} title={outcome?.failed.length ? "Bazı ayarlar yüklenemedi" : "Güvenlik ayarları yüklendi"} footer={<Button variant="primary" onClick={() => setOutcome(null)}>Kapat</Button>}>
        {outcome && (
          <div className="sp-stack">
            {Boolean(outcome.firewall_pending) && <Note tone="warn">Güvenlik duvarı kuralları onayınızı bekliyor. <Link className="sp-link" href="/security">Güvenlik merkezinde</Link> 3 dakika içinde onaylayın.</Note>}
            {outcome.failed.map((item) => <Note key={item.name} tone="err"><strong>{item.name}</strong>: {item.error}</Note>)}
            {outcome.notes.map((note) => <Note key={note} tone="warn">{note}</Note>)}
            <p>{outcome.restored.length ? `Geri gelenler: ${outcome.restored.join(", ")}.` : "Yeni bir ayar yüklenmedi."}</p>
          </div>
        )}
      </Modal>
    </Panel>
  );
}
