"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import {
  api,
  ApiError,
  type AppDetail,
  type AppInput,
  type AppPlan,
  type AppSourceType,
  type DotnetProjectCandidate,
  type GitHubAppConnection,
  type GitHubAppRepo,
} from "@/lib/api";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { errorText } from "@/components/features/docker/shared";
import { KIND_LABELS } from "./shared";

interface EnvRow {
  key: number;
  name: string;
  /** null: sunucuda kayıtlı, değeri tarayıcıya gönderilmez. */
  value: string | null;
}

export interface AppFormState {
  source_type: AppSourceType;
  repo: string;
  branch: string;
  root_dir: string;
  source_archive_id: string | null;
  source_archive_name: string;
  project_path: string;
  run_tests: boolean;
  nuget_config: string;
  remove_nuget_config: boolean;
  github_app_id: number | null;
  token: string;
  remove_token: boolean;
  build_command: string;
  start_command: string;
  compose_service: string;
  port: string;
  health_path: string;
  data_path: string;
  memory_mb: string;
  cpus: string;
  env: EnvRow[];
}

let nextKey = 1;

export function emptyForm(): AppFormState {
  return {
    source_type: "git",
    repo: "",
    branch: "",
    root_dir: "",
    source_archive_id: null,
    source_archive_name: "",
    project_path: "",
    run_tests: false,
    nuget_config: "",
    remove_nuget_config: false,
    github_app_id: null,
    token: "",
    remove_token: false,
    build_command: "",
    start_command: "",
    compose_service: "",
    port: "",
    health_path: "/",
    data_path: "",
    memory_mb: "512",
    cpus: "1",
    env: [],
  };
}

export function formOf(app: AppDetail): AppFormState {
  return {
    source_type: app.source_type ?? "git",
    repo: app.repo,
    branch: app.branch,
    root_dir: app.root_dir,
    source_archive_id: app.source_archive_id ?? null,
    source_archive_name: app.source_archive_id ? `Arşiv #${app.source_archive_id.slice(0, 8)}` : "",
    project_path: app.project_path ?? "",
    run_tests: Boolean(app.run_tests),
    nuget_config: "",
    remove_nuget_config: false,
    github_app_id: app.github_app_id ?? null,
    token: "",
    remove_token: false,
    build_command: app.build_command ?? "",
    start_command: app.start_command ?? "",
    compose_service: app.compose_service ?? "",
    port: app.port ? String(app.port) : "",
    health_path: app.health_path,
    data_path: app.data_path ?? "",
    memory_mb: String(app.memory_mb),
    cpus: String(app.cpus),
    env: app.env_names.map((name) => ({ key: nextKey++, name, value: null })),
  };
}

/** @throws Kullanıcının düzeltmesi gereken alan varsa. */
export function toInput(form: AppFormState): AppInput {
  const env: Record<string, string | null> = {};
  for (const row of form.env) {
    const name = row.name.trim();
    if (!name && !row.value) continue;
    if (!name) throw new Error("Adı boş bir ortam değişkeni var.");
    if (Object.hasOwn(env, name)) throw new Error(`${name} iki kez yazılmış.`);
    env[name] = row.value;
  }
  return {
    source_type: form.source_type,
    repo: form.source_type === "git" ? form.repo : "",
    branch: form.source_type === "git" ? form.branch : "",
    root_dir: form.root_dir,
    source_archive_id: form.source_type === "git" ? null : form.source_archive_id,
    project_path: form.project_path.trim() || null,
    run_tests: form.run_tests,
    nuget_config: form.nuget_config.trim() || null,
    github_app_id: form.source_type === "git" ? form.github_app_id : null,
    token: form.source_type === "git" ? form.token || null : null,
    build_command: form.build_command || null,
    start_command: form.start_command || null,
    compose_service: form.compose_service.trim() || null,
    port: form.port ? Number(form.port) : null,
    health_path: form.health_path || "/",
    data_path: form.data_path || null,
    memory_mb: Number(form.memory_mb),
    cpus: Number(form.cpus.replace(",", ".")),
    env,
  };
}

type Props = { form: AppFormState; onChange: (change: Partial<AppFormState>) => void };
const code = { autoComplete: "off", spellCheck: false } as const;

function extractPlanFromError(err: unknown): AppPlan | null {
  if (err instanceof ApiError && err.body && typeof err.body === "object" && "plan" in err.body) {
    const p = (err.body as { plan?: unknown }).plan;
    if (p && typeof p === "object") return p as AppPlan;
  }
  return null;
}

