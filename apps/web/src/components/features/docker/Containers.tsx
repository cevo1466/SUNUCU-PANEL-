"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { CubeIcon, PlusIcon, ShieldCheckIcon, TrashIcon } from "@heroicons/react/24/outline";
import { api, type DockerContainer, type DockerContainerDetail, type DockerImage, type DockerNetwork } from "@/lib/api";
import { formatCount, formatBytes } from "@/lib/format";
import { Badge, EmptyState, Field, LoadingRow, Note, type BadgeTone } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LogView } from "@/components/ui/LogView";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { errorText, FormModal, ListError, removeResource, useAction, usePolled } from "./shared";

const STATES: Record<string, { tone: BadgeTone; label: string }> = {
  running: { tone: "ok", label: "Çalışıyor" },
  exited: { tone: "neutral", label: "Durdu" },
  created: { tone: "neutral", label: "Başlatılmadı" },
  paused: { tone: "warn", label: "Duraklatıldı" },
  restarting: { tone: "err", label: "Sürekli yeniden başlıyor" },
  dead: { tone: "err", label: "Açılamıyor" },
};

export function Containers({ serverId = null }: { serverId?: number | null }) {
  const readContainers = useCallback(() => api.dockerContainers(serverId), [serverId]);
  const readStats = useCallback(() => api.dockerStats(serverId), [serverId]);
  const { data, error, reload } = usePolled(readContainers, 5000);
  const stats = usePolled(readStats, 10_000);
  const act = useAction(reload);
  const [creating, setCreating] = useState(false);
  const [updating, setUpdating] = useState<DockerContainer | null>(null);
  const [detail, setDetail] = useState<DockerContainer | null>(null);
  const [logs, setLogs] = useState<DockerContainer | null>(null);
  const [confirm, setConfirm] = useState<{ item: DockerContainer; action: "stop" | "delete" | "rollback" } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const loadLogs = useCallback(() => api.dockerLogs(logs?.id ?? "", serverId), [logs?.id, serverId]);

  async function run(item: DockerContainer, action: "start" | "restart") {
    setBusy(item.id);
    await act(
      () => api.dockerAction(item.id, action, serverId),
      action === "start" ? "Konteyner başlatıldı" : "Konteyner yeniden başlatıldı",
      "İşlem yapılamadı",
      item.name,
    );
    setBusy(null);
  }

  return (
    <>
      <Panel>
        <PanelHead
          title="Konteynerler"
          actions={
            <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
              <PlusIcon aria-hidden="true" />
              Konteyner oluştur
            </Button>
          }
        />
        <ListError error={error} />
        <PanelBody flush>
          {!data ? (
            !error && <LoadingRow label="Konteynerler okunuyor" />
          ) : data.length === 0 ? (
            <EmptyState
              icon={CubeIcon}
              title="Henüz konteyner yok"
              text="Önce İmajlar sekmesinden bir imaj indirin, sonra ondan konteyner oluşturun."
            />
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Konteyner</th>
                    <th>Durum</th>
                    <th className="sp-num">İşlemci</th>
                    <th className="sp-num">Bellek</th>
                    <th className="sp-cell-actions">İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((item) => {
                    const running = item.state === "running";
                    const usage = running ? stats.data?.find((entry) => entry.id === item.id) : undefined;
                    const state = STATES[item.state] ?? { tone: "neutral" as const, label: item.state };
                    return (
                      <tr key={item.id}>
                        <td style={{ minWidth: 160 }}>
                          <strong>{item.name}</strong>
                          <div className="sp-hint sp-mono" style={{ overflowWrap: "anywhere" }}>
                            {item.image}
                          </div>
                        </td>
                        <td data-label="Durum">
                          <Badge tone={state.tone}>{state.label}</Badge>
                        </td>
                        <td className="sp-num" data-label="İşlemci">
                          {usage?.cpu_percent == null ? "—" : `%${formatCount(usage.cpu_percent)}`}
                        </td>
                        <td className="sp-num" data-label="Bellek">
                          {usage?.memory_bytes == null ? "—" : formatBytes(usage.memory_bytes)}
                        </td>
                        <td className="sp-cell-actions">
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busy === item.id}
                            aria-label={`${item.name} konteynerini ${running ? "yeniden başlat" : "başlat"}`}
                            onClick={() => void run(item, running ? "restart" : "start")}
                          >
                            {running ? "Yeniden başlat" : "Başlat"}
                          </Button>
                          {running && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`${item.name} konteynerini durdur`}
                              onClick={() => setConfirm({ item, action: "stop" })}
                            >
                              Durdur
                            </Button>
                          )}
                          {!item.app && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`${item.name} konteynerini güncelle`}
                              onClick={() => setUpdating(item)}
                            >
                              Güncelle
                            </Button>
                          )}
                          {!item.app && item.can_rollback && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`${item.name} konteynerini önceki sürüme döndür`}
                              onClick={() => setConfirm({ item, action: "rollback" })}
                            >
                              Geri dön
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" aria-label={`${item.name} günlüğü`} onClick={() => setLogs(item)}>
                            Günlük
                          </Button>
                          <Button size="sm" variant="ghost" aria-label={`${item.name} ayrıntıları`} onClick={() => setDetail(item)}>
                            Ayrıntı
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`${item.name} konteynerini sil`}
                            onClick={() => setConfirm({ item, action: "delete" })}
                          >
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

      {creating && <CreateForm serverId={serverId} onClose={() => setCreating(false)} onCreated={reload} />}
      {updating && <UpdateForm item={updating} serverId={serverId} onClose={() => setUpdating(null)} onUpdated={reload} />}
      {detail && <Detail item={detail} serverId={serverId} onClose={() => setDetail(null)} onChanged={reload} />}
      <Modal open={logs !== null} onClose={() => setLogs(null)} title={`${logs?.name ?? ""} günlüğü`}>
        {logs && <LogView label={`${logs.name} günlüğü`} load={loadLogs} />}
      </Modal>
      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return;
          const { item, action } = confirm;
          if (action === "stop") {
            return act(() => api.dockerAction(item.id, "stop", serverId), "Konteyner durduruldu", "Durdurulamadı", item.name);
          }
          if (action === "rollback") {
            return act(
              () => api.rollbackDockerContainer(item.id, serverId),
              "Önceki sürüme dönüldü",
              "Önceki sürüme dönülemedi",
              item.name,
            );
          }
          return act(removeResource("containers", item.id, serverId), "Konteyner silindi", "Silinemedi", item.name);
        }}
        title={
          confirm?.action === "stop"
            ? "Konteyneri durdur"
            : confirm?.action === "rollback"
              ? "Önceki sürüme dön"
              : "Konteyneri sil"
        }
        description={
          confirm?.action === "stop"
            ? `${confirm.item.name} siz başlatana kadar kapalı kalır.`
            : confirm?.action === "rollback"
              ? `${confirm.item.name} önceki sürümüne (${confirm.item.previous_image ?? "önceki imaj"}) döndürülecek.`
              : `${confirm?.item.name ?? ""} silinecek. Adlı veri alanları durur; konteynerin içine yazılan diğer dosyalar kaybolur.`
        }
        confirmLabel={
          confirm?.action === "stop" ? "Durdur" : confirm?.action === "rollback" ? "Geri dön" : "Konteyneri sil"
        }
      />
    </>
  );
}

