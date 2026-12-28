"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { api, type Domain, type AppAccess } from "@/lib/api";
import { AppShell, PageHeader } from "@/components/layout/AppShell";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { AttachWarning } from "@/components/features/apps/DomainSwitch";
import { emptyForm, EnvFields, RuntimeFields, SourceFields, toInput, type AppFormState } from "@/components/features/apps/AppFields";
import { AccessNotice } from "@/components/features/apps/shared";
import { errorText } from "@/components/features/docker/shared";

export default function NewAppPage() {
  const router = useRouter();
  const [form, setForm] = useState<AppFormState>(emptyForm);
  const [name, setName] = useState("");
  const [domainId, setDomainId] = useState("");
  const [domains, setDomains] = useState<Domain[]>([]);
  const [access, setAccess] = useState<AppAccess | null>(null);
  const [serverId, setServerId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (part: Partial<AppFormState>) => setForm((current) => ({ ...current, ...part }));

  useEffect(() => {
    api.listDomains().then((result) => setDomains(result.domains), () => undefined);
    api.appAccess().then((result) => {
      setAccess(result);
      // Yerel sunucu yoksa ya da pakette kapalıysa ilk izinli sunucu seçili gelir.
      if (result.servers.length && !result.servers.some((server) => server.id === 0)) setServerId(String(result.servers[0].id));
    }, () => undefined);
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.createApp({
        ...toInput(form),
        name: name.trim(),
        domain_id: domainId ? Number(domainId) : null,
        server_id: serverId ? Number(serverId) : null,
      });
      router.push(`/apps/${id}`);
    } catch (err) {
      setError(err instanceof Error && !(err instanceof TypeError) ? err.message : errorText(err));
      setBusy(false);
    }
  }

  if (access?.rights && !access.rights.enabled) {
    return (
      <AppShell>
        <PageHeader title="Yeni uygulama" breadcrumb={<Link href="/apps">Uygulamalarım</Link>} />
        <AccessNotice denied reason={access.rights.reason} />
      </AppShell>
    );
  }
  return (
    <AppShell>
      <PageHeader title="Yeni uygulama" breadcrumb={<Link href="/apps">Uygulamalarım</Link>} />
      <form className="sp-stack" onSubmit={submit} noValidate>
        <Panel>
          <PanelHead title="Kaynak" />
          <PanelBody>
            <SourceFields form={form} onChange={change} serverId={serverId ? Number(serverId) : null} />
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHead title="Ad ve alan adı" />
          <PanelBody>
            <div className="sp-stack">
              <Field label="Uygulama adı" hint="Küçük harf, rakam ve - kullanın. Sonradan değiştirilemez.">
                <input
                  className="sp-input sp-mono"
                  value={name}
                  maxLength={31}
                  placeholder="magaza"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field label="Alan adı (isteğe bağlı)" hint="Listede yoksa önce Domainler sayfasından ekleyin.">
                <select className="sp-input" value={domainId} onChange={(event) => setDomainId(event.target.value)}>
                  <option value="">Sonra bağlayacağım</option>
                  {domains.map((domain) => (
                    <option key={domain.id} value={domain.id}>
                      {domain.domain_name}
                    </option>
                  ))}
                </select>
              </Field>
              {access && access.servers.some((server) => server.id !== 0) && (
                <Field label="Hedef sunucu" hint="Uygulamanın derlenip çalıştırılacağı sunucu.">
                  <select className="sp-input" value={serverId} onChange={(event) => setServerId(event.target.value)}>
                    {access.servers.map((server) => (
                      <option key={server.id} value={server.id || ""}>
                        {server.name}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <AttachWarning domainId={domainId ? Number(domainId) : null} appIsLive={false} />
            </div>
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHead title="Ortam değişkenleri" />
          <PanelBody>
            <EnvFields form={form} onChange={change} />
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHead title="Çalışma ayarları" note="Çoğu proje için olduğu gibi bırakabilirsiniz" />
          <PanelBody>
            <RuntimeFields form={form} onChange={change} compose={access?.rights?.compose !== false} />
          </PanelBody>
        </Panel>
        {error && (
          <div role="alert">
            <Note tone="err">{error}</Note>
          </div>
        )}
        <div className="sp-row">
          <Button variant="primary" type="submit" loading={busy}>
            Oluştur ve yayınla
          </Button>
          <Link className="sp-btn sp-btn--secondary" href="/apps">
            Vazgeç
          </Link>
        </div>
      </form>
    </AppShell>
  );
}
