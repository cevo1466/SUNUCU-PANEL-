"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ClipboardIcon, CloudArrowUpIcon } from "@heroicons/react/24/outline";
import { api, ApiError, type OffsiteArchive, type OffsiteStatus } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Button } from "@/components/ui/button";
import { Badge, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

type Dialog =
  | { name: "settings" }
  | { name: "archives" }
  | { name: "key"; value: string | null; fresh: boolean }
  | { name: "disconnect" };

const EMPTY = {
  endpoint: "",
  region: "",
  bucket: "",
  prefix: "",
  access_key: "",
  secret_key: "",
  keep: "14",
  recovery_key: "",
};

/** Panelin ve uygulamaların yedekleri de domainlerle aynı listede gelir. */
const scopeName = (scope: string) =>
  scope === "_panel" ? "Panel hesapları ve ayarları" : scope.startsWith("_app-") ? `${scope.slice(5)} uygulaması` : scope;

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Panele ulaşılamadı.");

/** Yedeklerin şifreli kopyasını S3 uyumlu bir depoya gönderir. */
export function OffsiteBackups({ onFetched }: { onFetched: () => void }) {
  const toast = useToast();
  const [status, setStatus] = useState<OffsiteStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [password, setPassword] = useState("");
  const [archives, setArchives] = useState<OffsiteArchive[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const formError = useRef<HTMLDivElement>(null);

  // Form ekrana sığmayabilir; düğme altta, hata üstte kalıyordu.
  useEffect(() => {
    if (error) formError.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  const load = useCallback(async () => {
    try {
      setStatus(await api.offsiteStatus());
      setLoadError(null);
    } catch (err) {
      setLoadError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Gönderim arka planda sürer; yalnız o sırada yoklanır.
  const sending = Boolean(status?.connected && status.sending);
  useEffect(() => {
    if (!sending) return;
    const timer = window.setInterval(() => void load(), 5_000);
    return () => window.clearInterval(timer);
  }, [sending, load]);

  function show(next: Dialog | null) {
    setDialog(next);
    setError(null);
    setPassword("");
  }

  function openSettings() {
    setForm(
      status?.connected
        ? {
            ...EMPTY,
            endpoint: status.endpoint,
            region: status.region,
            bucket: status.bucket,
            prefix: status.prefix,
            access_key: status.access_key,
            keep: String(status.keep),
          }
        : EMPTY,
    );
    show({ name: "settings" });
  }

  async function openArchives() {
    setArchives(null);
    show({ name: "archives" });
    try {
      setArchives((await api.offsiteArchives()).archives.filter((archive) => !archive.local));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function connect(event: FormEvent) {
    event.preventDefault();
    setBusy("connect");
    setError(null);
    try {
      const { recovery_key } = await api.connectOffsite({
        ...form,
        keep: Number(form.keep),
        secret_key: form.secret_key || undefined,
        recovery_key: form.recovery_key || undefined,
      });
      if (recovery_key) show({ name: "key", value: recovery_key, fresh: true });
      else {
        show(null);
        toast.ok("Dış depo bağlandı", "Yazma, okuma ve silme denendi; yedekler gönderiliyor.");
      }
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function revealKey(event: FormEvent) {
    event.preventDefault();
    setBusy("key");
    setError(null);
    try {
      const { recovery_key } = await api.offsiteRecoveryKey(password);
      show({ name: "key", value: recovery_key, fresh: false });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function sync() {
    setBusy("sync");
    try {
      await api.syncOffsite();
      toast.ok("Gönderim başladı", "Eksik kopyalar arka planda gönderiliyor.");
    } catch (err) {
      toast.error("Gönderim başlatılamadı", errorText(err));
    } finally {
      await load();
      setBusy(null);
    }
  }

  async function fetchArchive(archive: OffsiteArchive) {
    setBusy(archive.domain_name + archive.name);
    setError(null);
    try {
      await api.fetchOffsite(archive.domain_name, archive.name);
      setArchives((current) => current?.filter((item) => item !== archive) ?? null);
      toast.ok("Yedek sunucuya alındı", "Artık geri yüklenebilir.");
      onFetched();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  const field = (name: keyof typeof EMPTY) => ({
    value: form[name],
    onChange: (event: { target: { value: string } }) =>
      setForm((current) => ({ ...current, [name]: event.target.value })),
  });

  return (
    <>
      <Panel>
        <PanelHead
          title={
            <>
              <CloudArrowUpIcon aria-hidden="true" />
              Dış yedek deposu
            </>
          }
          actions={
            status && (
              <Badge tone={status.connected ? "ok" : "neutral"}>{status.connected ? "Bağlı" : "Bağlı değil"}</Badge>
            )
          }
        />
        <PanelBody>
          <div className="sp-stack">
            {loadError && (
              <div role="alert">
                <Note tone="err">Dış depo durumu okunamadı: {loadError}</Note>
              </div>
            )}
            {!status && !loadError && <LoadingRow label="Dış depo durumu okunuyor" />}
            {status && !status.connected && (
              <>
                <p className="sp-hint">
                  Sunucunun diski bozulursa buradaki yedekler de gider. Amazon S3, Cloudflare R2, Backblaze B2 veya
                  Hetzner gibi bir depo bağlarsanız her yedeğin şifreli bir kopyası oraya da gönderilir.
                </p>
                <div>
                  <Button variant="primary" onClick={openSettings}>
                    Depo bağla
                  </Button>
                </div>
              </>
            )}
            {status?.connected && (
              <>
                {status.last && !status.last.ok && (
                  <Note tone="err">
                    <strong>{scopeName(status.last.domain_name)}</strong> yedeği gönderilemedi: {status.last.error}
                  </Note>
                )}
                <dl className="sp-kv">
                  <dt>Depo</dt>
                  <dd className="sp-mono">
                    {status.bucket}
                    {status.prefix && `/${status.prefix}`}
                  </dd>
                  <dt>Adres</dt>
                  <dd className="sp-mono">{status.endpoint}</dd>
                  <dt>Saklanan</dt>
                  <dd>Her yedeğin son {status.keep} sürümü</dd>
                  <dt>Son gönderim</dt>
                  <dd>
                    {status.sending
                      ? "Şu anda gönderiliyor"
                      : status.last?.ok
                        ? `${formatDateTime(status.last.at)} · ${scopeName(status.last.domain_name)}`
                        : status.last
                          ? "Tamamlanmadı"
                          : "Henüz yok"}
                  </dd>
                </dl>
                <div className="sp-row">
                  <Button size="sm" onClick={sync} loading={busy === "sync"} disabled={status.sending}>
                    Şimdi gönder
                  </Button>
                  <Button size="sm" onClick={openArchives}>
                    Depodaki yedekler
                  </Button>
                  <Button size="sm" variant="ghost" onClick={openSettings}>
                    Ayarlar
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => show({ name: "key", value: null, fresh: false })}>
                    Kurtarma anahtarı
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => show({ name: "disconnect" })}>
                    Bağlantıyı kes
                  </Button>
                </div>
              </>
            )}
          </div>
        </PanelBody>
      </Panel>

      <Modal
        open={dialog?.name === "settings"}
        onClose={() => show(null)}
        title={status?.connected ? "Dış depo ayarları" : "Dış depo bağla"}
        locked={busy === "connect"}
        footer={
          <>
            <Button variant="secondary" onClick={() => show(null)} disabled={busy === "connect"}>
              Vazgeç
            </Button>
            <Button variant="primary" type="submit" form="offsite-form" loading={busy === "connect"}>
              Dene ve kaydet
            </Button>
          </>
        }
      >
        <form id="offsite-form" className="sp-stack" onSubmit={connect}>
          {error && (
            <div role="alert" ref={formError}>
              <Note tone="err">{error}</Note>
            </div>
          )}
          <Field label="Uç nokta adresi" hint="Sağlayıcınızın S3 adresi, ör. https://s3.eu-central-1.amazonaws.com">
            <input className="sp-input sp-mono" type="url" required {...field("endpoint")} />
          </Field>
          <Field label="Bölge" hint="Ör. eu-central-1. Cloudflare R2 için auto yazın.">
            <input className="sp-input sp-mono" required spellCheck={false} {...field("region")} />
          </Field>
          <Field label="Depo (bucket) adı">
            <input className="sp-input sp-mono" required spellCheck={false} {...field("bucket")} />
          </Field>
          <Field
            label="Klasör"
            hint="Boş bırakılabilir. Aynı depoyu birden çok sunucu kullanıyorsa her birine ayrı ad verin."
          >
            <input className="sp-input sp-mono" spellCheck={false} {...field("prefix")} />
          </Field>
          <Field label="Erişim anahtarı" hint="Yalnız bu depoya yetkili bir anahtar kullanın.">
            <input
              className="sp-input sp-mono"
              required
              autoComplete="off"
              spellCheck={false}
              {...field("access_key")}
            />
          </Field>
          <Field
            label="Gizli anahtar"
            hint={status?.connected ? "Boş bırakırsanız kayıtlı olan kullanılır." : undefined}
          >
            <input
              className="sp-input"
              type="password"
              required={!status?.connected}
              autoComplete="new-password"
              {...field("secret_key")}
            />
          </Field>
          <Field label="Saklanacak sürüm sayısı" hint="Her alan adı ve panel ayarları için ayrı ayrı. Daha eskileri dış depodan silinir.">
            <input className="sp-input" type="number" required min={1} max={365} {...field("keep")} />
          </Field>
          <Field
            label="Kurtarma anahtarı"
            hint="Yalnız depoda daha önce gönderilmiş yedekler varsa yazın; ör. başka bir sunucuya taşınırken."
          >
            <input className="sp-input sp-mono" autoComplete="off" spellCheck={false} {...field("recovery_key")} />
          </Field>
        </form>
      </Modal>

      <Modal
        open={dialog?.name === "key"}
        onClose={() => show(null)}
        title="Kurtarma anahtarı"
        locked={busy === "key" || (dialog?.name === "key" && dialog.fresh)}
      >
        {dialog?.name === "key" && dialog.value ? (
          <div className="sp-stack">
            <Note tone="warn">
              Bu anahtarı sunucunun dışında saklayın. Sunucu kaybolursa dış depodaki yedekler yalnız bununla açılır;
              kaybolan anahtarın yerine yenisi üretilemez.
            </Note>
            <pre className="sp-code" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {dialog.value}
            </pre>
            <div className="sp-row">
              <Button
                autoFocus
                onClick={() =>
                  navigator.clipboard.writeText(dialog.value ?? "").then(
                    () => toast.ok("Kopyalandı", "Kurtarma anahtarı"),
                    () => toast.error("Kopyalanamadı", "Tarayıcı izin vermedi; metni elle seçip kopyalayın."),
                  )
                }
              >
                <ClipboardIcon aria-hidden="true" />
                Kopyala
              </Button>
              <Button variant="primary" onClick={() => show(null)}>
                Sakladım
              </Button>
            </div>
          </div>
        ) : (
          <form className="sp-stack" onSubmit={revealKey}>
            {error && (
              <div role="alert">
                <Note tone="err">{error}</Note>
              </div>
            )}
            <Field label="Panel parolanız" hint="Anahtar bütün dış yedekleri açtığı için parolanız yeniden sorulur.">
              <input
                className="sp-input"
                type="password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
              />
            </Field>
            <div>
              <Button type="submit" variant="primary" loading={busy === "key"}>
                Anahtarı göster
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={dialog?.name === "archives"}
        onClose={() => show(null)}
        title="Dış depodaki yedekler"
        wide
        locked={busy !== null}
      >
        <div className="sp-stack">
          <p className="sp-hint">
            Yalnız sunucuda bulunmayan sürümler listelenir. Geri yüklemek için önce sunucuya alın; büyük yedeklerde
            dakikalar sürebilir.
          </p>
          {error && (
            <div role="alert">
              <Note tone="err">{error}</Note>
            </div>
          )}
          {!archives ? (
            !error && <LoadingRow label="Dış depo okunuyor" />
          ) : archives.length === 0 ? (
            <p>Depodaki bütün sürümler sunucuda da var.</p>
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Yedek</th>
                    <th>Tarih ve boyut</th>
                    <th>
                      <span className="sr-only">İşlem</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {archives.map((archive) => (
                    <tr key={archive.domain_name + archive.name}>
                      <td data-label="Yedek" style={{ overflowWrap: "anywhere" }}>{scopeName(archive.domain_name)}</td>
                      <td data-label="Tarih ve boyut">
                        {formatDateTime(archive.created_at)} · {formatBytes(archive.size_bytes)}
                      </td>
                      <td className="sp-cell-actions">
                        <Button
                          size="sm"
                          onClick={() => fetchArchive(archive)}
                          loading={busy === archive.domain_name + archive.name}
                          disabled={busy !== null}
                        >
                          Sunucuya al
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={dialog?.name === "disconnect"}
        title="Dış depo bağlantısını kes"
        description="Yeni yedekler artık dışarı gönderilmez. Depodaki kopyalar silinmez, ama onları açmak için kurtarma anahtarı gerekir. Saklamadıysanız önce anahtarı kaydedin."
        confirmLabel="Bağlantıyı kes"
        onConfirm={async () => {
          try {
            await api.disconnectOffsite();
          } catch (err) {
            toast.error("Bağlantı kesilemedi", errorText(err));
          }
          await load();
        }}
        onClose={() => show(null)}
      />
    </>
  );
}