export function SystemContainers() {
  const { data, error } = usePolled(api.dockerSystemContainers, 15_000);

  return (
    <Panel>
      <PanelHead
        title="Sistem konteynerleri"
        actions={<Badge tone="neutral">Korumalı · Salt okunur</Badge>}
      />
      <ListError error={error} />
      <PanelBody flush>
        {!data ? (
          !error && <LoadingRow label="Sistem konteynerleri okunuyor" />
        ) : data.length === 0 ? (
          <EmptyState
            icon={ShieldCheckIcon}
            title="Sistem konteyneri bulunamadı"
            text="Panelin kendi korumalı konteynerleri bu ortamda listelenmedi."
          />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Konteyner</th>
                  <th>Durum</th>
                  <th>Koruma</th>
                </tr>
              </thead>
              <tbody>
                {data.map((item) => {
                  const state = STATES[item.state] ?? { tone: "neutral" as const, label: item.state };
                  return (
                    <tr key={item.id}>
                      <td style={{ minWidth: 160 }}>
                        <strong>{item.name}</strong>
                        <div className="sp-hint sp-mono" style={{ overflowWrap: "anywhere" }}>
                          {item.image}
                        </div>
                      </td>
                      <td data-label="Durum">
                        <Badge tone={state.tone}>{state.label}</Badge>
                        {item.status && <div className="sp-hint">{item.status}</div>}
                      </td>
                      <td data-label="Koruma">
                        <Badge tone="neutral">Korumalı · Salt okunur</Badge>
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
  );
}

function UpdateForm({
  item,
  serverId = null,
  onClose,
  onUpdated,
}: {
  item: DockerContainer;
  serverId?: number | null;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}) {
  const [tags, setTags] = useState<string[]>([]);
  const [image, setImage] = useState(item.image);
  const [pull, setPull] = useState(false);
  const listId = useId();

  useEffect(() => {
    let cancelled = false;
    api.dockerImages(serverId).then(
      (imageList) => {
        if (cancelled) return;
        setTags([...new Set(imageList.flatMap((entry) => entry.tags))]);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [serverId]);

  return (
    <FormModal
      title={`${item.name} güncelle`}
      submitLabel="Güncelle"
      onClose={onClose}
      onSubmit={async () => {
        await api.updateDockerContainer(item.id, { image: image.trim(), pull }, serverId);
        await onUpdated();
      }}
    >
      <Note tone="info">
        Mevcut sürüm önceki sürüm olarak saklanır. Yeni sürüm açılamazsa konteyner otomatik olarak eski sürümüne geri döner.
      </Note>
      <Field label="Hedef imaj" hint="Sunucudaki bir imajı seçin ya da yeni bir etiket yazın (ör. nginx:1.27-alpine).">
        <input
          className="sp-input sp-mono"
          list={listId}
          value={image}
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setImage(event.target.value)}
        />
        <datalist id={listId}>
          {tags.map((tag) => (
            <option key={tag} value={tag} />
          ))}
        </datalist>
      </Field>
      <label className="sp-row" style={{ gap: 8, cursor: "pointer" }}>
        <input type="checkbox" checked={pull} onChange={(event) => setPull(event.target.checked)} />
        <span>Depodan yeniden indir</span>
      </label>
    </FormModal>
  );
}

function Detail({
  item,
  serverId = null,
  onClose,
  onChanged,
}: {
  item: DockerContainer;
  serverId?: number | null;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [info, setInfo] = useState<DockerContainerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memory, setMemory] = useState("");
  const [cpus, setCpus] = useState("");

  useEffect(() => {
    let cancelled = false;
    api.dockerContainer(item.id, serverId).then(
      (result) => {
        if (cancelled) return;
        setInfo(result);
        setMemory(result.memory_mb?.toString() ?? "");
        setCpus(result.cpus?.toString() ?? "");
      },
      (err) => !cancelled && setError(errorText(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [item.id, serverId]);

  if (!info) {
    return (
      <Modal open onClose={onClose} title={item.name}>
        {error ? <Note tone="warn">Ayrıntılar okunamadı: {error}</Note> : <LoadingRow label="Ayrıntılar okunuyor" />}
      </Modal>
    );
  }
  const rows: Array<[string, string]> = [
    ["İmaj", info.image],
    ["Dinlediği port", item.ports.join(", ") || "Yok"],
    ["Ağ", info.networks.join(", ") || "Yok"],
    ["Veri alanları", info.volumes.map((volume) => `${volume.name ?? "adsız"} → ${volume.path}`).join(", ") || "Yok"],
    ["Ortam değişkenleri", info.env_names.join(", ") || "Yok"],
  ];
  return (
    <FormModal
      title={item.name}
      submitLabel="Sınırları kaydet"
      onClose={onClose}
      onSubmit={async () => {
        await api.setDockerLimits(item.id, { memory_mb: Number(memory), cpus: Number(cpus.replace(",", ".")) }, serverId);
        await onChanged();
      }}
    >
      {info.out_of_memory && <Note tone="warn">Bu konteyner bellek sınırına takıldığı için kapandı. Sınırı artırın.</Note>}
      {!info.out_of_memory && item.state === "exited" && info.exit_code !== 0 && (
        <Note tone="warn">Uygulama {info.exit_code} hata koduyla kapandı. Nedeni günlükte yazar.</Note>
      )}
      <dl className="sp-stack" style={{ margin: 0 }}>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="sp-label">{label}</dt>
            <dd className="sp-mono" style={{ margin: 0, overflowWrap: "anywhere" }}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <Limits memory={memory} cpus={cpus} onMemory={setMemory} onCpus={setCpus} />
    </FormModal>
  );
}

function Limits({
  memory,
  cpus,
  onMemory,
  onCpus,
}: {
  memory: string;
  cpus: string;
  onMemory: (value: string) => void;
  onCpus: (value: string) => void;
}) {
  return (
    <>
      <Field label="Bellek sınırı (MB)" hint="Uygulama bu sınırı aşarsa kapatılır; diğer siteler etkilenmez.">
        <input className="sp-input" inputMode="numeric" value={memory} onChange={(event) => onMemory(event.target.value)} />
      </Field>
      <Field label="İşlemci sınırı (çekirdek)" hint="1 bir çekirdeğin tamamı, 0,5 yarısıdır.">
        <input className="sp-input" inputMode="decimal" value={cpus} onChange={(event) => onCpus(event.target.value)} />
      </Field>
    </>
  );
}

/** "AD=değer" ve "ad:/klasör" satırlarını okur; hatalı satırı numarasıyla bildirir. */
function parseLines(text: string, separator: string, example: string): Array<[string, string]> {
  return text.split("\n").flatMap((raw, index) => {
    const line = raw.trim();
    if (!line) return [];
    const at = line.indexOf(separator);
    if (at < 1) throw new Error(`${index + 1}. satır anlaşılamadı: örnek ${example}`);
    return [[line.slice(0, at).trim(), line.slice(at + 1).trim()] as [string, string]];
  });
}

function CreateForm({
  serverId = null,
  onClose,
  onCreated,
}: {
  serverId?: number | null;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const [images, setImages] = useState<DockerImage[] | null>(null);
  const [networks, setNetworks] = useState<DockerNetwork[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", image: "", port: "", env: "", volumes: "", network: "" });
  const [memory, setMemory] = useState("256");
  const [cpus, setCpus] = useState("0,5");
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  useEffect(() => {
    Promise.all([api.dockerImages(serverId), api.dockerNetworks(serverId)]).then(
      ([imageList, networkList]) => {
        setImages(imageList);
        setNetworks(networkList.filter((network) => network.name.startsWith("sp-")));
        setForm((current) => ({ ...current, image: imageList.flatMap((image) => image.tags)[0] ?? "" }));
      },
      (err) => setLoadError(errorText(err)),
    );
  }, [serverId]);

  const tags = images?.flatMap((image) => image.tags) ?? [];
  if (loadError || !images || tags.length === 0) {
    return (
      <Modal open onClose={onClose} title="Konteyner oluştur">
        {loadError ? (
          <Note tone="warn">İmajlar okunamadı: {loadError}</Note>
        ) : images ? (
          <Note tone="info">Sunucuda imaj yok. Önce İmajlar sekmesinden bir imaj indirin.</Note>
        ) : (
          <LoadingRow label="İmajlar okunuyor" />
        )}
      </Modal>
    );
  }

  return (
    <FormModal
      title="Konteyner oluştur"
      submitLabel="Oluştur ve başlat"
      onClose={onClose}
      onSubmit={async () => {
        await api.createDockerContainer(
          {
            name: form.name.trim(),
            image: form.image,
            port: form.port.trim() ? Number(form.port) : null,
            memory_mb: Number(memory),
            cpus: Number(cpus.replace(",", ".")),
            network: form.network || null,
            env: Object.fromEntries(parseLines(form.env, "=", "AD=değer")),
            volumes: parseLines(form.volumes, ":", "veri:/data").map(([name, path]) => ({ name, path })),
            restart: true,
          },
          serverId,
        );
        await onCreated();
      }}
    >
      <Field label="Ad" hint="Küçük harf, rakam ve tire. Panel başına sp- ekler.">
        <input className="sp-input sp-mono" value={form.name} maxLength={41} autoComplete="off" spellCheck={false} onChange={set("name")} />
      </Field>
      <Field label="İmaj">
        <select className="sp-select" value={form.image} onChange={set("image")}>
          {tags.map((tag) => (
            <option key={tag}>{tag}</option>
          ))}
        </select>
      </Field>
      <Field label="Uygulamanın portu" hint="Uygulamanın konteyner içinde dinlediği port. Port internete açılmaz.">
        <input className="sp-input" inputMode="numeric" value={form.port} placeholder="İsteğe bağlı" onChange={set("port")} />
      </Field>
      <Limits memory={memory} cpus={cpus} onMemory={setMemory} onCpus={setCpus} />
      <Field label="Ortam değişkenleri" hint="Her satıra bir tane: AD=değer. Değerler kaydedildikten sonra gösterilmez.">
        <textarea className="sp-textarea sp-mono" rows={3} value={form.env} spellCheck={false} autoComplete="off" onChange={set("env")} />
      </Field>
      <Field label="Kalıcı veri" hint="Her satıra bir tane: veri:/data. Konteyner silinse de bu veri durur.">
        <textarea className="sp-textarea sp-mono" rows={2} value={form.volumes} spellCheck={false} onChange={set("volumes")} />
      </Field>
      {networks.length > 0 && (
        <Field label="Ağ" hint="Aynı ağdaki konteynerler birbirine adıyla ulaşır.">
          <select className="sp-select" value={form.network} onChange={set("network")}>
            <option value="">Varsayılan</option>
            {networks.map((network) => (
              <option key={network.id} value={network.name.slice(3)}>
                {network.name}
              </option>
            ))}
          </select>
        </Field>
      )}
    </FormModal>
  );
}
