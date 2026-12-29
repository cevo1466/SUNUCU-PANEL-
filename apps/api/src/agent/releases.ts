import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { z } from "zod";
import { type ComposeService, readCompose } from "./compose.js";
import { detect, DetectError, dockerfileFor, readInside, type Plan } from "./detect.js";
import { DATA_PROTECTION_DIR } from "./dotnet.js";
import { demuxLogs, DockerError, type DockerClient } from "./docker.js";
import type { Gate } from "./relay.js";
import { containerConfig, containerInput, imageRef, MANAGED, NAME_PREFIX } from "./spec.js";
import { appVolumes, copyVolume, createService, DATA_ROOT, readData, shareLimits, type Side, volumePrefix, withVolumes, writeData } from "./stack.js";
import { extractSafeZip, ZipError } from "./zip.js";

export const appName = z.string().regex(/^[a-z0-9][a-z0-9-]{1,30}$/, "Uygulama adı geçersiz.");
const command = z.string().trim().min(1).max(500).regex(/^[^\r\n\0]*$/, "Komut tek satır olmalı.").nullable().default(null);

/** Müşteri uygulamasının sınırları; yoksa uygulama yöneticinindir (panelde lib/app-access.ts). */
export const policyInput = z
  .object({
    owner: z.number().int().positive(),
    compose: z.boolean(),
    build_minutes: z.number().int().min(1).max(60),
    disk_mb: z.number().int().positive().nullable(),
  })
  .strict();
export type Policy = z.infer<typeof policyInput>;

export const archiveId = z.string().regex(/^[a-f0-9]{24,64}$/, "Geçersiz arşiv kimliği.");
const projectPathField = z
  .string()
  .max(260)
  .regex(/^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._/ -]+\.csproj$/, "Proje yolu geçerli bir .csproj dosyası olmalı.")
  .nullable()
  .default(null);

export const sourceInput = z.object({
  /** owner/repo. Yalnız GitHub: agent sunucunun ağındadır, başka adrese gidemez. */
  repo: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/, "Depo adı sahip/depo biçiminde olmalı."),
  branch: z.string().max(200).regex(/^(?![-/.])(?!.*(\.\.|\/\/|@\{))[A-Za-z0-9._/-]+$/, "Dal adı geçersiz."),
  commit: z.string().regex(/^[a-f0-9]{40}$/).nullable().default(null),
  root: z.string().max(200).regex(/^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._/ -]*$/, "Klasör adı geçersiz.").default(""),
  token: z.string().max(500).regex(/^[\x21-\x7e]+$/).nullable().default(null),
  project_path: projectPathField,
});

export const branchesInput = sourceInput.pick({ repo: true, token: true }).strict();

export const releaseInput = z
  .object({
    id: z.number().int().positive(),
    app: appName,
    source_type: z.enum(["git", "zip", "publish"]).default("git"),
    repo: z.union([sourceInput.shape.repo, z.literal("")]).default(""),
    branch: z.union([sourceInput.shape.branch, z.literal("")]).default(""),
    commit: sourceInput.shape.commit,
    root: sourceInput.shape.root,
    token: sourceInput.shape.token,
    archive_id: archiveId.nullable().default(null),
    project_path: projectPathField,
    run_tests: z.boolean().default(false),
    nuget_config: z.string().max(65_536).nullable().default(null),
    build_command: command,
    start_command: command,
    /** Compose projesinde alan adına bağlanacak servis. null: tür depodan algılanır. */
    compose: z.string().max(31).regex(/^[a-z][a-z0-9_-]*$/, "Compose servis adı geçersiz.").nullable().default(null),
    port: z.number().int().min(1).max(65_535).nullable().default(null),
    health_path: z.string().max(200).regex(/^\/[^\s\0]*$/, "Kontrol adresi / ile başlamalı.").default("/"),
    host: z.string().max(253).regex(/^[a-z0-9.-]+$/).default("localhost"),
    env: containerInput.shape.env,
    volumes: containerInput.shape.volumes,
    memory_mb: containerInput.shape.memory_mb,
    cpus: containerInput.shape.cpus,
    /** Verilirse kalıcı klasör, uygulama açılmadan önce bu yedekle doldurulur. */
    backup: z.string().regex(/^\d{1,15}$/).nullable().default(null),
    policy: policyInput.nullable().default(null),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.source_type === "git") {
      if (!value.repo) ctx.addIssue({ code: "custom", path: ["repo"], message: "Depo adı sahip/depo biçiminde olmalı." });
      if (!value.branch) ctx.addIssue({ code: "custom", path: ["branch"], message: "Dal adı geçersiz." });
    } else if (!value.archive_id) {
      ctx.addIssue({ code: "custom", path: ["archive_id"], message: "ZIP paketi için arşiv kimliği gerekli." });
    }
  });
export type ReleaseInput = z.infer<typeof releaseInput>;

export const rollbackInput = z
  .object({ id: z.number().int().positive(), app: appName, target: z.number().int().positive() })
  .strict();

/** Mağaza uygulaması: derlenmez, özetiyle sabitlenmiş hazır imajdan açılır. */
export const packageInput = z
  .object({
    id: z.number().int().positive(),
    app: appName,
    image: imageRef.regex(/@sha256:[a-f0-9]{64}$/, "Mağaza imajı özetiyle sabitlenmiş olmalı."),
    version: z.string().max(40).regex(/^[A-Za-z0-9._-]+$/),
    port: z.number().int().min(1).max(65_535),
    health_path: releaseInput.shape.health_path,
    host: releaseInput.shape.host,
    env: containerInput.shape.env,
    /** Uygulamanın bütün verisi bu klasördedir. */
    data_path: containerInput.shape.volumes.unwrap().element.shape.path,
    memory_mb: containerInput.shape.memory_mb,
    cpus: containerInput.shape.cpus,
    /** Yalnız bu uygulamanın ağından ulaşılan veritabanı. Parolasını agent üretir, panele vermez. */
    database: z
      .object({
        image: imageRef.regex(/@sha256:[a-f0-9]{64}$/, "Mağaza imajı özetiyle sabitlenmiş olmalı."),
        path: containerInput.shape.volumes.unwrap().element.shape.path,
        env: containerInput.shape.env,
        /** Parolanın yazılacağı değişkenler: veritabanında ve uygulamada. */
        password_env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).min(1).max(4),
        app_password_env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        command: z.array(z.string().max(200)).max(20),
        test: z.string().min(1).max(500),
        stop: z
          .object({
            cmd: z.array(z.string().min(1).max(200)).min(1).max(20),
            password_env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
          })
          .strict()
          .optional(),
        memory_mb: containerInput.shape.memory_mb,
      })
      .strict()
      .nullable()
      .default(null),
    /** Verilirse yayındaki veri yerine bu yedekle açılır. */
    backup: z.string().regex(/^\d{1,15}$/).nullable().default(null),
    policy: policyInput.nullable().default(null),
  })
  .strict();
export type PackageInput = z.infer<typeof packageInput>;

export interface AppBackup {
  /** Alındığı an (ms); dosya adı da budur. */
  id: string;
  image: string;
  version: string;
  data_path: string;
  size_bytes: number;
  sha256: string;
  /** Yan veritabanı olan uygulamada; veri bu parolayla açılır. Tarayıcıya gitmez. */
  db_password?: string;
}
export const backupId = packageInput.shape.backup.unwrap().unwrap();
/** Panelin yedek arşivinden geri gelen veri; kimliği ve özeti arşivde yazar. */
export const importInput = z
  .object({
    id: backupId,
    image: z.string().max(300),
    version: z.string().max(80),
    data_path: packageInput.shape.data_path,
    size_bytes: z.coerce.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    db_password: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/).optional(),
  })
  .strict();

export type ReleaseStatus = "queued" | "cloning" | "pulling" | "copying" | "building" | "starting" | "checking" | "live" | "failed";
export interface Release {
  id: number;
  app: string;
  status: ReleaseStatus;
  error: string | null;
  commit: string | null;
  message: string | null;
  kind: string | null;
}
interface Kept {
  id: number;
  container: string;
  image: string;
  port: number;
  health_path: string;
  host: string;
  /** Yalnız mağaza uygulamasında: her sürümün kendi veri kopyası vardır. */
  data?: { volume: string; path: string; version: string; database?: Database };
  /** Yan servisleri olmadan açılamaz. */
  compose?: boolean;
}
/** Mağaza uygulamasının veritabanı; uygulamanın her sürümüyle birlikte kopyalanır ve geri döner. */
interface Database {
  container: string;
  image: string;
  volume: string;
  password: string;
  stop?: { cmd: string[]; password_env: string };
}
interface AppState {
  active: number;
  releases: Kept[];
  /** Yalnız Compose projesinde: web dışındaki servisler, başlatma sırasıyla. */
  services?: Record<string, Side>;
  /** Uygulama başka çalışma ortamına taşındı; bu kopya silinene veya geri dönülene kadar kapalı durur. */
  parked?: true;
}

/** Kullanıcıya gösterilecek, beklenen hata. */
class ReleaseError extends Error {}

const BUILDER = "sp-builder";
/** Müşterinin derleyicisi kendisinindir: önbellek (RUN --mount=type=cache dahil) hesaplar arasında paylaşılmaz. */
export const builderOf = (policy: Policy | null) => (policy ? `${BUILDER}-m${policy.owner}` : BUILDER);
const CUSTOMER_CACHE = "2GB";
/** Müşteri deposunun ve derlemesinin, disk hakkına ek olarak geçici kullanabileceği yer. */
const BUILD_SPARE = 3 * 1024 ** 3;
const SOURCE_LIMIT = 2 * 1024 ** 3;
const KEEP = 3;
const MAX_LOG = 2 * 1024 * 1024;
const BUILD_TIMEOUT = 20 * 60_000;
const HEALTH_TIMEOUT = 90_000;
// İlk açılışta veritabanını kuran hazır uygulamalar daha geç yanıt verir.
const PACKAGE_HEALTH_TIMEOUT = 240_000;
const KEEP_BACKUPS = 5;
// Açılmakta olan veritabanının kapatma komutunu kabul etmesi için.
const DB_READY_TIMEOUT = 45_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function hostMemoryMb(): Promise<{ total: number; available: number }> {
  const text = await fs.readFile("/proc/meminfo", "utf8");
  const read = (key: string) => Math.floor(Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0) / 1024);
  return { total: read("MemTotal"), available: read("MemAvailable") };
}

/** Değerleri günlükten gizler. Çok kısa değerler sıradan metni bozacağı için gizlenmez. */
export function masker(values: Array<string | null>): (text: string) => string {
  const secrets = values
    .flatMap((value) => (value ? value.split("\n") : []))
    .map((value) => value.trim())
    .filter((value) => value.length >= 6)
    .sort((a, b) => b.length - a.length);
  return (text) => secrets.reduce((result, secret) => result.replaceAll(secret, "***"), text);
}

/** Yayındaki uygulamalar ve kapılarının arkasındaki port. */
export async function liveApps(work: string): Promise<[string, number][]> {
  const state = JSON.parse(await fs.readFile(path.join(work, "apps.json"), "utf8").catch(() => "{}")) as Record<string, AppState>;
  return Object.entries(state).flatMap(([app, { active, releases }]) => {
    const current = releases.find((release) => release.id === active);
    return current ? [[app, current.port] as [string, number]] : [];
  });
}

