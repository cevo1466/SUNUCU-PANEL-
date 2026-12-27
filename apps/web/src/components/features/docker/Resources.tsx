"use client";

import { useState, type ReactNode } from "react";
import { ArrowDownTrayIcon, CircleStackIcon, PhotoIcon, PlusIcon, ShareIcon, TrashIcon } from "@heroicons/react/24/outline";
import { api, type DockerKind } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { FormModal, ListError, NameForm, removeResource, useAction, usePolled } from "./shared";

interface Target {
  id: string;
  name: string;
}

function DeleteDialog({
  kind,
  target,
  title,
  description,
  typed = false,
  act,
  onClose,
}: {
  kind: DockerKind;
  target: Target | null;
  title: string;
  description: ReactNode;
  typed?: boolean;
  act: ReturnType<typeof useAction>;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      open={target !== null}
      onClose={onClose}
      onConfirm={() => (target ? act(removeResource(kind, target.id), "Silindi", "Silinemedi", target.name) : undefined)}
      title={title}
      description={description}
      confirmLabel={title}
      confirmPhrase={typed ? target?.name : undefined}
    />
  );
}

export function Images() {
  const { data, error, reload } = usePolled(api.dockerImages, 10_000);
  const pulls = usePolled(api.dockerPulls, 3000);
  const act = useAction(reload);
  const [pulling, setPulling] = useState(false);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<Target | null>(null);
  const visible = pulls.data?.filter((pull) => pull.status !== "ok") ?? [];

  return (
    <>
      <Panel>
        <PanelHead
          title="İmajlar"
          actions={
            <Button size="sm" variant="primary" onClick={() => setPulling(true)}>
              <ArrowDownTrayIcon aria-hidden="true" />
              İmaj indir
            </Button>
          }
        />
        <ListError error={error} />
        {visible.length > 0 && (
          <div className="sp-stack" style={{ padding: "12px 14px 0" }} role="status">
            {visible.map((pull) => (
              <Note key={pull.image} tone={pull.status === "failed" ? "warn" : "info"}>
                {pull.status === "failed" ? `${pull.image} indirilemedi: ${pull.error}` : `${pull.image} indiriliyor.`}
              </Note>
            ))}
          </div>
        )}
        <PanelBody flush>
          {!data ? (
            !error && <LoadingRow label="İmajlar okunuyor" />
          ) : data.length === 0 ? (
            <EmptyState icon={PhotoIcon} title="Henüz imaj yok" text="Konteyner oluşturmak için önce bir imaj indirin." />
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>İmaj</th>
                    <th className="sp-num">Boyut</th>
                    <th>Oluşturulma</th>
                    <th className="sp-cell-actions">İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((image) => {
                    const label = image.tags.join(", ") || `Etiketsiz (${image.id})`;
                    return (
                      <tr key={image.id}>
                        <td className="sp-mono" style={{ overflowWrap: "anywhere" }}>
                          {label}
                        </td>
                        <td className="sp-num" data-label="Boyut">
                          {formatBytes(image.size_bytes)}
                        </td>
                        <td data-label="Oluşturulma">{formatDateTime(image.created_at)}</td>
                        <td className="sp-cell-actions">
                          <Button size="icon" variant="ghost" aria-label={`${label} imajını sil`} onClick={() => setDeleting({ id: image.id, name: label })}>
                            <TrashIcon aria-hidden="true" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </PanelBody>
      </Panel>
      {pulling && (
        <FormModal
          title="İmaj indir"
          submitLabel="İndir"
          onClose={() => setPulling(false)}
          onSubmit={async () => {
            await api.pullDockerImage(name.trim());
            setName("");
            await pulls.reload();
          }}
        >
          <Field label="İmaj adı" hint="Sürümü de yazın, örnek: nginx:1.31-alpine. Yalnız güvendiğiniz yayıncının imajını indirin.">
            <input className="sp-input sp-mono" value={name} maxLength={255} autoComplete="off" spellCheck={false} onChange={(event) => setName(event.target.value)} />
          </Field>
        </FormModal>
      )}
      <DeleteDialog
        kind="images"
        target={deleting}
        title="İmajı sil"
        description={`${deleting?.name ?? ""} silinecek. Bir konteyner kullanıyorsa silinmez.`}
        act={act}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

export function Volumes() {
  const { data, error, reload } = usePolled(api.dockerVolumes, 10_000);
  const act = useAction(reload);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Target | null>(null);
  return (
    <>
      <Panel>
        <PanelHead
          title="Veri alanları"
          actions={
            <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
              <PlusIcon aria-hidden="true" />
              Veri alanı oluştur
            </Button>
          }
        />
        <ListError error={error} />
        <PanelBody flush>
          {!data ? (
            !error && <LoadingRow label="Veri alanları okunuyor" />
          ) : data.length === 0 ? (
            <EmptyState icon={CircleStackIcon} title="Henüz veri alanı yok" text="Konteyner silinse de kalması gereken dosyalar burada tutulur." />
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Ad</th>
                    <th>Kullanan</th>
                    <th>Oluşturulma</th>
                    <th className="sp-cell-actions">İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((volume) => (
                    <tr key={volume.name}>
                      <td className="sp-mono" style={{ overflowWrap: "anywhere" }}>
                        {volume.name}
                      </td>
                      <td data-label="Kullanan">{volume.used_by.join(", ") || "Kullanılmıyor"}</td>
                      <td data-label="Oluşturulma">{formatDateTime(volume.created_at)}</td>
                      <td className="sp-cell-actions">
                        <Button
                          size="icon"
                          variant="ghost"
                          disabled={volume.used_by.length > 0}
                          aria-label={`${volume.name} veri alanını sil`}
                          onClick={() => setDeleting({ id: volume.name, name: volume.name })}
                        >
                          <TrashIcon aria-hidden="true" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PanelBody>
      </Panel>
      {creating && (
        <NameForm
          title="Veri alanı oluştur"
          hint="Küçük harf, rakam ve tire. Panel başına sp- ekler."
          onClose={() => setCreating(false)}
          onSave={async (name) => {
            await api.createDockerResource("volumes", name);
            await reload();
          }}
        />
      )}
      <DeleteDialog
        kind="volumes"
        target={deleting}
        title="Veri alanını sil"
        description="İçindeki bütün dosyalar kalıcı olarak silinecek. Bu işlem geri alınamaz."
        typed
        act={act}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

export function Networks() {
  const { data, error, reload } = usePolled(api.dockerNetworks, 10_000);
  const act = useAction(reload);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Target | null>(null);
  return (
    <>
      <Panel>
        <PanelHead
          title="Ağlar"
          actions={
            <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
              <PlusIcon aria-hidden="true" />
              Ağ oluştur
            </Button>
          }
        />
        <ListError error={error} />
        <PanelBody flush>
          {!data ? (
            !error && <LoadingRow label="Ağlar okunuyor" />
          ) : data.length === 0 ? (
            <EmptyState icon={ShareIcon} title="Henüz ağ yok" text="Aynı ağdaki konteynerler birbirine adıyla ulaşır." />
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Ad</th>
                    <th>Adres aralığı</th>
                    <th className="sp-cell-actions">İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((network) => (
                    <tr key={network.id}>
                      <td>
                        <span className="sp-mono">{network.name}</span> {network.system && <Badge>Docker ağı</Badge>}
                      </td>
                      <td className="sp-mono" data-label="Adres aralığı">
                        {network.subnet ?? "—"}
                      </td>
                      <td className="sp-cell-actions">
                        {!network.system && (
                          <Button size="icon" variant="ghost" aria-label={`${network.name} ağını sil`} onClick={() => setDeleting(network)}>
                            <TrashIcon aria-hidden="true" />
                          </Button>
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
      {creating && (
        <NameForm
          title="Ağ oluştur"
          hint="Küçük harf, rakam ve tire. Panel başına sp- ekler."
          onClose={() => setCreating(false)}
          onSave={async (name) => {
            await api.createDockerResource("networks", name);
            await reload();
          }}
        />
      )}
      <DeleteDialog
        kind="networks"
        target={deleting}
        title="Ağı sil"
        description={`${deleting?.name ?? ""} silinecek. Bir konteyner kullanıyorsa silinmez.`}
        act={act}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}
