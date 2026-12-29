import fs from "node:fs/promises";
import path from "node:path";
import { dataFolders, DetectError, readInside, runner, shell, startShell, type DotnetProjectCandidate, type Plan } from "./source.js";

/**
 * Resmî Microsoft .NET destek politikasına göre (Aralık 2026):
 * - .NET 10.0 LTS: 14 Kasım 2028'e kadar desteklenir (varsayılan güvenli LTS).
 * - .NET 8.0 LTS ve .NET 9.0 STS: 10 Kasım 2026'da destek sonuna ulaşmıştır.
 * Kullanıcının açıkça belirttiği hedef sürüm izinsiz değiştirilmez; destek dışıysa
 * dürüstçe uyarılır. Varsayılan olarak asla destek dışı sürüm seçilmez.
 */
export const DEFAULT_DOTNET_VERSION = "10.0";
export const KNOWN_DOTNET_VERSIONS = ["10.0", "9.0", "8.0"] as const;
const EOL_DOTNET_VERSIONS = new Set(["8.0", "9.0", "7.0", "6.0", "5.0", "3.1", "2.1"]);
export const DATA_PROTECTION_DIR = "/home/app/.aspnet/DataProtection-Keys";
const NGINX_IMAGE = "nginx:1.31.11-alpine";

const IGNORED_DIRS = new Set([".git", "node_modules", "bin", "obj", ".vs", ".idea", "TestResults", "packages"]);
const MAX_WALK_DEPTH = 4;
const MAX_WALK_FILES = 1500;

interface CsprojInfo {
  relPath: string;
  name: string;
  sdk: string | null;
  targetFrameworks: string[];
  targetFrameworkVersion: string | null;
  assemblyName: string | null;
  outputType: string | null;
  useWpf: boolean;
  useWinForms: boolean;
  hasSystemWeb: boolean;
  isTestProject: boolean;
  usesNpmExec: boolean;
  windowsOnly: boolean;
  windowsReason: string | null;
  webKind: "dotnet" | "blazor-wasm" | null;
  resolvedVersion: string;
  selectedTfm: string | null;
  eolWarning: string | null;
}

/** Kök klasör içinde güvenli (bağ kaçışsız, sınırlı derinlikte) dosya taraması. */
async function walkSafe(root: string): Promise<string[]> {
  const base = await fs.realpath(root);
  const found: string[] = [];
  async function visit(dir: string, rel: string, depth: number) {
    if (depth > MAX_WALK_DEPTH || found.length >= MAX_WALK_FILES) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= MAX_WALK_FILES) break;
      if (entry.name.startsWith(".") && entry.name !== ".csproj") {
        if (IGNORED_DIRS.has(entry.name)) continue;
      }
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        const real = await fs.realpath(full).catch(() => null);
        if (!real || !real.startsWith(base + path.sep)) continue;
      }
      if (entry.isDirectory()) {
        await visit(full, nextRel, depth + 1);
      } else if (entry.isFile()) {
        found.push(nextRel);
      }
    }
  }
  await visit(base, "", 0);
  return found.sort();
}

function xmlTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>\\s*([^<]+?)\\s*</${tag}>`, "i").exec(xml);
  return match ? match[1].trim() : null;
}

function parseVersionFromTfm(tfm: string): string | null {
  const net = /^net(\d+)\.(\d+)/i.exec(tfm.trim());
  if (net) return `${net[1]}.${net[2]}`;
  const core = /^netcoreapp(\d+)\.(\d+)/i.exec(tfm.trim());
  if (core) return `${core[1]}.${core[2]}`;
  return null;
}

function eolMessage(version: string): string | null {
  if (!EOL_DOTNET_VERSIONS.has(version)) return null;
  if (version === "8.0" || version === "9.0") {
    return `.NET ${version} Microsoft desteği 10 Kasım 2026 tarihinde sona erdi. Projenizin hedef sürümü izinsiz değiştirilmeden kullanıldı; güncel güvenlik desteği için .NET ${DEFAULT_DOTNET_VERSION} LTS sürümüne yükseltmeniz önerilir.`;
  }
  return `.NET ${version} Microsoft destek süresi dolmuştur. Güncel güvenlik desteği için .NET ${DEFAULT_DOTNET_VERSION} LTS sürümüne yükseltmeniz önerilir.`;
}

function resolveDotnetVersion(tfms: string[], globalSdk: string | null): { version: string; tfm: string | null; eolWarning: string | null } {
  const linuxTfms = tfms.filter((t) => !/-windows/i.test(t) && !/^net4\d*/i.test(t));
  const parsed = linuxTfms
    .map((tfm) => ({ tfm, version: parseVersionFromTfm(tfm) }))
    .filter((item): item is { tfm: string; version: string } => item.version !== null);

  // Çok hedefli projede en yeni bilinen Linux sürümü seçilir; tek hedefte kullanıcının seçimi korunur.
  for (const known of KNOWN_DOTNET_VERSIONS) {
    const match = parsed.find((item) => item.version === known);
    if (match) {
      return {
        version: match.version,
        tfm: parsed.length > 1 ? match.tfm : null,
        eolWarning: eolMessage(match.version),
      };
    }
  }
  if (parsed.length > 0) {
    const chosen = parsed[0];
    const major = Number(chosen.version.split(".")[0]);
    const imageVer = (KNOWN_DOTNET_VERSIONS as readonly string[]).includes(chosen.version)
      ? chosen.version
      : major >= 10
        ? DEFAULT_DOTNET_VERSION
        : DEFAULT_DOTNET_VERSION;
    return {
      version: imageVer,
      tfm: parsed.length > 1 ? chosen.tfm : null,
      eolWarning: eolMessage(chosen.version) ?? (chosen.version !== imageVer ? `Hedef sürüm (.NET ${chosen.version}) yerine uyumlu .NET ${imageVer} LTS seçildi.` : null),
    };
  }
  if (globalSdk) {
    const match = /^(\d+)\.(\d+)/.exec(globalSdk);
    if (match) {
      const ver = `${match[1]}.${match[2]}`;
      if ((KNOWN_DOTNET_VERSIONS as readonly string[]).includes(ver)) {
        return { version: ver, tfm: null, eolWarning: eolMessage(ver) };
      }
    }
  }
  return { version: DEFAULT_DOTNET_VERSION, tfm: null, eolWarning: null };
}

async function parseGlobalJson(root: string): Promise<string | null> {
  const raw = await readInside(root, "global.json");
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as { sdk?: { version?: string } };
    return typeof data.sdk?.version === "string" ? data.sdk.version.trim() : null;
  } catch {
    return null;
  }
}

async function parseDirectoryBuildProps(root: string, relCsproj: string): Promise<{ tfm: string | null; tfms: string | null }> {
  let dir = path.posix.dirname(relCsproj);
  while (true) {
    const candidate = dir === "." ? "Directory.Build.props" : `${dir}/Directory.Build.props`;
    const xml = await readInside(root, candidate);
    if (xml) {
      const tfm = xmlTag(xml, "TargetFramework");
      const tfms = xmlTag(xml, "TargetFrameworks");
      if (tfm || tfms) return { tfm, tfms };
    }
    if (dir === "." || dir === "") break;
    dir = path.posix.dirname(dir);
  }
  return { tfm: null, tfms: null };
}

async function parseSlnProjects(root: string, files: string[]): Promise<string[]> {
  const listed = new Set<string>();
  for (const file of files) {
    if (file.endsWith(".sln")) {
      const text = await readInside(root, file);
      if (!text) continue;
      const slnDir = path.posix.dirname(file);
      for (const match of text.matchAll(/Project\([^)]*\)\s*=\s*"[^"]*"\s*,\s*"([^"]+\.csproj)"/gi)) {
        const norm = match[1].replace(/\\/g, "/");
        const joined = slnDir === "." ? norm : path.posix.normalize(`${slnDir}/${norm}`);
        if (!joined.startsWith("..")) listed.add(joined);
      }
    } else if (file.endsWith(".slnx")) {
      const text = await readInside(root, file);
      if (!text) continue;
      const slnDir = path.posix.dirname(file);
      for (const match of text.matchAll(/<Project\b[^>]*\bPath="([^"]+\.csproj)"/gi)) {
        const norm = match[1].replace(/\\/g, "/");
        const joined = slnDir === "." ? norm : path.posix.normalize(`${slnDir}/${norm}`);
        if (!joined.startsWith("..")) listed.add(joined);
      }
    }
  }
  return [...listed];
}

async function inspectCsproj(root: string, relPath: string, globalSdk: string | null): Promise<CsprojInfo | null> {
  const xml = await readInside(root, relPath);
  if (!xml) return null;
  const projectOpen = /<Project\b[^>]*>/i.exec(xml)?.[0] ?? "";
  const sdkAttr = /\bSdk\s*=\s*"([^"]+)"/i.exec(projectOpen)?.[1] ?? /<Sdk\b[^>]*\bName="([^"]+)"/i.exec(xml)?.[1] ?? null;

  const inherited = await parseDirectoryBuildProps(root, relPath);
  const singleTfm = xmlTag(xml, "TargetFramework") ?? inherited.tfm;
  const multiTfms = xmlTag(xml, "TargetFrameworks") ?? inherited.tfms;
  const targetFrameworks = (multiTfms ?? singleTfm ?? "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  const targetFrameworkVersion = xmlTag(xml, "TargetFrameworkVersion");
  const assemblyName = xmlTag(xml, "AssemblyName") ?? path.posix.basename(relPath, ".csproj");
  const outputType = xmlTag(xml, "OutputType");
  const useWpf = /^true$/i.test(xmlTag(xml, "UseWPF") ?? "");
  const useWinForms = /^true$/i.test(xmlTag(xml, "UseWindowsForms") ?? "");
  const hasSystemWeb = /<Reference\b[^>]*Include="System\.Web(?:"|,)/i.test(xml) || /Microsoft\.WebApplication\.targets/i.test(xml);
  const isTestProject =
    /^true$/i.test(xmlTag(xml, "IsTestProject") ?? "") ||
    /Include="(?:Microsoft\.NET\.Test\.Sdk|xunit|NUnit|MSTest\.TestFramework)"/i.test(xml);
  const usesNpmExec = /<Exec\b[^>]*Command="[^"]*\bnpm\b/i.test(xml);

  let windowsOnly = false;
  let windowsReason: string | null = null;

  const allNet4 = targetFrameworks.length > 0 && targetFrameworks.every((t) => /^net4\d*/i.test(t));
  const allWinOnlyTfm = targetFrameworks.length > 0 && targetFrameworks.every((t) => /-windows/i.test(t));
  if (!sdkAttr && (targetFrameworkVersion?.toLowerCase().startsWith("v4") || hasSystemWeb)) {
    windowsOnly = true;
    windowsReason =
      "Bu proje klasik ASP.NET Framework 4.x / Web Forms altyapısını (System.Web) kullanıyor ve Linux üzerinde doğrudan çalışmaz. Yayınlamak için Windows Hosting modülünü kurun veya bir Windows sunucusu seçin.";
  } else if (allNet4) {
    windowsOnly = true;
    windowsReason =
      "Bu proje klasik .NET Framework 4.x hedefliyor ve Linux üzerinde çalışmaz. Yayınlamak için Windows Hosting modülünü kurun veya bir Windows sunucusu seçin.";
  } else if (allWinOnlyTfm || useWpf || useWinForms) {
    windowsOnly = true;
    windowsReason =
      "Bu proje Windows'a özel hedef framework veya masaüstü bileşeni (net*-windows / WPF / Windows Forms) gerektiriyor. Linux üzerinde çalışmaz; uygun bir Windows sunucusu seçin.";
  }

  let webKind: "dotnet" | "blazor-wasm" | null = null;
  if (!isTestProject && !windowsOnly) {
    if (sdkAttr && /^Microsoft\.NET\.Sdk\.BlazorWebAssembly$/i.test(sdkAttr)) {
      webKind = "blazor-wasm";
    } else if (
      (sdkAttr && /^Microsoft\.NET\.Sdk\.Web$/i.test(sdkAttr)) ||
      /<FrameworkReference\b[^>]*Include="Microsoft\.AspNetCore\.App"/i.test(xml)
    ) {
      webKind = "dotnet";
    }
  }

  const { version, tfm, eolWarning } = resolveDotnetVersion(targetFrameworks, globalSdk);
  return {
    relPath,
    name: path.posix.basename(relPath, ".csproj"),
    sdk: sdkAttr,
    targetFrameworks,
    targetFrameworkVersion,
    assemblyName,
    outputType,
    useWpf,
    useWinForms,
    hasSystemWeb,
    isTestProject,
    usesNpmExec,
    windowsOnly,
    windowsReason,
    webKind,
    resolvedVersion: version,
    selectedTfm: tfm,
    eolWarning,
  };
}

/** Hazır `dotnet publish` veya klasik ASP.NET Framework ZIP paketi tespiti. */
async function detectPublishedBundle(root: string, files: string[], base: Plan): Promise<Plan | null> {
  const topFiles = files.filter((f) => !f.includes("/"));
  const runtimeConfigs = topFiles.filter((f) => f.endsWith(".runtimeconfig.json"));

  // Hazır ASP.NET Core yayın paketi (*.runtimeconfig.json + *.dll)
  if (runtimeConfigs.length > 0) {
    // web.config içinde dotnet .\App.dll belirtildiyse onu tercih et.
    let preferredDll: string | null = null;
    const webConfig = await readInside(root, "web.config");
    if (webConfig) {
      const m = /arguments="[^"]*?([A-Za-z0-9._-]+\.dll)"/i.exec(webConfig);
      if (m) preferredDll = m[1];
    }

    for (const rcFile of runtimeConfigs) {
      const stem = rcFile.slice(0, -".runtimeconfig.json".length);
      const dllName = `${stem}.dll`;
      if (preferredDll && dllName.toLowerCase() !== preferredDll.toLowerCase() && runtimeConfigs.length > 1) continue;
      if (!topFiles.includes(dllName)) continue;
      const raw = await readInside(root, rcFile);
      if (!raw) continue;
      let parsed: {
        runtimeOptions?: {
          tfm?: string;
          framework?: { name?: string; version?: string };
          frameworks?: Array<{ name?: string; version?: string }>;
        };
      };
      try {
        parsed = JSON.parse(raw) as typeof parsed;
      } catch {
        continue;
      }
      const opts = parsed.runtimeOptions;
      const frameworks = [
        ...(opts?.framework ? [opts.framework] : []),
        ...(opts?.frameworks ?? []),
      ];
      const aspnet = frameworks.find((f) => f.name === "Microsoft.AspNetCore.App");
      const netcore = frameworks.find((f) => f.name === "Microsoft.NETCore.App");
      const tfm = opts?.tfm ?? null;
      if (tfm && /-windows/i.test(tfm)) {
        throw new DetectError(
          "Hazır yayın paketi Windows'a özel hedef framework (net*-windows) için derlenmiş. Linux üzerinde çalışmaz; Windows Hosting modülünü kurun veya Windows sunucusu seçin.",
          { ...base, kind: "dotnet-publish", windows_only: true, windows_reason: "Windows'a özel .NET yayın paketi.", windows_action: "install_windows" },
        );
      }
      const fwVer = aspnet?.version ?? netcore?.version ?? null;
      const verMatch = fwVer ? /^(\d+)\.(\d+)/.exec(fwVer) : null;
      const detectedVer = verMatch ? `${verMatch[1]}.${verMatch[2]}` : (tfm ? parseVersionFromTfm(tfm) : null) ?? DEFAULT_DOTNET_VERSION;
      const runtimeVer = (KNOWN_DOTNET_VERSIONS as readonly string[]).includes(detectedVer) ? detectedVer : DEFAULT_DOTNET_VERSION;
      const warn = eolMessage(detectedVer);

      return {
        ...base,
        kind: "dotnet-publish",
        runtime_version: runtimeVer,
        target_framework: tfm ?? `net${detectedVer}`,
        entry_dll: dllName,
        start_command: `dotnet ${dllName}`,
        port: 8080,
        data_protection_dir: DATA_PROTECTION_DIR,
        ...(warn ? { eol_warning: warn, warnings: [warn] } : {}),
      };
    }
  }

  // Hazır statik Blazor WebAssembly yayın paketi (wwwroot/_framework/blazor.boot.json veya _framework/blazor.boot.json)
  if (files.includes("wwwroot/_framework/blazor.boot.json") && files.includes("wwwroot/index.html")) {
    return {
      ...base,
      kind: "blazor-wasm",
      output_dir: "wwwroot",
      port: 80,
    };
  }
  if (files.includes("_framework/blazor.boot.json") && files.includes("index.html")) {
    return {
      ...base,
      kind: "blazor-wasm",
      output_dir: ".",
      port: 80,
    };
  }

  // Klasik ASP.NET Framework / Web Forms (.aspx, Global.asax + Web.config, ASP.NET Core olmadan)
  const hasAspx = topFiles.some((f) => /\.aspx$/i.test(f) || /^global\.asax$/i.test(f));
  const hasClassicWebConfig = topFiles.some((f) => /^web\.config$/i.test(f));
  if (hasAspx && hasClassicWebConfig) {
    throw new DetectError(
      "Bu paket klasik ASP.NET Framework / Web Forms (.aspx / Global.asax) dosyaları içeriyor ve Linux üzerinde çalışmaz. Yayınlamak için Windows Hosting modülünü kurun veya bir Windows sunucusu seçin.",
      {
        ...base,
        kind: "dotnet",
        windows_only: true,
        windows_reason: "Klasik ASP.NET Framework / Web Forms (.aspx) projesi IIS gerektirir.",
        windows_action: "install_windows",
      },
    );
  }

  return null;
}

/**
 * ASP.NET Core / Blazor / hazır .NET yayın paketi algılayıcısı.
 * .NET projesi değilse null döner.
 * Windows'a özel veya çok projeli seçim gerekiyorsa DetectError (plan ile birlikte) fırlatır.
 */
export async function detectDotnet(root: string, base: Plan, selectedProject?: string | null): Promise<Plan | null> {
  const files = await walkSafe(root);
  const csprojFiles = files.filter((f) => f.endsWith(".csproj"));

  if (csprojFiles.length === 0) {
    return detectPublishedBundle(root, files, base);
  }

  const globalSdk = await parseGlobalJson(root);
  const slnProjects = await parseSlnProjects(root, files);
  const orderedPaths = [
    ...slnProjects.filter((p) => csprojFiles.includes(p)),
    ...csprojFiles.filter((p) => !slnProjects.includes(p)),
  ];

  const infos = (await Promise.all(orderedPaths.map((p) => inspectCsproj(root, p, globalSdk)))).filter(
    (item): item is CsprojInfo => item !== null,
  );
  if (infos.length === 0) return null;

  const webProjects = infos.filter((info) => info.webKind !== null);
  const windowsProjects = infos.filter((info) => info.windowsOnly);

  // Yalnız Windows projeleri varsa açık yönlendirme ver.
  if (webProjects.length === 0 && windowsProjects.length > 0) {
    const first = windowsProjects[0];
    throw new DetectError(
      first.windowsReason ??
        "Bu .NET projesi Windows işletim sistemi gerektiriyor ve Linux üzerinde çalıştırılamaz. Windows Hosting modülünü kurun veya bir Windows sunucusu seçin.",
      {
        ...base,
        kind: "dotnet",
        project_file: first.relPath,
        target_framework: first.targetFrameworks[0] ?? first.targetFrameworkVersion,
        windows_only: true,
        windows_reason: first.windowsReason,
        windows_action: "install_windows",
      },
    );
  }

  if (webProjects.length === 0) {
    // Yalnız sınıf kütüphanesi / konsol uygulaması var, web SDK yok.
    return null;
  }

  const candidates: DotnetProjectCandidate[] = webProjects.map((item) => ({
    path: item.relPath,
    name: item.name,
    kind: item.webKind!,
    framework: item.targetFrameworks[0] ?? `net${item.resolvedVersion}`,
  }));

  let chosen: CsprojInfo | undefined;
  if (selectedProject) {
    const norm = selectedProject.replace(/\\/g, "/").replace(/^\/+/, "");
    chosen = webProjects.find((p) => p.relPath === norm);
    if (!chosen) {
      const winMatch = windowsProjects.find((p) => p.relPath === norm);
      if (winMatch) {
        throw new DetectError(
          winMatch.windowsReason ?? "Seçilen proje Windows'a özeldir ve Linux üzerinde çalışmaz.",
          {
            ...base,
            kind: "dotnet",
            project_file: winMatch.relPath,
            target_framework: winMatch.targetFrameworks[0] ?? winMatch.targetFrameworkVersion,
            windows_only: true,
            windows_reason: winMatch.windowsReason,
            windows_action: "install_windows",
            projects: candidates,
          },
        );
      }
      throw new DetectError(`Seçilen .NET web projesi bulunamadı: "${selectedProject}".`, {
        ...base,
        kind: "dotnet",
        projects: candidates,
      });
    }
  } else if (webProjects.length > 1) {
    const names = webProjects.map((p) => p.relPath).join(", ");
    throw new DetectError(
      `Çözümde birden fazla web projesi bulundu (${names}). Yayınlanacak .csproj projesini seçin.`,
      {
        ...base,
        kind: webProjects[0].webKind!,
        runtime_version: webProjects[0].resolvedVersion,
        port: webProjects[0].webKind === "blazor-wasm" ? 80 : 8080,
        projects: candidates,
      },
    );
  } else {
    chosen = webProjects[0];
  }

  const assemblyDll = `${chosen.assemblyName ?? chosen.name}.dll`;
  const hasTestProjects = infos.some((info) => info.isTestProject);
  const warnings: string[] = [];
  if (chosen.eolWarning) warnings.push(chosen.eolWarning);

  if (chosen.webKind === "blazor-wasm") {
    return {
      ...base,
      kind: "blazor-wasm",
      runtime_version: chosen.resolvedVersion,
      target_framework: chosen.selectedTfm ?? chosen.targetFrameworks[0] ?? `net${chosen.resolvedVersion}`,
      project_file: chosen.relPath,
      output_dir: "wwwroot",
      build_command: `dotnet publish ${JSON.stringify(chosen.relPath)} -c Release --no-restore -o /app/publish`,
      start_command: null,
      port: 80,
      projects: candidates,
      ...(chosen.eolWarning ? { eol_warning: chosen.eolWarning } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  }

  const tfmFlag = chosen.selectedTfm ? ` -f ${chosen.selectedTfm}` : "";
  return {
    ...base,
    kind: "dotnet",
    runtime_version: chosen.resolvedVersion,
    target_framework: chosen.selectedTfm ?? chosen.targetFrameworks[0] ?? `net${chosen.resolvedVersion}`,
    project_file: chosen.relPath,
    entry_dll: assemblyDll,
    install_command: `dotnet restore ${JSON.stringify(chosen.relPath)}`,
    build_command: `dotnet publish ${JSON.stringify(chosen.relPath)} -c Release --no-restore${tfmFlag} -o /app/publish /p:UseAppHost=false`,
    start_command: `dotnet ${assemblyDll}`,
    assets: chosen.usesNpmExec,
    port: 8080,
    data_protection_dir: DATA_PROTECTION_DIR,
    projects: candidates,
    has_tests: hasTestProjects,
    ...(chosen.eolWarning ? { eol_warning: chosen.eolWarning } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

function blazorNginxConf(): string[] {
  return [
    "COPY <<'SP_CONF' /etc/nginx/conf.d/default.conf",
    "server {",
    "  listen 80;",
    "  root /usr/share/nginx/html;",
    "  include /etc/nginx/mime.types;",
    "  types {",
    "    application/wasm wasm;",
    "    application/octet-stream dll dat blat;",
    "  }",
    "  location / { try_files $uri $uri/ /index.html; }",
    "}",
    "SP_CONF",
    "EXPOSE 80",
  ];
}

export interface DotnetBuildOptions {
  /** Özel NuGet yapılandırması BuildKit sırrı olarak yalnızca derleme anında bağlanır. */
  hasNugetSecret?: boolean;
  /** Yalnızca kullanıcı açıkça istediğinde derleme aşamasında `dotnet test` çalıştırılır. */
  runTests?: boolean;
}

/**
 * ASP.NET Core / Blazor WASM / hazır yayın paketi için güvenli, çok aşamalı Dockerfile.
 * - SDK yalnız derleme aşamasında bulunur; çalışma aşaması resmi aspnet imajını kullanır.
 * - Özel NuGet yapılandırması katmana yazılmaz, yalnızca BuildKit secret mount ile kullanılır.
 * - Konteyner yetkisiz `app` kullanıcısıyla (UID 1654) çalışır.
 * - Data Protection anahtar klasörü kalıcı hacimle uyumlu olacak şekilde hazırlanır.
 */
export function dotnetDockerfile(plan: Plan, secrets: string[], dataPaths: string[], options: DotnetBuildOptions = {}): string {
  const version = plan.runtime_version ?? DEFAULT_DOTNET_VERSION;
  const run = runner(secrets);
  const allDataPaths = [...new Set([...dataPaths, ...(plan.data_protection_dir ? [plan.data_protection_dir] : [])])];

  // Hazır Blazor WebAssembly paketi (derleme gerektirmez)
  if (plan.kind === "blazor-wasm" && !plan.project_file) {
    const srcDir = plan.output_dir === "wwwroot" ? "wwwroot" : ".";
    return [
      `FROM ${NGINX_IMAGE}`,
      `COPY ${JSON.stringify([srcDir, "/usr/share/nginx/html"])}`,
      ...blazorNginxConf(),
      "",
    ].join("\n");
  }

  // Hazır ASP.NET Core publish paketi (SDK indirmeden doğrudan runtime imajı)
  if (plan.kind === "dotnet-publish") {
    const entry = plan.entry_dll ?? "app.dll";
    return [
      `FROM mcr.microsoft.com/dotnet/aspnet:${version}`,
      "WORKDIR /app",
      ...dataFolders(allDataPaths, "app:app"),
      "COPY --chown=app:app . /app",
      `ENV ASPNETCORE_URLS=http://0.0.0.0:${plan.port} ASPNETCORE_FORWARDEDHEADERS_ENABLED=true DOTNET_EnableDiagnostics=0`,
      "USER app",
      `EXPOSE ${plan.port}`,
      `CMD ${plan.start_command && plan.start_command !== `dotnet ${entry}` ? startShell(plan.start_command) : JSON.stringify(["dotnet", entry])}`,
      "",
    ].join("\n");
  }

  // Kaynaktan derlenen ASP.NET Core veya Blazor WebAssembly
  const projectFile = plan.project_file ?? ".";
  const nugetMount = options.hasNugetSecret ? "--mount=type=secret,id=sp_nuget_config,target=/tmp/sp-nuget.config " : "";
  const nugetFlag = options.hasNugetSecret ? " --configfile /tmp/sp-nuget.config" : "";
  const envSecretMounts = secrets.map((name) => `--mount=type=secret,id=${name},env=${name}`).join(" ");
  const restoreMount = [nugetMount.trim(), envSecretMounts].filter(Boolean).join(" ");
  const buildStage: string[] = [
    `FROM mcr.microsoft.com/dotnet/sdk:${version} AS build`,
    "WORKDIR /src",
    "ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 DOTNET_NOLOGO=1",
    ...(plan.assets
      ? [
          "RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm && rm -rf /var/lib/apt/lists/*",
        ]
      : []),
    "ARG SP_ENV_HASH",
    "COPY . .",
    `RUN ${restoreMount}${restoreMount ? " " : ""}${shell(`dotnet restore ${JSON.stringify(projectFile)}${nugetFlag}`)}`,
    ...(options.runTests
      ? [`RUN ${envSecretMounts}${envSecretMounts ? " " : ""}${shell("dotnet test --no-restore -c Release")}`]
      : []),
  ];

  if (plan.kind === "blazor-wasm") {
    const publishCmd = plan.build_command ?? `dotnet publish ${JSON.stringify(projectFile)} -c Release --no-restore -o /app/publish`;
    return [
      ...buildStage,
      ...run(publishCmd),
      `FROM ${NGINX_IMAGE}`,
      "COPY --from=build /app/publish/wwwroot /usr/share/nginx/html",
      ...blazorNginxConf(),
      "",
    ].join("\n");
  }

  const tfmFlag = plan.target_framework && plan.build_command?.includes(`-f ${plan.target_framework}`) ? ` -f ${plan.target_framework}` : "";
  const publishCmd =
    plan.build_command ?? `dotnet publish ${JSON.stringify(projectFile)} -c Release --no-restore${tfmFlag} -o /app/publish /p:UseAppHost=false`;
  const entry = plan.entry_dll ?? `${path.posix.basename(projectFile, ".csproj")}.dll`;
  const customStart = plan.start_command && plan.start_command !== `dotnet ${entry}`;

  return [
    ...buildStage,
    ...run(publishCmd),
    `FROM mcr.microsoft.com/dotnet/aspnet:${version}`,
    "WORKDIR /app",
    ...dataFolders(allDataPaths, "app:app"),
    "COPY --from=build --chown=app:app /app/publish /app",
    `ENV ASPNETCORE_URLS=http://0.0.0.0:${plan.port} ASPNETCORE_FORWARDEDHEADERS_ENABLED=true DOTNET_EnableDiagnostics=0`,
    "USER app",
    `EXPOSE ${plan.port}`,
    `CMD ${customStart ? startShell(plan.start_command!) : JSON.stringify(["dotnet", entry])}`,
    "",
  ].join("\n");
}