/** Depo, ZIP veya hazır yayın paketi; proje türü ve çok projeli .NET çözümleri buradan algılanır. */
export function SourceFields({
  form,
  onChange,
  hasToken = false,
  hasNugetConfig = false,
  serverId = null,
  ownerId = null,
  dotnetMode = false,
  onDetected,
}: Props & {
  hasToken?: boolean;
  hasNugetConfig?: boolean;
  serverId?: number | null;
  ownerId?: number | null;
  dotnetMode?: boolean;
  onDetected?: (plan: AppPlan | null) => void;
}) {
  const [githubApps, setGithubApps] = useState<GitHubAppConnection[]>([]);
  const [repos, setRepos] = useState<GitHubAppRepo[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[] | null>(null);
  const [plan, setPlan] = useState<AppPlan | null>(null);
  const [errorPlan, setErrorPlan] = useState<AppPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"branches" | "plan" | "upload" | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const candidates: DotnetProjectCandidate[] = plan?.projects ?? errorPlan?.projects ?? [];
  const isDotnet =
    dotnetMode ||
    plan?.kind === "dotnet" ||
    plan?.kind === "dotnet-publish" ||
    plan?.kind === "blazor-wasm" ||
    Boolean(form.project_path) ||
    hasNugetConfig ||
    form.source_type === "publish";

  useEffect(() => {
    let cancelled = false;
    api
      .githubApps(ownerId)
      .then((res) => {
        if (!cancelled) setGithubApps(res.apps);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ownerId]);

  useEffect(() => {
    const appId = form.github_app_id;
    if (!appId) {
      setRepos([]);
      setReposError(null);
      setReposLoading(false);
      return;
    }
    let cancelled = false;
    setReposLoading(true);
    setReposError(null);
    api
      .githubAppRepositories(appId)
      .then((res) => {
        if (!cancelled) setRepos(res.repositories);
      })
      .catch((err) => {
        if (!cancelled) {
          setRepos([]);
          setReposError(errorText(err));
        }
      })
      .finally(() => {
        if (!cancelled) setReposLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [form.github_app_id]);

  async function readBranches() {
    setBusy("branches");
    setError(null);
    setPlan(null);
    setErrorPlan(null);
    try {
      const result = await api.appBranches(form.repo, form.token || null, form.github_app_id, serverId, ownerId);
      setBranches(result.branches);
      if (!result.branches.includes(form.branch)) onChange({ branch: result.default_branch ?? result.branches[0] ?? "" });
    } catch (err) {
      setBranches(null);
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function detect(overrideProject?: string) {
    setBusy("plan");
    setError(null);
    setErrorPlan(null);
    const projectPath = overrideProject !== undefined ? overrideProject : form.project_path;
    try {
      const detected = await api.detectApp(
        form.source_type === "git"
          ? {
              repo: form.repo,
              branch: form.branch,
              root_dir: form.root_dir,
              token: form.token || null,
              project_path: projectPath.trim() || null,
              github_app_id: form.github_app_id,
              server_id: serverId ?? null,
              user_id: ownerId,
            }
          : {
              archive_id: form.source_archive_id,
              root_dir: form.root_dir,
              project_path: projectPath.trim() || null,
              server_id: serverId ?? null,
              user_id: ownerId,
            },
      );
      setPlan(detected);
      onDetected?.(detected);
      if (detected.project_file && detected.project_file !== form.project_path) {
        onChange({ project_path: detected.project_file });
      }
    } catch (err) {
      const p = extractPlanFromError(err);
      setPlan(null);
      setErrorPlan(p);
      onDetected?.(p);
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function uploadZip() {
    if (!selectedFile) return;
    setBusy("upload");
    setError(null);
    setPlan(null);
    setErrorPlan(null);
    try {
      const result = await api.uploadAppArchive(selectedFile, {
        server_id: serverId ?? null,
        user_id: ownerId,
        root_dir: form.root_dir,
        project_path: form.project_path.trim() || null,
      });
      const detectedKind = result.plan?.kind;
      const nextSourceType: AppSourceType = detectedKind === "dotnet-publish" ? "publish" : form.source_type === "publish" ? "publish" : "zip";
      onChange({
        source_type: nextSourceType,
        source_archive_id: result.archive_id,
        source_archive_name: `${selectedFile.name} (${result.sha256.slice(0, 8)})`,
        ...(result.plan?.project_file ? { project_path: result.plan.project_file } : {}),
      });
      if (result.detect_error) {
        setErrorPlan(result.plan);
        setError(result.detect_error);
        onDetected?.(result.plan);
      } else {
        setPlan(result.plan);
        onDetected?.(result.plan);
      }
    } catch (err) {
      const p = extractPlanFromError(err);
      setErrorPlan(p);
      onDetected?.(p);
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="sp-stack">
      <Field label="Kaynak türü">
        <div className="sp-row" role="group" aria-label="Kaynak türü">
          {(
            [
              ["git", "GitHub deposu"],
              ["zip", "ZIP paketi"],
              ["publish", "Hazır yayın paketi"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              type="button"
              size="sm"
              variant={form.source_type === id ? "primary" : "secondary"}
              aria-pressed={form.source_type === id}
              onClick={() => {
                setPlan(null);
                setErrorPlan(null);
                setError(null);
                onChange({ source_type: id });
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      </Field>

      {form.source_type === "git" ? (
        <>
          {githubApps.length > 0 && (
            <Field
              label="GitHub App bağlantısı (isteğe bağlı)"
              hint="Özel depolara erişim anahtarı girmeden, kayıtlı GitHub App üzerinden bağlanın."
            >
              <select
                className="sp-input"
                value={form.github_app_id ?? ""}
                onChange={(event) => {
                  const nextId = event.target.value ? Number(event.target.value) : null;
                  setBranches(null);
                  setPlan(null);
                  onChange({ github_app_id: nextId });
                }}
              >
                <option value="">Manuel / Erişim anahtarı</option>
                {githubApps.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.name}
                    {app.account_login ? ` (@${app.account_login})` : ""}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {githubApps.length > 0 && form.github_app_id !== null && (
            <Field
              label="Bağlı hesaptaki depolar"
              hint={
                reposLoading
                  ? "Depolar yükleniyor..."
                  : repos.length > 0
                    ? "Seçtiğiniz deponun adı ve varsayılan dalı otomatik doldurulur."
                    : "Seçili GitHub App kurulumunda erişilebilir depo bulunamadı."
              }
              error={reposError}
            >
              <select
                className="sp-input sp-mono"
                disabled={reposLoading || repos.length === 0}
                value={repos.some((r) => r.full_name === form.repo) ? form.repo : ""}
                onChange={(event) => {
                  const selected = repos.find((r) => r.full_name === event.target.value);
                  if (!selected) return;
                  setBranches(null);
                  setPlan(null);
                  onChange({ repo: selected.full_name, branch: selected.default_branch });
                }}
              >
                <option value="">{reposLoading ? "Depolar yükleniyor..." : "— Depo seçin —"}</option>
                {repos.map((repo) => (
                  <option key={repo.full_name} value={repo.full_name}>
                    {repo.full_name}
                    {repo.private ? " (özel)" : ""}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="GitHub deposu" hint="Adresi yapıştırabilir veya sahip/depo biçiminde yazabilirsiniz.">
            <input
              className="sp-input sp-mono"
              value={form.repo}
              placeholder="ornek/magaza"
              {...code}
              onChange={(event) => {
                setBranches(null);
                setPlan(null);
                onChange({ repo: event.target.value });
              }}
            />
          </Field>
          {(!form.github_app_id || hasToken) && (
            <Field
              label="Erişim anahtarı (yalnız özel depo için)"
              hint={
                hasToken
                  ? "Kayıtlı bir anahtar var. Değiştirmek için yenisini yazın."
                  : "GitHub'da bu depoya özel, yalnız Contents: Read-only yetkili bir fine-grained token oluşturun. Şifreli saklanır."
              }
            >
              <input
                className="sp-input sp-mono"
                type="password"
                value={form.token}
                autoComplete="new-password"
                spellCheck={false}
                onChange={(event) => onChange({ token: event.target.value, remove_token: false })}
              />
            </Field>
          )}
          {hasToken && (
            <label className="sp-row">
              <input type="checkbox" checked={form.remove_token} onChange={(event) => onChange({ remove_token: event.target.checked, token: "" })} />
              Kayıtlı anahtarı sil
            </label>
          )}
          <div>
            <Button size="sm" onClick={readBranches} loading={busy === "branches"} disabled={!form.repo.trim() || busy !== null}>
              Dalları getir
            </Button>
          </div>
          <Field label="Dal">
            {branches?.length ? (
              <select className="sp-input sp-mono" value={form.branch} onChange={(event) => onChange({ branch: event.target.value })}>
                {branches.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            ) : (
              <input
                className="sp-input sp-mono"
                value={form.branch}
                placeholder="main"
                {...code}
                onChange={(event) => onChange({ branch: event.target.value })}
              />
            )}
          </Field>
        </>
      ) : (
        <Field
          label={form.source_type === "publish" ? "Hazır dotnet publish ZIP paketi" : "Kaynak kod ZIP paketi"}
          hint={
            form.source_type === "publish"
              ? "dotnet publish çıktısını (.dll ve .runtimeconfig.json dosyalarıyla) .zip olarak yükleyin. Sunucuda SDK indirilmeden doğrudan ASP.NET çalışma zamanı ile açılır."
              : ".csproj / .sln kaynak kodlarını .zip olarak yükleyin. Sunucu projeyi izole ortamda derleyip yayınlar."
          }
        >
          <div className="sp-row">
            <input
              className="sp-input"
              type="file"
              accept=".zip,application/zip"
              onChange={(event) => setSelectedFile(event.target.files?.[0] ?? null)}
            />
            <Button size="sm" type="button" onClick={uploadZip} loading={busy === "upload"} disabled={!selectedFile || busy !== null}>
              Paketi yükle ve denetle
            </Button>
          </div>
          {form.source_archive_id && (
            <div className="sp-hint">Yüklü paket: {form.source_archive_name || form.source_archive_id.slice(0, 12)}</div>
          )}
        </Field>
      )}

      <Field label="Klasör (isteğe bağlı)" hint="Uygulama deponun veya arşivin alt klasöründeyse yazın, ör. apps/web.">
        <input className="sp-input sp-mono" value={form.root_dir} {...code} onChange={(event) => onChange({ root_dir: event.target.value })} />
      </Field>

      {candidates.length > 1 && (
        <Field
          label="Yayınlanacak .NET projesi (.csproj)"
          hint="Çözümde birden fazla web projesi algılandı. Yayınlamak istediğiniz projeyi seçin."
        >
          <select
            className="sp-input sp-mono"
            value={form.project_path}
            onChange={(event) => {
              const chosen = event.target.value;
              onChange({ project_path: chosen });
              if (chosen) void detect(chosen);
            }}
          >
            <option value="">— Proje seçin —</option>
            {candidates.map((item) => (
              <option key={item.path} value={item.path}>
                {item.path} ({item.framework ?? item.kind})
              </option>
            ))}
          </select>
        </Field>
      )}

      {isDotnet && candidates.length <= 1 && form.source_type !== "publish" && (
        <Field
          label=".NET proje dosyası (isteğe bağlı)"
          hint="Çok projeli bir çözümde belirli bir .csproj dosyasını hedeflemek için yolunu yazın, ör. src/Web/Web.csproj."
        >
          <input
            className="sp-input sp-mono"
            value={form.project_path}
            placeholder="src/Web/Web.csproj"
            {...code}
            onChange={(event) => onChange({ project_path: event.target.value })}
          />
        </Field>
      )}

      {isDotnet && form.source_type !== "publish" && (
        <>
          <label className="sp-row">
            <input
              type="checkbox"
              checked={form.run_tests}
              onChange={(event) => onChange({ run_tests: event.target.checked })}
            />
            Derleme sırasında birim testlerini çalıştır (dotnet test)
          </label>
          <Field
            label="Özel NuGet yapılandırması (isteğe bağlı)"
            hint={
              hasNugetConfig
                ? "Kayıtlı bir NuGet.Config var. Yalnız derleme anında BuildKit sırrı olarak kullanılır, imaja ve günlüklere yazılmaz."
                : "Özel NuGet kaynakları için NuGet.Config içeriğini yapıştırın. Şifreli saklanır; yalnız derleme anında kullanılır."
            }
          >
            <textarea
              className="sp-input sp-mono"
              rows={3}
              value={form.nuget_config}
              placeholder="<configuration>...</configuration>"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onChange({ nuget_config: event.target.value, remove_nuget_config: false })}
            />
          </Field>
          {hasNugetConfig && (
            <label className="sp-row">
              <input
                type="checkbox"
                checked={form.remove_nuget_config}
                onChange={(event) => onChange({ remove_nuget_config: event.target.checked, nuget_config: "" })}
              />
              Kayıtlı NuGet yapılandırmasını sil
            </label>
          )}
        </>
      )}

      <div>
        <Button
          size="sm"
          type="button"
          onClick={() => void detect()}
          loading={busy === "plan"}
          disabled={
            busy !== null ||
            (form.source_type === "git" ? !form.repo.trim() || !form.branch : !form.source_archive_id)
          }
        >
          Proje türünü denetle
        </Button>
      </div>
      <div aria-live="polite" className="sp-stack">
        {errorPlan?.windows_only ? (
          <Note tone="warn">
            <div>{error ?? errorPlan.windows_reason}</div>
            <div className="sp-row" style={{ marginTop: 8 }}>
              <Link className="sp-btn sp-btn--sm sp-btn--primary" href="/tools/modules?q=windows">
                Windows Hosting&apos;i kur
              </Link>
              <Link className="sp-btn sp-btn--sm sp-btn--secondary" href="/servers">
                Windows sunucusu seç
              </Link>
            </div>
          </Note>
        ) : (
          error && <Note tone="err">{error}</Note>
        )}
        {plan && !error && (
          <Note tone="ok">
            {KIND_LABELS[plan.kind] ?? plan.kind} bulundu.
            {plan.target_framework && ` Hedef: ${plan.target_framework}.`}
            {plan.project_file && ` Proje: ${plan.project_file}.`}
            {plan.entry_dll && ` Giriş: ${plan.entry_dll}.`}
            {plan.compose_service && ` Alan adına bağlanacak servis: ${plan.compose_service}.`}
            {plan.build_command && ` Derleme: ${plan.build_command}.`}
            {plan.start_command && ` Başlatma: ${plan.start_command}.`} Port: {plan.port}.
          </Note>
        )}
        {plan?.eol_warning && <Note tone="warn">{plan.eol_warning}</Note>}
      </div>
    </div>
  );
}

const DB_DRIVERS: Record<"postgresql" | "mariadb" | "mssql", { label: string; port: string; driver: string }> = {
  postgresql: {
    label: "PostgreSQL",
    port: "5432",
    driver: "Uygulamanızda Npgsql veya Npgsql.EntityFrameworkCore.PostgreSQL paketi bulunmalıdır.",
  },
  mariadb: {
    label: "MariaDB / MySQL",
    port: "3306",
    driver: "Uygulamanızda MySqlConnector veya Pomelo.EntityFrameworkCore.MySql paketi bulunmalıdır.",
  },
  mssql: {
    label: "Uzak Microsoft SQL Server (yetkili)",
    port: "1433",
    driver: "Uygulamanızda Microsoft.Data.SqlClient veya Microsoft.EntityFrameworkCore.SqlServer paketi bulunmalıdır. Uzak SQL Server erişim yetkisi ve TLS sertifikası gereklidir.",
  },
};

/** ASP.NET Core bağlantı dizesi yardımcısı: şifreli ortam değişkeni üretir, veritabanı şemasını izinsiz değiştirmez. */
export function DotnetDatabaseHelper({ form, onChange }: Props) {
  const [engine, setEngine] = useState<"" | "postgresql" | "mariadb" | "mssql">("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("5432");
  const [database, setDatabase] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [tls, setTls] = useState(true);
  const [envKey, setEnvKey] = useState("ConnectionStrings__DefaultConnection");
  const [applied, setApplied] = useState(false);

  function selectEngine(next: "" | "postgresql" | "mariadb" | "mssql") {
    setEngine(next);
    setApplied(false);
    if (next) setPort(DB_DRIVERS[next].port);
  }

  function applyConnectionString() {
    if (!engine || !host.trim() || !database.trim() || !username.trim()) return;
    let cs = "";
    if (engine === "postgresql") {
      cs = `Host=${host.trim()};Port=${port || "5432"};Database=${database.trim()};Username=${username.trim()};Password=${password};SSL Mode=${tls ? "Require" : "Prefer"}`;
    } else if (engine === "mariadb") {
      cs = `Server=${host.trim()};Port=${port || "3306"};Database=${database.trim()};Uid=${username.trim()};Pwd=${password};SslMode=${tls ? "Required" : "Preferred"}`;
    } else {
      cs = `Server=${host.trim()},${port || "1433"};Database=${database.trim()};User Id=${username.trim()};Password=${password};Encrypt=${tls ? "True" : "False"};TrustServerCertificate=False;`;
    }
    const name = envKey.trim() || "ConnectionStrings__DefaultConnection";
    const without = form.env.filter((row) => row.name.trim() !== name);
    onChange({ env: [...without, { key: nextKey++, name, value: cs }] });
    setPassword("");
    setApplied(true);
  }

  return (
    <div className="sp-stack">
      <Field
        label="Veritabanı motoru"
        hint="Bağlantı dizesi şifreli ortam değişkeni olarak eklenir. Studio Panel veritabanı şemanızı izinsiz değiştirmez; EF Core şema geçişleri yayın sonrası önizleme, yedek ve yetkili onayıyla yapılır."
      >
        <select
          className="sp-input"
          value={engine}
          onChange={(event) => selectEngine(event.target.value as "" | "postgresql" | "mariadb" | "mssql")}
        >
          <option value="">Bağlantı yardımcısı kullanma</option>
          <option value="postgresql">PostgreSQL</option>
          <option value="mariadb">MariaDB / MySQL</option>
          <option value="mssql">Uzak Microsoft SQL Server (yetkili)</option>
        </select>
      </Field>
      {engine && (
        <>
          <Note tone="info">{DB_DRIVERS[engine].driver}</Note>
          <div className="sp-grid-2">
            <Field label="Sunucu adresi">
              <input className="sp-input sp-mono" value={host} placeholder="127.0.0.1 veya db.ornek.com" {...code} onChange={(e) => setHost(e.target.value)} />
            </Field>
            <Field label="Port">
              <input className="sp-input sp-mono" value={port} {...code} onChange={(e) => setPort(e.target.value)} />
            </Field>
            <Field label="Veritabanı adı">
              <input className="sp-input sp-mono" value={database} placeholder="uygulama_db" {...code} onChange={(e) => setDatabase(e.target.value)} />
            </Field>
            <Field label="Kullanıcı adı">
              <input className="sp-input sp-mono" value={username} placeholder="uygulama_user" {...code} onChange={(e) => setUsername(e.target.value)} />
            </Field>
          </div>
          <div className="sp-grid-2">
            <Field label="Parola">
              <input className="sp-input sp-mono" type="password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Field label="Ortam değişkeni adı">
              <input className="sp-input sp-mono" value={envKey} {...code} onChange={(e) => setEnvKey(e.target.value)} />
            </Field>
          </div>
          <label className="sp-row">
            <input type="checkbox" checked={tls} onChange={(e) => setTls(e.target.checked)} />
            Şifreli bağlantı (TLS / SSL) zorunlu olsun
          </label>
          <div className="sp-row">
            <Button
              size="sm"
              type="button"
              onClick={applyConnectionString}
              disabled={!host.trim() || !database.trim() || !username.trim()}
            >
              Bağlantı dizesini ortam değişkenine ekle
            </Button>
            {applied && <span className="sp-hint">Eklendi; şifreli ortam değişkenleri bölümünde saklanır.</span>}
          </div>
        </>
      )}
    </div>
  );
}

export function RuntimeFields({ form, onChange, compose = true }: Props & { compose?: boolean }) {
  return (
    <div className="sp-stack">
      <Field label="Derleme komutu" hint="Boş bırakırsanız projeden algılanır. Dockerfile kullanan projelerde etkisi yoktur.">
        <input className="sp-input sp-mono" value={form.build_command} {...code} onChange={(event) => onChange({ build_command: event.target.value })} />
      </Field>
      <Field label="Başlatma komutu" hint="Boş bırakırsanız projeden algılanır.">
        <input className="sp-input sp-mono" value={form.start_command} {...code} onChange={(event) => onChange({ start_command: event.target.value })} />
      </Field>
      {compose && (
        <Field
          label="Compose servisi (isteğe bağlı)"
          hint="Depodaki compose.yaml dosyasıyla yayınlamak için alan adına bağlanacak servisin adını yazın, ör. web. Yalnız Compose dosyası olan projelerde boş bırakabilirsiniz."
        >
          <input
            className="sp-input sp-mono"
            value={form.compose_service}
            maxLength={31}
            {...code}
            onChange={(event) => onChange({ compose_service: event.target.value })}
          />
        </Field>
      )}
      <Field label="Port" hint="Uygulamanın dinlediği port. Boşsa algılanır; uygulamaya PORT ve ASPNETCORE_URLS ile bildirilir.">
        <input
          className="sp-input sp-mono"
          type="number"
          min={1}
          max={65535}
          value={form.port}
          onChange={(event) => onChange({ port: event.target.value })}
        />
      </Field>
      <Field label="Sağlık kontrolü adresi" hint="Yeni sürüm bu adreste başarılı yanıt verene kadar trafik eski sürümde kalır.">
        <input className="sp-input sp-mono" value={form.health_path} {...code} onChange={(event) => onChange({ health_path: event.target.value })} />
      </Field>
      <Field
        label="Kalıcı klasör (isteğe bağlı)"
        hint="Yüklenen dosyalar gibi sürümler arasında korunacak klasör, ör. /app/uploads. ASP.NET Core Data Protection anahtarları ayrıca kalıcı alanda korunur."
      >
        <input className="sp-input sp-mono" value={form.data_path} {...code} onChange={(event) => onChange({ data_path: event.target.value })} />
      </Field>
      <Field label="Bellek sınırı (MB)" hint="Compose projesinde: müşteri uygulamasında bütün servislerin toplamı, yönetici uygulamasında servis başına.">
        <input className="sp-input" type="number" min={64} value={form.memory_mb} onChange={(event) => onChange({ memory_mb: event.target.value })} />
      </Field>
      <Field label="İşlemci sınırı (çekirdek)">
        <input className="sp-input" inputMode="decimal" value={form.cpus} onChange={(event) => onChange({ cpus: event.target.value })} />
      </Field>
    </div>
  );
}

const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/;

/** .env biçimindeki metni satırlara ayırır; uymayan satır (yorum, boş) atlanır. */
function parseEnv(text: string): Array<{ name: string; value: string }> {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = ENV_LINE.exec(line);
    if (!match) return [];
    const quoted = /^(["'])(.*)\1$/.exec(match[2]);
    return [{ name: match[1], value: quoted ? quoted[2] : match[2] }];
  });
}

export function EnvFields({ form, onChange }: Props) {
  const update = (key: number, change: Partial<EnvRow>) =>
    onChange({ env: form.env.map((row) => (row.key === key ? { ...row, ...change } : row)) });

  return (
    <div className="sp-stack">
      <p className="sp-hint">
        Değerler şifreli saklanır, günlüklerde gizlenir ve kaydettikten sonra burada gösterilmez. Bir .env dosyasının içeriğini ad
        kutusuna yapıştırırsanız satırlara ayrılır.
      </p>
      {form.env.map((row, index) => (
        <div key={row.key} className="sp-row" style={{ flexWrap: "nowrap" }}>
          <input
            className="sp-input sp-mono"
            style={{ minWidth: 0 }}
            aria-label={`${index + 1}. değişkenin adı`}
            placeholder="AD"
            value={row.name}
            readOnly={row.value === null}
            {...code}
            onChange={(event) => update(row.key, { name: event.target.value })}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              const parsed = parseEnv(text);
              if (!parsed.length) return;
              event.preventDefault();
              const names = new Set(parsed.map((item) => item.name));
              onChange({
                env: [
                  ...form.env.filter((item) => item.key !== row.key && !names.has(item.name)),
                  ...parsed.map((item) => ({ key: nextKey++, ...item })),
                ],
              });
            }}
          />
          <input
            className="sp-input sp-mono"
            style={{ minWidth: 0 }}
            aria-label={`${row.name || `${index + 1}. değişken`} değeri`}
            placeholder={row.value === null ? "Kayıtlı, değiştirmek için yazın" : "değer"}
            value={row.value ?? ""}
            {...code}
            onChange={(event) => update(row.key, { value: event.target.value })}
          />
          <Button
            size="icon"
            variant="ghost"
            aria-label={`${row.name || `${index + 1}. değişken`} satırını kaldır`}
            onClick={() => onChange({ env: form.env.filter((item) => item.key !== row.key) })}
          >
            <TrashIcon aria-hidden="true" />
          </Button>
        </div>
      ))}
      <div>
        <Button size="sm" onClick={() => onChange({ env: [...form.env, { key: nextKey++, name: "", value: "" }] })}>
          <PlusIcon aria-hidden="true" />
          Değişken ekle
        </Button>
      </div>
    </div>
  );
}
