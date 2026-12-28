"use client";

import { useEffect, useState } from "react";
import { PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import {
  api,
  type AppDetail,
  type AppInput,
  type AppPlan,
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
  repo: string;
  branch: string;
  root_dir: string;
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
    repo: "", branch: "", root_dir: "", github_app_id: null, token: "", remove_token: false, build_command: "", start_command: "", compose_service: "",
    port: "", health_path: "/", data_path: "", memory_mb: "512", cpus: "1", env: [],
  };
}

export function formOf(app: AppDetail): AppFormState {
  return {
    repo: app.repo,
    branch: app.branch,
    root_dir: app.root_dir,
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
    repo: form.repo,
    branch: form.branch,
    root_dir: form.root_dir,
    github_app_id: form.github_app_id,
    token: form.token || null,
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

/** Depo, dal ve klasör; türü de buradan okutulur. */
export function SourceFields({ form, onChange, hasToken = false, serverId = null, ownerId = null }: Props & { hasToken?: boolean; serverId?: number | null; ownerId?: number | null }) {
  const [githubApps, setGithubApps] = useState<GitHubAppConnection[]>([]);
  const [repos, setRepos] = useState<GitHubAppRepo[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[] | null>(null);
  const [plan, setPlan] = useState<AppPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"branches" | "plan" | null>(null);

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
  async function detect() {
    setBusy("plan");
    setError(null);
    try {
      setPlan(
        await api.detectApp({
          repo: form.repo,
          branch: form.branch,
          root_dir: form.root_dir,
          token: form.token || null,
          github_app_id: form.github_app_id,
          server_id: serverId ?? null,
          user_id: ownerId,
        }),
      );
    } catch (err) {
      setPlan(null);
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="sp-stack">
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
      <Field label="Klasör (isteğe bağlı)" hint="Uygulama deponun alt klasöründeyse yazın, ör. apps/web.">
        <input className="sp-input sp-mono" value={form.root_dir} {...code} onChange={(event) => onChange({ root_dir: event.target.value })} />
      </Field>
      <div>
        <Button size="sm" onClick={detect} loading={busy === "plan"} disabled={!form.repo.trim() || !form.branch || busy !== null}>
          Proje türünü denetle
        </Button>
      </div>
      <div aria-live="polite">
        {error && <Note tone="err">{error}</Note>}
        {plan && !error && (
          <Note tone="ok">
            {KIND_LABELS[plan.kind] ?? plan.kind} bulundu.
            {plan.compose_service && ` Alan adına bağlanacak servis: ${plan.compose_service}.`}
            {plan.build_command && ` Derleme: ${plan.build_command}.`}
            {plan.start_command && ` Başlatma: ${plan.start_command}.`} Port: {plan.port}.
          </Note>
        )}
      </div>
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
      {compose && <Field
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
      </Field>}
      <Field label="Port" hint="Uygulamanın dinlediği port. Boşsa algılanır; uygulamaya PORT değişkeniyle bildirilir.">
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
        hint="Yüklenen dosyalar gibi sürümler arasında korunacak klasör, ör. /app/uploads. Bunun dışında yazılan dosyalar yeni sürümde silinir. Compose projesinde boş bırakın; veri alanları dosyanın volumes bölümünden okunur."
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
