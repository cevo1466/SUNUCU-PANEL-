import { detectCompose } from "./compose.js";
import { detectDotnet, dotnetDockerfile, type DotnetBuildOptions } from "./dotnet.js";
import { detectPhp, phpDockerfile } from "./php.js";
import { detectPython, pythonDockerfile } from "./python.js";
import { dataFolders, DetectError, readInside, runner, startShell, type Plan } from "./source.js";

export { DetectError, readInside, startShell, type Plan } from "./source.js";

const NODE_VERSIONS = ["22", "24", "26"];

export async function detect(root: string, selectedProject?: string | null): Promise<Plan> {
  const base: Plan = {
    kind: "static",
    install_command: null,
    build_command: null,
    start_command: null,
    output_dir: null,
    node_version: "24",
    runtime_version: null,
    system_packages: [],
    assets: false,
    compose_service: null,
    port: 80,
  };
  const dockerfile = await readInside(root, "Dockerfile");
  if (dockerfile !== null) {
    const exposed = [...dockerfile.matchAll(/^\s*EXPOSE\s+(\d{1,5})/gim)].at(-1)?.[1];
    return { ...base, kind: "dockerfile", port: Number(exposed ?? 3000) };
  }
  // ASP.NET Core / Blazor projelerinde ön yüz için package.json da bulunabilir; önce .NET denetlenir.
  const dotnet = await detectDotnet(root, base, selectedProject);
  if (dotnet) return dotnet;
  // Django ve Laravel projelerinde ön yüz için package.json da bulunabilir; asıl tür onlardır.
  if ((await readInside(root, "manage.py")) !== null) {
    const python = await detectPython(root, base);
    if (python) return python;
  }
  const manifest = await readInside(root, "package.json");
  if ((await readInside(root, "composer.json")) !== null) {
    const php = await detectPhp(root, base, manifest === null ? null : await frontendBuild(root, manifest));
    if (php) return php;
  }
  if (manifest !== null) {
    let pkg: {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      engines?: { node?: string };
    };
    try {
      pkg = JSON.parse(manifest) as typeof pkg;
    } catch {
      throw new DetectError("package.json okunamadı: geçerli JSON değil.");
    }
    const has = (name: string) => Boolean(pkg.dependencies?.[name] ?? pkg.devDependencies?.[name]);
    const [manager, install] = await packageManager(root);
    const wanted = /(\d+)/.exec(pkg.engines?.node ?? "")?.[1];
    const plan: Plan = {
      ...base,
      install_command: install,
      build_command: pkg.scripts?.build ? `${manager} run build` : null,
      node_version: wanted && NODE_VERSIONS.includes(wanted) ? wanted : base.node_version,
    };
    // npm her Node imajında vardır; pnpm yalnız derleme aşamasına kurulur.
    if (has("next")) return { ...plan, kind: "next", start_command: "npm run start", port: 3000 };
    if (has("nuxt") && plan.build_command) {
      return { ...plan, kind: "nuxt", start_command: pkg.scripts?.start ? "npm run start" : "node .output/server/index.mjs", port: 3000 };
    }
    if (pkg.scripts?.start && !has("react-scripts")) {
      return { ...plan, kind: "node", start_command: "npm run start", port: 3000 };
    }
    if (plan.build_command && (has("vite") || has("react-scripts") || has("@vue/cli-service"))) {
      return { ...plan, kind: "spa", output_dir: has("react-scripts") ? "build" : "dist" };
    }
    throw new DetectError('Başlatma komutu bulunamadı: package.json içine "start" ekleyin veya komutu elle yazın.');
  }
  const other = (await detectPython(root, base)) ?? (await detectPhp(root, base, null));
  if (other) return other;
  // Tür belli, yalnız servis seçilemedi: hata türü de taşır.
  const compose = await detectCompose(root).catch((err: Error) => {
    throw err instanceof DetectError ? new DetectError(err.message, { ...base, kind: "compose" }) : err;
  });
  if (compose) return { ...base, kind: "compose", compose_service: compose.service, port: compose.port };
  if ((await readInside(root, "index.html")) !== null) return base;
  throw new DetectError(
    "Proje türü anlaşılamadı: Dockerfile, compose.yaml, .csproj/.sln, package.json, requirements.txt, pyproject.toml, composer.json, index.php veya index.html bulunamadı. Klasörü kontrol edin.",
  );
}

