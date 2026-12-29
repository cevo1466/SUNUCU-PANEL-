"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { ArrowDownTrayIcon, ArrowUpTrayIcon, PlusIcon } from "@heroicons/react/24/outline";
import { portAccess, security, type FirewallStatus, type PortAccess, type PortRow } from "@/lib/security";
import { countryName } from "@/lib/countries";
import { formatDateTime } from "@/lib/format";
import { errorText, FormModal } from "@/components/features/docker/shared";
import { CountryPicker, GeoCredit } from "@/components/features/security/CountryPicker";
import { PendingBanner, seconds, SecurityPage, useFirewallChange, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { useToast } from "@/components/ui/Toast";

const ACCESS: Record<PortAccess, { tone: BadgeTone; label: string }> = {
  open: { tone: "ok", label: "Herkese açık" },
  limited: { tone: "info", label: "Belirli adreslere açık" },
  closed: { tone: "neutral", label: "Kapalı" },
};

type PortForm = { protocol: "tcp" | "udp"; port: string; access: PortAccess; sources: string; countries: string[]; note: string; known: boolean };
const NEW_PORT: PortForm = { protocol: "tcp", port: "", access: "open", sources: "", countries: [], note: "", known: false };
const formOf = (row: PortRow): PortForm => ({ ...row, sources: row.sources.join("\n"), countries: row.countries ?? [], known: true });

export default function FirewallPage() {
  const guard = useGuard(security.firewall);
  const { propose, proposeNow, dialog } = useFirewallChange(guard.reload);
  const toast = useToast();
  const [form, setForm] = useState<PortForm | null>(null);
  const file = useRef<HTMLInputElement>(null);

  async function download() {
    try {
      const rules = await security.exportRules();
      const url = URL.createObjectURL(new Blob([JSON.stringify(rules, null, 2)], { type: "application/json" }));
      const link = Object.assign(document.createElement("a"), { href: url, download: "guvenlik-duvari.json" });
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error("Kurallar indirilemedi", errorText(err));
    }
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    event.target.value = "";
    if (!picked) return;
    try {
      await proposeNow({ kind: "import", data: { rules: JSON.parse(await picked.text()) } });
    } catch {
      toast.error("Dosya okunamadı", "Bu sayfadan indirilen JSON dosyasını seçin.");
    }
  }

  return (
    <SecurityPage
      title="Güvenlik duvarı"
      guard={guard}
      actions={
        <>
          <input ref={file} type="file" accept="application/json,.json" hidden onChange={upload} />
          <Button size="sm" onClick={() => file.current?.click()}>
            <ArrowUpTrayIcon aria-hidden="true" />
            Dosyadan yükle
          </Button>
          <Button size="sm" onClick={download}>
            <ArrowDownTrayIcon aria-hidden="true" />
            Kuralları indir
          </Button>
        </>
      }
    >
      {(status) => (
        <>
          <PendingBanner pending={status.pending} reload={guard.reload} />
          <Panel>
            <PanelHead
              title="Durum"
              actions={
                <Button size="sm" variant={status.enabled ? "secondary" : "primary"} disabled={Boolean(status.pending)} onClick={() => proposeNow({ kind: status.enabled ? "disable" : "enable" })}>
                  {status.enabled ? "Kapat" : "Güvenlik duvarını aç"}
                </Button>
              }
            />
            <PanelBody>
              <div className="sp-stack">
                <div className="sp-row">
                  <Badge tone={status.enabled ? (status.active ? "ok" : "err") : "neutral"}>{status.enabled ? (status.active ? "Açık" : "Açık, kurallar yüklenemedi") : "Kapalı"}</Badge>
                  <span className="sp-hint">
                    {status.enabled
                      ? `${status.counters.blocked_addresses ?? 0} paket engelli adresten, ${status.counters.closed_ports ?? 0} paket kapalı porttan geri çevrildi.`
                      : "Aşağıdaki kurallar kaydedilir, duvar açılınca uygulanır."}
                  </span>
                </div>
                <label className="sp-check">
                  <input type="checkbox" checked={status.strict} disabled={Boolean(status.pending)} onChange={(event) => proposeNow({ kind: "strict", data: { on: event.target.checked } })} />
                  <span>
                    <strong>Yalnız gerekli portlar açık kalsın</strong>
                    <br />
                    Web, e-posta, DNS, FTP ve SSH dışında, aşağıda izin vermediğiniz bütün portlar dışarıya kapanır.
                  </span>
                </label>
              </div>
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHead
              title="Dinleyen portlar"
              note={status.enabled ? undefined : "Güvenlik duvarı kapalı"}
              actions={
                <Button size="sm" disabled={Boolean(status.pending)} onClick={() => setForm(NEW_PORT)}>
                  <PlusIcon aria-hidden="true" />
                  Port kuralı ekle
                </Button>
              }
            />
            <PanelBody flush>
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Port</th>
                      <th>Servis</th>
                      <th>Erişim</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {status.listening.map((row) => {
                      const { access, rule } = portAccess(status, row.protocol, row.port);
                      return (
                        <tr key={`${row.protocol}-${row.port}`}>
                          <td className="sp-mono">{row.port}/{row.protocol}</td>
                          <td data-label="Servis">{serviceName(status, row)}</td>
                          <td data-label="Erişim"><Badge tone={ACCESS[access].tone}>{ACCESS[access].label}</Badge></td>
                          <td className="sp-cell-actions">
                            <Button size="sm" variant="ghost" disabled={Boolean(status.pending)} onClick={() => setForm(rule ? formOf(rule) : { ...NEW_PORT, protocol: row.protocol, port: String(row.port), access, known: true })}>
                              Değiştir
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHead title="Port kuralları" />
            <PanelBody flush>
              {status.ports.length === 0 ? (
                <EmptyState title="Port kuralı yok" text="Bir portu kapatabilir ya da yalnız belirli adreslere açabilirsiniz." />
              ) : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Port</th>
                        <th>Erişim</th>
                        <th>Adresler</th>
                        <th>Açıklama</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {status.ports.map((row) => (
                        <tr key={row.id}>
                          <td className="sp-mono">{row.port}/{row.protocol}</td>
                          <td data-label="Erişim"><Badge tone={ACCESS[row.access].tone}>{ACCESS[row.access].label}</Badge></td>
                          <td data-label="Adresler" className="sp-mono" style={{ overflowWrap: "anywhere" }}>{[...(row.countries ?? []).map(countryName), ...row.sources].join(", ") || "-"}</td>
                          <td data-label="Açıklama">{row.note || "-"}</td>
                          <td className="sp-cell-actions">
                            <Button size="sm" variant="ghost" disabled={Boolean(status.pending)} onClick={() => setForm(formOf(row))}>Değiştir</Button>
                            <Button size="sm" variant="ghost" disabled={Boolean(status.pending)} onClick={() => proposeNow({ kind: "port_remove", data: { id: row.id } })}>Kaldır</Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>

          {status.others.length > 0 && (
            <Panel>
              <PanelHead title="Sunucudaki diğer kurallar" note="Panel bunları değiştirmez" />
              <PanelBody>
                <div className="sp-stack">
                  {status.others.map((row) => (
                    <details key={row.name}>
                      <summary style={{ cursor: "pointer" }}>
                        <strong>{row.name}</strong> <Badge tone={row.active ? "info" : "neutral"}>{row.active ? "Etkin" : "Kapalı"}</Badge> <span className="sp-hint">{row.detail}</span>
                      </summary>
                      {row.rules.length > 0 && <pre className="sp-mono" style={{ fontSize: 11, overflow: "auto", maxHeight: 220, margin: "8px 0 0" }}>{row.rules.join("\n")}</pre>}
                    </details>
                  ))}
                  <p className="sp-hint">Bir porta erişim için bu listedeki kuralların da izin vermesi gerekir.</p>
                </div>
              </PanelBody>
            </Panel>
          )}

          <Panel>
            <PanelHead title="Geçmiş" />
            <PanelBody flush>
              {status.history.length === 0 ? (
                <EmptyState title="Henüz değişiklik yapılmadı" />
              ) : (
                <div className="sp-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Zaman</th>
                        <th>Değişiklik</th>
                        <th>Yapan</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {status.history.map((row, index) => (
                        <tr key={`${row.at}-${index}`}>
                          <td>{formatDateTime(seconds(row.at))}</td>
                          <td data-label="Değişiklik">{row.summary}</td>
                          <td data-label="Yapan">{row.actor}{row.ip && <span className="sp-hint"> {row.ip}</span>}</td>
                          <td className="sp-cell-actions">
                            {row.restorable && row.revision !== status.revision && (
                              <Button size="sm" variant="ghost" disabled={Boolean(status.pending)} onClick={() => proposeNow({ kind: "revert", data: { revision: row.revision } })}>Bu kurallara dön</Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>

          {form && (
            <FormModal
              title={form.known ? `${form.port}/${form.protocol} portu` : "Port kuralı"}
              submitLabel="Devam"
              onClose={() => setForm(null)}
              onSubmit={() =>
                propose({
                  kind: "port_set",
                  data: { protocol: form.protocol, port: form.port.trim(), access: form.access, note: form.note, sources: form.access === "limited" ? form.sources.split(/[\s,]+/).filter(Boolean) : [], countries: form.access === "limited" ? form.countries : [] },
                })
              }
            >
              {!form.known && (
                <>
                  <Field label="Port" hint="Tek port ya da 3000-3010 gibi bir aralık">
                    <input className="sp-input sp-mono" value={form.port} inputMode="numeric" onChange={(event) => setForm({ ...form, port: event.target.value })} />
                  </Field>
                  <Field label="Protokol">
                    <select className="sp-select" value={form.protocol} onChange={(event) => setForm({ ...form, protocol: event.target.value as "tcp" | "udp" })}>
                      <option value="tcp">TCP</option>
                      <option value="udp">UDP</option>
                    </select>
                  </Field>
                </>
              )}
              <Field label="Erişim">
                <select className="sp-select" value={form.access} onChange={(event) => setForm({ ...form, access: event.target.value as PortAccess })}>
                  <option value="open">Herkese açık</option>
                  <option value="limited">Yalnız belirli adreslere açık</option>
                  <option value="closed">Kapalı</option>
                </select>
              </Field>
              {form.access === "limited" && (
                <Field label="İzin verilen adresler" hint="Her satıra bir IP adresi veya 203.0.113.0/24 gibi bir aralık">
                  <textarea className="sp-input sp-mono" rows={3} style={{ height: "auto" }} value={form.sources} onChange={(event) => setForm({ ...form, sources: event.target.value })} />
                </Field>
              )}
              {form.access === "limited" && form.protocol === "tcp" && (
                <>
                  <CountryPicker label="İzin verilen ülkeler (FTP ve posta kutusu portları için)" value={form.countries} onChange={(countries) => setForm({ ...form, countries })} />
                  {form.countries.length > 0 && <GeoCredit />}
                </>
              )}
              <Field label="Açıklama" hint="İsteğe bağlı">
                <input className="sp-input" maxLength={200} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
              </Field>
              {!status.enabled && <Note>Güvenlik duvarı kapalı: kural kaydedilir, duvar açılınca uygulanır.</Note>}
            </FormModal>
          )}
          {dialog}
        </>
      )}
    </SecurityPage>
  );
}

function serviceName(status: FirewallStatus, row: FirewallStatus["listening"][number]): string {
  if (row.protocol === "tcp" && status.ssh_ports.includes(String(row.port))) return "SSH";
  const known = status.hosting.find((item) => {
    const [first, last] = item.port.split("-").map(Number);
    return item.protocol === row.protocol && row.port >= first && row.port <= (last ?? first);
  });
  return known?.label ?? (row.process || "Bilinmiyor");
}
