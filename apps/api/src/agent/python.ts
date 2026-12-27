import { aptInstall, dataFolders, DetectError, pickVersion, readInside, runner, startShell, type Plan } from "./source.js";

const VERSIONS = ["3.12", "3.13", "3.14", "3.15"];
const DEFAULT_VERSION = "3.14";

/** Python projesi değilse null döner. */
export async function detectPython(root: string, base: Plan): Promise<Plan | null> {
  const [requirements, project, manage, pinned, uvLock] = await Promise.all([
    readInside(root, "requirements.txt"),
    readInside(root, "pyproject.toml"),
    readInside(root, "manage.py"),
    readInside(root, ".python-version"),
    readInside(root, "uv.lock", 32 * 1024 * 1024),
  ]);
  if (requirements === null && project === null) return null;
  const packages = `${requirements ?? ""}\n${project ?? ""}`;
  const has = (name: string) => new RegExp(`(^|["'\\s])${name}(?![\\w-])`, "im").test(packages);
  const install = uvLock !== null && project !== null
    // --inexact: aşağıda eklenen sunucu paketi ve uv'nin kendisi silinmez.
    ? "pip install uv && uv sync --frozen --no-dev --no-editable --inexact"
    : requirements !== null ? "pip install -r requirements.txt" : "pip install .";
  const withServer = (name: string) => (has(name) ? install : `${install} && pip install ${name}`);
  const plan: Plan = {
    ...base,
    kind: "python",
    install_command: install,
    port: 8000,
    runtime_version: pickVersion(pinned ?? /requires-python\s*=\s*["']([^"']+)/.exec(project ?? "")?.[1], VERSIONS, DEFAULT_VERSION),
    // Hazır paketi olmayan veritabanı sürücüleri kurulurken derlenir.
    system_packages: ["psycopg2", "mysqlclient"].some(has) ? ["build-essential", "pkg-config", "libpq-dev", "default-libmysqlclient-dev"] : [],
  };

  if (manage !== null) {
    const settings = /DJANGO_SETTINGS_MODULE["']\s*,\s*["']([\w.]+)["']/.exec(manage)?.[1];
    const name = settings?.split(".")[0];
    if (!settings || !name || (await readInside(root, `${name}/wsgi.py`)) === null) {
      throw new DetectError("Django projesinin wsgi.py dosyası bulunamadı. Başlatma komutunu elle yazın.", { ...plan, kind: "django" });
    }
    const files = await Promise.all([`${settings.replaceAll(".", "/")}.py`, `${name}/settings/__init__.py`, `${name}/settings/base.py`].map((file) => readInside(root, file)));
    return {
      ...plan,
      kind: "django",
      install_command: withServer("gunicorn"),
      build_command: files.some((file) => /^\s*STATIC_ROOT\s*=/m.test(file ?? "")) ? "python manage.py collectstatic --noinput" : null,
      start_command: `gunicorn ${name}.wsgi --bind 0.0.0.0:$PORT --workers 2`,
    };
  }

  const kind = has("fastapi") ? "fastapi" : "python";
  const factory = kind === "fastapi" ? "FastAPI" : has("flask") ? "Flask" : null;
  for (const file of ["main.py", "app.py", "app/main.py", "src/main.py", "wsgi.py"]) {
    const code = await readInside(root, file);
    if (code === null) continue;
    const module = file.slice(0, -3).replaceAll("/", ".");
    if (!factory) return { ...plan, start_command: `python ${file}` };
    const variable = new RegExp(`^(\\w+)\\s*(?::[^=]+)?=\\s*(?:\\w+\\.)?${factory}\\(`, "m").exec(code)?.[1];
    if (!variable) continue;
    return factory === "FastAPI"
      ? { ...plan, kind, install_command: withServer("uvicorn"), start_command: `uvicorn ${module}:${variable} --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips '*'` }
      : { ...plan, kind, install_command: withServer("gunicorn"), start_command: `gunicorn ${module}:${variable} --bind 0.0.0.0:$PORT --workers 2` };
  }
  throw new DetectError("Python projesinin nasıl başlatılacağı anlaşılamadı. Başlatma komutunu elle yazın.", { ...plan, kind });
}

export function pythonDockerfile(plan: Plan, secrets: string[], dataPaths: string[]): string {
  const run = runner(secrets);
  return [
    `FROM python:${plan.runtime_version}-slim`,
    ...aptInstall(plan.system_packages),
    "RUN useradd --create-home --uid 1000 app && install -d -o app -g app /app /opt/venv",
    ...dataFolders(dataPaths, "app:app"),
    "WORKDIR /app",
    "USER app",
    `ENV PATH=/opt/venv/bin:$PATH VIRTUAL_ENV=/opt/venv UV_PROJECT_ENVIRONMENT=/opt/venv UV_PYTHON_DOWNLOADS=never PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PYTHONUNBUFFERED=1 PORT=${plan.port}`,
    "RUN python -m venv /opt/venv",
    "ARG SP_ENV_HASH",
    "COPY --chown=app:app . .",
    ...run(plan.install_command),
    ...run(plan.build_command),
    `EXPOSE ${plan.port}`,
    `CMD ${startShell(plan.start_command ?? "")}`,
    "",
  ].join("\n");
}
