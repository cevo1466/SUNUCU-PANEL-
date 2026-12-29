"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, type AppAccess, type AppBackup, type AppDetail, type AppEfMigration, type AppRelease, type Customer, type Domain, type RuntimeSelection } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/layout/AppShell";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LogView } from "@/components/ui/LogView";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { TabPanel, Tabs, type TabDef } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { DotnetDatabaseHelper, EnvFields, formOf, RuntimeFields, SourceFields, toInput } from "@/components/features/apps/AppFields";
import { Environment } from "@/components/features/apps/Environment";
import { NodeDns } from "@/components/features/apps/NodeDns";
import { AttachWarning, DetachPreview } from "@/components/features/apps/DomainSwitch";
import { isUnfinished, KIND_LABELS, ReleaseBadge, TRIGGER_LABELS } from "@/components/features/apps/shared";
import { errorText, ListError, useAction, usePolled } from "@/components/features/docker/shared";

type View = "releases" | "logs" | "backups" | "domain" | "settings";
const VIEWS: TabDef<View>[] = [
  { id: "releases", label: "Yayınlar" },
  { id: "logs", label: "Uygulama günlüğü" },
  { id: "backups", label: "Yedekler" },
  { id: "domain", label: "Alan adı ve GitHub" },
  { id: "settings", label: "Ayarlar" },
];
const STORE_VIEWS: TabDef<View>[] = [
  { id: "releases", label: "Yayınlar" },
  { id: "logs", label: "Uygulama günlüğü" },
  { id: "backups", label: "Yedekler" },
  { id: "domain", label: "Alan adı" },
  { id: "settings", label: "Ayarlar" },
];

export default function AppPage() {
  const id = Number(useParams<{ id: string }>().id);
  const [view, setView] = useState<View>("releases");
  const [missing, setMissing] = useState(false);
  const read = useCallback(async () => {
    try {
      return await api.getApp(id);
    } catch (err) {
      if (err instanceof ApiError && [400, 403, 404].includes(err.status)) setMissing(true);
      throw err;
    }
  }, [id]);
  const { data: app, error, reload } = usePolled(read, 4000);
  const act = useAction(reload);
  const [access, setAccess] = useState<AppAccess | null>(null);
  useEffect(() => {
    api.appAccess().then(setAccess, () => undefined);
  }, []);
  const admin = access?.admin ?? false;
  const running = isUnfinished(app?.releases[0]);
  const update = app?.store?.installed_version && app.store.installed_version !== app.store.latest_version ? app.store : null;

  return (
    <>
      <PageHeader
        title={app?.name ?? "Uygulama"}
        breadcrumb={<Link href="/apps">Uygulamalarım</Link>}
        actions={
          app && (
            <Button
              variant={app.store && !update ? "secondary" : "primary"}
              loading={running}
              onClick={() => void act(() => api.deployApp(id), "Yayınlama başladı", "Yayınlama başlatılamadı", app.name)}
            >
              {running ? "Yayınlanıyor" : update ? `${update.latest_version} sürümüne güncelle` : "Yeniden yayınla"}
            </Button>
          )
        }
      />
      {missing ? (
        <Panel>
          <EmptyState
            title="Uygulama açılamadı"
            text={error ?? undefined}
            action={
              <Link className="sp-btn sp-btn--primary" href="/apps">
                Uygulamalara dön
              </Link>
            }
          />
        </Panel>
      ) : !app ? (
        <Panel>{error ? <ListError error={error} /> : <LoadingRow label="Uygulama okunuyor" />}</Panel>
      ) : (
        <div className="sp-stack">
          {error && (
            <div role="alert">
              <Note tone="warn">Bilgiler yenilenemedi: {error}</Note>
            </div>
          )}
          {app.active_release === null && (
            <Note tone="warn">Uygulama servisi yanıt vermiyor. Hangi sürümün yayında olduğu şu an bilinmiyor.</Note>
          )}
          {app.halted && (
            <Note tone="err">
              Uygulama durduruldu. {app.halted}{" "}
              <Button size="sm" onClick={() => void act(() => api.startApp(id), "Uygulama başlatıldı", "Uygulama başlatılamadı", app.name)}>
                Yeniden başlat
              </Button>
            </Note>
          )}
          {app.store && !!app.active_release && app.releases.filter((release) => release.status === "live").length === 1 && (
            <Note>{app.store.first_run}</Note>
          )}
          <Tabs tabs={app.store ? STORE_VIEWS : VIEWS} active={view} onChange={setView} label="Uygulama bölümleri" />
          <TabPanel id={view} active>
            {view === "releases" ? (
              <Releases app={app} act={act} />
            ) : view === "logs" ? (
              <AppLogs app={app} />
            ) : view === "backups" ? (
              app.store ? <Backups app={app} act={act} /> : <Archives app={app} act={act} />
            ) : view === "domain" ? (
              <DomainAndGithub app={app} act={act} />
            ) : app.store ? (
              <StoreSettings app={app} reload={reload} admin={admin} />
            ) : (
              <Settings app={app} reload={reload} admin={admin} compose={access?.rights?.compose !== false} />
            )}
          </TabPanel>
        </div>
      )}
    </>
  );
}