export class Releases {
  private state: Record<string, AppState> = {};
  private readonly jobs = new Map<number, Release>();
  private chain: Promise<void> = Promise.resolve();
  private writing: Promise<void> = Promise.resolve();
  private waiting = 0;
  private readonly backingUp = new Set<string>();
  /** Compose projelerinde veri alanının dosyadaki adı -> sunucudaki adı. Uygulama silinince de durur. */
  private volumes: Record<string, Record<string, string>> = {};
  /** Müşteri uygulamalarının sınırları; `halted`: sınır aşıldığı için durduruldu. */
  private policies: Record<string, Policy & { halted?: string }> = {};
  /** Süren yayının derlemesinin en geç biteceği an; işler tek tek yapıldığı için tektir. */
  private buildEnds = 0;
  private measuredAt = 0;
  private lastFree = Number.MAX_SAFE_INTEGER;
  private measuring = false;

  constructor(
    private readonly docker: DockerClient,
    private readonly dockerHost: string,
    private readonly relay: Gate,
    private readonly work: string,
  ) {}

  private file(...parts: string[]) {
    return path.join(this.work, ...parts);
  }

  /** Süren ya da sırada bekleyen yayın var mı? Güncelleme bunun bitmesini bekler. */
  busy(): boolean {
    return this.waiting > 0 || [...this.jobs.values()].some((job) => job.status !== "live" && job.status !== "failed");
  }

  async start(): Promise<void> {
    for (const dir of ["releases", "logs", "src", "buildx", "backups", "archives"]) await fs.mkdir(this.file(dir), { recursive: true, mode: 0o700 });
    // Yarıda kalan işin kaynak kopyası.
    for (const name of await fs.readdir(this.file("src"))) await fs.rm(this.file("src", name), { recursive: true, force: true });
    const interrupted: Release[] = [];
    for (const name of await fs.readdir(this.file("releases"))) {
      // Yazılırken yarıda kalmış geçici dosya.
      if (!/^\d+\.json$/.test(name)) {
        await fs.rm(this.file("releases", name), { force: true });
        continue;
      }
      const release = JSON.parse(await fs.readFile(this.file("releases", name), "utf8")) as Release;
      this.jobs.set(release.id, release);
      if (release.status !== "live" && release.status !== "failed") {
        await this.update(release, { status: "failed", error: "Uygulama servisi yeniden başladığı için yarıda kaldı." });
        interrupted.push(release);
      }
    }
    const read = async <T>(name: string, empty: T): Promise<T> => {
      try {
        return JSON.parse(await fs.readFile(this.file(name), "utf8")) as T;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        return empty;
      }
    };
    this.state = await read("apps.json", {});
    this.volumes = await read("volumes.json", {});
    this.policies = await read("policies.json", {});
    for (const release of interrupted) await this.recover(release.app, release.id).catch(() => {});
    // Yedek alınırken kapanan agent uygulamayı durmuş bırakmasın.
    for (const app of await fs.readdir(this.file("backups"))) {
      const mark = this.file("backups", app, ".stopped");
      if (await fs.stat(mark).then(() => true, () => false)) {
        await this.startAll(app).then(() => fs.rm(mark, { force: true })).catch(() => {});
      }
    }
    for (const [app, { active, releases }] of Object.entries(this.state)) {
      const current = releases.find((release) => release.id === active);
      if (current) await this.relay.set(app, current.port);
    }
  }

  /** Yarıda kalan yayının konteynerlerini kaldırır, onun durdurduğu sürümü yeniden açar. */
  private async recover(app: string, id: number) {
    const state = this.state[app];
    const known = new Set([...(state?.releases ?? []).map((item) => item.container), ...Object.values(state?.services ?? {}).map((item) => item.container)]);
    const filters = encodeURIComponent(JSON.stringify({ label: [`studio-panel.app=${app}`] }));
    for (const item of await this.docker.json<Array<{ Id: string; Names: string[] }>>("GET", `/containers/json?all=true&filters=${filters}`)) {
      if (!known.has(item.Id) && item.Names.some((name) => name.endsWith(`-${id}`))) await this.docker.raw("DELETE", `/containers/${item.Id}?force=1&v=0`);
    }
    await this.startAll(app);
  }

