import path from "node:path";
import { parseEnv } from "node:util";
import { parse } from "yaml";
import { DetectError, readInside } from "./source.js";
import { imageRef } from "./spec.js";

/**
 * Compose dosyası Docker'a olduğu gibi verilmez: yalnız aşağıda okunan ayarlar
 * agent'ın kendi sınırlı konteyner tanımına çevrilir. Tanınmayan her ayar hata
 * sayılır; sunucuya erişim veren bir ayar böylece sessizce geçemez.
 */
export interface ComposeService {
  name: string;
  image: string | null;
  build: { context: string; dockerfile: string; target: string | null; args: Record<string, string> } | null;
  command: string[] | null;
  entrypoint: string[] | null;
  env: Record<string, string>;
  volumes: Array<{ name: string; path: string; read_only: boolean }>;
  tmpfs: string[];
  user: string | null;
  working_dir: string | null;
  healthcheck: { test: string[]; interval: number; timeout: number; retries: number; start_period: number } | null;
  memory_mb: number | null;
  ports: number[];
  depends_on: string[];
  /** Bir kez çalışıp biten iş (ör. veritabanı hazırlığı). */
  job: boolean;
}
export interface ComposePlan {
  web: ComposeService;
  port: number;
  /** Web dışındakiler, başlatma sırasıyla. */
  others: ComposeService[];
}

const FILES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
const MAX_SERVICES = 10;
const NAME = /^[a-z][a-z0-9_-]{0,30}$/;

/** Panelin kendi yönettiği veya bu ortamda anlamı olmayan ayarlar. */
const IGNORED = new Set([
  "container_name", "restart", "networks", "labels", "annotations", "logging", "platform", "pull_policy", "stop_grace_period",
  "stop_signal", "deploy", "mem_reservation", "memswap_limit", "cpus", "cpu_shares", "develop", "stdin_open", "tty", "hostname", "init",
]);
const READ = new Set([
  "image", "build", "command", "entrypoint", "environment", "env_file", "volumes", "tmpfs", "user", "working_dir", "healthcheck",
  "mem_limit", "ports", "expose", "depends_on", "profiles",
]);
const FORBIDDEN: Record<string, string> = {
  privileged: "ayrıcalıklı kip", network_mode: "sunucu ağı", pid: "sunucu süreçleri", ipc: "sunucu belleği", cap_add: "ek yetki",
  devices: "aygıt bağlama", security_opt: "güvenlik ayarı", userns_mode: "kullanıcı ayrımı", cgroup_parent: "sunucu grupları",
};

type Raw = Record<string, unknown>;
const isMap = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
const text = (value: unknown, where: string): string => {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  throw new DetectError(`Compose: ${where} metin olmalı.`);
};

async function load(root: string): Promise<{ services: Record<string, Raw>; volumes: Set<string> } | null> {
  for (const file of FILES) {
    const source = await readInside(root, file, 256 * 1024);
    if (source === null) continue;
    let doc: unknown;
    try {
      doc = parse(source, { merge: true, maxAliasCount: 50 });
    } catch (err) {
      throw new DetectError(`${file} okunamadı: ${(err as Error).message.split("\n")[0].slice(0, 200)}`);
    }
    if (!isMap(doc) || !isMap(doc.services)) throw new DetectError(`${file} içinde services bölümü yok.`);
    if (doc.include !== undefined) throw new DetectError("Compose: include desteklenmiyor. Servisleri tek dosyada toplayın.");
    const services = Object.fromEntries(
      Object.entries(doc.services).map(([name, value]) => {
        if (!NAME.test(name)) throw new DetectError(`Compose: "${name.slice(0, 60)}" servis adı küçük harfle başlamalı; küçük harf, rakam, - ve _ içerebilir.`);
        if (!isMap(value)) throw new DetectError(`Compose: ${name} servisi boş.`);
        return [name, value];
      }),
    );
    const volumes = new Set<string>();
    for (const [name, value] of Object.entries(isMap(doc.volumes) ? doc.volumes : {})) {
      if (!NAME.test(name)) throw new DetectError(`Compose: "${name.slice(0, 60)}" veri alanı adı geçersiz.`);
      // driver_opts sunucudaki bir klasörü bağlayabilir, external başka uygulamanın verisini açabilir.
      const extra = isMap(value) ? Object.keys(value).filter((key) => key !== "name" && key !== "labels") : [];
      if (extra.length) throw new DetectError(`Compose: ${name} veri alanında "${extra[0]}" desteklenmiyor.`);
      volumes.add(name);
    }
    return { services, volumes };
  }
  return null;
}

