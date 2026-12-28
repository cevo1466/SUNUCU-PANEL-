"use client";

import { useState } from "react";
import { NoSymbolIcon } from "@heroicons/react/24/outline";
import { periodText, security, type Ban, type Jail } from "@/lib/security";
import { formatDateTime } from "@/lib/format";
import { FormModal, useAction } from "@/components/features/docker/shared";
import { seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const FIND = [300, 600, 1_800, 3_600, 86_400];
const BAN = [600, 3_600, 21_600, 86_400, 604_800, 2_592_000];
/** Kayıtlı değer listede yoksa o da seçenek olur; açılınca kendiliğinden değişmez. */
const withCurrent = (options: number[], value: number) => [...new Set([...options, value])].sort((a, b) => a - b);

export default function Fail2banPage() {
  const guard = useGuard(security.fail2ban, 5_000);
  const act = useAction(guard.reload);
  const [editing, setEditing] = useState<Jail | null>(null);
  const [banning, setBanning] = useState<{ jail: string; address: string } | null>(null);
  const unban = (name: string, address: string) =>
    act(() => security.unban(name, address), "Engel kaldırıldı", "Engel kaldırılamadı", `${address} yeniden bağlanabilir.`);

  return (
    <SecurityPage
      title="Fail2ban"
      guard={guard}
      actions={
        guard.data?.running && (
          <Button size="sm" onClick={() => setBanning({ jail: "ssh", address: "" })}>
            <NoSymbolIcon aria-hidden="true" />
            Adres engelle
          </Button>
        )
      }
    >
      {(status) => {
        const job = status.job;
        const installing = job?.name === "fail2ban" && job.state === "running";
        if (!status.installed || !status.managed) {
          return (
            <Panel>
              {installing ? (
                <LoadingRow label="Fail2ban kuruluyor; birkaç dakika sürebilir" />
              ) : (
                <>
                  {job?.state === "failed" && <div style={{ padding: 14 }} role="alert"><Note tone="err">Kurulamadı: {job.message}</Note></div>}
                  <EmptyState
                    icon={NoSymbolIcon}
                    title={status.installed ? "Fail2ban kurulu, panelin korumaları kapalı" : "Fail2ban kurulu değil"}
                    text="SSH, posta, FTP, panel ve WordPress'te art arda hatalı giriş yapan adresleri geçici olarak engeller."
                    action={
                      <Button variant="primary" onClick={() => act(security.installFail2ban, "Kurulum başladı", "Kurulum başlatılamadı", "Bitince bu sayfada görünür.")}>
                        {status.installed ? "Korumaları aç" : "Fail2ban'ı kur"}
                      </Button>
                    }
                  />
                </>
              )}
            </Panel>
          );
        }
        return (
          <>
            {!status.running && <Note tone="err">Fail2ban çalışmıyor; hatalı girişler engellenmiyor. Sunucuda: systemctl status fail2ban</Note>}
            <Panel>
              <PanelHead title="Korunan servisler" note={status.version ? `Sürüm ${status.version}` : undefined} />
              <PanelBody flush>
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead>
                      <tr>
                        <th>Servis</th>
                        <th>Durum</th>
                        <th>Kural</th>
                        <th>Hatalı deneme</th>
                        <th>Engellenen</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {status.jails.map((jail) => (
                        <tr key={jail.name}>
                          <td><strong>{jail.label}</strong></td>
                          <td data-label="Durum">
                            <Badge tone={jail.active ? "ok" : jail.enabled ? "err" : "neutral"}>{jail.active ? "Çalışıyor" : jail.enabled ? "Çalışmıyor" : "Kapalı"}</Badge>
                          </td>
                          <td data-label="Kural">{periodText(jail.findtime)} içinde {jail.maxretry} hata, {periodText(jail.bantime)} engel</td>
                          <td data-label="Hatalı deneme">{jail.failed_total ?? "-"}</td>
                          <td data-label="Engellenen">{jail.active ? `${jail.banned.length} şu an, ${jail.banned_total ?? 0} toplam` : "-"}</td>
                          <td className="sp-cell-actions">
                            <Button size="sm" variant="ghost" onClick={() => setEditing(jail)}>Ayarla</Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </PanelBody>
            </Panel>
            <BanTable title="Engellenen adresler" groups={status.jails.map((jail) => ({ name: jail.name, label: jail.label, banned: jail.banned }))} onUnban={unban} />
            {status.other_jails.length > 0 && (
              <BanTable title="Sunucunun kendi korumaları" note="Ayarları panelden değiştirilmez" groups={status.other_jails.map((jail) => ({ ...jail, label: jail.name }))} onUnban={unban} />
            )}
            {editing && <JailForm jail={editing} onClose={() => setEditing(null)} reload={guard.reload} />}
            {banning && (
              <FormModal
                title="Adres engelle"
                submitLabel="Engelle"
                onClose={() => setBanning(null)}
                onSubmit={async () => {
                  await security.ban(banning.jail, banning.address.trim());
                  await guard.reload();
                }}
              >
                <Note>Engel yalnız seçtiğiniz serviste ve o servisin engel süresi boyunca geçerlidir. Bütün servisler için IP yönetimini kullanın.</Note>
                <Field label="IP adresi">
                  <input className="sp-input sp-mono" autoComplete="off" value={banning.address} onChange={(event) => setBanning({ ...banning, address: event.target.value })} />
                </Field>
                <Field label="Servis">
                  <select className="sp-select" value={banning.jail} onChange={(event) => setBanning({ ...banning, jail: event.target.value })}>
                    {status.jails.filter((jail) => jail.active).map((jail) => (
                      <option key={jail.name} value={jail.name}>{jail.label}</option>
                    ))}
                  </select>
                </Field>
              </FormModal>
            )}
          </>
        );
      }}
    </SecurityPage>
  );
}

function BanTable({ title, note, groups, onUnban }: { title: string; note?: string; groups: Array<{ name: string; label: string; banned: Ban[] }>; onUnban: (name: string, address: string) => void }) {
  const rows = groups.flatMap((group) => group.banned.map((ban) => ({ ...ban, name: group.name, label: group.label })));
  return (
    <Panel>
      <PanelHead title={title} note={note} />
      <PanelBody flush>
        {rows.length === 0 ? (
          <EmptyState title="Engelli adres yok" />
        ) : (
          <div className="sp-table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}>
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Adres</th>
                  <th>Servis</th>
                  <th>Engellendi</th>
                  <th>Açılacak</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.name}-${row.address}`}>
                    <td className="sp-mono">{row.address}</td>
                    <td data-label="Servis">{row.label}</td>
                    <td data-label="Engellendi">{formatDateTime(seconds(row.since))}</td>
                    <td data-label="Açılacak">{row.until ? formatDateTime(seconds(row.until)) : "Süresiz"}</td>
                    <td className="sp-cell-actions">
                      <Button size="sm" variant="ghost" onClick={() => onUnban(row.name, row.address)}>Engeli kaldır</Button>
                    </td>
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

function JailForm({ jail, onClose, reload }: { jail: Jail; onClose: () => void; reload: () => Promise<void> }) {
  const [form, setForm] = useState({ enabled: jail.enabled, maxretry: String(jail.maxretry), findtime: jail.findtime, bantime: jail.bantime });
  return (
    <FormModal
      title={`${jail.label} koruması`}
      submitLabel="Kaydet"
      onClose={onClose}
      onSubmit={async () => {
        await security.saveJail(jail.name, { ...form, maxretry: Number(form.maxretry) });
        await reload();
      }}
    >
      <label className="sp-check">
        <input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />
        <span>Hatalı girişleri engelle</span>
      </label>
      {jail.name === "web" && <Note>.env ve .git gibi yolları tarayan botları engeller. Kendi yazılımınız bu yolları deniyorsa sizi de engelleyebilir.</Note>}
      <Field label="Kaç hatadan sonra" hint="2 ile 100 arası">
        <input className="sp-input" type="number" min={2} max={100} value={form.maxretry} onChange={(event) => setForm({ ...form, maxretry: event.target.value })} />
      </Field>
      <Field label="Hangi süre içinde">
        <select className="sp-select" value={form.findtime} onChange={(event) => setForm({ ...form, findtime: Number(event.target.value) })}>
          {withCurrent(FIND, jail.findtime).map((value) => <option key={value} value={value}>{periodText(value)}</option>)}
        </select>
      </Field>
      <Field label="Engel süresi" hint="Aynı adres yeniden engellenirse süre her seferinde uzar, en çok 30 gün olur.">
        <select className="sp-select" value={form.bantime} onChange={(event) => setForm({ ...form, bantime: Number(event.target.value) })}>
          {withCurrent(BAN, jail.bantime).map((value) => <option key={value} value={value}>{periodText(value)}</option>)}
        </select>
      </Field>
    </FormModal>
  );
}