type Act = ReturnType<typeof useAction>;

function Releases({ app, act }: { app: AppDetail; act: Act }) {
  const [logs, setLogs] = useState<AppRelease | null>(null);
  const [rollback, setRollback] = useState<AppRelease | null>(null);
  const loadLogs = useCallback(() => api.appReleaseLogs(app.id, logs?.id ?? 0), [app.id, logs?.id]);
  const busy = isUnfinished(app.releases[0]);

  return (
    <>
      <Panel>
        <PanelHead title="Yayın geçmişi" />
        <PanelBody flush>
          {app.releases.length === 0 ? (
            <EmptyState title="Henüz yayınlanmadı" text="Yeniden yayınla düğmesiyle ilk yayını başlatın." />
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Sürüm</th>
                    <th>Durum</th>
                    <th>Başlatan</th>
                    <th>Tarih</th>
                    <th className="sp-cell-actions">İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {app.releases.map((release) => (
                    <tr key={release.id}>
                      <td style={{ minWidth: 180 }}>
                        <strong>#{release.id}</strong>{" "}
                        {release.commit_sha && (
                          <a
                            className="sp-mono"
                            href={`https://github.com/${app.repo}/commit/${release.commit_sha}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {release.commit_sha.slice(0, 7)}
                          </a>
                        )}
                        <div className="sp-hint" style={{ overflowWrap: "anywhere" }}>
                          {release.trigger === "rollback" ? `#${release.target_id} numaralı sürüme dönüş` : release.message}
                        </div>
                        {release.error && (
                          <div className="sp-field-error" style={{ overflowWrap: "anywhere" }}>
                            {release.error}
                          </div>
                        )}
                      </td>
                      <td data-label="Durum">
                        <ReleaseBadge release={release} active={app.active_release} />
                      </td>
                      <td data-label="Başlatan">{TRIGGER_LABELS[release.trigger]}</td>
                      <td data-label="Tarih">{formatDateTime(release.created_at)}</td>
                      <td className="sp-cell-actions">
                        <Button size="sm" variant="ghost" aria-label={`#${release.id} günlüğü`} onClick={() => setLogs(release)}>
                          Günlük
                        </Button>
                        {app.kept_releases.includes(release.id) && release.id !== app.active_release && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            aria-label={`#${release.id} sürümüne dön`}
                            onClick={() => setRollback(release)}
                          >
                            Bu sürüme dön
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
      <Modal open={logs !== null} onClose={() => setLogs(null)} title={`#${logs?.id ?? ""} yayın günlüğü`}>
        {logs && <LogView label="Yayın günlüğü" load={loadLogs} />}
      </Modal>
      <ConfirmDialog
        open={rollback !== null}
        onClose={() => setRollback(null)}
        title={`#${rollback?.id ?? ""} sürümüne dönülsün mü?`}
        destructive={false}
        confirmLabel="Bu sürüme dön"
        description={
          app.store
            ? "Eski sürüm, güncellemeden önceki kendi verisiyle açılır. O günden sonra eklenen kayıtlar bu sürümde görünmez."
            : "Eski sürüm açılır ve sağlık kontrolünden geçerse trafik ona çevrilir. Veritabanı, Compose yan servisleri ve kalıcı klasör geri alınmaz: yeni sürüm bunların yapısını değiştirdiyse eski sürüm hata verebilir."
        }
        onConfirm={() =>
          act(() => api.rollbackApp(app.id, rollback!.id), "Geri dönüş başladı", "Geri dönüş başlatılamadı", `#${rollback!.id}`)
        }
      />
    </>
  );
}

function Backups({ app, act }: { app: AppDetail; act: Act }) {
  const read = useCallback(() => api.appBackups(app.id), [app.id]);
  const { data, error, reload } = usePolled(read, 15_000);
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState<AppBackup | null>(null);
  const [removing, setRemoving] = useState<AppBackup | null>(null);
  const running = isUnfinished(app.releases[0]);
  const when = (backup: AppBackup | null) => (backup ? formatDateTime(new Date(Number(backup.id)).toISOString()) : "");

  async function create() {
    setBusy(true);
    await act(() => api.createAppBackup(app.id), "Yedek alındı", "Yedek alınamadı", app.name);
    await reload();
    setBusy(false);
  }

  return (
    <Panel>
      <PanelHead
        title="Yedekler"
        note="Son 5 yedek saklanır"
        actions={
          <Button size="sm" variant="primary" loading={busy} disabled={running || !app.active_release} onClick={() => void create()}>
            Yedek al
          </Button>
        }
      />
      <ListError error={error} />
      <PanelBody flush>
        {!data ? (
          !error && <LoadingRow label="Yedekler okunuyor" />
        ) : data.backups.length === 0 ? (
          <EmptyState title="Henüz yedek yok" text="Yedek alınırken uygulama kısa süre kapanır. Yedekler bu sunucuda saklanır." />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Tarih</th>
                  <th>Sürüm</th>
                  <th>Boyut</th>
                  <th className="sp-cell-actions">İşlem</th>
                </tr>
              </thead>
              <tbody>
                {data.backups.map((backup) => (
                  <tr key={backup.id}>
                    <td>
                      <strong>{when(backup)}</strong>
                    </td>
                    <td data-label="Sürüm">{backup.version}</td>
                    <td data-label="Boyut">{formatBytes(backup.size_bytes)}</td>
                    <td className="sp-cell-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={running}
                        aria-label={`${when(backup)} yedeğini geri yükle`}
                        onClick={() => setRestore(backup)}
                      >
                        Geri yükle
                      </Button>
                      <Button size="sm" variant="ghost" aria-label={`${when(backup)} yedeğini sil`} onClick={() => setRemoving(backup)}>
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
      <ConfirmDialog
        open={restore !== null}
        onClose={() => setRestore(null)}
        title="Bu yedek geri yüklensin mi?"
        confirmLabel="Geri yükle"
        description={`Uygulama ${when(restore)} tarihli veriyle yeniden açılır. Açılmazsa şimdiki sürüm ve verisi yayında kalır; açılırsa şimdiki veriye Yayınlar sekmesinden dönebilirsiniz.`}
        onConfirm={() => act(() => api.restoreAppBackup(app.id, restore!.id), "Geri yükleme başladı", "Geri yüklenemedi", app.name)}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Yedek silinsin mi?"
        confirmLabel="Sil"
        description={`${when(removing)} tarihli yedek kalıcı olarak silinir.`}
        onConfirm={async () => {
          await act(() => api.deleteAppBackup(app.id, removing!.id), "Yedek silindi", "Yedek silinemedi", app.name);
          await reload();
        }}
      />
    </Panel>
  );
}

/** GitHub uygulamasının tam yedeği: ayarları, ortam değişkenleri ve kalıcı verisi. */
function Archives({ app, act }: { app: AppDetail; act: Act }) {
  const read = useCallback(() => api.appArchives(app.id), [app.id]);
  const { data, error, reload } = usePolled(read, 15_000);
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    await act(() => api.createAppArchive(app.id), "Yedek alındı", "Yedek alınamadı", app.name);
    await reload();
    setBusy(false);
  }
  return (
    <Panel>
      <PanelHead
        title="Yedekler"
        note="Ayarlar, ortam değişkenleri ve kalıcı veri"
        actions={
          <Button size="sm" variant="primary" loading={busy} disabled={isUnfinished(app.releases[0])} onClick={() => void create()}>
            Yedek al
          </Button>
        }
      />
      <ListError error={error} />
      <PanelBody flush>
        {!data ? (
          !error && <LoadingRow label="Yedekler okunuyor" />
        ) : data.archives.length === 0 ? (
          <EmptyState title="Henüz yedek yok" text="Kalıcı verisi olan uygulama yedek alınırken kısa süre kapanır." />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Tarih</th>
                  <th>Boyut</th>
                </tr>
              </thead>
              <tbody>
                {data.archives.map((archive) => (
                  <tr key={archive.name}>
                    <td>
                      <strong>{formatDateTime(archive.created_at)}</strong>
                    </td>
                    <td data-label="Boyut">{formatBytes(archive.size_bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
      <PanelBody>
        <p className="sp-hint">Yedekten geri yüklemeyi yönetici, Yedekler sayfasından yapar.</p>
      </PanelBody>
    </Panel>
  );
}

function StoreSettings({ app, reload, admin }: { app: AppDetail; reload: () => Promise<void>; admin: boolean }) {
  const toast = useToast();
  const [memory, setMemory] = useState(String(app.memory_mb));
  const [cpus, setCpus] = useState(String(app.cpus));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await api.updateStoreApp(app.id, { memory_mb: Number(memory), cpus: Number(cpus.replace(",", ".")) });
      toast.ok("Ayarlar kaydedildi", "Bir sonraki yayında geçerli olur.");
      await reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="sp-stack">
      <Panel>
        <PanelHead title={app.store!.name} note={`Lisans: ${app.store!.licence}`} />
        <PanelBody>
          <div className="sp-stack">
            {app.store!.licence_note && <p className="sp-hint">{app.store!.licence_note}</p>}
            <Field label="Bellek sınırı (MB)">
              <input className="sp-input" type="number" min={64} value={memory} onChange={(event) => setMemory(event.target.value)} />
            </Field>
            <Field label="İşlemci sınırı (çekirdek)">
              <input className="sp-input" inputMode="decimal" value={cpus} onChange={(event) => setCpus(event.target.value)} />
            </Field>
            {error && (
              <div role="alert">
                <Note tone="err">{error}</Note>
              </div>
            )}
            <div className="sp-row">
              <Button variant="primary" loading={saving} onClick={() => void save()}>
                Ayarları kaydet
              </Button>
              <span className="sp-hint">Değişiklikler bir sonraki yayında geçerli olur.</span>
            </div>
          </div>
        </PanelBody>
      </Panel>
      {admin && <Owner app={app} reload={reload} />}
      {admin && <Environment app={app} reload={reload} />}
      <RemoveApp app={app} admin={admin} />
    </div>
  );
}

function AppLogs({ app }: { app: AppDetail }) {
  const [service, setService] = useState("");
  const load = useCallback(() => api.appLogs(app.id, service || undefined), [app.id, service]);
  return (
    <Panel>
      <PanelHead title="Uygulama günlüğü" note="Yayındaki sürümün son 500 satırı" />
      <PanelBody>
        <div className="sp-stack">
        {app.active_release !== 0 && app.services.length > 0 && (
          <Field label="Servis">
            <select className="sp-input" value={service} onChange={(event) => setService(event.target.value)}>
              <option value="">{app.compose_service ?? "Alan adına bağlı servis"}</option>
              {app.services.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </Field>
        )}
        {app.active_release ? (
          <LogView key={`${app.active_release}-${service}`} label="Uygulama günlüğü" load={load} />
        ) : (
          <EmptyState title="Uygulama yayında değil" text="Günlük, ilk başarılı yayından sonra burada görünür." />
        )}
        </div>
      </PanelBody>
    </Panel>
  );
}

function DomainAndGithub({ app, act }: { app: AppDetail; act: Act }) {
  const toast = useToast();
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [choice, setChoice] = useState(app.domain_id ? String(app.domain_id) : "");
  const [restore, setRestore] = useState<RuntimeSelection | null>(null);
  const [saving, setSaving] = useState(false);
  const [hook, setHook] = useState<{ url: string; secret: string } | null>(null);
  const [turnOff, setTurnOff] = useState(false);
  useEffect(() => {
    api.listDomains().then((result) => setDomains(result.domains), () => setDomains([]));
  }, []);
  const chosen = domains?.find((domain) => String(domain.id) === choice);

  async function save() {
    setSaving(true);
    await act(
      async () => {
        const { warning } = await api.setAppDomain(app.id, choice ? Number(choice) : null, restore);
        if (warning) toast.error("Alan adı ayrıldı, bir adım size kaldı", warning);
      },
      choice ? "Alan adı bağlandı" : "Alan adı ayrıldı",
      "Alan adı değiştirilemedi",
      chosen?.domain_name ?? app.domain?.domain_name ?? app.name,
    );
    setSaving(false);
  }
  async function enable() {
    try {
      const { path, secret } = await api.enableAppWebhook(app.id);
      setHook({ url: `${window.location.origin}${path}`, secret });
    } catch (err) {
      toast.error("Otomatik yayınlama açılamadı", errorText(err));
    }
  }
  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast.ok("Kopyalandı", what),
      () => toast.error("Kopyalanamadı", "Metni elle seçip kopyalayın."),
    );

  return (
    <div className="sp-stack">
      <Panel>
        <PanelHead title="Alan adı" />
        <PanelBody>
          <div className="sp-stack">
            <Field label="Bu uygulamayı gösterecek alan adı">
              <select className="sp-input" value={choice} disabled={!domains} onChange={(event) => setChoice(event.target.value)}>
                <option value="">Bağlı değil</option>
                {domains?.map((domain) => (
                  <option key={domain.id} value={domain.id}>
                    {domain.domain_name}
                  </option>
                ))}
              </select>
            </Field>
            {choice !== String(app.domain_id ?? "") && (
              <>
                <AttachWarning domainId={choice ? Number(choice) : null} appIsLive={Boolean(app.active_release)} />
                <DetachPreview domainId={app.domain_id} value={restore} onChange={setRestore} />
              </>
            )}
            {app.domain && app.active_release === 0 && <Note>Alan adı, ilk başarılı yayından sonra uygulamayı gösterecek.</Note>}
            {app.domain && app.active_release !== 0 && app.domain.runtime_type !== "app" && (
              <Note tone="warn">
                {app.domain.domain_name} henüz uygulamayı göstermiyor. Yeniden yayınladığınızda bağlantı bir kez daha denenir.
              </Note>
            )}
            {app.server_id && app.domain_id && app.domain?.runtime_type === "app" && choice === String(app.domain_id) && (
              <NodeDns domainId={app.domain_id} />
            )}
            {app.domain && !app.domain.ssl_status && (
              <Note tone="warn">
                SSL sertifikası yok, site http ile açılır.{" "}
                <Link href={`/domains/${app.domain_id}?tab=ssl`}>SSL sekmesinden sertifika alın.</Link>
              </Note>
            )}
            <div>
              <Button variant="primary" loading={saving} disabled={choice === String(app.domain_id ?? "")} onClick={() => void save()}>
                Kaydet
              </Button>
            </div>
          </div>
        </PanelBody>
      </Panel>
      {!app.store && <Panel>
        <PanelHead
          title="Otomatik yayınlama"
          actions={<Badge tone={app.auto_deploy ? "ok" : "neutral"}>{app.auto_deploy ? "Açık" : "Kapalı"}</Badge>}
        />
        <PanelBody>
          <div className="sp-stack">
            <p className="sp-hint">
              Açıkken <span className="sp-mono">{app.branch}</span> dalına gönderilen her commit yayınlanır. Yeni sürüm sağlıklı
              açılmazsa yayındaki sürüm değişmez.
            </p>
            <div className="sp-row">
              <Button size="sm" variant={app.auto_deploy ? "secondary" : "primary"} onClick={() => void enable()}>
                {app.auto_deploy ? "Yeni gizli anahtar üret" : "Otomatik yayınlamayı aç"}
              </Button>
              {app.auto_deploy && (
                <Button size="sm" variant="ghost" onClick={() => setTurnOff(true)}>
                  Kapat
                </Button>
              )}
            </div>
          </div>
        </PanelBody>
      </Panel>}
      <Modal
        open={hook !== null}
        onClose={() => setHook(null)}
        title="GitHub'a bu bilgileri ekleyin"
        footer={
          <Button variant="primary" onClick={() => setHook(null)}>
            Ekledim
          </Button>
        }
      >
        {hook && (
          <div className="sp-stack">
            <p>
              GitHub&apos;da deponun <strong>Settings → Webhooks → Add webhook</strong> sayfasını açın. Content type olarak{" "}
              <span className="sp-mono">application/json</span>, olay olarak yalnız push seçin.
            </p>
            <Field label="Payload URL">
              <input className="sp-input sp-mono" readOnly value={hook.url} />
            </Field>
            <Field label="Secret">
              <input className="sp-input sp-mono" readOnly value={hook.secret} />
            </Field>
            <div className="sp-row">
              <Button size="sm" onClick={() => void copy(hook.url, "Payload URL")}>
                Adresi kopyala
              </Button>
              <Button size="sm" onClick={() => void copy(hook.secret, "Secret")}>
                Anahtarı kopyala
              </Button>
            </div>
            <Note tone="warn">Anahtar bir daha gösterilmez. Kaybederseniz yenisini üretip GitHub&apos;da da değiştirin.</Note>
          </div>
        )}
      </Modal>
      <ConfirmDialog
        open={turnOff}
        onClose={() => setTurnOff(false)}
        title="Otomatik yayınlama kapatılsın mı?"
        confirmLabel="Kapat"
        description="Yeni commit'ler artık yayınlanmaz. Yayındaki sürüm çalışmaya devam eder."
        onConfirm={() => act(() => api.disableAppWebhook(app.id), "Otomatik yayınlama kapandı", "Kapatılamadı", app.name)}
      />
    </div>
  );
}

function Settings({ app, reload, admin, compose }: { app: AppDetail; reload: () => Promise<void>; admin: boolean; compose: boolean }) {
  const toast = useToast();
  // Sayfa kendini yeniler; form yalnız ilk açılışta ve kayıttan sonra doldurulur.
  const [form, setForm] = useState(() => formOf(app));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (part: Partial<typeof form>) => setForm((current) => ({ ...current, ...part }));
  const kind = useMemo(() => app.releases.find((release) => release.kind)?.kind, [app.releases]);
  const isDotnet = kind === "dotnet" || kind === "dotnet-publish" || kind === "blazor-wasm" || Boolean(app.project_path) || app.source_type === "publish";

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await api.updateApp(app.id, {
        ...toInput(form),
        remove_token: form.remove_token,
        remove_nuget_config: form.remove_nuget_config,
      });
      setForm(formOf(await api.getApp(app.id)));
      toast.ok("Ayarlar kaydedildi", "Bir sonraki yayında geçerli olur.");
      await reload();
    } catch (err) {
      setError(err instanceof Error && !(err instanceof TypeError) ? err.message : errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="sp-stack">
      <Panel>
        <PanelHead title="Kaynak" note={kind ? (KIND_LABELS[kind] ?? kind) : undefined} />
        <PanelBody>
          <SourceFields
            form={form}
            onChange={change}
            hasToken={app.has_token}
            hasNugetConfig={app.has_nuget_config}
            serverId={app.server_id}
            ownerId={app.user_id}
            dotnetMode={isDotnet}
          />
        </PanelBody>
      </Panel>
      {isDotnet && (
        <Panel>
          <PanelHead title="Veritabanı bağlantısı (isteğe bağlı)" note="PostgreSQL, MariaDB veya uzak SQL Server" />
          <PanelBody>
            <DotnetDatabaseHelper form={form} onChange={change} />
          </PanelBody>
        </Panel>
      )}
      <Panel>
        <PanelHead title="Ortam değişkenleri" />
        <PanelBody>
          <EnvFields form={form} onChange={change} />
        </PanelBody>
      </Panel>
      <Panel>
        <PanelHead title="Çalışma ayarları" />
        <PanelBody>
          <RuntimeFields form={form} onChange={change} compose={compose} />
        </PanelBody>
      </Panel>
      {error && (
        <div role="alert">
          <Note tone="err">{error}</Note>
        </div>
      )}
      <div className="sp-row">
        <Button variant="primary" loading={saving} onClick={() => void save()}>
          Ayarları kaydet
        </Button>
        <span className="sp-hint">Değişiklikler bir sonraki yayında geçerli olur.</span>
      </div>
      {isDotnet && <EfMigrationsPanel app={app} />}
      {admin && <Owner app={app} reload={reload} />}
      {admin && <Environment app={app} reload={reload} />}
      <RemoveApp app={app} admin={admin} />
    </div>
  );
}

/** EF Core şema geçişleri: ayrı önizleme, yedek referansı ve açık yetkili onayı. */
function EfMigrationsPanel({ app }: { app: AppDetail }) {
  const toast = useToast();
  const [items, setItems] = useState<AppEfMigration[]>([]);
  const [engine, setEngine] = useState<"postgresql" | "mariadb" | "mssql">("postgresql");
  const [migrationName, setMigrationName] = useState("");
  const [previewSql, setPreviewSql] = useState("");
  const [backupRef, setBackupRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [approving, setApproving] = useState<AppEfMigration | null>(null);
  const [approveBackup, setApproveBackup] = useState("");
  const [approveConfirm, setApproveConfirm] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await api.listEfMigrations(app.id);
      setItems(res.migrations);
    } catch {
      /* */
    }
  }, [app.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function createPreview() {
    setBusy(true);
    try {
      await api.previewEfMigration(app.id, {
        database_engine: engine,
        migration_name: migrationName.trim(),
        preview_sql: previewSql.trim(),
        backup_ref: backupRef.trim() || null,
      });
      setMigrationName("");
      setPreviewSql("");
      setBackupRef("");
      toast.ok("EF Core önizlemesi kaydedildi", "Veritabanında henüz değişiklik yapılmadı.");
      await refresh();
    } catch (err) {
      toast.error("Önizleme kaydedilemedi", errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!approving || !approveConfirm || !approveBackup.trim()) return;
    setBusy(true);
    try {
      await api.approveEfMigration(app.id, approving.id, {
        confirm: true,
        backup_ref: approveBackup.trim(),
      });
      toast.ok("EF Core şema geçişi onaylandı", approving.migration_name);
      setApproving(null);
      setApproveBackup("");
      setApproveConfirm(false);
      await refresh();
    } catch (err) {
      toast.error("Onaylanamadı", errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Panel>
        <PanelHead title="EF Core şema geçişleri" note="İzinsiz otomatik şema değişikliği yapılmaz" />
        <PanelBody>
          <div className="sp-stack">
            <Note tone="info">
              Studio Panel müşteri veritabanı şemasını yayın sırasında kendiliğinden değiştirmez. Önce SQL betiğini önizleme olarak kaydedin,
              veritabanı yedeğini doğrulayın ve yetkili onayı verin.
            </Note>
            <div className="sp-grid-2">
              <Field label="Veritabanı motoru">
                <select className="sp-input" value={engine} onChange={(e) => setEngine(e.target.value as "postgresql" | "mariadb" | "mssql")}>
                  <option value="postgresql">PostgreSQL</option>
                  <option value="mariadb">MariaDB / MySQL</option>
                  <option value="mssql">Microsoft SQL Server</option>
                </select>
              </Field>
              <Field label="Geçiş adı">
                <input
                  className="sp-input sp-mono"
                  value={migrationName}
                  placeholder="20261229_AddOrders"
                  onChange={(e) => setMigrationName(e.target.value)}
                />
              </Field>
            </div>
            <Field label="Önizleme SQL betiği (dotnet ef migrations script --idempotent)">
              <textarea
                className="sp-input sp-mono"
                rows={4}
                value={previewSql}
                placeholder="CREATE TABLE ..."
                onChange={(e) => setPreviewSql(e.target.value)}
              />
            </Field>
            <Field label="Yedek referansı (isteğe bağlı, onayda zorunlu)">
              <input
                className="sp-input sp-mono"
                value={backupRef}
                placeholder="backup-2026-12-29.sql.gz"
                onChange={(e) => setBackupRef(e.target.value)}
              />
            </Field>
            <div>
              <Button
                size="sm"
                type="button"
                loading={busy}
                disabled={!migrationName.trim() || !previewSql.trim()}
                onClick={() => void createPreview()}
              >
                Önizleme kaydı oluştur
              </Button>
            </div>
            {items.length > 0 && (
              <div className="sp-table-wrap">
                <table className="sp-table sp-table--stack">
                  <thead>
                    <tr>
                      <th>Geçiş</th>
                      <th>Motor</th>
                      <th>Durum</th>
                      <th>Yedek</th>
                      <th className="sp-cell-actions">İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.id}>
                        <td className="sp-mono">{item.migration_name}</td>
                        <td data-label="Motor">{item.database_engine}</td>
                        <td data-label="Durum">
                          <Badge tone={item.status === "approved" || item.status === "applied" ? "ok" : "info"}>
                            {item.status === "approved" ? "Onaylandı" : item.status === "applied" ? "Uygulandı" : "Önizlendi"}
                          </Badge>
                        </td>
                        <td data-label="Yedek" className="sp-mono">{item.backup_ref ?? "—"}</td>
                        <td className="sp-cell-actions">
                          {item.status === "previewed" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setApproving(item);
                                setApproveBackup(item.backup_ref ?? "");
                                setApproveConfirm(false);
                              }}
                            >
                              Yedekle onayla
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </PanelBody>
      </Panel>
      <Modal open={approving !== null} onClose={() => setApproving(null)} title={`EF Core geçişini onayla: ${approving?.migration_name ?? ""}`}>
        {approving && (
          <div className="sp-stack">
            <pre className="sp-pre" style={{ maxHeight: 220, overflow: "auto" }}>
              {approving.preview_sql}
            </pre>
            <Field label="Doğrulanmış veritabanı yedeği">
              <input
                className="sp-input sp-mono"
                value={approveBackup}
                placeholder="backup-2026-12-29.sql.gz"
                onChange={(e) => setApproveBackup(e.target.value)}
              />
            </Field>
            <label className="sp-row">
              <input type="checkbox" checked={approveConfirm} onChange={(e) => setApproveConfirm(e.target.checked)} />
              SQL önizlemesini inceledim ve veritabanı yedeğinin alındığını onaylıyorum
            </label>
            <div className="sp-row">
              <Button variant="primary" loading={busy} disabled={!approveConfirm || !approveBackup.trim()} onClick={() => void approve()}>
                Onayla
              </Button>
              <Button variant="secondary" onClick={() => setApproving(null)}>
                Vazgeç
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}

/** Yalnız yönetici: uygulamayı bir müşteriye verir ya da geri alır. */
function Owner({ app, reload }: { app: AppDetail; reload: () => Promise<void> }) {
  const toast = useToast();
  const [accounts, setAccounts] = useState<Customer[]>([]);
  const [owner, setOwner] = useState(app.user_id ? String(app.user_id) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.customers().then((result) => setAccounts(result.customers), () => undefined);
  }, []);
  async function save() {
    setSaving(true);
    setError(null);
    try {
      await api.setAppOwner(app.id, owner ? Number(owner) : null);
      toast.ok("Uygulamanın sahibi değişti", "Paket sınırları bir sonraki yayında uygulanır.");
      await reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Panel>
      <PanelHead title="Sahibi" />
      <PanelBody>
        <div className="sp-stack">
          <Field
            label="Uygulamayı yöneten hesap"
            hint="Seçtiğiniz müşteri uygulamanın günlüklerini ve ayarlarını görebilir, yeni sürüm yayınlayabilir. Paketinde uygulama yayınlama açık olmalıdır."
            error={error}
          >
            <select className="sp-input" value={owner} onChange={(event) => setOwner(event.target.value)}>
              <option value="">Yönetici</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.username}
                </option>
              ))}
            </select>
          </Field>
          <div>
            <Button loading={saving} disabled={owner === (app.user_id ? String(app.user_id) : "")} onClick={() => void save()}>
              Sahibini değiştir
            </Button>
          </div>
        </div>
      </PanelBody>
    </Panel>
  );
}

function RemoveApp({ app, admin }: { app: AppDetail; admin: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const [restore, setRestore] = useState<RuntimeSelection | null>(null);
  async function remove() {
    try {
      const { data_kept, warning } = await api.deleteApp(app.id, app.name, deleteData || (!admin && !app.has_data), restore);
      if (warning) toast.error("Uygulama silindi, bir adım size kaldı", warning);
      toast.ok(
        "Uygulama silindi",
        !data_kept
          ? app.name
          : app.store
            ? "Son yedeği saklandı. Aynı adla yeniden kurup geri yükleyebilirsiniz."
            : "Kalıcı verisi Docker sayfasındaki veri alanlarında duruyor.",
      );
      router.push("/apps");
    } catch (err) {
      toast.error("Uygulama silinemedi", errorText(err));
    }
  }

  return (
    <>
      <Panel>
        <PanelHead title="Uygulamayı sil" />
        <PanelBody>
          <div className="sp-stack">
            <p className="sp-hint">
              Uygulama ve bütün sürümleri sunucudan kaldırılır, alan adı uygulamadan önceki ayarına döner.{" "}
              {app.store && admin ? "Verisinin son bir yedeği saklanır." : "GitHub deposuna dokunulmaz."}
            </p>
            <div>
              <Button variant="danger" onClick={() => setRemoving(true)}>
                Uygulamayı sil
              </Button>
            </div>
          </div>
        </PanelBody>
      </Panel>
      <ConfirmDialog
        open={removing}
        onClose={() => {
          setRemoving(false);
          setDeleteData(false);
        }}
        title={`${app.name} silinsin mi?`}
        confirmPhrase={app.name}
        description={
          <div className="sp-stack">
            <p>Uygulama hemen kapanır ve geri alınamaz.</p>
            <DetachPreview domainId={app.domain_id} value={restore} onChange={setRestore} />
            {app.has_data && (
              <label className="sp-row">
                <input type="checkbox" checked={deleteData} onChange={(event) => setDeleteData(event.target.checked)} />
                {!admin && "(Gerekli) "}
                {app.store ? "Verileri ve sunucudaki bütün yedekleri de sil" : (app.data_path ? `Kalıcı klasördeki dosyaları da sil (${app.data_path})` : "Servislerin veri alanlarını da sil (veritabanı dahil)")}
              </label>
            )}
          </div>
        }
        onConfirm={remove}
      />
    </>
  );
}