/** Profilli servis, Compose'da olduğu gibi kendiliğinden açılmaz. */
const active = (services: Record<string, Raw>) => Object.entries(services).filter(([, item]) => list(item.profiles).length === 0);

function portsOf(item: Raw): number[] {
  return [...list(item.ports), ...list(item.expose)].flatMap((entry) => {
    const target = isMap(entry) ? entry.target : /(?:^|:)(\d{1,5})(?:\/tcp)?$/.exec(String(entry))?.[1];
    const port = Number(target);
    return Number.isInteger(port) && port > 0 && port < 65_536 ? [port] : [];
  });
}

/** Alan adına bağlanacak servis: adı verilmişse o, verilmemişse port açan tek servis. */
function pickWeb(services: Array<[string, Raw]>, wanted: string | null): string {
  if (wanted !== null) {
    if (services.some(([name]) => name === wanted)) return wanted;
    throw new DetectError(`Compose dosyasında "${wanted}" servisi yok. Servisler: ${services.map(([name]) => name).join(", ")}.`);
  }
  if (services.length === 1) return services[0][0];
  const open = services.filter(([, item]) => list(item.ports).length > 0).map(([name]) => name);
  if (open.length === 1) return open[0];
  throw new DetectError(`Alan adına hangi servisin bağlanacağını yazın: ${(open.length ? open : services.map(([name]) => name)).join(", ")}.`);
}

/** Yalnız türü göstermek için: değişkenler daha girilmemiş olabilir. */
export async function detectCompose(root: string): Promise<{ service: string; port: number } | null> {
  const doc = await load(root);
  if (!doc) return null;
  const services = active(doc.services);
  if (!services.length) throw new DetectError("Compose dosyasında çalışacak servis yok.");
  const service = pickWeb(services, null);
  return { service, port: portsOf(doc.services[service])[0] ?? 80 };
}

/** ${AD}, ${AD:-varsayılan}, ${AD-varsayılan}, ${AD:?ileti} ve $$ */
export function interpolate(value: string, env: Record<string, string>): string {
  return value.replace(/\$(?:(\$)|([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?:(:?[-?+])([^{}]*))?\})/g, (_all, dollar, plain, braced, mark?: string, rest = "") => {
    if (dollar) return "$";
    const name = (plain ?? braced) as string;
    const saved = Object.hasOwn(env, name) ? env[name] : undefined;
    const usable = saved !== undefined && !(mark?.startsWith(":") && saved === "");
    if (mark?.endsWith("+")) return usable ? rest : "";
    if (usable) return saved;
    if (mark?.endsWith("-")) return rest;
    throw new DetectError(`Compose dosyası ${name} değişkenini istiyor. Ortam değişkenlerine ekleyin.`);
  });
}
function fill(value: unknown, env: Record<string, string>): unknown {
  if (typeof value === "string") return interpolate(value, env);
  if (Array.isArray(value)) return value.map((item) => fill(item, env));
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, env)]));
  return value;
}

