"use client";

import { useCallback, useState } from "react";
import { CommandLineIcon } from "@heroicons/react/24/outline";
import { api, type ApiKey } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { FormModal, ListError, useAction, usePolled } from "@/components/features/docker/shared";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";

export function ApiKeysPanel() {
  const read = useCallback(() => api.apiKeys(), []);
  const { data, error, reload } = usePolled(read, 60_000);
  const act = useAction(reload);
  const [adding, setAdding] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ApiKey | null>(null);
  const expired = (key: ApiKey) => key.expires_at !== null && new Date(key.expires_at).getTime() <= Date.now();

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <CommandLineIcon aria-hidden="true" />
            API anahtarları
          </>
        }
        actions={
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            Anahtar oluştur
          </Button>
        }
      />
      <ListError error={error} />
      <PanelBody flush>
        {!data ? (
          !error && <LoadingRow label="API anahtarları okunuyor" />
        ) : data.keys.length === 0 ? (
          <EmptyState icon={CommandLineIcon} title="API anahtarı yok" text="Kendi yazılımınız panele parolanız olmadan, anahtarla bağlanır. Parolanızı değiştirmek anahtarları silmez." />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Anahtar</th>
                  <th>Yetki</th>
                  <th>Bitiş</th>
                  <th>Son kullanım</th>
                  <th className="sp-cell-actions">İşlem</th>
                </tr>
              </thead>
              <tbody>
                {data.keys.map((key) => (
                  <tr key={key.id}>
                    <td style={{ overflowWrap: "anywhere" }}>
                      <strong>{key.name}</strong>
                      <div className="sp-hint sp-mono">{key.prefix}…</div>
                    </td>
                    <td data-label="Yetki">{key.read_only ? "Yalnız okuma" : "Okuma ve değiştirme"}</td>
                    <td data-label="Bitiş">
                      {expired(key) ? <Badge tone="warn">Süresi doldu</Badge> : key.expires_at ? formatDateTime(key.expires_at) : "Süresiz"}
                    </td>
                    <td data-label="Son kullanım">{key.last_used_at ? formatDateTime(key.last_used_at) : "Hiç kullanılmadı"}</td>
                    <td className="sp-cell-actions">
                      <Button size="sm" variant="ghost" aria-label={`${key.name} anahtarını sil`} onClick={() => setRemoving(key)}>
                        Sil
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
      {adding && (
        <KeyForm
          onClose={() => setAdding(false)}
          onCreated={async (value) => {
            setToken(value);
            await reload();
          }}
        />
      )}
      <Modal
        open={token !== null}
        onClose={() => undefined}
        locked
        title="API anahtarı hazır"
        footer={
          <Button variant="primary" onClick={() => setToken(null)}>
            Anahtarı kaydettim
          </Button>
        }
      >
        {token && (
          <div className="sp-stack">
            <Field label="Anahtar">
              <input className="sp-input sp-mono" readOnly value={token} onFocus={(event) => event.target.select()} />
            </Field>
            <Note tone="warn">Anahtar bir daha gösterilmez. Parola gibi saklayın.</Note>
            <p>İsteklerde şu başlığı gönderin:</p>
            <p className="sp-mono" style={{ overflowWrap: "anywhere" }}>
              Authorization: Bearer {token.slice(0, 9)}…
            </p>
          </div>
        )}
      </Modal>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="API anahtarını sil"
        description={`${removing?.name ?? ""} anahtarını kullanan yazılımlar panele hemen bağlanamaz olur.`}
        onConfirm={async () => {
          const target = removing!;
          await act(() => api.deleteApiKey(target.id), "API anahtarı silindi", "API anahtarı silinemedi", target.name);
          setRemoving(null);
        }}
      />
    </Panel>
  );
}

function KeyForm({ onClose, onCreated }: { onClose: () => void; onCreated: (token: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [readOnly, setReadOnly] = useState("1");
  const [days, setDays] = useState("90");
  const [password, setPassword] = useState("");

  async function save() {
    if (!name.trim()) throw new Error("Anahtara bir ad verin.");
    if (!password) throw new Error("Parolanızı yazın.");
    const { token } = await api.createApiKey({ name: name.trim(), read_only: readOnly === "1", days: days ? Number(days) : null, password });
    await onCreated(token);
  }

  return (
    <FormModal title="API anahtarı oluştur" submitLabel="Oluştur" onClose={onClose} onSubmit={save}>
      <Field label="Ad" hint="Nerede kullanacağınızı yazın, örneğin: fatura yazılımı.">
        <input className="sp-input" value={name} maxLength={60} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label="Yetki" hint="Anahtar hesabınızın gördüğü her şeyi görür. Hesap güvenliği ve panel güncellemesi anahtarla değiştirilemez.">
        <select className="sp-select" value={readOnly} onChange={(event) => setReadOnly(event.target.value)}>
          <option value="1">Yalnız okuma</option>
          <option value="0">Okuma ve değiştirme</option>
        </select>
      </Field>
      <Field label="Süre">
        <select className="sp-select" value={days} onChange={(event) => setDays(event.target.value)}>
          <option value="30">30 gün</option>
          <option value="90">90 gün</option>
          <option value="365">1 yıl</option>
          <option value="">Süresiz</option>
        </select>
      </Field>
      <Field label="Parolanız">
        <input className="sp-input" type="password" value={password} autoComplete="current-password" onChange={(event) => setPassword(event.target.value)} />
      </Field>
    </FormModal>
  );
}
