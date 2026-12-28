"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, type AppAccess, type Domain, type StoreItem, type StoreSecret } from "@/lib/api";
import { AppShell, PageHeader, useShell } from "@/components/layout/AppShell";
import { Badge, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { AttachWarning } from "@/components/features/apps/DomainSwitch";
import { FormModal, ListError, usePolled } from "@/components/features/docker/shared";

type Installed = { url: string; admin_user: string; admin_password: string };
type InstalledApp = { id: number; name: string; first_run: string; secret: StoreSecret };

export default function StorePage() {
  return (
    <AppShell>
      <Store />
    </AppShell>
  );
}

function Store() {
  const { user } = useShell();
  const [access, setAccess] = useState<AppAccess | null>(null);
  useEffect(() => {
    if (user) api.appAccess().then(setAccess, () => undefined);
  }, [user]);
  const [wordpress, setWordpress] = useState(false);
  const [done, setDone] = useState<Installed | null>(null);
  const [chosen, setChosen] = useState<StoreItem | null>(null);
  const router = useRouter();
  const [app, setApp] = useState<InstalledApp | null>(null);

  return (
    <>
      <PageHeader title="Uygulama mağazası" breadcrumb="Uygulamalar" />
      <div className="sp-stack">
        <Panel>
          <PanelHead title="Web sitesi" />
          <PanelBody flush>
            <div className="sp-table-wrap">
              <table className="sp-table sp-table--stack">
                <tbody>
                  <tr>
                    <td>
                      <strong>WordPress</strong>
                      <div className="sp-hint">
                        Boş bir alan adına hazır site kurar. Veritabanını ve yönetici hesabını panel oluşturur. Lisans: GPL-2.0.
                      </div>
                    </td>
                    <td className="sp-cell-actions">
                      <Button size="sm" variant="primary" aria-label="WordPress kur" onClick={() => setWordpress(true)}>
                        Kur
                      </Button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </PanelBody>
        </Panel>
        {access && (access.admin || access.rights?.store) && <Packages onInstall={setChosen} admin={access.admin} />}
      </div>
      {wordpress && <WordPressForm onClose={() => setWordpress(false)} onDone={setDone} />}
      {chosen && access && <PackageForm item={chosen} servers={access.servers} onClose={() => setChosen(null)} onSecret={setApp} />}
      <Modal
        open={app !== null}
        onClose={() => undefined}
        locked
        title={`${app?.name ?? ""} kuruluyor`}
        footer={
          <Button variant="primary" onClick={() => app && router.push(`/apps/${app.id}`)}>
            Bilgileri kaydettim
          </Button>
        }
      >
        {app && (
          <div className="sp-stack">
            <p>{app.first_run}</p>
            {app.secret.user && (
              <Field label="Kullanıcı adı">
                <input className="sp-input sp-mono" readOnly value={app.secret.user} />
              </Field>
            )}
            <Field label={app.secret.label}>
              <input className="sp-input sp-mono" readOnly value={app.secret.value} />
            </Field>
            <Note tone="warn">{app.secret.label} bir daha gösterilmez.</Note>
          </div>
        )}
      </Modal>
      <Modal
        open={done !== null}
        onClose={() => setDone(null)}
        locked
        title="WordPress kuruldu"
        footer={
          <Button variant="primary" onClick={() => setDone(null)}>
            Bilgileri kaydettim
          </Button>
        }
      >
        {done && (
          <div className="sp-stack">
            <p>
              Site:{" "}
              <a href={done.url} target="_blank" rel="noreferrer">
                {done.url}
              </a>
              <br />
              Yönetim:{" "}
              <a href={`${done.url}/wp-admin/`} target="_blank" rel="noreferrer">
                {done.url}/wp-admin/
              </a>
            </p>
            <Field label="Kullanıcı adı">
              <input className="sp-input sp-mono" readOnly value={done.admin_user} />
            </Field>
            <Field label="Parola">
              <input className="sp-input sp-mono" readOnly value={done.admin_password} />
            </Field>
            <Note tone="warn">Parola bir daha gösterilmez.</Note>
          </div>
        )}
      </Modal>
    </>
  );
}

function Packages({ onInstall, admin }: { onInstall: (item: StoreItem) => void; admin: boolean }) {
  const read = useCallback(() => api.store(), []);
  const { data, error } = usePolled(read, 10_000);
  return (
    <Panel>
      <PanelHead title="Sunucu uygulamaları" note="Kurulana kadar yer kaplamaz ve çalışmaz" />
      <ListError error={error} />
      {data && !data.module_enabled && (
        <PanelBody>
          <Note>
            {admin ? (
              <>
                Bunları kurmak için Uygulamalar modülü açık olmalı. Sunucuda panelin kurulu olduğu klasörde şu komutu çalıştırın:{" "}
                <span className="sp-mono">sudo bash apps-module.sh enable</span>
              </>
            ) : (
              "Uygulama servisi şu an kapalı. Yöneticinize başvurun."
            )}
          </Note>
        </PanelBody>
      )}
      <PanelBody flush>
        {!data ? (
          !error && <LoadingRow label="Mağaza okunuyor" />
        ) : (
          <div className="sp-table-wrap">
            <table className="sp-table sp-table--stack">
              <thead>
                <tr>
                  <th>Uygulama</th>
                  <th>Sürüm</th>
                  <th>Bellek</th>
                  <th>Durum</th>
                  <th className="sp-cell-actions">İşlem</th>
                </tr>
              </thead>
              <tbody>
                {data.apps.map((item) => (
                  <tr key={item.id}>
                    <td style={{ minWidth: 200 }}>
                      <a href={item.website} target="_blank" rel="noreferrer">
                        <strong>{item.name}</strong>
                      </a>
                      <div className="sp-hint">
                        {item.summary} Lisans: {item.licence}.
                      </div>
                    </td>
                    <td data-label="Sürüm">{item.version}</td>
                    <td data-label="Bellek">{item.memory_mb + (item.database_memory_mb ?? 0)} MB</td>
                    <td data-label="Durum">
                      {item.installed.length === 0 ? (
                        <Badge>Kurulu değil</Badge>
                      ) : (
                        <span className="sp-row">
                          {item.installed.map((app) => (
                            <Link key={app.id} href={`/apps/${app.id}`}>
                              {app.name}
                            </Link>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="sp-cell-actions">
                      <Button size="sm" disabled={!data.module_enabled} aria-label={`${item.name} kur`} onClick={() => onInstall(item)}>
                        Kur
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
  );
}

function DomainField({ value, onChange, needsSsl }: { value: string; onChange: (value: string) => void; needsSsl: boolean }) {
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api.listDomains().then(
      (result) => setDomains(result.domains),
      () => setFailed(true),
    );
  }, []);
  const hint = failed
    ? "Alan adları okunamadı. Pencereyi kapatıp yeniden açın."
    : needsSsl
      ? "SSL sertifikası olmayan alan adları seçilemez. Seçtiğiniz adreste bu uygulama açılır; varsa sitenin dosyaları silinmez."
      : "Alan adının public klasörü boş olmalı.";
  return (
    <Field label="Alan adı" hint={hint}>
      <select className="sp-input" value={value} disabled={!domains} onChange={(event) => onChange(event.target.value)}>
        <option value="">Seçin</option>
        {domains?.map((domain) => {
          const blocked = domain.runtime_type === "app" ? "uygulamaya bağlı" : needsSsl && !domain.ssl_status ? "SSL yok" : null;
          return (
            <option key={domain.id} value={domain.id} disabled={blocked !== null}>
              {domain.domain_name}
              {blocked && ` (${blocked})`}
            </option>
          );
        })}
      </select>
    </Field>
  );
}

function PackageForm({ item, servers, onClose, onSecret }: { item: StoreItem; servers: AppAccess["servers"]; onClose: () => void; onSecret: (app: InstalledApp) => void }) {
  const router = useRouter();
  const [name, setName] = useState(item.id);
  const [domain, setDomain] = useState("");
  const [memory, setMemory] = useState(String(item.memory_mb));
  const [server, setServer] = useState(String(servers.some(({ id }) => id === 0) ? 0 : (servers[0]?.id ?? 0)));
  async function install() {
    if (!domain) throw new Error("Alan adı seçin.");
    const { id, secret } = await api.installStoreApp(item.id, { name: name.trim(), domain_id: Number(domain), memory_mb: Number(memory), server_id: Number(server) || null });
    if (secret) onSecret({ id, name: item.name, first_run: item.first_run, secret });
    else router.push(`/apps/${id}`);
  }
  return (
    <FormModal title={`${item.name} kur`} submitLabel="Kur" onClose={onClose} onSubmit={install}>
      {item.licence_note && <Note>{item.licence_note}</Note>}
      <DomainField value={domain} onChange={setDomain} needsSsl />
      <AttachWarning domainId={domain ? Number(domain) : null} appIsLive={false} />
      {servers.some(({ id }) => id !== 0) && (
        <Field label="Hedef sunucu">
          <select className="sp-input" value={server} onChange={(event) => setServer(event.target.value)}>
            {servers.map(({ id, name: label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Ad" hint="Panelde görünecek ad. Küçük harf, rakam ve - kullanılabilir.">
        <input
          className="sp-input sp-mono"
          value={name}
          maxLength={31}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field
        label="Bellek sınırı (MB)"
        hint={item.database_memory_mb ? `Yanında kurulan veritabanı ayrıca en çok ${item.database_memory_mb} MB kullanır.` : undefined}
      >
        <input className="sp-input" type="number" min={64} value={memory} onChange={(event) => setMemory(event.target.value)} />
      </Field>
    </FormModal>
  );
}

function WordPressForm({ onClose, onDone }: { onClose: () => void; onDone: (result: Installed) => void }) {
  const [domain, setDomain] = useState("");
  const [title, setTitle] = useState("");
  const [user, setUser] = useState("");
  const [email, setEmail] = useState("");
  async function install() {
    if (!domain) throw new Error("Alan adı seçin.");
    if (!title.trim()) throw new Error("Site başlığını yazın.");
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(user.trim())) {
      throw new Error("Yönetici adı 3-40 karakter olmalı; harf, rakam, nokta, - ve _ kullanılabilir.");
    }
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) throw new Error("Geçerli bir e-posta adresi yazın.");
    onDone(await api.installWordPress(Number(domain), { title: title.trim(), admin_user: user.trim(), admin_email: email.trim() }));
  }
  return (
    <FormModal title="WordPress kur" submitLabel="Kur" onClose={onClose} onSubmit={install}>
      <DomainField value={domain} onChange={setDomain} needsSsl={false} />
      <Field label="Site başlığı">
        <input className="sp-input" value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <Field label="Yönetici kullanıcı adı" hint="Parolayı panel üretir ve kurulum bitince gösterir.">
        <input className="sp-input sp-mono" value={user} maxLength={40} autoComplete="off" onChange={(event) => setUser(event.target.value)} />
      </Field>
      <Field label="Yönetici e-postası">
        <input className="sp-input" type="email" value={email} maxLength={100} onChange={(event) => setEmail(event.target.value)} />
      </Field>
    </FormModal>
  );
}