/** "npm run 'iki kelime'" biçimindeki komutu parçalara ayırır; kabuk çalıştırılmaz. */
export function words(command: string): string[] {
  const result: string[] = [];
  let word: string | null = null;
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote) {
      if (char === quote) quote = "";
      else if (char === "\\" && quote === '"' && /["\\$`]/.test(command[i + 1] ?? "")) word += command[++i];
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
    } else if (/\s/.test(char)) {
      if (word !== null) result.push(word);
      word = null;
    } else {
      word = (word ?? "") + (char === "\\" ? (command[++i] ?? "") : char);
    }
  }
  if (quote) throw new DetectError("Compose: komutta kapanmamış tırnak var.");
  if (word !== null) result.push(word);
  return result;
}
const commandOf = (value: unknown, where: string) =>
  value === undefined || value === null ? null : Array.isArray(value) ? value.map((item) => text(item, where)) : words(text(value, where));

/** "1m30s" -> nanosaniye */
function duration(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback * 1e9;
  const units: Record<string, number> = { ms: 1e6, s: 1e9, m: 60e9, h: 3600e9 };
  const parts = [...String(value).matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)];
  if (!parts.length || parts.map((part) => part[0]).join("") !== String(value)) throw new DetectError(`Compose: "${String(value).slice(0, 20)}" süresi anlaşılamadı (ör. 10s).`);
  return Math.round(parts.reduce((sum, part) => sum + Number(part[1]) * units[part[2]], 0));
}

function memoryOf(value: unknown, where: string): number | null {
  if (value === undefined || value === null) return null;
  const match = /^(\d+(?:\.\d+)?)\s*([bkmg])?b?$/i.exec(String(value));
  if (!match) throw new DetectError(`Compose: ${where} bellek sınırı anlaşılamadı (ör. 256m).`);
  const bytes = Number(match[1]) * { b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[(match[2] ?? "b").toLowerCase() as "b"];
  return Math.max(32, Math.round(bytes / 1024 ** 2));
}

const cleanPath = (value: string, where: string) => {
  if (!/^\/[A-Za-z0-9._/-]+$/.test(value) || /(^|\/)\.\.?(\/|$)/.test(value) || /^\/(proc|sys|dev)(\/|$)/.test(value)) {
    throw new DetectError(`Compose: ${where} klasörü geçersiz (${value.slice(0, 80)}).`);
  }
  return value;
};

function volumesOf(item: Raw, name: string, declared: Set<string>) {
  const volumes: ComposeService["volumes"] = [];
  const tmpfs = list(item.tmpfs).map((entry) => cleanPath(text(entry, "tmpfs").split(":")[0], name));
  for (const entry of list(item.volumes)) {
    const long = isMap(entry);
    const parts = long ? [] : text(entry, `${name} volumes`).split(":");
    const type = long ? text(entry.type ?? "volume", "volumes") : "volume";
    const [source, target] = long ? [String(entry.source ?? ""), String(entry.target ?? "")] : parts.length === 1 ? ["", parts[0]] : parts;
    if (type === "tmpfs") {
      tmpfs.push(cleanPath(target, name));
      continue;
    }
    if (type !== "volume" || /^[./~]/.test(source)) {
      throw new DetectError(`Compose: ${name} servisi sunucudaki bir klasörü (${source.slice(0, 80)}) bağlamak istiyor. Dosyaları imaja ekleyin veya adlı veri alanı kullanın.`);
    }
    if (!source) throw new DetectError(`Compose: ${name} servisindeki ${target.slice(0, 80)} için adlı bir veri alanı yazın (ör. veri:${target.slice(0, 80)}).`);
    if (!declared.has(source)) throw new DetectError(`Compose: "${source.slice(0, 60)}" veri alanı dosyanın volumes bölümünde tanımlı değil.`);
    volumes.push({ name: source, path: cleanPath(target, name), read_only: long ? entry.read_only === true : /(^|,)ro(,|$)/.test(parts[2] ?? "") });
  }
  return { volumes, tmpfs };
}

async function envOf(item: Raw, name: string, root: string, env: Record<string, string>) {
  const result: Record<string, string> = {};
  const files = list(item.env_file);
  for (const entry of files) {
    const file = text(isMap(entry) ? entry.path : entry, `${name} env_file`);
    Object.assign(result, parseEnv((await readInside(root, file)) ?? ""));
  }
  // .env depoda durmaz; onun yerine panele girilen değişkenler geçer.
  if (files.length) Object.assign(result, env);
  const pairs = isMap(item.environment)
    ? Object.entries(item.environment)
    : list(item.environment).map((entry): [string, unknown] => {
        const line = text(entry, `${name} environment`);
        const at = line.indexOf("=");
        return at < 0 ? [line, null] : [line.slice(0, at), line.slice(at + 1)];
      });
  for (const [key, value] of pairs) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(key)) throw new DetectError(`Compose: ${name} servisinde geçersiz değişken adı.`);
    if (value !== null && value !== undefined) result[key] = text(value, key);
    else if (Object.hasOwn(env, key)) result[key] = env[key];
  }
  return result;
}