  /** Yayındaki sürümün konteynerleri, başlatma sırasıyla: önce yan servisler, sonra web. */
  private running(app: string): string[] {
    const state = this.state[app];
    const active = state?.releases.find((release) => release.id === state.active);
    return active ? [...Object.values(state.services ?? {}).map((item) => item.container), ...containersOf(active)] : [];
  }
  private activeDatabase(app: string): Database | undefined {
    const state = this.state[app];
    return state?.releases.find((release) => release.id === state.active)?.data?.database;
  }
  private async startContainer(container: string, database?: Database) {
    await this.docker.raw("POST", `/containers/${container}/start`);
    if (database?.container === container && database.stop) {
      await this.docker.raw("POST", `/containers/${container}/update`, { body: { RestartPolicy: { Name: "unless-stopped" } } }).catch(() => {});
    }
  }
  /**
   * Ubuntu 24.04'te sunucudaki /usr/sbin/mysqld AppArmor profili rootless
   * Docker'dan gelen SIGTERM/SIGKILL sinyallerini engeller. İçten temiz kapatma
   * komutu tanımlıysa RestartPolicy geçici kapatılıp komutla durdurulur.
   * Yeni açılan veritabanı komutu bağlantı kabul edene kadar reddeder; o süre beklenir.
   */
  private async stopContainer(container: string, database?: Database, timeoutSec = 30) {
    if (database?.container === container && database.stop) {
      const info = await this.docker.json<{ State?: { Running?: boolean } }>("GET", `/containers/${container}/json`).catch(() => null);
      if (info && !info.State?.Running) return;
      await this.docker.raw("POST", `/containers/${container}/update`, { body: { RestartPolicy: { Name: "no" } } }).catch(() => {});
      const wait = this.docker.raw("POST", `/containers/${container}/wait`, { timeoutMs: DB_READY_TIMEOUT + (timeoutSec + 15) * 1000 });
      wait.catch(() => {});
      try {
        const until = Date.now() + DB_READY_TIMEOUT;
        let exitCode = await this.runStop(container, database.stop, database.password);
        while (exitCode !== 0 && exitCode !== null && Date.now() < until) {
          await sleep(1000);
          exitCode = await this.runStop(container, database.stop, database.password);
        }
        if (exitCode === 0) {
          await wait;
          return;
        }
      } catch {
        // Veritabanı henüz açılmadıysa veya exec yanıt vermediyse standart stop denenir.
      }
    }
    await this.docker.raw("POST", `/containers/${container}/stop?t=${timeoutSec}`, { timeoutMs: (timeoutSec + 30) * 1000 });
  }
  /** Kapatma komutunun çıkış kodu; komut 15 saniyede bitmezse null. */
  private async runStop(container: string, stop: NonNullable<Database["stop"]>, password: string): Promise<number | null> {
    const { Id } = await this.docker.json<{ Id: string }>("POST", `/containers/${container}/exec`, {
      body: { Cmd: stop.cmd, Env: [`${stop.password_env}=${password}`], AttachStdout: false, AttachStderr: false },
    });
    await this.docker.raw("POST", `/exec/${Id}/start`, { body: { Detach: true, Tty: false }, timeoutMs: 15_000 });
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const status = await this.docker.json<{ Running: boolean; ExitCode: number }>("GET", `/exec/${Id}/json`);
      if (!status.Running) return status.ExitCode;
      await sleep(200);
    }
    return null;
  }
  private async startAll(app: string) {
    // Diski doldurduğu için durdurulan uygulama yedekten veya yarım işten sonra kendiliğinden açılmaz.
    if (this.policies[app]?.halted || this.state[app]?.parked) return;
    const database = this.activeDatabase(app);
    for (const container of this.running(app)) await this.startContainer(container, database);
  }
  private async stopAll(app: string) {
    const database = this.activeDatabase(app);
    for (const container of this.running(app).reverse()) await this.stopContainer(container, database, 30);
  }

  /** Uygulamayı kapatır ve kapalı tutar (`parked`) ya da yeniden açar. Veri ve sürümler yerinde kalır. */
  async park(app: string, parked: boolean): Promise<void> {
    const state = this.state[app];
    if (!state) throw new DockerError(404, "Uygulama bu ortamda yayında değil.");
    if ([...this.jobs.values()].some((job) => job.app === app && job.status !== "live" && job.status !== "failed")) {
      throw new DockerError(409, "Yayınlama sürerken uygulama taşınamaz.");
    }
    if (parked) state.parked = true;
    else delete state.parked;
    await this.write("apps.json", this.state);
    if (parked) await this.stopAll(app);
    else await this.startAll(app);
  }

  /** Sırayla yazar: bir uygulama silinirken diğeri yayınlanabilir, ikisi de aynı dosyayı değiştirir. */
  private write(name: string, value: unknown): Promise<void> {
    const target = this.file(name);
    const done = this.writing.then(async () => {
      await fs.writeFile(`${target}.new`, JSON.stringify(value), { mode: 0o600 });
      await fs.rename(`${target}.new`, target);
    });
    this.writing = done.catch(() => {});
    return done;
  }
  private async update(release: Release, change: Partial<Release>) {
    Object.assign(release, change);
    await this.write(`releases/${release.id}.json`, release);
  }

  get(id: number): Release | null {
    return this.jobs.get(id) ?? null;
  }
  async log(id: number): Promise<string[]> {
    try {
      return (await fs.readFile(this.file("logs", `${id}.log`), "utf8")).split("\n").filter(Boolean).slice(-2000);
    } catch {
      return [];
    }
  }
  apps() {
    return Object.entries(this.state).map(([name, { active, releases }]) => ({
      name,
      halted: this.policies[name]?.halted ?? null,
      parked: this.state[name].parked ?? false,
      active,
      container: releases.find((release) => release.id === active)?.container ?? null,
      releases: releases.map((release) => release.id),
      version: releases.find((release) => release.id === active)?.data?.version ?? null,
      services: Object.entries({
        ...this.state[name].services,
        ...(releases.find((release) => release.id === active)?.data?.database && { [DATABASE]: releases.find((release) => release.id === active)!.data!.database! }),
      }).map(([service, { container }]) => ({ name: service, container })),
      has_volumes: Boolean(releases.find((release) => release.id === active)?.compose) && Object.keys(this.volumes[name] ?? {}).length > 0,
    }));
  }

  /** Uygulama başına imaj, kalıcı veri ve yedek alanı (bayt). Ortak imaj katmanı kimseye yazılmaz. */
  async disk(): Promise<Record<string, { images: number; volumes: number; backups: number }>> {
    const usage = await this.docker.json<{
      Images: Array<{ RepoTags: string[] | null; Size: number; SharedSize: number }> | null;
      Volumes: Array<{ Name: string; UsageData?: { Size: number } | null }> | null;
    }>("GET", "/system/df?type=image&type=volume", { timeoutMs: 55_000 });
    const result: Record<string, { images: number; volumes: number; backups: number }> = {};
    for (const app of Object.keys(this.state)) {
      const images = (usage.Images ?? []).filter((image) => image.RepoTags?.some((tag) => tag.startsWith(`sp-app/${app}:`)));
      const volumes = (usage.Volumes ?? []).filter(({ Name }) => Name.startsWith(volumePrefix(app)) || Name === dataVolume(app));
      result[app] = {
        images: images.reduce((sum, image) => sum + Math.max(0, image.Size - Math.max(0, image.SharedSize)), 0),
        volumes: volumes.reduce((sum, volume) => sum + Math.max(0, volume.UsageData?.Size ?? 0), 0),
        backups: (await this.backups(app)).reduce((sum, backup) => sum + backup.size_bytes, 0),
      };
    }
    return result;
  }

  /** İşler tek tek yapılır: iki build aynı anda sunucuyu yavaşlatmasın. */
  private async enqueue(id: number, app: string, run: (release: Release, log: Log) => Promise<void>, mask = masker([])) {
    if (this.jobs.has(id)) throw new DockerError(409, "Bu yayınlama zaten kayıtlı.");
    if ([...this.jobs.values()].some((job) => job.app === app && job.status !== "live" && job.status !== "failed")) {
      throw new DockerError(409, "Bu uygulamanın süren bir yayınlaması var.");
    }
    if (this.waiting >= 10) throw new DockerError(409, "Sırada çok fazla yayınlama var. Biri bitince yeniden deneyin.");
    const release: Release = { id, app, status: "queued", error: null, commit: null, message: null, kind: null };
    this.jobs.set(id, release);
    await this.update(release, {});
    this.waiting++;
    this.chain = this.chain.then(async () => {
      const log = new Log(this.file("logs", `${id}.log`), mask);
      try {
        await run(release, log);
      } catch (err) {
        const known = err instanceof ReleaseError || err instanceof DetectError || err instanceof DockerError;
        const text = mask(known ? err.message : `Beklenmeyen hata: ${(err as Error).message}`).slice(0, 500);
        log.add(`HATA: ${text}`);
        await this.update(release, { status: "failed", error: text }).catch(() => {});
      } finally {
        this.waiting--;
        await log.flush();
      }
    });
    return release;
  }

  deploy(input: ReleaseInput): Promise<Release> {
    const mask = masker([input.token, input.nuget_config, ...Object.values(input.env)]);
    return this.enqueue(input.id, input.app, (release, log) => this.runDeploy(input, release, log), mask);
  }

  private async runDeploy(input: ReleaseInput, release: Release, log: Log) {
    const source = this.file("src", String(input.id));
    const image = `sp-app/${input.app}:${input.id}`;
    let container: string | null = null;
    try {
      await this.requireRoom();
      await this.setPolicy(input.app, input.policy);
      await this.update(release, { status: "cloning" });
      const { commit, message, root } =
        input.source_type === "git"
          ? await this.fetchSource(
              { repo: input.repo, branch: input.branch, commit: input.commit, root: input.root, token: input.token, project_path: input.project_path },
              source,
              log,
              input.policy !== null,
            )
          : await this.fetchArchive(input.archive_id!, input.root, source, log, input.source_type);
      await this.update(release, { commit, message });
      this.buildEnds = Date.now() + (input.policy ? input.policy.build_minutes * 60_000 : BUILD_TIMEOUT);

      const plan = await planFor(input, root);
      await this.update(release, { status: "building", kind: plan.kind });
      if (plan.kind === "compose") return await this.runCompose(input, release, root, log);
      log.add(`Proje türü: ${plan.kind}, port: ${plan.port}${plan.runtime_version ? `, sürüm: ${plan.runtime_version}` : ""}`);
      if (plan.eol_warning) log.add(`UYARI: ${plan.eol_warning}`);
      await this.build(input, plan, root, image, log);

      await this.update(release, { status: "starting" });
      const port = await this.freePort();
      container = await this.run(input, plan, image, port, log);
      await this.update(release, { status: "checking" });
      const kept: Kept = { id: input.id, container, image, port, health_path: input.health_path, host: input.host };
      await this.waitHealthy(kept, log);
      const left = Object.values(this.state[input.app]?.services ?? {});
      await this.activate(input.app, kept, log, null);
      await this.dropSides(left);
      await this.update(release, { status: "live" });
      log.add("Yeni sürüm yayında.");
    } catch (err) {
      // Trafik değişmedi; yalnız başarısız sürümün parçaları kaldırılır.
      if (container) await this.docker.raw("DELETE", `/containers/${container}?force=1`).catch(() => {});
      await this.docker.raw("DELETE", `/images/${encodeURIComponent(image)}`).catch(() => {});
      throw err;
    } finally {
      await fs.rm(source, { recursive: true, force: true });
    }
  }

  /**
   * Web servisi öteki uygulamalar gibi yenilenir: yenisi sağlıklı olana kadar
   * eskisi yayındadır. Yan servis yalnız tanımı değiştiyse yenilenir; verisi
   * kopyalanır, eskisi durdurulup saklanır ve yayın bozulursa geri açılır.
   */
  private async runCompose(input: ReleaseInput, release: Release, root: string, log: Log) {
    const { app, id } = input;
    if (input.volumes.length) throw new ReleaseError("Compose projesinde kalıcı klasör ayarı kullanılmaz; veri alanlarını dosyanın volumes bölümünde tanımlayın.");
    const plan = await readCompose(root, input.compose, input.env, input.port);
    const all = [...plan.others, plan.web];
    log.add(`Servisler: ${all.map((service) => service.name).join(", ")}. Alan adına bağlanan: ${plan.web.name}, port: ${plan.port}`);
    await this.requireRoom(Math.max(1100, all.length * 200));
    const share = input.policy ? shareLimits(all, input.memory_mb, input.cpus) : () => ({ memory_mb: input.memory_mb, cpus: input.cpus });

    const current = this.state[app]?.services ?? {};
    const services: Record<string, Side> = {};
    const map: Record<string, string> = { ...this.volumes[app] };
    for (const { name } of all.flatMap((service) => service.volumes)) map[name] ??= volumePrefix(app) + name;
    const usedOnce = (name: string) => all.filter((service) => service.volumes.some((volume) => volume.name === name)).length === 1;
    const undo: Array<() => Promise<unknown>> = [];
    const old: Side[] = [];
    try {
      const images = await this.composeImages(input, all, root, log, undo);
      await this.update(release, { status: "starting" });
      await this.ensureNetwork(app);
      if (input.backup) await this.restoreVolumes(app, input.backup, images.get(plan.web)!.image, map, undo, log);

      for (const service of plan.others) {
        const { image, key } = images.get(service)!;
        const { depends_on: _order, ports: _ports, ...definition } = service;
        const hash = createHash("sha256").update(JSON.stringify([definition, key, share(service).memory_mb, share(service).cpus])).digest("hex");
        const before = Object.hasOwn(current, service.name) ? current[service.name] : undefined;
        if (before?.hash === hash) {
          await this.docker.raw("POST", `/containers/${before.container}/start`);
          await this.waitReady(before.container, service, log);
          services[service.name] = before;
          log.add(`${service.name}: değişmedi, çalışmaya devam ediyor`);
          continue;
        }
        if (before) {
          log.add(`${service.name}: ayarı değişti, yenileniyor`);
          undo.push(() => this.docker.raw("POST", `/containers/${before.container}/start`));
          await this.docker.raw("POST", `/containers/${before.container}/stop?t=30`, { timeoutMs: 60_000 });
          for (const { name } of service.volumes.filter((volume) => usedOnce(volume.name))) {
            const copy = `${volumePrefix(app)}${name}.${id}`;
            undo.push(() => this.docker.raw("DELETE", `/volumes/${copy}`));
            await copyVolume(this.docker, app, image, name, map[name], copy);
            map[name] = copy;
          }
          old.push(before);
        }
        const container = await createService(this.docker, {
          app, service, name: `${app}_${service.name}-${id}`, image, volumes: map, ...share(service),
        });
        undo.push(() => this.docker.raw("DELETE", `/containers/${container}?force=1&v=1`));
        await this.docker.raw("POST", `/containers/${container}/start`);
        if (service.job) {
          await this.waitJob(container, service.name, log);
          await this.docker.raw("DELETE", `/containers/${container}?force=1&v=1`);
          continue;
        }
        await this.waitReady(container, service, log);
        services[service.name] = { container, image, hash };
        log.add(`${service.name}: çalışıyor`);
      }

      const { image } = images.get(plan.web)!;
      const port = await this.freePort();
      const container = await createService(this.docker, {
        app, service: { ...plan.web, env: { PORT: String(plan.port), ...plan.web.env } }, name: `${app}-${id}`, image, volumes: map,
        ...share(plan.web), web: { port: plan.port, hostPort: port },
      });
      undo.push(() => this.docker.raw("DELETE", `/containers/${container}?force=1&v=1`));
      await this.docker.raw("POST", `/containers/${container}/start`);
      await this.update(release, { status: "checking" });
      const kept: Kept = { id, container, image, port, health_path: input.health_path, host: input.host, compose: true };
      // Veritabanı hazır olmadan açılan web servisi birkaç kez kapanıp yeniden deneyebilir.
      await this.waitHealthy(kept, log, PACKAGE_HEALTH_TIMEOUT, 5);
      this.volumes[app] = map;
      await this.write("volumes.json", this.volumes);
      // Bundan sonra yeni servisler kayıtlıdır; geri alma onları silmemeli.
      undo.length = 0;
      await this.activate(app, kept, log, services);
    } catch (err) {
      for (const step of undo.reverse()) await step().catch(() => {});
      if (old.length) log.add("Yenilenen servisler önceki hâllerine döndürüldü.");
      throw err;
    }
    old.push(...Object.entries(current).filter(([name]) => !Object.hasOwn(services, name)).map(([, side]) => side));
    await this.dropSides(old);
    await this.pruneCopies(app, map).catch(() => {});
    await this.update(release, { status: "live" });
    log.add("Yeni sürüm yayında.");
  }

  private async dropSides(sides: Side[]) {
    for (const side of sides) {
      await this.docker.raw("DELETE", `/containers/${side.container}?force=1&v=0`).catch(() => {});
      // Başka bir konteynerin kullandığı imajı Docker silmez.
      await this.docker.raw("DELETE", `/images/${encodeURIComponent(side.image)}`).catch(() => {});
    }
  }

  /** Aynı kaynağı kullanan servisler bir kez derlenir. `key`: imaj değişti mi sorusunun yanıtı. */
  private async composeImages(input: ReleaseInput, all: ComposeService[], root: string, log: Log, undo: Array<() => Promise<unknown>>) {
    const result = new Map<ComposeService, { image: string; key: string }>();
    const built = new Map<string, { image: string; key: string }>();
    for (const service of all) {
      if (service.build) {
        const same = JSON.stringify(service.build);
        let found = built.get(same);
        if (!found) {
          const image = `sp-app/${input.app}:${input.id}-${service.name}`;
          log.add(`${service.name}: derleniyor`);
          undo.push(() => this.docker.raw("DELETE", `/images/${encodeURIComponent(image)}`));
          await this.build(input, "dockerfile", root, image, log, service.build);
          found = { image, key: (await this.docker.json<{ Id: string }>("GET", `/images/${encodeURIComponent(image)}/json`)).Id };
          built.set(same, found);
        }
        result.set(service, found);
        continue;
      }
      const image = /[:@][^/]+$/.test(service.image!) ? service.image! : `${service.image}:latest`;
      if (!(await this.docker.raw("GET", `/images/${encodeURIComponent(image)}/json`).then(() => true, () => false))) {
        log.add(`İndiriliyor: ${image}`);
        await this.pull(image);
      }
      result.set(service, { image, key: image });
    }
    return result;
  }

  private async restoreVolumes(app: string, backup: string, image: string, map: Record<string, string>, undo: Array<() => Promise<unknown>>, log: Log) {
    const { file, meta } = await this.checkedBackup(app, backup);
    if (meta.data_path !== DATA_ROOT) throw new ReleaseError("Yedek bu uygulamaya uymuyor.");
    if (this.state[app] || (await appVolumes(this.docker, app)).length) throw new ReleaseError("Uygulamanın eski verisi sunucuda duruyor; yedek üzerine yazılmadı.");
    log.add(`Veri yedekten yükleniyor: ${new Date(Number(meta.id)).toISOString()}`);
    for (const volume of Object.values(map)) undo.push(() => this.docker.raw("DELETE", `/volumes/${volume}`));
    await withVolumes(this.docker, app, image, map, (container) => writeData(this.docker, container, createReadStream(file).pipe(createGunzip())));
  }

  /** Bir önceki veri kopyası elle geri dönüş için durur, daha eskileri silinir. */
  private async pruneCopies(app: string, map: Record<string, string>) {
    const names = await appVolumes(this.docker, app);
    const age = (name: string) => Number(/\.(\d+)$/.exec(name)?.[1] ?? 0);
    for (const [key, current] of Object.entries(map)) {
      const base = volumePrefix(app) + key;
      const older = names.filter((name) => name !== current && (name === base || name.startsWith(`${base}.`))).sort((a, b) => age(b) - age(a));
      for (const name of older.slice(1)) await this.docker.raw("DELETE", `/volumes/${name}`).catch(() => {});
    }
  }

  private async waitReady(container: string, service: ComposeService, log: Log) {
    const end = Date.now() + PACKAGE_HEALTH_TIMEOUT;
    let steady = 0;
    while (Date.now() < end) {
      const { State } = await this.docker.json<{ State: { Running: boolean; Restarting: boolean; ExitCode: number; Health?: { Status: string } } }>("GET", `/containers/${container}/json`);
      if (!State.Running || State.Restarting) {
        await this.appLog(container, log);
        throw new ReleaseError(`${service.name} servisi açıldıktan sonra kapandı (kod ${State.ExitCode}). Nedeni günlüğün sonunda yazar.`);
      }
      if (State.Health ? State.Health.Status === "healthy" : ++steady >= 3) return;
      await sleep(1000);
    }
    await this.appLog(container, log);
    throw new ReleaseError(`${service.name} servisi hazır olmadı. Nedeni günlüğün sonunda yazar.`);
  }

  private async waitJob(container: string, name: string, log: Log) {
    const { StatusCode } = await this.docker.json<{ StatusCode: number }>("POST", `/containers/${container}/wait`, { timeoutMs: BUILD_TIMEOUT });
    await this.appLog(container, log, name);
    if (StatusCode !== 0) throw new ReleaseError(`${name} işi başarısız oldu (kod ${StatusCode}). Nedeni günlüğün sonunda yazar.`);
    log.add(`${name}: tamamlandı`);
  }

  rollback({ id, app, target }: z.infer<typeof rollbackInput>): Promise<Release> {
    const kept = this.state[app]?.releases.find((release) => release.id === target);
    if (!kept) throw new DockerError(404, "Bu sürüm artık sunucuda yok.");
    if (this.state[app].active === target) throw new DockerError(409, "Bu sürüm zaten yayında.");
    if (kept.compose && !this.state[app].services) throw new DockerError(409, "Bu Compose sürümünün yan servisleri kaldırılmış. Eski commit'i yeniden yayınlayın.");
    return this.enqueue(id, app, async (release, log) => {
      const previous = this.jobs.get(target);
      await this.update(release, { status: "starting", commit: previous?.commit, message: previous?.message, kind: previous?.kind });
      log.add(`${target} numaralı sürüm yeniden açılıyor`);
      // İki veritabanı aynı adı taşır; uygulama yanlışına bağlanmasın diye birlikte çalışmazlar.
      const alone = Boolean(kept.data?.database);
      try {
        if (alone) await this.stopAll(app);
        for (const container of containersOf(kept)) await this.startContainer(container, kept.data?.database);
        await this.update(release, { status: "checking" });
        await this.waitHealthy(kept, log, alone ? PACKAGE_HEALTH_TIMEOUT : HEALTH_TIMEOUT, alone ? 5 : 0);
      } catch (err) {
        for (const container of containersOf(kept).reverse()) {
          await this.stopContainer(container, kept.data?.database, 10).catch(() => {});
        }
        if (alone) await this.startAll(app);
        throw err;
      }
      await this.activate(app, kept, log);
      await this.update(release, { status: "live" });
      log.add("Önceki sürüm yayında.");
    });
  }

  async deployPackage(input: PackageInput): Promise<Release> {
    const active = this.state[input.app]?.releases.find((item) => item.id === this.state[input.app].active);
    // Taşınan veri kendi parolasıyla açılır; yalnız ilk kurulumda yenisi üretilir.
    const known = input.backup ? (await this.backups(input.app)).find((item) => item.id === input.backup)?.db_password : active?.data?.database?.password;
    const password = known ?? randomBytes(24).toString("base64url");
    return this.enqueue(input.id, input.app, (release, log) => this.runPackage(input, password, release, log), masker([...Object.values(input.env), password]));
  }

  /**
   * Yeni sürüm verinin kopyasıyla açılır, eski sürüm ve verisi olduğu gibi
   * durur: güncelleme bozulursa eskisi yeniden başlatılır. Kopya tutarlı olsun
   * diye uygulama kopyalama sırasında kapalıdır.
   */
  private async runPackage(input: PackageInput, password: string, release: Release, log: Log) {
    await this.setPolicy(input.app, input.policy);
    const current = this.state[input.app]?.releases.find((item) => item.id === this.state[input.app].active);
    if (current && !current.data) throw new ReleaseError("Bu ad başka türde bir uygulamaya ait.");
    // Yedek bitince uygulamayı yeniden açar; aynı anda iki sürüm çalışmasın.
    if (this.backingUp.has(input.app)) throw new ReleaseError("Bu uygulamanın yedeği alınıyor. Bitince yeniden deneyin.");
    const side = input.database;
    if (current && Boolean(current.data!.database) !== Boolean(side)) throw new ReleaseError("Bu ad başka türde bir uygulamaya ait.");
    await this.requireRoom(Math.min(input.memory_mb + (side?.memory_mb ?? 0), 1536), side ? 5 : 3);
    // Etiket yalnız okunur kalsın diye saklanır; indirme özetle yapılır.
    const image = input.image.replace(/:[^/@]+@/, "@");
    await this.update(release, { status: "pulling", kind: "package", message: input.version });
    log.add(`İndiriliyor: ${input.image}`);
    await this.pull(image);
    const sideImage = side && side.image.replace(/:[^/@]+@/, "@");
    if (side && sideImage) {
      log.add(`İndiriliyor: ${side.image}`);
      await this.pull(sideImage);
    }

    const volume = `${NAME_PREFIX}${input.app}-veri-${input.id}`;
    let container: string | null = null;
    let database: Database | null = null;
    let stopped = false;
    try {
      const port = await this.freePort();
      const env = side ? { ...input.env, [side.app_password_env]: password } : input.env;
      container = await this.create({ ...input, env }, input.port, image, port, [{ name: volume.slice(NAME_PREFIX.length), path: input.data_path }]);
      const service = side && databaseService(side, password);
      if (service && sideImage) {
        const target = `${volumePrefix(input.app)}${DATABASE}.${input.id}`;
        database = {
          container: await createService(this.docker, {
            app: input.app, service, name: `${input.app}_${DATABASE}-${input.id}`, image: sideImage, volumes: { [DATABASE]: target },
            memory_mb: service.memory_mb!, cpus: input.cpus,
          }),
          image: sideImage, volume: target, password,
          ...(side.stop && { stop: side.stop }),
        };
      }
      const volumes: Record<string, string> = database ? { veri: volume, [DATABASE]: database.volume } : {};
      if (input.backup) {
        await this.update(release, { status: "copying" });
        const { file, meta } = await this.checkedBackup(input.app, input.backup);
        if (meta.data_path !== (database ? DATA_ROOT : input.data_path)) throw new ReleaseError("Yedek bu uygulamaya uymuyor.");
        log.add(`Yedekten yükleniyor: ${new Date(Number(meta.id)).toISOString()}`);
        const data = createReadStream(file).pipe(createGunzip());
        if (database) await withVolumes(this.docker, input.app, image, volumes, (helper) => writeData(this.docker, helper, data));
        else await this.putData(container, input.data_path, data);
      }
      if (current) {
        await this.update(release, { status: "copying" });
        stopped = true;
        await this.stopAll(input.app);
        if (!input.backup) {
          log.add("Uygulama durduruldu, verisi yeni sürüme kopyalanıyor.");
          if (database) await copyVolume(this.docker, input.app, sideImage!, DATABASE, current.data!.database!.volume, database.volume);
          await this.putData(container, input.data_path, await this.docker.archive("GET", archivePath(current.container, current.data!.path)));
        }
      }
      await this.update(release, { status: "starting" });
      if (database && service) {
        await this.docker.raw("POST", `/containers/${database.container}/start`);
        await this.waitReady(database.container, service, log);
        log.add("Veritabanı hazır.");
      }
      await this.docker.raw("POST", `/containers/${container}/start`);
      await this.update(release, { status: "checking" });
      const kept: Kept = {
        id: input.id, container, image, port, health_path: input.health_path, host: input.host,
        data: { volume, path: input.data_path, version: input.version, ...(database && { database }) },
      };
      await this.waitHealthy(kept, log, PACKAGE_HEALTH_TIMEOUT);
      await this.activate(input.app, kept, log);
      await this.update(release, { status: "live" });
      log.add(`${input.version} sürümü yayında.`);
    } catch (err) {
      if (container) await this.docker.raw("DELETE", `/containers/${container}?force=1`).catch(() => {});
      await this.docker.raw("DELETE", `/volumes/${volume}`).catch(() => {});
      if (side) {
        if (database) {
          await this.stopContainer(database.container, database, 15).catch(() => {});
          await this.docker.raw("DELETE", `/containers/${database.container}?force=1`).catch(() => {});
        }
        await this.docker.raw("DELETE", `/volumes/${volumePrefix(input.app)}${DATABASE}.${input.id}`).catch(() => {});
      }
      if (current && stopped) {
        await this.startAll(input.app);
        log.add("Önceki sürüm kendi verisiyle yeniden başlatıldı.");
      }
      throw err;
    }
  }

  private async pull(image: string) {
    const output = await this.docker.raw("POST", `/images/create?fromImage=${encodeURIComponent(image)}`, { timeoutMs: 1_800_000 });
    // İndirme hatası 200 yanıtının içinde, son satırda gelir.
    const failed = /"error":"((?:[^"\\]|\\.)*)"/.exec(output.toString("utf8"));
    if (failed) throw new ReleaseError(`İmaj indirilemedi: ${failed[1].slice(0, 300)}`);
  }

  /** Tar akışının ilk klasörü verinin klasör adıdır; bu yüzden üst klasöre açılır. */
  private async putData(container: string, dataPath: string, source: NodeJS.ReadableStream) {
    const response = await this.docker.archive(
      "PUT",
      `/containers/${container}/archive?copyUIDGID=1&path=${encodeURIComponent(path.posix.dirname(dataPath))}`,
      source as import("node:stream").Readable,
    );
    response.resume();
  }

  /** Uygulamanın kalıcı klasörü. Depodan yayınlananda bağlı veri alanından okunur. */
  private async dataOf(app: string, active: Kept | undefined): Promise<{ path: string; version: string; volumes?: Record<string, string> } | null> {
    if (!active) return null;
    if (active.data?.database) {
      return { path: DATA_ROOT, version: active.data.version, volumes: { veri: active.data.volume, [DATABASE]: active.data.database.volume } };
    }
    if (active.data) return active.data;
    const version = this.jobs.get(active.id)?.commit?.slice(0, 7) ?? String(active.id);
    const volumes = this.volumes[app] ?? {};
    if (active.compose) return Object.keys(volumes).length ? { path: DATA_ROOT, version, volumes } : null;
    const { Mounts } = await this.docker.json<{ Mounts: Array<{ Name?: string; Destination: string }> | null }>("GET", `/containers/${active.container}/json`);
    const mount = (Mounts ?? []).find((item) => item.Name === dataVolume(app));
    return mount ? { path: mount.Destination, version } : null;
  }

  /**
   * Yedeğin adı alındığı andır. Uygulama kopyalama süresince durur.
   * `temporary`: panel kopyayı kendi arşivine alıp siler; saklanan yedekler eskimez.
   */
  async backup(app: string, { restart = true, temporary = false } = {}): Promise<AppBackup> {
    const active = this.state[app]?.releases.find((release) => release.id === this.state[app].active);
    const data = await this.dataOf(app, active);
    if (!active || !data) throw new DockerError(404, "Bu uygulamanın yedeklenecek verisi yok.");
    if ([...this.jobs.values()].some((job) => job.app === app && job.status !== "live" && job.status !== "failed")) {
      throw new DockerError(409, "Yayınlama sürerken yedek alınamaz.");
    }
    if (this.backingUp.has(app)) throw new DockerError(409, "Bu uygulamanın yedeği zaten alınıyor.");
    this.backingUp.add(app);
    const id = String(Date.now());
    const file = this.file("backups", app, `${id}.tar.gz`);
    const mark = this.file("backups", app, ".stopped");
    try {
      await this.requireRoom(0, 3).catch((err: Error) => {
        throw new DockerError(507, err.message);
      });
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await fs.writeFile(mark, "", { mode: 0o600 });
      const save = (source: NodeJS.ReadableStream) => pipeline(source, createGzip({ level: 5 }), createWriteStream(`${file}.new`, { mode: 0o600 }));
      try {
        await this.stopAll(app);
        if (data.volumes) await withVolumes(this.docker, app, active.image, data.volumes, async (all) => save(await readData(this.docker, all)));
        else await save(await this.docker.archive("GET", archivePath(active.container, data.path)));
      } finally {
        // Kaldırma sırasında da başarısız yedekten sonra uygulama açık kalmalı.
        if (restart) await this.startAll(app);
      }
      const meta: AppBackup = {
        id, image: active.image, version: data.version, data_path: data.path,
        size_bytes: (await fs.stat(`${file}.new`)).size, sha256: await digest(`${file}.new`),
        ...(active.data?.database && { db_password: active.data.database.password }),
      };
      await fs.rename(`${file}.new`, file);
      await this.write(`backups/${app}/${id}.json`, meta);
      if (!temporary) for (const old of (await this.backups(app)).slice(KEEP_BACKUPS)) await this.deleteBackup(app, old.id);
      return meta;
    } catch (err) {
      await fs.rm(`${file}.new`, { force: true });
      if (!restart) await this.startAll(app).catch(() => {});
      throw err;
    } finally {
      await fs.rm(mark, { force: true });
      this.backingUp.delete(app);
    }
  }

  async backups(app: string): Promise<AppBackup[]> {
    const names = await fs.readdir(this.file("backups", app)).catch(() => [] as string[]);
    const list = await Promise.all(
      names.filter((name) => name.endsWith(".json")).map(async (name) => JSON.parse(await fs.readFile(this.file("backups", app, name), "utf8")) as AppBackup),
    );
    return list.sort((a, b) => Number(b.id) - Number(a.id));
  }

  /** Bozulmuş yedek, yayındaki uygulamaya dokunulmadan reddedilir. */
  async checkedBackup(app: string, id: string): Promise<{ file: string; meta: AppBackup }> {
    const meta = (await this.backups(app)).find((item) => item.id === id);
    if (!meta) throw new DockerError(404, "Yedek bulunamadı.");
    const file = this.file("backups", app, `${id}.tar.gz`);
    if ((await digest(file).catch(() => "")) !== meta.sha256) throw new DockerError(409, "Yedek dosyası bozulmuş; geri yüklenmedi.");
    return { file, meta };
  }

  /** Yedeği dışarıdan alır. Boyutu veya özeti tutmayan dosya kaydedilmez. */
  async importBackup(app: string, meta: AppBackup, source: NodeJS.ReadableStream): Promise<AppBackup> {
    if (this.state[app]) throw new DockerError(409, "Bu adla çalışan bir uygulama var.");
    if (await this.docker.raw("GET", `/volumes/${dataVolume(app)}`).then(() => true, (err: DockerError) => { if (err.status === 404) return false; throw err; })) {
      throw new DockerError(409, `Bu uygulamanın eski verisi sunucuda duruyor (${dataVolume(app)}). Yedeği açmak için önce o veri alanını Docker sayfasından silin.`);
    }
    if (meta.data_path === DATA_ROOT && (await appVolumes(this.docker, app)).length) {
      throw new DockerError(409, `Bu uygulamanın eski verisi sunucuda duruyor (${volumePrefix(app)}…). Yedeği açmak için önce o veri alanlarını Docker sayfasından silin.`);
    }
    await this.requireRoom(0, 3 + Math.ceil((meta.size_bytes * 3) / 1024 ** 3)).catch((err: Error) => {
      throw new DockerError(507, err.message);
    });
    const file = this.file("backups", app, `${meta.id}.tar.gz`);
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      let size = 0;
      const hash = createHash("sha256");
      await pipeline(
        source,
        async function* (parts: AsyncIterable<string | Buffer>) {
          for await (const item of parts) {
            const part = Buffer.from(item as Buffer);
            size += part.length;
            if (size > meta.size_bytes) throw new DockerError(422, "Yedek dosyası beklenenden büyük.");
            hash.update(part);
            yield part;
          }
        },
        createWriteStream(`${file}.new`, { mode: 0o600 }),
      );
      if (size !== meta.size_bytes || hash.digest("hex") !== meta.sha256) throw new DockerError(422, "Yedek dosyası eksik veya bozuk geldi.");
      await fs.rename(`${file}.new`, file);
      await this.write(`backups/${app}/${meta.id}.json`, meta);
      return meta;
    } catch (err) {
      await fs.rm(`${file}.new`, { force: true });
      throw err;
    }
  }

  async deleteBackup(app: string, id: string): Promise<void> {
    await fs.rm(this.file("backups", app, `${id}.json`), { force: true });
    await fs.rm(this.file("backups", app, `${id}.tar.gz`), { force: true });
  }

  /** Trafiği çevirir, eskisini açık istekleri bitirmesi için bekletip durdurur. */
  private async activate(app: string, next: Kept, log: Log, services: Record<string, Side> | null = this.state[app]?.services ?? null) {
    const before = this.state[app];
    const old = before?.releases.find((release) => release.id === before.active);
    const releases = [next, ...(before?.releases ?? []).filter((release) => release.id !== next.id)];
    const keep = next.data ? 2 : KEEP;
    this.state[app] = { active: next.id, releases: releases.slice(0, keep), ...(services && { services }) };
    await this.write("apps.json", this.state);
    await this.relay.set(app, next.port);
    if (this.policies[app]) this.measuredAt = 0; // Yeni sürümün yazdığı alan beş dakika beklemeden ölçülür.
    if (this.policies[app]?.halted) {
      delete this.policies[app].halted;
      await this.write("policies.json", this.policies);
    }
    log.add("Trafik yeni konteynere çevrildi.");
    if (old && old.id !== next.id) {
      await sleep(10_000);
      for (const container of containersOf(old).reverse()) {
        await this.stopContainer(container, old.data?.database, 20).catch(() => {});
      }
    }
    for (const expired of releases.slice(keep)) await this.discard(expired);
  }

  private async discard(kept: Kept) {
    await this.docker.raw("DELETE", `/containers/${kept.container}?force=1&v=0`).catch(() => {});
    await this.docker.raw("DELETE", `/images/${encodeURIComponent(kept.image)}`).catch(() => {});
    if (kept.data) await this.docker.raw("DELETE", `/volumes/${kept.data.volume}`).catch(() => {});
    const database = kept.data?.database;
    if (database) {
      await this.stopContainer(database.container, database, 20).catch(() => {});
      await this.docker.raw("DELETE", `/containers/${database.container}?force=1&v=0`).catch(() => {});
      await this.docker.raw("DELETE", `/images/${encodeURIComponent(database.image)}`).catch(() => {});
      await this.docker.raw("DELETE", `/volumes/${database.volume}`).catch(() => {});
    }
  }

  /**
   * Uygulamayı kaldırır. Kalıcı veri alanları silinmez. Mağaza uygulamasının
   * verisi son bir yedek olarak saklanır; aynı adla yeniden kurulunca oradan
   * geri yüklenir. Yedek alınamazsa hiçbir şey kaldırılmaz.
   */
  async remove(app: string, deleteData = false): Promise<void> {
    if ([...this.jobs.values()].some((job) => job.app === app && job.status !== "live" && job.status !== "failed")) {
      throw new DockerError(409, "Yayınlama sürerken uygulama silinemez.");
    }
    const active = this.state[app]?.releases.find((release) => release.id === this.state[app].active);
    if (active?.data && !deleteData) await this.backup(app, { restart: false });
    await this.relay.remove(app);
    for (const kept of this.state[app]?.releases ?? []) await this.discard(kept);
    await this.dropSides(Object.values(this.state[app]?.services ?? {}));
    if (deleteData) {
      for (const volume of await appVolumes(this.docker, app)) await this.docker.raw("DELETE", `/volumes/${volume}`);
      delete this.volumes[app];
      await this.write("volumes.json", this.volumes);
    }
    if (deleteData) await fs.rm(this.file("backups", app), { recursive: true, force: true });
    await this.docker.raw("DELETE", `/networks/${NAME_PREFIX}${app}`).catch(() => {});
    delete this.state[app];
    await this.write("apps.json", this.state);
    const policy = this.policies[app];
    await this.setPolicy(app, null);
    // Hesabın son uygulamasıysa derleyicisi ve önbelleği de kaldırılır.
    if (policy && !Object.values(this.policies).some((item) => item.owner === policy.owner)) {
      await execute("docker", ["buildx", "rm", "--force", builderOf(policy)], { env: this.cliEnv(), timeoutMs: 60_000 });
    }
    for (const job of [...this.jobs.values()].filter((item) => item.app === app)) {
      this.jobs.delete(job.id);
      await fs.rm(this.file("releases", `${job.id}.json`), { force: true });
      await fs.rm(this.file("logs", `${job.id}.log`), { force: true });
    }
  }

  private async setPolicy(app: string, policy: Policy | null) {
    const halted = this.policies[app]?.halted;
    if (policy) this.policies[app] = { ...policy, ...(halted && { halted }) };
    else delete this.policies[app];
    await this.write("policies.json", this.policies);
  }

  private async freeBytes() {
    const disk = await fs.statfs(this.work);
    return disk.bavail * disk.bsize;
  }
  /** Başladığından beri boş alan `limit` kadar azaldıysa true: iş durdurulur. */
  private async roomWatch(limit: number): Promise<() => Promise<boolean>> {
    const start = await this.freeBytes();
    return async () => start - (await this.freeBytes()) > limit;
  }

  /** Uygulamanın yazdığı alan: konteyner katmanı ve veri alanları. İmaj sayılmaz, yayında ayrıca denetlenir. */
  private async written(): Promise<Record<string, number>> {
    const usage = await this.docker.json<{
      Containers: Array<{ Labels: Record<string, string> | null; SizeRw?: number }> | null;
      Volumes: Array<{ Name: string; UsageData?: { Size: number } | null }> | null;
    }>("GET", "/system/df?type=container&type=volume", { timeoutMs: 120_000 });
    const result: Record<string, number> = {};
    for (const app of Object.keys(this.policies)) {
      result[app] =
        (usage.Containers ?? []).filter((item) => item.Labels?.["studio-panel.app"] === app).reduce((sum, item) => sum + (item.SizeRw ?? 0), 0) +
        (usage.Volumes ?? []).filter(({ Name }) => Name.startsWith(volumePrefix(app)) || Name === dataVolume(app) || Name.startsWith(`${dataVolume(app)}-`))
          .reduce((sum, volume) => sum + Math.max(0, volume.UsageData?.Size ?? 0), 0);
    }
    return result;
  }

  /**
   * Rootless Docker'da konteynere çekirdek kotası konamaz. Onun yerine boş alan
   * sık (15 sn), uygulamaların alanı seyrek (5 dk) ya da boş alan hızla
   * azaldığında ölçülür. Hesabın disk hakkını tek başına aşan uygulamalar
   * durdurulur; veriye dokunulmaz.
   */
  async watchDisk(force = false): Promise<void> {
    if (this.measuring || !Object.values(this.policies).some((policy) => policy.disk_mb)) return;
    const free = await this.freeBytes();
    if (!force && Date.now() - this.measuredAt < 5 * 60_000 && this.lastFree - free < 1024 ** 3) return;
    this.measuring = true;
    try {
      const written = await this.written();
      const owners = new Map<number, string[]>();
      for (const [app, policy] of Object.entries(this.policies)) owners.set(policy.owner, [...(owners.get(policy.owner) ?? []), app]);
      for (const apps of owners.values()) {
        const limit = Math.min(...apps.map((app) => this.policies[app].disk_mb ?? Number.MAX_SAFE_INTEGER));
        const total = () => apps.filter((app) => !this.policies[app].halted).reduce((sum, app) => sum + (written[app] ?? 0), 0);
        // En çok yazandan başlanır; hak yeniden yetince durulur, öteki uygulamalar açık kalır.
        for (const app of [...apps].sort((a, b) => (written[b] ?? 0) - (written[a] ?? 0))) {
          if (total() <= limit * 1024 * 1024) break;
          if (this.policies[app].halted || !this.state[app]) continue;
          await this.stopAll(app).catch(() => {});
          this.policies[app].halted = `Uygulama ${Math.ceil((written[app] ?? 0) / 1048576)} MB yazdı ve paketin ${limit} MB disk sınırını aştı. Verisi duruyor.`;
          await this.write("policies.json", this.policies);
        }
      }
      this.measuredAt = Date.now();
      this.lastFree = await this.freeBytes();
    } finally {
      this.measuring = false;
    }
  }

  /** Durdurulan uygulamayı, sınırın altındaysa açar. `disk_mb`: paketin şimdiki hakkı. */
  async restart(app: string, disk_mb: number | null | undefined): Promise<void> {
    if (!this.state[app]) throw new DockerError(404, "Uygulama henüz yayında değil.");
    const policy = this.policies[app];
    if (policy) {
      if (disk_mb !== undefined) policy.disk_mb = disk_mb;
      const size = policy.disk_mb ? (await this.written())[app] ?? 0 : 0;
      if (policy.disk_mb && size > policy.disk_mb * 1024 * 1024) {
        throw new DockerError(409, `Uygulama hâlâ ${Math.ceil(size / 1048576)} MB kullanıyor; sınır ${policy.disk_mb} MB. Paketi yükseltin ya da uygulamayı verisiyle silin.`);
      }
      delete policy.halted;
      await this.write("policies.json", this.policies);
    }
    await this.startAll(app);
  }

  private async requireRoom(memoryMb = 1100, diskGb = 5) {
    const { available } = await hostMemoryMb();
    if (available < memoryMb) throw new ReleaseError(`Boş bellek yetersiz: en az ${memoryMb} MB gerekli, ${available} MB var.`);
    const disk = await fs.statfs(this.work);
    const free = Math.floor((disk.bavail * disk.bsize) / 1024 ** 3);
    if (free < diskGb) throw new ReleaseError(`Boş disk yetersiz: en az ${diskGb} GB gerekli, ${free} GB var.`);
  }

  async inspectSource(input: z.infer<typeof sourceInput>, limited = false): Promise<Plan & { commit: string }> {
    const source = await fs.mkdtemp(this.file("src", "look-"));
    try {
      const { commit, root } = await this.fetchSource(input, source, null, limited);
      return { ...(await detect(root, input.project_path)), commit };
    } catch (err) {
      if (err instanceof DetectError) throw err;
      if (err instanceof ReleaseError) throw new DockerError(422, err.message);
      throw err;
    } finally {
      await fs.rm(source, { recursive: true, force: true });
    }
  }

  /** Yüklenen ZIP / hazır yayın paketini diske kaydeder, güvenli açıp türünü algılar. */
  async saveArchive(
    source: NodeJS.ReadableStream,
    opts: { root?: string; project_path?: string | null; limited?: boolean } = {},
  ): Promise<{ archive_id: string; size_bytes: number; sha256: string; plan: Plan | null; detect_error?: string }> {
    const id = randomBytes(16).toString("hex");
    await fs.mkdir(this.file("archives"), { recursive: true, mode: 0o700 });
    const file = this.file("archives", `${id}.zip`);
    const maxArchiveBytes = opts.limited ? 150 * 1024 * 1024 : 200 * 1024 * 1024;
    let size = 0;
    const hash = createHash("sha256");
    try {
      await pipeline(
        source,
        async function* (parts: AsyncIterable<string | Buffer>) {
          for await (const item of parts) {
            const chunk = Buffer.from(item as Buffer);
            size += chunk.length;
            if (size > maxArchiveBytes) {
              throw new DockerError(413, `ZIP paketi en çok ${Math.round(maxArchiveBytes / 1048576)} MB olabilir.`);
            }
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(`${file}.new`, { mode: 0o600 }),
      );
      if (size < 22) throw new DockerError(422, "Yüklenen ZIP paketi boş veya geçersiz.");
      await fs.rename(`${file}.new`, file);
    } catch (err) {
      await fs.rm(`${file}.new`, { force: true });
      throw err;
    }
    const sha256 = hash.digest("hex");
    try {
      const plan = await this.inspectArchive(id, opts.root ?? "", opts.project_path ?? null);
      return { archive_id: id, size_bytes: size, sha256, plan };
    } catch (err) {
      if (err instanceof DetectError) {
        // Çok projeli çözüm veya Windows'a özel proje: arşiv korunur, kullanıcı seçim yapabilir.
        if (err.plan?.projects?.length || err.plan?.windows_only) {
          return { archive_id: id, size_bytes: size, sha256, plan: err.plan, detect_error: err.message };
        }
        await fs.rm(file, { force: true });
        throw err;
      }
      await fs.rm(file, { force: true });
      throw err;
    }
  }

  async inspectArchive(id: string, subRoot = "", projectPath: string | null = null): Promise<Plan> {
    const file = this.file("archives", `${archiveId.parse(id)}.zip`);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat) throw new DockerError(404, "Yüklenen arşiv bulunamadı. ZIP paketini yeniden yükleyin.");
    const temp = await fs.mkdtemp(this.file("src", "zip-"));
    try {
      const extracted = await extractSafeZip(file, temp);
      const base = await fs.realpath(extracted.root);
      const target = subRoot ? await fs.realpath(path.join(base, subRoot)).catch(() => null) : base;
      if (!target || (target !== base && !target.startsWith(base + path.sep))) {
        throw new DockerError(422, `ZIP paketinde "${subRoot}" klasörü bulunamadı.`);
      }
      return await detect(target, projectPath);
    } catch (err) {
      if (err instanceof ZipError) throw new DockerError(422, err.message);
      throw err;
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }

  async deleteArchive(id: string): Promise<void> {
    await fs.rm(this.file("archives", `${archiveId.parse(id)}.zip`), { force: true });
  }

  private async fetchArchive(
    id: string,
    subRoot: string,
    dir: string,
    log: Log | null,
    sourceType: "zip" | "publish",
  ): Promise<{ commit: string | null; message: string; root: string }> {
    const file = this.file("archives", `${archiveId.parse(id)}.zip`);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat) throw new ReleaseError("Yüklenen paket sunucuda bulunamadı. Yeni bir ZIP paketi yükleyip tekrar deneyin.");
    log?.add(`${sourceType === "publish" ? "Hazır yayın paketi" : "ZIP kaynağı"} açılıyor (${Math.max(1, Math.round(stat.size / 1024))} KB)`);
    let extracted;
    try {
      extracted = await extractSafeZip(file, dir);
    } catch (err) {
      throw new ReleaseError(err instanceof ZipError ? err.message : `Paket açılamadı: ${(err as Error).message}`);
    }
    const base = await fs.realpath(extracted.root);
    const root = subRoot ? await fs.realpath(path.join(base, subRoot)).catch(() => null) : base;
    if (!root || (root !== base && !root.startsWith(base + path.sep))) {
      throw new ReleaseError(`ZIP paketinde "${subRoot}" klasörü yok.`);
    }
    const sha = (await digest(file)).slice(0, 12);
    return {
      commit: null,
      message: `${sourceType === "publish" ? "Hazır yayın paketi" : "ZIP paketi"} (${sha})`,
      root,
    };
  }

  /** Depodaki dallar; varsayılan dal önce gelir. */
  async branches(input: z.infer<typeof branchesInput>): Promise<{ branches: string[]; default_branch: string | null }> {
    const { code, output } = await execute("git", ["ls-remote", "--symref", `https://github.com/${input.repo}.git`, "HEAD", "refs/heads/*"], {
      env: gitEnv(input.token),
      timeoutMs: 30_000,
      maxOutput: 4 * 1024 * 1024,
    });
    if (code !== 0) throw new DockerError(422, sourceError(output));
    const main = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(output)?.[1] ?? null;
    const names = [...output.matchAll(/^[a-f0-9]{40}\trefs\/heads\/(\S+)$/gm)].map((match) => match[1]).filter((name) => name !== main);
    return { branches: [...(main ? [main] : []), ...names.sort()].slice(0, 500), default_branch: main };
  }

  private async fetchSource(input: z.infer<typeof sourceInput>, dir: string, log: Log | null, limited: boolean) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const env = gitEnv(input.token);
    const watch = limited ? await this.roomWatch(SOURCE_LIMIT) : undefined;
    const git = async (args: string[], timeoutMs = 30_000) => {
      const result = await execute("git", ["-C", dir, ...args], { env, timeoutMs, watch });
      if (result.stopped) throw new ReleaseError("Depo çok büyük: en çok 2 GB kaynak alınabilir.");
      return result;
    };
    log?.add(`Kaynak alınıyor: ${input.repo} (${input.commit?.slice(0, 7) ?? input.branch})`);
    await git(["init", "-q"]);
    const fetched = await git(
      ["fetch", "-q", "--depth", "1", "--no-tags", `https://github.com/${input.repo}.git`, input.commit ?? `refs/heads/${input.branch}`],
      300_000,
    );
    if (fetched.code !== 0) {
      throw new ReleaseError(
        /couldn't find remote ref|not our ref/.test(fetched.output)
          ? `${input.commit ? "Commit" : `"${input.branch}" dalı`} depoda bulunamadı.`
          : sourceError(fetched.output),
      );
    }
    const checkout = await git(["checkout", "-q", "FETCH_HEAD"], 120_000);
    if (checkout.code !== 0) throw new ReleaseError("Kaynak dosyaları açılamadı.");
    const [commit = "", message = ""] = (await git(["log", "-1", "--format=%H%n%s"])).output.split("\n");
    await fs.rm(path.join(dir, ".git"), { recursive: true, force: true });
    const base = await fs.realpath(dir);
    const root = await fs.realpath(path.join(dir, input.root)).catch(() => null);
    if (!root || (root !== base && !root.startsWith(base + path.sep))) throw new ReleaseError(`Depoda "${input.root}" klasörü yok.`);
    return { commit, message: message.slice(0, 200), root };
  }

  private async build(input: ReleaseInput, plan: Plan | "dockerfile", root: string, image: string, log: Log, spec?: NonNullable<ComposeService["build"]>) {
    const names = Object.keys(input.env);
    const own = plan === "dockerfile" || plan.kind === "dockerfile";
    let context = root;
    if (spec) {
      const real = await fs.realpath(path.join(root, spec.context)).catch(() => null);
      if (!real || (real !== root && !real.startsWith(root + path.sep))) throw new ReleaseError(`Depoda "${spec.context}" klasörü yok.`);
      context = real;
    }
    const builder = builderOf(input.policy);
    const args = ["buildx", "build", "--builder", builder, "--load", "--progress=plain", "--provenance=false", "-t", image];
    const file = spec?.dockerfile ?? "Dockerfile";
    let dockerfile = path.join(context, file);
    const nugetSecretFile = !own && input.nuget_config ? `${this.file("src", String(input.id))}.nuget.config` : null;
    if (own) {
      // Bağ olan Dockerfile, agent'ın kendi dosyalarını derlemeye taşıyabilirdi.
      if ((await readInside(context, file)) === null) throw new ReleaseError(`${file} okunamadı.`);
      if (spec?.target) args.push("--target", spec.target);
      // Adı da değeri de depodan gelir. Ortam değişkeni olarak verilseydi LD_PRELOAD ya da
      // GIT_CONFIG_* docker komutunun kendisine geçer, agent'ın yetkisiyle kod çalıştırırdı.
      for (const [name, value] of Object.entries(spec?.args ?? {})) args.push("--build-arg", `${name}=${value}`);
      // Tarayıcıya zaten açık olan değişkenler; gizli değerler imaj geçmişine yazılmaz.
      for (const name of names.filter((item) => PUBLIC_ENV.test(item) && !Object.hasOwn(spec?.args ?? {}, item))) args.push("--build-arg", `${name}=${input.env[name]}`);
    } else {
      dockerfile = `${this.file("src", String(input.id))}.Dockerfile`;
      const dataPaths = [
        ...input.volumes.map((volume) => volume.path),
        ...(plan.data_protection_dir ? [plan.data_protection_dir] : []),
      ];
      await fs.writeFile(
        dockerfile,
        dockerfileFor(plan, names, dataPaths, { hasNugetSecret: Boolean(nugetSecretFile), runTests: input.run_tests }),
      );
      const hash = createHash("sha256")
        .update(JSON.stringify([input.env, Boolean(nugetSecretFile), input.run_tests]))
        .digest("hex")
        .slice(0, 16);
      args.push("--build-arg", `SP_ENV_HASH=${hash}`);
      for (const name of names) args.push("--secret", `id=${name},env=SP_SECRET_${name}`);
      if (nugetSecretFile && input.nuget_config) {
        await fs.writeFile(nugetSecretFile, input.nuget_config, { mode: 0o600 });
        args.push("--secret", `id=sp_nuget_config,src=${nugetSecretFile}`);
      }
    }
    const env: NodeJS.ProcessEnv = {
      ...(!own && Object.fromEntries(names.map((name) => [`SP_SECRET_${name}`, input.env[name]]))),
      ...this.cliEnv(),
    };
    await this.ensureBuilder(log, input.policy);
    log.add("Derleme başladı");
    const limit = input.policy?.disk_mb ? input.policy.disk_mb * 1024 * 1024 : null;
    const minutes = input.policy?.build_minutes ?? BUILD_TIMEOUT / 60_000;
    let clean = false;
    try {
      const { code, timedOut, stopped } = await execute("docker", [...args, "-f", dockerfile, context], {
        env,
        timeoutMs: Math.max(1000, this.buildEnds - Date.now()),
        onLine: (line) => log.add(line),
        ...(limit !== null && { watch: await this.roomWatch(limit + BUILD_SPARE) }),
      });
      // Durdurulan derlemenin yarım katmanları hemen bırakılır.
      clean = input.policy !== null && (timedOut || stopped);
      if (stopped) throw new ReleaseError("Derleme, paketin disk sınırını aştığı için durduruldu.");
      if (timedOut) throw new ReleaseError(`Derleme ${minutes} dakikada bitmediği için durduruldu.`);
      if (code !== 0) throw new ReleaseError("Derleme başarısız. Nedeni günlüğün sonunda yazar.");
      if (limit !== null) {
        const { Size } = await this.docker.json<{ Size: number }>("GET", `/images/${encodeURIComponent(image)}/json`);
        if (Size > limit + BUILD_SPARE / 3) throw new ReleaseError(`Uygulama imajı ${Math.ceil(Size / 1048576)} MB; paketin disk sınırına sığmıyor.`);
      }
    } finally {
      await fs.rm(`${this.file("src", String(input.id))}.Dockerfile`, { force: true });
      if (nugetSecretFile) await fs.rm(nugetSecretFile, { force: true });
      // Boşta bellek tutmasın; önbelleği bir sonraki derleme için kalır.
      await execute("docker", ["buildx", clean ? "rm" : "stop", ...(clean ? ["--force"] : []), builder], { env: this.cliEnv(), timeoutMs: 60_000 });
    }
  }

  private cliEnv(): NodeJS.ProcessEnv {
    return {
      PATH: process.env.PATH,
      HOME: "/tmp",
      DOCKER_CONFIG: "/tmp/docker",
      BUILDX_CONFIG: this.file("buildx"),
      DOCKER_HOST: this.dockerHost,
      // Yayınlanan depoda git komutu çalıştırılmaz; deponun git ayarı komut çalıştırabilir.
      BUILDX_GIT_INFO: "false",
    };
  }

  /** Derleme, sınırları olan kendi konteynerinde çalışır; siteleri yavaşlatamaz. */
  private async ensureBuilder(log: Log, policy: Policy | null) {
    const builder = builderOf(policy);
    const cli = (args: string[], timeoutMs = 60_000) => execute("docker", args, { env: this.cliEnv(), timeoutMs });
    if ((await cli(["buildx", "inspect", builder])).code === 0) return;
    const { total } = await hostMemoryMb();
    const memory = Math.min(4096, Math.max(1024, Math.floor(total / 2)));
    const cores = (await this.docker.json<{ NCPU: number }>("GET", "/info")).NCPU;
    const quota = Math.max(1, Math.floor(cores / 2)) * 100_000;
    const config = this.file(policy ? "buildkitd-musteri.toml" : "buildkitd.toml");
    await fs.writeFile(config, `[worker.oci]\n  gc = true\n  maxUsedSpace = "${policy ? CUSTOMER_CACHE : "8GB"}"\n  minFreeSpace = "5GB"\n`);
    log.add(`Derleyici hazırlanıyor (en çok ${memory} MB bellek, ${quota / 100_000} çekirdek)`);
    const created = await cli([
      "buildx", "create", "--name", builder, "--driver", "docker-container", "--buildkitd-config", config,
      "--driver-opt", `memory=${memory}m`, "--driver-opt", `memory-swap=${memory}m`,
      "--driver-opt", "cpu-period=100000", "--driver-opt", `cpu-quota=${quota}`, "--driver-opt", "restart-policy=no",
    ]);
    if (created.code !== 0) throw new ReleaseError(`Derleyici hazırlanamadı: ${created.output.trim().split("\n").pop()?.slice(0, 200)}`);
  }

  /**
   * Hesapların ayrı ortamları aynı sunucunun portlarını paylaşır ve birbirinin
   * duran sürümlerini göremez; her ortam kendi aralığından alır (AGENT_PORTS).
   */
  private async freePort(): Promise<number> {
    const [first, count] = (process.env.AGENT_PORTS ?? "28000 1000").split(" ").map(Number);
    const kept = new Set(Object.values(this.state).flatMap((app) => app.releases.map((release) => release.port)));
    // 32768 ve üstünü Linux giden bağlantılara dağıtır; duran bir sürümün portu
    // orada olsaydı geri dönüşte başkasının elinde olabilirdi.
    for (let port = first; port < first + count; port++) {
      if (kept.has(port)) continue;
      const free = await new Promise<boolean>((resolve) => {
        const probe = net.createServer();
        probe.once("error", () => resolve(false));
        probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
      });
      if (free) return port;
    }
    throw new ReleaseError("Uygulama için boş port kalmadı.");
  }

  private async ensureNetwork(app: string) {
    const network = await this.docker.raw("GET", `/networks/${NAME_PREFIX}${app}`).catch(() => null);
    if (!network) await this.docker.raw("POST", "/networks/create", { body: { Name: NAME_PREFIX + app, Labels: { [MANAGED]: "1" } } });
  }

  /** Konteyneri açmadan hazırlar. */
  private async create(
    input: Pick<ReleaseInput, "id" | "app" | "env" | "memory_mb" | "cpus">,
    port: number,
    image: string,
    hostPort: number,
    volumes: ReleaseInput["volumes"],
  ): Promise<string> {
    await this.ensureNetwork(input.app);
    const name = `${input.app}-${input.id}`;
    const config = containerConfig({
      name,
      image,
      // Kontrol edilen port ile uygulamanın dinlediği port hep aynı olmalı.
      env: { ...input.env, PORT: String(port) },
      port,
      volumes,
      network: input.app,
      memory_mb: input.memory_mb,
      cpus: input.cpus,
      restart: true,
    });
    const body = {
      ...config,
      Labels: { ...config.Labels, "studio-panel.app": input.app },
      HostConfig: { ...config.HostConfig, PortBindings: { [`${port}/tcp`]: [{ HostIp: "127.0.0.1", HostPort: String(hostPort) }] } },
    };
    const { Id } = await this.docker.json<{ Id: string }>("POST", `/containers/create?name=${NAME_PREFIX}${name}`, { body });
    return Id;
  }

  private async run(input: ReleaseInput, plan: Plan, image: string, hostPort: number, log: Log): Promise<string> {
    // Bozuk yedek, veri alanı daha oluşmadan reddedilir.
    const restored = input.backup ? await this.checkedBackup(input.app, input.backup) : null;
    if (restored && !input.volumes.some((volume) => volume.path === restored.meta.data_path)) throw new ReleaseError("Yedek bu uygulamaya uymuyor.");
    const isDotnet = plan.kind === "dotnet" || plan.kind === "dotnet-publish";
    const volumes = [...input.volumes];
    if (isDotnet && !volumes.some((v) => v.path === DATA_PROTECTION_DIR)) {
      // Data Protection anahtarları uygulama ve hesap bazında yalıtılmış kalıcı hacimde saklanır.
      volumes.push({ name: `${input.app}_dpkeys`, path: DATA_PROTECTION_DIR });
    }
    const env = isDotnet
      ? {
          ASPNETCORE_FORWARDEDHEADERS_ENABLED: "true",
          DOTNET_EnableDiagnostics: "0",
          ...input.env,
          ASPNETCORE_URLS: `http://0.0.0.0:${plan.port}`,
        }
      : input.env;
    const Id = await this.create({ ...input, env }, plan.port, image, hostPort, volumes);
    try {
      if (restored) {
        log.add(`Veri yedekten yükleniyor: ${new Date(Number(restored.meta.id)).toISOString()}`);
        await this.putData(Id, restored.meta.data_path, createReadStream(restored.file).pipe(createGunzip()));
      }
      await this.docker.raw("POST", `/containers/${Id}/start`);
    } catch (err) {
      await this.docker.raw("DELETE", `/containers/${Id}?force=1`).catch(() => {});
      throw new ReleaseError(`Uygulama başlatılamadı: ${(err as Error).message}`);
    }
    return Id;
  }

  private async waitHealthy(kept: Kept, log: Log, timeoutMs = HEALTH_TIMEOUT, restarts = 0) {
    log.add(`Sağlık kontrolü: ${kept.health_path}`);
    const end = Date.now() + timeoutMs;
    let last = "yanıt yok";
    let good = 0;
    while (Date.now() < end) {
      const { State, RestartCount } = await this.docker.json<{ RestartCount: number; State: { Running: boolean; ExitCode: number; OOMKilled: boolean; Restarting: boolean } }>(
        "GET",
        `/containers/${kept.container}/json`,
      );
      if ((!State.Running || State.Restarting) && RestartCount >= restarts) {
        await this.appLog(kept.container, log);
        throw new ReleaseError(
          State.OOMKilled
            ? "Uygulama bellek sınırına takılıp kapandı. Bellek sınırını artırın."
            : `Uygulama açıldıktan sonra kapandı (kod ${State.ExitCode}). Nedeni günlüğün sonunda yazar.`,
        );
      }
      const status = await probe(kept);
      if (typeof status === "number" && status >= 200 && status < 400) {
        // Tek yanıt yetmez: açılır açılmaz çöken uygulama yayına alınmasın.
        if (++good >= 3) return;
      } else {
        good = 0;
        last = typeof status === "number" ? `${status} yanıtı` : status;
      }
      await sleep(1000);
    }
    await this.appLog(kept.container, log);
    throw new ReleaseError(
      `Sağlık kontrolü geçmedi (${kept.health_path}: ${last}). Uygulama 0.0.0.0 adresini ve PORT değişkenindeki portu dinlemeli.`,
    );
  }

  private async appLog(container: string, log: Log, name = "Uygulama") {
    const data = await this.docker.raw("GET", `/containers/${container}/logs?stdout=1&stderr=1&tail=60`).catch(() => null);
    if (!data) return;
    log.add(`${name} günlüğünün son satırları:`);
    for (const line of demuxLogs(data).split("\n")) log.add(line);
  }
}

