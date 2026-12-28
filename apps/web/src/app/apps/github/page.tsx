"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  CodeBracketSquareIcon,
  LockClosedIcon,
  PlusIcon,
  TrashIcon,
  WrenchScrewdriverIcon,
} from "@heroicons/react/24/outline";
import {
  api,
  ApiError,
  type GitHubAppConnection,
  type GitHubAppSetupGuide,
} from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { AppShell, PageHeader, useShell } from "@/components/layout/AppShell";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { Badge, EmptyState, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Button, ButtonLink } from "@/components/ui/button";
import { useToast } from "@/components/ui/Toast";

const DEFAULT_GUIDE: GitHubAppSetupGuide = {
  create_url: "https://github.com/settings/apps/new",
  permissions: [
    {
      scope: "Repository contents",
      level: "Read-only",
      why: "Depo dallarını okumak ve sürüm oluşturmak için kaynak kodu indirmek.",
    },
    {
      scope: "Repository metadata",
      level: "Read-only",
      why: "Kurulumun erişebildiği depoları ve varsayılan dalları listelemek.",
    },
    {
      scope: "Webhooks",
      level: "Active",
      why: "İsteğe bağlı olarak push olaylarında otomatik yayınlama tetiklemek.",
    },
  ],
};

interface AddFormState {
  name: string;
  app_id: string;
  installation_id: string;
  private_key: string;
  webhook_secret: string;
}

const EMPTY_FORM: AddFormState = {
  name: "",
  app_id: "",
  installation_id: "",
  private_key: "",
  webhook_secret: "",
};