function buildOf(value: unknown, name: string, env: Record<string, string>): ComposeService["build"] {
  if (value === undefined || value === null) return null;
  const spec = isMap(value) ? value : { context: value };
  const unknown = Object.keys(spec).find((key) => !["context", "dockerfile", "target", "args", "labels", "cache_from", "cache_to", "tags", "pull"].includes(key));
  if (unknown) throw new DetectError(`Compose: ${name} build ayarındaki "${unknown}" desteklenmiyor.`);
  const inside = (raw: unknown, what: string) => {
    const given = text(raw, `${name} ${what}`);
    const file = path.posix.normalize(given);
    // Uzak adres (https://…, git@…:…) normalize edilince tanınmaz olur; ham değere bakılır.
    if (given.includes(":") || file === ".." || file.startsWith("../") || file.startsWith("/")) {
      throw new DetectError(`Compose: ${name} ${what} depo içinde olmalı.`);
    }
    return file;
  };
  const args = isMap(spec.args)
    ? Object.entries(spec.args)
    : list(spec.args).map((entry): [string, unknown] => {
        const [key, ...rest] = text(entry, `${name} args`).split("=");
        return [key, rest.length ? rest.join("=") : null];
      });
  return {
    context: inside(spec.context ?? ".", "build klasörü"),
    dockerfile: inside(spec.dockerfile ?? "Dockerfile", "Dockerfile"),
    target: spec.target === undefined || spec.target === null ? null : text(spec.target, `${name} target`),
    args: Object.fromEntries(
      args.flatMap(([key, item]) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new DetectError(`Compose: ${name} args içinde geçersiz ad.`);
        const used = item === null || item === undefined ? env[key] : text(item, key);
        return used === undefined ? [] : [[key, used]];
      }),
    ),
  };
}

function healthOf(value: unknown, name: string): ComposeService["healthcheck"] {
  if (value === undefined || value === null) return null;
  if (!isMap(value)) throw new DetectError(`Compose: ${name} healthcheck anlaşılamadı.`);
  const test = Array.isArray(value.test) ? value.test.map((item) => text(item, "healthcheck")) : value.test ? ["CMD-SHELL", text(value.test, "healthcheck")] : [];
  if (value.disable !== true && test.length && !["CMD", "CMD-SHELL", "NONE"].includes(test[0])) throw new DetectError(`Compose: ${name} healthcheck CMD veya CMD-SHELL ile başlamalı.`);
  return {
    test: value.disable === true ? ["NONE"] : test,
    interval: duration(value.interval, 10),
    timeout: duration(value.timeout, 10),
    retries: Number(value.retries ?? 5),
    start_period: duration(value.start_period, 0),
  };
}