/** Depodan yayınlanan uygulamanın kalıcı alanı (panelde lib/apps.ts dataVolume). */
const dataVolume = (app: string) => `${NAME_PREFIX}${app}-veri`;

/** Uygulamanın veritabanına ulaştığı ad. */
const DATABASE = "db";
/** Sürümün konteynerleri, başlatma sırasıyla. */
const containersOf = (kept: Kept) => [...(kept.data?.database ? [kept.data.database.container] : []), kept.container];

export function databaseService(input: NonNullable<PackageInput["database"]>, password: string): ComposeService {
  return {
    name: DATABASE, image: input.image, build: null, job: false,
    env: { ...input.env, ...Object.fromEntries(input.password_env.map((name) => [name, password])) },
    command: input.command.length ? input.command : null, entrypoint: null, user: null, working_dir: null,
    volumes: [{ name: DATABASE, path: input.path, read_only: false }], tmpfs: [], ports: [], depends_on: [],
    healthcheck: { test: ["CMD-SHELL", input.test], interval: 3e9, timeout: 5e9, retries: 60, start_period: 60e9 },
    memory_mb: input.memory_mb,
  };
}

const archivePath = (container: string, dataPath: string) => `/containers/${container}/archive?path=${encodeURIComponent(dataPath)}`;

