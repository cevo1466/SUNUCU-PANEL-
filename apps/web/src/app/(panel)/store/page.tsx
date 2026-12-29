"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, type AppAccess, type Domain, type StoreItem, type StoreSecret } from "@/lib/api";
import { PageHeader, useShell } from "@/components/layout/AppShell";
import { Badge, Field, LoadingRow, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { AttachWarning } from "@/components/features/apps/DomainSwitch";
import { InstallWordPress } from "@/components/features/wordpress/InstallWordPress";
import { FormModal, ListError, usePolled } from "@/components/features/docker/shared";

type InstalledApp = { id: number; name: string; first_run: string; secret: StoreSecret };

export default function StorePage() {
  return <Store />;
}

function Store() {
  const { user } = useShell();
  const [access, setAccess] = useState<AppAccess | null>(null);
  useEffect(() => {
    if (user) api.appAccess().then(setAccess, () => undefined);
  }, [user]);
  const [wordpress, setWordpress] = useState(false);
  const [chosen, setChosen] = useState<StoreItem | null>(null);
  const router = useRouter();
  const [app, setApp] = useState<InstalledApp | null>(null);

  return (
    <>
      <PageHeader title="Uygulama mağazası" breadcrumb={<Link href="/apps">Uygulamalarım</Link>} />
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
      <InstallWordPress open={wordpress} onClose={() => setWordpress(false)} />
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
              <div className="sp-row" style={{ justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span>Bu uygulamaları kurmak için Uygulamalar modülünü Modül Merkezinden tek tıkla kurabilirsiniz.</span>
                <Link href="/tools/modules" className="sp-btn sp-btn--primary sp-btn--sm">Modül Merkezini aç</Link>
              </div>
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