export async function readCompose(root: string, wanted: string | null, env: Record<string, string>, port: number | null): Promise<ComposePlan> {
  const doc = await load(root);
  if (!doc) throw new DetectError("Compose dosyası bulunamadı (compose.yaml veya docker-compose.yml).");
  const chosen = active(doc.services);
  if (!chosen.length) throw new DetectError("Compose dosyasında çalışacak servis yok.");
  if (chosen.length > MAX_SERVICES) throw new DetectError(`Compose dosyasında en çok ${MAX_SERVICES} servis olabilir.`);
  const webName = pickWeb(chosen, wanted);
  const jobs = new Set<string>();
  const services = new Map<string, ComposeService>();
  for (const [name, source] of chosen) {
    for (const key of Object.keys(source)) {
      if (Object.hasOwn(FORBIDDEN, key)) throw new DetectError(`Compose: ${name} servisi "${key}" istiyor (${FORBIDDEN[key]}). Bu ayar güvenlik için kapalıdır.`);
      if (!READ.has(key) && !IGNORED.has(key) && !key.startsWith("x-")) throw new DetectError(`Compose: ${name} servisindeki "${key}" ayarı desteklenmiyor.`);
    }
    const item = fill(source, env) as Raw;
    const image = item.image === undefined ? null : text(item.image, `${name} image`);
    const build = buildOf(item.build, name, env);
    if (!build && !image) throw new DetectError(`Compose: ${name} için image veya build yazın.`);
    if (!build && !imageRef.safeParse(image).success) throw new DetectError(`Compose: ${name} imaj adı geçersiz.`);
    // Sunucuda derlenen imajlar yerelde durur: adıyla ya da kimliğiyle istense başka uygulamanın kodu açılırdı.
    if (!build && /^(?:(?:index\.|registry-1\.)?docker\.io\/)?(?:sp-app\/|sha256[:@])/.test(image!)) {
      throw new DetectError(`Compose: ${name} için "${image!.slice(0, 80)}" kullanılamaz; hazır imajı kayıt defterindeki adıyla yazın.`);
    }
    const depends = isMap(item.depends_on) ? Object.entries(item.depends_on) : list(item.depends_on).map((dep): [string, unknown] => [text(dep, "depends_on"), {}]);
    for (const [dep, rule] of depends) {
      if (!chosen.some(([other]) => other === dep)) throw new DetectError(`Compose: ${name}, bulunmayan "${dep.slice(0, 60)}" servisine bağlı.`);
      if (isMap(rule) && rule.condition === "service_completed_successfully") jobs.add(dep);
    }
    services.set(name, {
      name,
      image: build ? null : image,
      build,
      command: commandOf(item.command, `${name} command`),
      entrypoint: commandOf(item.entrypoint, `${name} entrypoint`),
      env: await envOf(item, name, root, env),
      ...volumesOf(item, name, doc.volumes),
      user: item.user === undefined ? null : text(item.user, `${name} user`),
      working_dir: item.working_dir === undefined ? null : cleanPath(text(item.working_dir, name), name),
      healthcheck: healthOf(item.healthcheck, name),
      memory_mb: memoryOf(item.mem_limit ?? limitOf(item.deploy), name),
      ports: portsOf(item),
      depends_on: depends.map(([dep]) => dep),
      job: false,
    });
  }
  for (const name of jobs) services.get(name)!.job = true;
  const web = services.get(webName)!;
  if (web.job) throw new DetectError(`Compose: ${webName} bir kez çalışıp biten bir iş; alan adına bağlanamaz.`);
  const webPort = port ?? web.ports[0];
  if (!webPort) throw new DetectError(`Compose: ${webName} servisinin portu belli değil. Port alanına yazın.`);
  return { web, port: webPort, others: startOrder(services).filter((service) => service !== web) };
}

const limitOf = (deploy: unknown): unknown => {
  const resources = isMap(deploy) ? deploy.resources : null;
  const limits = isMap(resources) ? resources.limits : null;
  return isMap(limits) ? limits.memory : undefined;
};

function startOrder(services: Map<string, ComposeService>): ComposeService[] {
  const result: ComposeService[] = [];
  const state = new Map<string, "open" | "done">();
  const visit = (service: ComposeService) => {
    if (state.get(service.name) === "done") return;
    if (state.get(service.name) === "open") throw new DetectError(`Compose: ${service.name} servisi dolaylı olarak kendisine bağlı.`);
    state.set(service.name, "open");
    for (const name of service.depends_on) visit(services.get(name)!);
    state.set(service.name, "done");
    result.push(service);
  };
  for (const service of services.values()) visit(service);
  return result;
}
