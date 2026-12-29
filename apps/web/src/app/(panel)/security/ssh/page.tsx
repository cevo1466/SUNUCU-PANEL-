"use client";

import { useState } from "react";
import { PlusIcon } from "@heroicons/react/24/outline";
import { security, type SshStatus } from "@/lib/security";
import { formatDateTime } from "@/lib/format";
import { FormModal, useAction } from "@/components/features/docker/shared";
import { PasswordField, seconds, SecurityPage, useGuard } from "@/components/features/security/shared";
import { Badge, EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

const METHODS: Record<string, string> = { publickey: "Anahtar", password: "Parola", "keyboard-interactive/pam": "Parola" };
const UNKNOWN = "Kontrol edilemedi";

export default function SshPage() {
  const guard = useGuard(security.ssh, 30_000);
  const act = useAction(guard.reload);
  const [adding, setAdding] = useState<{ user: string; key: string; label: string; password: string } | null>(null);
  const [removing, setRemoving] = useState<{ user: string; fingerprint: string; label: string; password: string } | null>(null);
  const [closing, setClosing] = useState<SshStatus["sessions"][number] | null>(null);

  return (
    <SecurityPage
      title="SSH güvenliği"
      guard={guard}
      installPrompt={{
        title: "SSH güvenliğini yönetmek için güvenlik servisini kurun.",
        description: "SSH anahtarlarını, açık oturumları ve başarısız giriş denemelerini panelden yönetmek için güvenlik servisini tek tıkla kurabilirsiniz. SSH portunuz ve mevcut bağlantınız korunur.",
        installLabel: "Güvenlik servisini kur",
      }}
    >
      {(status) => (
        <>
          <Panel>
            <PanelHead title="Servis" note="Panel SSH ayarlarını değiştirmez" />
            <PanelBody>
              <dl className="sp-kv">
                <dt>Durum</dt>
                <dd>{status.running ? "Çalışıyor" : "Çalışmıyor"}, port {status.ports.join(", ")}</dd>
                <dt>Parolayla giriş</dt>
                <dd>{yesNo(status.settings.passwordauthentication)}</dd>
                <dt>root girişi</dt>
                <dd>{rootLogin(status.settings.permitrootlogin)}</dd>
              </dl>
              {status.settings.passwordauthentication === "yes" && status.keys.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <Note tone="warn">Parolayla giriş açık. Anahtarınızla girebildiğinizi denedikten sonra sunucuda kapatmanız parola denemelerini bitirir.</Note>
                </div>
              )}
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHead title="Açık oturumlar" />
            <PanelBody flush>
              {status.sessions.length === 0 ? (
                <EmptyState title="Açık SSH oturumu yok" />
              ) : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead><tr><th>Kullanıcı</th><th>Adres</th><th>Başlangıç</th><th /></tr></thead>
                    <tbody>
                      {status.sessions.map((row) => (
                        <tr key={row.id}>
                          <td>{row.user}</td>
                          <td data-label="Adres" className="sp-mono">{row.address || "-"}</td>
                          <td data-label="Başlangıç">{row.since}</td>
                          <td className="sp-cell-actions"><Button size="sm" variant="ghost" onClick={() => setClosing(row)}>Oturumu kapat</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHead
              title="Yetkili anahtarlar"
              actions={
                <Button size="sm" onClick={() => setAdding({ user: status.accounts[0] ?? "root", key: "", label: "", password: "" })}>
                  <PlusIcon aria-hidden="true" />
                  Anahtar ekle
                </Button>
              }
            />
            <PanelBody flush>
              {status.keys.length === 0 ? (
                <EmptyState title="Yetkili anahtar yok" text="Anahtarla giriş, tahmin edilemediği için paroladan güvenlidir." />
              ) : (
                <div className="sp-table-wrap">
                  <table className="sp-table sp-table--stack">
                    <thead><tr><th>Açıklama</th><th>Kullanıcı</th><th>Tür</th><th>Parmak izi</th><th /></tr></thead>
                    <tbody>
                      {status.keys.map((row) => (
                        <tr key={`${row.user}-${row.fingerprint}`}>
                          <td>{row.label || "-"} {row.options && <Badge>Kısıtlı</Badge>}</td>
                          <td data-label="Kullanıcı">{row.user}</td>
                          <td data-label="Tür">{row.type} {row.bits}</td>
                          <td data-label="Parmak izi" className="sp-mono" style={{ overflowWrap: "anywhere" }}>{row.fingerprint}</td>
                          <td className="sp-cell-actions"><Button size="sm" variant="ghost" onClick={() => setRemoving({ user: row.user, fingerprint: row.fingerprint, label: row.label, password: "" })}>Sil</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHead title="Başarısız denemeler" note={status.history.available ? `Son 7 günde ${status.history.failed_total}` : undefined} />
            <PanelBody flush>
              {!status.history.available ? (
                <EmptyState title={UNKNOWN} text="Sunucu günlüğü okunamadı." />
              ) : status.history.failures.length === 0 ? (
                <EmptyState title="Başarısız deneme yok" />
              ) : (
                <div className="sp-table-wrap" style={{ maxHeight: 360, overflowY: "auto" }}>
                  <table className="sp-table sp-table--stack">
                    <thead><tr><th>Adres</th><th>Deneme</th><th>Son deneme</th></tr></thead>
                    <tbody>
                      {status.history.failures.map((row) => (
                        <tr key={row.address}>
                          <td className="sp-mono">{row.address}</td>
                          <td data-label="Deneme">{row.count}</td>
                          <td data-label="Son deneme">{formatDateTime(seconds(row.last))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelBody>
          </Panel>

          {status.history.available && (
            <Panel>
              <PanelHead title="Son girişler" note="Son 7 gün" />
              <PanelBody flush>
                {status.history.logins.length === 0 ? (
                  <EmptyState title="Giriş yok" />
                ) : (
                  <div className="sp-table-wrap" style={{ maxHeight: 360, overflowY: "auto" }}>
                    <table className="sp-table sp-table--stack">
                      <thead><tr><th>Zaman</th><th>Kullanıcı</th><th>Adres</th><th>Yöntem</th></tr></thead>
                      <tbody>
                        {status.history.logins.map((row, index) => (
                          <tr key={`${row.at}-${index}`}>
                            <td>{formatDateTime(seconds(row.at))}</td>
                            <td data-label="Kullanıcı">{row.user}</td>
                            <td data-label="Adres" className="sp-mono">{row.address}</td>
                            <td data-label="Yöntem">{METHODS[row.method] ?? row.method}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
          )}

          {adding && (
            <FormModal
              title="SSH anahtarı ekle"
              submitLabel="Ekle"
              onClose={() => setAdding(null)}
              onSubmit={async () => {
                await security.addKey(adding);
                await guard.reload();
              }}
            >
              <Field label="Kullanıcı">
                <select className="sp-select" value={adding.user} onChange={(event) => setAdding({ ...adding, user: event.target.value })}>
                  {status.accounts.map((name) => <option key={name}>{name}</option>)}
                </select>
              </Field>
              <Field label="Açık anahtar" hint="Bilgisayarınızdaki .pub dosyasının içeriği; ssh-ed25519 ile başlar">
                <textarea className="sp-input sp-mono" rows={4} style={{ height: "auto" }} spellCheck={false} value={adding.key} onChange={(event) => setAdding({ ...adding, key: event.target.value })} />
              </Field>
              <Field label="Açıklama" hint="Örneğin: ofis bilgisayarı">
                <input className="sp-input" maxLength={80} value={adding.label} onChange={(event) => setAdding({ ...adding, label: event.target.value })} />
              </Field>
              <PasswordField value={adding.password} onChange={(password) => setAdding({ ...adding, password })} />
            </FormModal>
          )}
          {removing && (
            <FormModal
              title="SSH anahtarını sil"
              submitLabel="Sil"
              onClose={() => setRemoving(null)}
              onSubmit={async () => {
                await security.removeKey({ user: removing.user, fingerprint: removing.fingerprint, password: removing.password });
                await guard.reload();
              }}
            >
              <p>
                <strong>{removing.label || removing.fingerprint}</strong> anahtarı {removing.user} hesabına artık giremez. Açık oturumlar kapanmaz.
              </p>
              <PasswordField value={removing.password} onChange={(password) => setRemoving({ ...removing, password })} />
            </FormModal>
          )}
          <ConfirmDialog
            open={closing !== null}
            onClose={() => setClosing(null)}
            onConfirm={() => act(() => security.closeSession(closing!.id), "Oturum kapatıldı", "Oturum kapatılamadı", closing!.address)}
            title="SSH oturumu kapatılsın mı?"
            description={`${closing?.user} (${closing?.address}) bağlantısı kesilir; o oturumda çalışan işler de durur.`}
            confirmLabel="Oturumu kapat"
          />
        </>
      )}
    </SecurityPage>
  );
}

const yesNo = (value: string | null | undefined) => (value === "yes" ? "Açık" : value === "no" ? "Kapalı" : UNKNOWN);

function rootLogin(value: string | null | undefined): string {
  if (!value) return UNKNOWN;
  if (value === "no") return "Kapalı";
  return value === "yes" ? "Açık" : "Yalnız anahtarla";
}