function GitHubAppsContent() {
  const { user } = useShell();
  const toast = useToast();

  const [apps, setApps] = useState<GitHubAppConnection[]>([]);
  const [setupGuide, setSetupGuide] = useState<GitHubAppSetupGuide>(DEFAULT_GUIDE);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState<AddFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [testingId, setTestingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<GitHubAppConnection | null>(null);

  const [locked, setLocked] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setDenied(false);
    try {
      const res = await api.githubApps();
      setApps(res.apps);
      if (res.setup_guide) {
        setSetupGuide(res.setup_guide);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setDenied(true);
      } else {
        setError(err instanceof ApiError ? err.message : "GitHub bağlantıları yüklenemedi.");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    api.appAccess().then(
      ({ rights }) => {
        if (!rights || rights.github) return load();
        // Paketi kapanan müşteri var olan bağlantısını yine silebilsin.
        return load().then(() => {
          setLocked(rights.reason ?? "Paketinizde GitHub'dan yayınlama kapalı.");
          setDenied(true);
        });
      },
      () => load(),
    );
  }, [user, load]);

  function openAddModal() {
    setForm(EMPTY_FORM);
    setFormError(null);
    setAddOpen(true);
  }

  async function handleCreate(event?: FormEvent) {
    event?.preventDefault();
    const name = form.name.trim();
    const appId = form.app_id.trim();
    const installationId = form.installation_id.trim();
    const privateKey = form.private_key.trim();
    const webhookSecret = form.webhook_secret.trim();

    if (!name) {
      setFormError("Bağlantı için bir ad yazın.");
      return;
    }
    if (!appId) {
      setFormError("GitHub App ID alanı zorunludur.");
      return;
    }
    if (!installationId) {
      setFormError("Installation ID alanı zorunludur.");
      return;
    }
    if (!privateKey) {
      setFormError("RSA Private Key (PEM) içeriği zorunludur.");
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const res = await api.createGitHubApp({
        name,
        app_id: appId,
        installation_id: installationId,
        private_key: privateKey,
        webhook_secret: webhookSecret ? webhookSecret : null,
      });
      setAddOpen(false);
      setForm(EMPTY_FORM);
      toast.ok(
        "GitHub App eklendi",
        res.app.account_login
          ? `"${res.app.name}" (@${res.app.account_login}) bağlantısı kaydedildi.`
          : `"${res.app.name}" bağlantısı kaydedildi.`,
      );
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "GitHub App kaydedilemedi.");
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(app: GitHubAppConnection) {
    setTestingId(app.id);
    try {
      const res = await api.testGitHubApp(app.id);
      if (res.ok) {
        const accountText = res.account_login ? `${res.account_login} · ` : "";
        toast.ok(
          `"${app.name}" bağlantısı doğrulandı`,
          `${accountText}${res.repo_count} depo erişilebilir.`,
        );
        if (res.account_login && res.account_login !== app.account_login) {
          setApps((prev) =>
            prev.map((item) =>
              item.id === app.id ? { ...item, account_login: res.account_login } : item,
            ),
          );
        }
      } else {
        toast.error(
          `"${app.name}" bağlantısı başarısız`,
          res.error ?? "GitHub API erişimi doğrulanamadı.",
        );
      }
    } catch (err) {
      toast.error(
        `"${app.name}" bağlantısı sınanamadı`,
        err instanceof ApiError ? err.message : "İstek tamamlanamadı.",
      );
    } finally {
      setTestingId(null);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    try {
      await api.deleteGitHubApp(target.id);
      toast.ok("GitHub App kaldırıldı", `"${target.name}" bağlantısı silindi.`);
      await load();
    } catch (err) {
      toast.error(
        "GitHub App kaldırılamadı",
        err instanceof ApiError ? err.message : "Silme işlemi tamamlanamadı.",
      );
      throw err;
    }
  }

  if (denied && !apps.length) {
    return (
      <div className="sp-stack-lg">
        <PageHeader
          breadcrumb={
            <>
              <Link href="/apps">Uygulamalar</Link> / GitHub bağlantıları
            </>
          }
          title="GitHub bağlantıları"
        />
        <Panel>
          <PanelBody>
            <EmptyState
              icon={LockClosedIcon}
              title="GitHub'dan yayınlama kapalı"
              text={locked ?? "GitHub bağlantısı eklemek için yöneticinize başvurun."}
            />
          </PanelBody>
        </Panel>
      </div>
    );
  }

  const guidePermissions =
    setupGuide.permissions.length > 0 ? setupGuide.permissions : DEFAULT_GUIDE.permissions;

  return (
    <div className="sp-stack-lg">
      <PageHeader
        breadcrumb={
          <>
            <Link href="/apps">Uygulamalar</Link> / GitHub bağlantıları
          </>
        }
        title="GitHub bağlantıları"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
              <ArrowPathIcon aria-hidden="true" />
              Yenile
            </Button>
            <Button variant="primary" size="sm" onClick={openAddModal}>
              <PlusIcon aria-hidden="true" />
              GitHub App ekle
            </Button>
          </>
        }
      />

      {error && (
        <Note tone="err">
          <div className="sp-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <span>{error}</span>
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              Tekrar dene
            </Button>
          </div>
        </Note>
      )}

      <Panel>
        <PanelHead
          title="Bağlı GitHub App hesapları"
          note={!loading ? `${apps.length} bağlantı` : undefined}
        />
        <PanelBody flush={!loading && apps.length > 0}>
          {loading ? (
            <LoadingRow label="GitHub bağlantıları yükleniyor" />
          ) : apps.length === 0 ? (
            <EmptyState
              icon={CodeBracketSquareIcon}
              title="Henüz bağlı GitHub App yok"
              text="Bir GitHub App bağlayarak kişisel erişim anahtarı (PAT) paylaşmadan özel depolarınızı seçebilir ve güvenle dağıtabilirsiniz."
              action={
                <Button variant="primary" size="sm" onClick={openAddModal}>
                  <PlusIcon aria-hidden="true" />
                  GitHub App ekle
                </Button>
              }
            />
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Ad</th>
                    <th>App ID</th>
                    <th>Installation ID</th>
                    <th>GitHub hesabı</th>
                    <th>Webhook</th>
                    <th>Eklenme</th>
                    <th style={{ textAlign: "right" }}>İşlemler</th>
                  </tr>
                </thead>
                <tbody>
                  {apps.map((app) => (
                    <tr key={app.id}>
                      <td data-label="Ad">
                        <strong>{app.name}</strong>
                      </td>
                      <td data-label="App ID" className="sp-mono">
                        {app.app_id}
                      </td>
                      <td data-label="Installation ID" className="sp-mono">
                        {app.installation_id}
                      </td>
                      <td data-label="GitHub hesabı">
                        {app.account_login ? (
                          <Badge tone="ok">@{app.account_login}</Badge>
                        ) : (
                          <Badge tone="neutral">Doğrulanmadı</Badge>
                        )}
                      </td>
                      <td data-label="Webhook">
                        {app.has_webhook_secret ? (
                          <Badge tone="info">Gizli anahtar kayıtlı</Badge>
                        ) : (
                          <Badge tone="neutral">Yok</Badge>
                        )}
                      </td>
                      <td data-label="Eklenme">{formatDateTime(app.created_at)}</td>
                      <td data-label="İşlemler" style={{ textAlign: "right" }}>
                        <div className="sp-row" style={{ justifyContent: "flex-end" }}>
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={testingId === app.id}
                            disabled={testingId !== null}
                            onClick={() => void handleTest(app)}
                          >
                            <WrenchScrewdriverIcon aria-hidden="true" />
                            Bağlantıyı sına
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={testingId === app.id}
                            onClick={() => setDeleteTarget(app)}
                          >
                            <TrashIcon aria-hidden="true" />
                            Kaldır
                          </Button>
                        </div>
                      </td>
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
          title="En az yetkili GitHub App kurulumu"
          note="Önerilen izinler"
          actions={
            <ButtonLink
              href={setupGuide.create_url || DEFAULT_GUIDE.create_url}
              target="_blank"
              rel="noopener noreferrer"
              variant="secondary"
              size="sm"
            >
              GitHub&apos;da yeni App oluştur
              <ArrowTopRightOnSquareIcon aria-hidden="true" />
            </ButtonLink>
          }
        />
        <PanelBody>
          <div className="sp-stack">
            <Note tone="info">
              GitHub hesabınızda veya organizasyonunuzda yalnızca aşağıdaki salt okunur izinlerle bir
              GitHub App oluşturun. Ardından bir <strong>Private Key (.pem)</strong> üretip uygulamayı
              erişmesini istediğiniz depolara kurun; kurulum adresindeki sayı{" "}
              <span className="sp-mono">Installation ID</span> değeridir.
            </Note>
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <thead>
                  <tr>
                    <th>Yetki kapsamı</th>
                    <th>Düzey</th>
                    <th>Amaç</th>
                  </tr>
                </thead>
                <tbody>
                  {guidePermissions.map((perm) => (
                    <tr key={`${perm.scope}-${perm.level}`}>
                      <td data-label="Yetki kapsamı" className="sp-mono">
                        {perm.scope}
                      </td>
                      <td data-label="Düzey">
                        <Badge tone={perm.level.toLowerCase() === "active" ? "info" : "ok"}>
                          {perm.level}
                        </Badge>
                      </td>
                      <td data-label="Amaç">{perm.why}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </PanelBody>
      </Panel>

      <Modal
        open={addOpen}
        onClose={() => {
          if (!saving) setAddOpen(false);
        }}
        title="GitHub App ekle"
        wide
        locked={saving}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAddOpen(false)} disabled={saving}>
              Vazgeç
            </Button>
            <Button variant="primary" onClick={() => void handleCreate()} loading={saving}>
              Bağlantıyı kaydet
            </Button>
          </>
        }
      >
        <form className="sp-stack" onSubmit={(event) => void handleCreate(event)}>
          {formError && <Note tone="err">{formError}</Note>}

          <Field
            label="Bağlantı adı"
            hint="Bu GitHub App kaydını uygulama ayarlarında tanıyacağınız ad."
          >
            <input
              className="sp-input"
              value={form.name}
              placeholder="Örn. Organizasyon GitHub"
              autoComplete="off"
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
            />
          </Field>

          <Field label="App ID" hint="GitHub App ayarlar sayfasındaki sayısal App ID değeri.">
            <input
              className="sp-input sp-mono"
              value={form.app_id}
              placeholder="123456"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setForm((prev) => ({ ...prev, app_id: event.target.value }))}
            />
          </Field>

          <Field
            label="Installation ID"
            hint="App'i hesabınıza kurduktan sonra adres çubuğunda görünen sayı (…/installations/<ID>)."
          >
            <input
              className="sp-input sp-mono"
              value={form.installation_id}
              placeholder="98765432"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, installation_id: event.target.value }))
              }
            />
          </Field>

          <Field
            label="RSA Private Key (PEM)"
            hint="Sunucuda AES-256-GCM ile şifrelenir, bir daha gösterilmez."
          >
            <textarea
              rows={6}
              className="sp-input sp-mono"
              value={form.private_key}
              placeholder={"-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----"}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, private_key: event.target.value }))
              }
            />
          </Field>

          <Field
            label="Webhook gizli anahtarı (isteğe bağlı)"
            hint="GitHub App webhook ayarlarında belirlediğiniz secret değeri; boş bırakabilirsiniz."
          >
            <input
              className="sp-input sp-mono"
              type="password"
              value={form.webhook_secret}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, webhook_secret: event.target.value }))
              }
            />
          </Field>
        </form>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="GitHub App bağlantısını kaldır"
        confirmLabel="Kaldır"
        destructive
        busyText="Bağlantı kaldırılıyor..."
        description={
          deleteTarget ? (
            <>
              <strong>{deleteTarget.name}</strong> (App ID:{" "}
              <span className="sp-mono">{deleteTarget.app_id}</span>) bağlantısı ve şifreli özel
              anahtarı silinecektir. Bu bağlantıyı kullanan özel uygulamalar yeni sürüm çekerken
              başka bir bağlantı veya erişim anahtarı gerektirir.
            </>
          ) : null
        }
      />
    </div>
  );
}

export default function GitHubAppsPage() {
  return (
    <AppShell>
      <GitHubAppsContent />
    </AppShell>
  );
}