async function packageManager(root: string): Promise<[string, string]> {
  const lock = async (name: string) => (await readInside(root, name, 32 * 1024 * 1024)) !== null;
  if (await lock("pnpm-lock.yaml")) return ["pnpm", "npm install -g pnpm@10 && pnpm install --frozen-lockfile"];
  if (await lock("yarn.lock")) return ["yarn", "yarn install --frozen-lockfile"];
  return ["npm", (await lock("package-lock.json")) ? "npm ci" : "npm install"];
}

async function frontendBuild(root: string, manifest: string): Promise<string | null> {
  try {
    if (!(JSON.parse(manifest) as { scripts?: Record<string, string> }).scripts?.build) return null;
  } catch {
    return null;
  }
  const [manager, install] = await packageManager(root);
  return `${install} && ${manager} run build`;
}

const NGINX_IMAGE = "nginx:1.31.11-alpine";
function webServer(fallback: string): string[] {
  return [
    "COPY <<'SP_CONF' /etc/nginx/conf.d/default.conf",
    "server {",
    "  listen 80;",
    "  root /usr/share/nginx/html;",
    `  location / { try_files $uri $uri/ ${fallback}; }`,
    "}",
    "SP_CONF",
    "EXPOSE 80",
  ];
}

/** Panelin hazırladığı Dockerfile. `secrets` derlemede ortam değişkeni olur, imaja yazılmaz. */
export function dockerfileFor(plan: Plan, secrets: string[], dataPaths: string[] = [], dotnetOptions?: DotnetBuildOptions): string {
  if (plan.kind === "static") {
    return [`FROM ${NGINX_IMAGE}`, "COPY . /usr/share/nginx/html", ...webServer("=404"), ""].join("\n");
  }
  if (plan.kind === "dotnet" || plan.kind === "dotnet-publish" || plan.kind === "blazor-wasm") {
    return dotnetDockerfile(plan, secrets, dataPaths, dotnetOptions);
  }
  if (plan.kind === "django" || plan.kind === "fastapi" || plan.kind === "python") return pythonDockerfile(plan, secrets, dataPaths);
  if (plan.kind === "laravel" || plan.kind === "php") return phpDockerfile(plan, secrets, dataPaths);
  const run = runner(secrets);
  const build = [
    `FROM node:${plan.node_version}-slim AS build`,
    "WORKDIR /app",
    "ENV NEXT_TELEMETRY_DISABLED=1",
    // Gizli değerin değişmesi önbelleği bozmaz; özet değişince adımlar yeniden çalışır.
    "ARG SP_ENV_HASH",
    "COPY . .",
    // NODE_ENV=production verilmiş olsa da derleme araçları kurulmalı.
    ...run(plan.install_command && `export NODE_ENV=development; ${plan.install_command}`),
    ...run(plan.build_command),
  ];
  if (plan.kind === "spa") {
    return [...build, `FROM ${NGINX_IMAGE}`, `COPY --from=build ${JSON.stringify([`/app/${plan.output_dir}`, "/usr/share/nginx/html"])}`, ...webServer("/index.html"), ""].join("\n");
  }
  return [
    ...build,
    `FROM node:${plan.node_version}-slim`,
    `ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=${plan.port}`,
    "WORKDIR /app",
    "COPY --from=build --chown=node:node /app /app",
    ...dataFolders(dataPaths, "node:node"),
    "USER node",
    `EXPOSE ${plan.port}`,
    `CMD ${startShell(plan.start_command ?? "")}`,
    "",
  ].join("\n");
}
