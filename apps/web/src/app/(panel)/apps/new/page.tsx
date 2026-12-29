"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type AppAccess, type AppPlan, type Domain } from "@/lib/api";
import { PageHeader } from "@/components/layout/AppShell";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { AttachWarning } from "@/components/features/apps/DomainSwitch";
import { DotnetDatabaseHelper, emptyForm, EnvFields, RuntimeFields, SourceFields, toInput, type AppFormState } from "@/components/features/apps/AppFields";
import { AccessNotice } from "@/components/features/apps/shared";
import { ModuleInlineInstall } from "@/components/features/modules/ModuleInlineInstall";
import { errorText } from "@/components/features/docker/shared";

const DRAFT_KEY = "sp:new-app-draft:v1";

interface NewAppDraft {
  preset: "auto" | "dotnet";
  name: string;
  domainId: string;
  serverId: string;
  source_type: AppFormState["source_type"];
  repo: string;
  branch: string;
  root_dir: string;
  project_path: string;
  run_tests: boolean;
  build_command: string;
  start_command: string;
  compose_service: string;
  port: string;
  health_path: string;
  data_path: string;
  memory_mb: string;
  cpus: string;
}

function readDraft(): NewAppDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as NewAppDraft;
  } catch {
    return null;
  }
}

export default function NewAppPage() {
  const router = useRouter();
  const [preset, setPreset] = useState<"auto" | "dotnet">("auto");
  const [form, setForm] = useState<AppFormState>(emptyForm);
  const [name, setName] = useState("");
  const [domainId, setDomainId] = useState("");
  const [domains, setDomains] = useState<Domain[]>([]);
  const [access, setAccess] = useState<AppAccess | null>(null);
  const [serverId, setServerId] = useState("");
  const [detectedPlan, setDetectedPlan] = useState<AppPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const change = (part: Partial<AppFormState>) => setForm((current) => ({ ...current, ...part }));

  const loadAccess = useCallback(async () => {
    try {
      const result = await api.appAccess();
      setAccess(result);
      setServerId((current) => {
        if (current) return current;
        if (result.servers.length && !result.servers.some((server) => server.id === 0)) {
          return String(result.servers[0].id);
        }
        return current;
      });
    } catch {
      /* erişim okunamazsa mevcut durum korunur */
    }
  }, []);

  useEffect(() => {
    const saved = readDraft();
    if (saved) {
      setPreset(saved.preset === "dotnet" ? "dotnet" : "auto");
      setName(saved.name ?? "");
      setDomainId(saved.domainId ?? "");
      setServerId(saved.serverId ?? "");
      setForm((current) => ({
        ...current,
        source_type: saved.source_type ?? "git",
        repo: saved.repo ?? "",
        branch: saved.branch ?? "",
        root_dir: saved.root_dir ?? "",
        project_path: saved.project_path ?? "",
        run_tests: Boolean(saved.run_tests),
        build_command: saved.build_command ?? "",
        start_command: saved.start_command ?? "",
        compose_service: saved.compose_service ?? "",
        port: saved.port ?? "",
        health_path: saved.health_path || "/",
        data_path: saved.data_path ?? "",
        memory_mb: saved.memory_mb || "512",
        cpus: saved.cpus || "1",
      }));
    }
    setHydrated(true);
    api.listDomains().then((result) => setDomains(result.domains), () => undefined);
    void loadAccess();
  }, [loadAccess]);

  // Gizli alanlar (token, parola, NuGet sırrı) hariç doldurulan form, kurulum ve yenileme boyunca korunur.
  useEffect(() => {
    if (!hydrated) return;
    try {
      const draft: NewAppDraft = {
        preset,
        name,
        domainId,
        serverId,
        source_type: form.source_type,
        repo: form.repo,
        branch: form.branch,
        root_dir: form.root_dir,
        project_path: form.project_path,
        run_tests: form.run_tests,
        build_command: form.build_command,
        start_command: form.start_command,
        compose_service: form.compose_service,
        port: form.port,
        health_path: form.health_path,
        data_path: form.data_path,
        memory_mb: form.memory_mb,
        cpus: form.cpus,
      };
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      /* depolama kapalıysa sessizce devam */
    }
  }, [hydrated, preset, name, domainId, serverId, form]);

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
      try {
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {
        /* */
      }
      router.push(`/apps/${id}`);
    } catch (err) {
      setError(err instanceof Error && !(err instanceof TypeError) ? err.message : errorText(err));
      setBusy(false);
    }
  }

  if (access?.rights && !access.rights.enabled) {
    return (
      <>
        <PageHeader title="Yeni uygulama" breadcrumb={<Link href="/apps">Uygulamalarım</Link>} />
        <AccessNotice denied reason={access.rights.reason} />
      </>
    );
  }

  const localRuntimeMissing = Boolean(access && !access.module_enabled && !serverId);
  const showDotnetHelpers =
    preset === "dotnet" ||
    detectedPlan?.kind === "dotnet" ||
    detectedPlan?.kind === "dotnet-publish" ||
    detectedPlan?.kind === "blazor-wasm" ||
    form.source_type === "publish";

  return (
    <>
      <PageHeader title="Yeni uygulama" breadcrumb={<Link href="/apps">Uygulamalarım</Link>} />
      <form className="sp-stack" onSubmit={submit} noValidate>
        {localRuntimeMissing && (
          <ModuleInlineInstall
            moduleId="apps-runtime"
            onReady={loadAccess}
            title="Uygulama çalışma ortamı kurulu değil"
            description="ASP.NET Core, Node.js, Python ve PHP uygulamalarını bu sunucuda yayınlamak için yetkisiz rootless Docker çalışma ortamını tek tıkla kurun. Doldurduğunuz form alanları kurulum boyunca korunur."
            installLabel="Gerekli bileşenleri kur"
          />
        )}

        <Panel>
          <PanelHead title="Uygulama türü" note="Dockerfile yazmanız gerekmez" />
          <PanelBody>
            <div className="sp-stack">
              <div className="sp-row" role="group" aria-label="Uygulama türü">
                <Button
                  type="button"
                  size="sm"
                  variant={preset === "auto" ? "primary" : "secondary"}
                  aria-pressed={preset === "auto"}
                  onClick={() => setPreset("auto")}
                >
                  Otomatik algıla
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={preset === "dotnet" ? "primary" : "secondary"}
                  aria-pressed={preset === "dotnet"}
                  onClick={() => setPreset("dotnet")}
                >
                  ASP.NET Core (Linux)
                </Button>
              </div>
              {preset === "dotnet" && (
                <p className="sp-hint">
                  ASP.NET Core MVC, Razor Pages, Web API, Blazor Web App ve statik Blazor WebAssembly projeleri resmî .NET 10 LTS imajlarıyla
                  yetkisiz konteynerde çalışır; Data Protection anahtarları ve ters vekil başlıkları otomatik ayarlanır.
                </p>
              )}
            </div>
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHead title="Kaynak" />
          <PanelBody>
            <SourceFields
              form={form}
              onChange={change}
              serverId={serverId ? Number(serverId) : null}
              dotnetMode={preset === "dotnet"}
              onDetected={setDetectedPlan}
            />
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHead title="Ad, hedef sunucu ve alan adı" />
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
              <Field label="Alan adı (isteğe bağlı)" hint="Listede yoksa önce Alan adları sayfasından ekleyin.">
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

        {showDotnetHelpers && (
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
          <Button variant="primary" type="submit" loading={busy} disabled={localRuntimeMissing}>
            Oluştur ve yayınla
          </Button>
          <Link className="sp-btn sp-btn--secondary" href="/apps">
            Vazgeç
          </Link>
        </div>
      </form>
    </>
  );
}