async function digest(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** Tarayıcı kodunun içine zaten yazılan, gizli olmayan değişkenler. */
const PUBLIC_ENV = /^(NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_|NUXT_PUBLIC_)/;

/** Depodan gelen hiçbir ayar veya betik çalışmaz; yalnız https ile konuşulur. */
function gitEnv(token: string | null): NodeJS.ProcessEnv {
  const settings: Array<[string, string]> = [
    ["core.hooksPath", "/dev/null"],
    ["core.symlinks", "true"],
    ["protocol.allow", "never"],
    ["protocol.https.allow", "always"],
    ...(token
      ? ([["http.https://github.com/.extraheader", `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`]] as Array<[string, string]>)
      : []),
  ];
  return {
    PATH: process.env.PATH,
    HOME: "/tmp",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_COUNT: String(settings.length),
    ...Object.fromEntries(settings.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
  };
}

function sourceError(output: string): string {
  if (/could not read Username|Authentication failed|not found|403|401/i.test(output)) {
    return "Depoya erişilemedi: ad yanlış, depo silinmiş veya özel olabilir. Özel depo için erişim anahtarı gerekir.";
  }
  return `Kaynak alınamadı: ${output.trim().split("\n").pop()?.slice(0, 200)}`;
}

const EMPTY_PLAN: Plan = {
  kind: "node", install_command: "npm install", build_command: null, start_command: null, output_dir: null, node_version: "24",
  runtime_version: null, system_packages: [], assets: false, compose_service: null, port: 3000,
};
/** Yayının türü ve komutları. Paketin kapattığı Compose, servis seçimi istenmeden reddedilir. */
export async function planFor(
  input: Pick<ReleaseInput, "compose" | "policy" | "build_command" | "start_command" | "port"> & { project_path?: string | null },
  root: string,
): Promise<Plan> {
  const requireCompose = (kind?: Plan["kind"]) => {
    if (kind === "compose" && input.policy && !input.policy.compose) throw new ReleaseError("Paketinizde Docker Compose projeleri kapalı.");
  };
  if (input.compose !== null) requireCompose("compose");
  if (input.compose !== null) return { ...EMPTY_PLAN, kind: "compose", compose_service: input.compose };
  const plan = await detect(root, input.project_path).catch((err: Error) => {
    if (err instanceof DetectError) requireCompose(err.plan?.kind);
    if (err instanceof DetectError && err.plan?.windows_only) throw err;
    // Başlatma komutu elle yazıldıysa package.json içinde "start" olması gerekmez.
    if (err instanceof DetectError && input.start_command && !err.plan?.projects?.length) return err.plan;
    throw err;
  });
  const base = plan ?? EMPTY_PLAN;
  requireCompose(base.kind);
  return {
    ...base,
    kind: base.kind === "spa" && input.start_command ? "node" : base.kind,
    build_command: input.build_command ?? base.build_command,
    start_command: input.start_command ?? base.start_command,
    port: input.port ?? base.port,
  };
}

function probe(kept: Kept): Promise<number | string> {
  return new Promise((resolve) => {
    const request = http.get(
      { host: "127.0.0.1", port: kept.port, path: kept.health_path, headers: { host: kept.host, "x-forwarded-proto": "https" }, timeout: 5000, agent: false },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on("timeout", () => request.destroy(new Error("zaman aşımı")));
    request.on("error", (err: NodeJS.ErrnoException) => resolve(err.code ?? err.message));
  });
}

class Log {
  private size = 0;
  private pending: Promise<void> = Promise.resolve();
  constructor(
    private readonly target: string,
    private readonly mask: (text: string) => string,
  ) {}
  add(line: string) {
    // eslint-disable-next-line no-control-regex
    const text = this.mask(line).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/[\x00-\x08\x0b-\x1f]/g, "").slice(0, 2000);
    if (!text.trim() || this.size > MAX_LOG) return;
    this.size += text.length + 1;
    const note = this.size > MAX_LOG ? "\n(Günlük çok uzun, devamı yazılmadı)" : "";
    this.pending = this.pending.then(() => fs.appendFile(this.target, `${text}${note}\n`, { mode: 0o600 })).catch(() => {});
  }
  flush() {
    return this.pending;
  }
}

function execute(
  file: string,
  args: string[],
  { env, timeoutMs, onLine, maxOutput = 64 * 1024, watch }: {
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    onLine?: (line: string) => void;
    maxOutput?: number;
    /** İki saniyede bir sorulur; true dönerse süreç durdurulur. */
    watch?: () => Promise<boolean>;
  },
): Promise<{ code: number; output: string; timedOut: boolean; stopped: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let rest = "";
    let timedOut = false;
    let stopped = false;
    const kill = () => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const watcher = watch && setInterval(() => {
      void watch().then((over) => {
        if (!over || stopped) return;
        stopped = true;
        kill();
      }, () => {});
    }, 2000);
    const read = (data: Buffer) => {
      const text = data.toString("utf8");
      output = (output + text).slice(-maxOutput);
      if (!onLine) return;
      const lines = (rest + text).split("\n");
      rest = (lines.pop() ?? "").slice(-8192);
      lines.forEach(onLine);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (err) => {
      output += err.message;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearInterval(watcher);
      if (rest && onLine) onLine(rest);
      resolve({ code: code ?? 1, output, timedOut, stopped });
    });
  });
}
