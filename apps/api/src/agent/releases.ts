import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { z } from "zod";
import { detect, DetectError, dockerfileFor, readInside, type Plan } from "./detect.js";
import { demuxLogs, DockerError, type DockerClient } from "./docker.js";
import type { Relay } from "./relay.js";
import { containerConfig, containerInput, imageRef, MANAGED, NAME_PREFIX } from "./spec.js";

export const appName = z.string().regex(/^[a-z0-9][a-z0-9-]{1,30}$/, "Uygulama adı geçersiz.");
const command = z.string().trim().min(1).max(500).regex(/^[^\r\n\0]*$/, "Komut tek satır olmalı.").nullable().default(null);

export const sourceInput = z.object({
  /** owner/repo. Yalnız GitHub: agent sunucunun ağındadır, başka adrese gidemez. */
  repo: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/, "Depo adı sahip/depo biçiminde olmalı."),
  branch: z.string().max(200).regex(/^(?![-/.])(?!.*(\.\.|\/\/|@\{))[A-Za-z0-9._/-]+$/, "Dal adı geçersiz."),
  commit: z.string().regex(/^[a-f0-9]{40}$/).nullable().default(null),
  root: z.string().max(200).regex(/^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._/ -]*$/, "Klasör adı geçersiz.").default(""),
  token: z.string().max(500).regex(/^[\x21-\x7e]+$/).nullable().default(null),
});

export const branchesInput = sourceInput.pick({ repo: true, token: true }).strict();

export const releaseInput = sourceInput
  .extend({
    id: z.number().int().positive(),
    app: appName,
    build_command: command,
    start_command: command,
    port: z.number().int().min(1).max(65_535).nullable().default(null),
    health_path: z.string().max(200).regex(/^\/[^\s\0]*$/, "Kontrol adresi / ile başlamalı.").default("/"),
    host: z.string().max(253).regex(/^[a-z0-9.-]+$/).default("localhost"),
    env: containerInput.shape.env,
    volumes: containerInput.shape.volumes,
    memory_mb: containerInput.shape.memory_mb,
    cpus: containerInput.shape.cpus,
    /** Verilirse kalıcı klasör, uygulama açılmadan önce bu yedekle doldurulur. */
    backup: z.string().regex(/^\d{1,15}$/).nullable().default(null),
  })
  .strict();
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
    /** Verilirse yayındaki veri yerine bu yedekle açılır. */
    backup: z.string().regex(/^\d{1,15}$/).nullable().default(null),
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
  data?: { volume: string; path: string; version: string };
}
interface AppState {
  active: number;
  releases: Kept[];
}

/** Kullanıcıya gösterilecek, beklenen hata. */
class ReleaseError extends Error {}

const BUILDER = "sp-builder";
const KEEP = 3;
const MAX_LOG = 2 * 1024 * 1024;
const BUILD_TIMEOUT = 20 * 60_000;
const HEALTH_TIMEOUT = 90_000;
// İlk açılışta veritabanını kuran hazır uygulamalar daha geç yanıt verir.
const PACKAGE_HEALTH_TIMEOUT = 240_000;
const KEEP_BACKUPS = 5;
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

export class Releases {
  private state: Record<string, AppState> = {};
  private readonly jobs = new Map<number, Release>();
  private chain: Promise<void> = Promise.resolve();
  private writing: Promise<void> = Promise.resolve();
  private waiting = 0;
  private readonly backingUp = new Set<string>();

  constructor(
    private readonly docker: DockerClient,
    private readonly dockerHost: string,
    private readonly relay: Relay,
    private readonly work: string,
  ) {}

  private file(...parts: string[]) {
    return path.join(this.work, ...parts);
  }

  async start(): Promise<void> {
    for (const dir of ["releases", "logs", "src", "buildx", "backups"]) await fs.mkdir(this.file(dir), { recursive: true, mode: 0o700 });
    // Yarıda kalan işin kaynak kopyası.
    for (const name of await fs.readdir(this.file("src"))) await fs.rm(this.file("src", name), { recursive: true, force: true });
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
      }
    }
    try {
      this.state = JSON.parse(await fs.readFile(this.file("apps.json"), "utf8")) as Record<string, AppState>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    for (const [app, { active, releases }] of Object.entries(this.state)) {
      const current = releases.find((release) => release.id === active);
      if (current) await this.relay.set(app, current.port);
    }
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
      active,
      container: releases.find((release) => release.id === active)?.container ?? null,
      releases: releases.map((release) => release.id),
      version: releases.find((release) => release.id === active)?.data?.version ?? null,
    }));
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
    const mask = masker([input.token, ...Object.values(input.env)]);
    return this.enqueue(input.id, input.app, (release, log) => this.runDeploy(input, release, log), mask);
  }

  private async runDeploy(input: ReleaseInput, release: Release, log: Log) {
    const source = this.file("src", String(input.id));
    const image = `sp-app/${input.app}:${input.id}`;
    let container: string | null = null;
    try {
      await this.requireRoom();
      await this.update(release, { status: "cloning" });
      const { commit, message, root } = await this.fetchSource(input, source, log);
      await this.update(release, { commit, message });

      const plan = await planFor(input, root);
      await this.update(release, { status: "building", kind: plan.kind });
      log.add(`Proje türü: ${plan.kind}, port: ${plan.port}`);
      await this.build(input, plan, root, image, log);

      await this.update(release, { status: "starting" });
      const port = await this.freePort();
      container = await this.run(input, plan, image, port, log);
      await this.update(release, { status: "checking" });
      const kept: Kept = { id: input.id, container, image, port, health_path: input.health_path, host: input.host };
      await this.waitHealthy(kept, log);
      await this.activate(input.app, kept, log);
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

  rollback({ id, app, target }: z.infer<typeof rollbackInput>): Promise<Release> {
    const kept = this.state[app]?.releases.find((release) => release.id === target);
    if (!kept) throw new DockerError(404, "Bu sürüm artık sunucuda yok.");
    if (this.state[app].active === target) throw new DockerError(409, "Bu sürüm zaten yayında.");
    return this.enqueue(id, app, async (release, log) => {
      const previous = this.jobs.get(target);
      await this.update(release, { status: "starting", commit: previous?.commit, message: previous?.message, kind: previous?.kind });
      log.add(`${target} numaralı sürüm yeniden açılıyor`);
      await this.docker.raw("POST", `/containers/${kept.container}/start`);
      await this.update(release, { status: "checking" });
      try {
        await this.waitHealthy(kept, log);
      } catch (err) {
        await this.docker.raw("POST", `/containers/${kept.container}/stop?t=10`, { timeoutMs: 60_000 }).catch(() => {});
        throw err;
      }
      await this.activate(app, kept, log);
      await this.update(release, { status: "live" });
      log.add("Önceki sürüm yayında.");
    });
  }

  deployPackage(input: PackageInput): Promise<Release> {
    return this.enqueue(input.id, input.app, (release, log) => this.runPackage(input, release, log), masker(Object.values(input.env)));
  }

  /**
   * Yeni sürüm verinin kopyasıyla açılır, eski sürüm ve verisi olduğu gibi
   * durur: güncelleme bozulursa eskisi yeniden başlatılır. Kopya tutarlı olsun
   * diye uygulama kopyalama sırasında kapalıdır.
   */
  private async runPackage(input: PackageInput, release: Release, log: Log) {
    const current = this.state[input.app]?.releases.find((item) => item.id === this.state[input.app].active);
    if (current && !current.data) throw new ReleaseError("Bu ad başka türde bir uygulamaya ait.");
    // Yedek bitince uygulamayı yeniden açar; aynı anda iki sürüm çalışmasın.
    if (this.backingUp.has(input.app)) throw new ReleaseError("Bu uygulamanın yedeği alınıyor. Bitince yeniden deneyin.");
    await this.requireRoom(Math.min(input.memory_mb, 1024), 3);
    // Etiket yalnız okunur kalsın diye saklanır; indirme özetle yapılır.
    const image = input.image.replace(/:[^/@]+@/, "@");
    await this.update(release, { status: "pulling", kind: "package", message: input.version });
    log.add(`İndiriliyor: ${input.image}`);
    await this.pull(image);

    const volume = `${NAME_PREFIX}${input.app}-veri-${input.id}`;
    let container: string | null = null;
    let stopped = false;
    try {
      const port = await this.freePort();
      container = await this.create(input, input.port, image, port, [{ name: volume.slice(NAME_PREFIX.length), path: input.data_path }]);
      if (input.backup) {
        await this.update(release, { status: "copying" });
        const { file, meta } = await this.checkedBackup(input.app, input.backup);
        if (meta.data_path !== input.data_path) throw new ReleaseError("Yedek bu uygulamaya uymuyor.");
        log.add(`Yedekten yükleniyor: ${new Date(Number(meta.id)).toISOString()}`);
        await this.putData(container, input.data_path, createReadStream(file).pipe(createGunzip()));
      }
      if (current) {
        await this.update(release, { status: "copying" });
        stopped = true;
        await this.docker.raw("POST", `/containers/${current.container}/stop?t=30`, { timeoutMs: 60_000 });
        if (!input.backup) {
          log.add("Uygulama durduruldu, verisi yeni sürüme kopyalanıyor.");
          await this.putData(container, input.data_path, await this.docker.archive("GET", archivePath(current.container, current.data!.path)));
        }
      }
      await this.update(release, { status: "starting" });
      await this.docker.raw("POST", `/containers/${container}/start`);
      await this.update(release, { status: "checking" });
      const kept: Kept = {
        id: input.id, container, image, port, health_path: input.health_path, host: input.host,
        data: { volume, path: input.data_path, version: input.version },
      };
      await this.waitHealthy(kept, log, PACKAGE_HEALTH_TIMEOUT);
      await this.activate(input.app, kept, log);
      await this.update(release, { status: "live" });
      log.add(`${input.version} sürümü yayında.`);
    } catch (err) {
      if (container) await this.docker.raw("DELETE", `/containers/${container}?force=1`).catch(() => {});
      await this.docker.raw("DELETE", `/volumes/${volume}`).catch(() => {});
      if (current && stopped) {
        await this.docker.raw("POST", `/containers/${current.container}/start`);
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
  private async dataOf(app: string, active: Kept | undefined): Promise<{ path: string; version: string } | null> {
    if (!active) return null;
    if (active.data) return active.data;
    const { Mounts } = await this.docker.json<{ Mounts: Array<{ Name?: string; Destination: string }> | null }>("GET", `/containers/${active.container}/json`);
    const mount = (Mounts ?? []).find((item) => item.Name === dataVolume(app));
    return mount ? { path: mount.Destination, version: this.jobs.get(active.id)?.commit?.slice(0, 7) ?? String(active.id) } : null;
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
    try {
      await this.requireRoom(0, 3).catch((err: Error) => {
        throw new DockerError(507, err.message);
      });
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await this.docker.raw("POST", `/containers/${active.container}/stop?t=30`, { timeoutMs: 60_000 });
      try {
        const source = await this.docker.archive("GET", archivePath(active.container, data.path));
        await pipeline(source, createGzip({ level: 5 }), createWriteStream(`${file}.new`, { mode: 0o600 }));
      } finally {
        // Kaldırma sırasında da başarısız yedekten sonra uygulama açık kalmalı.
        if (restart) await this.docker.raw("POST", `/containers/${active.container}/start`);
      }
      const meta: AppBackup = {
        id, image: active.image, version: data.version, data_path: data.path,
        size_bytes: (await fs.stat(`${file}.new`)).size, sha256: await digest(`${file}.new`),
      };
      await fs.rename(`${file}.new`, file);
      await this.write(`backups/${app}/${id}.json`, meta);
      if (!temporary) for (const old of (await this.backups(app)).slice(KEEP_BACKUPS)) await this.deleteBackup(app, old.id);
      return meta;
    } catch (err) {
      await fs.rm(`${file}.new`, { force: true });
      if (!restart) await this.docker.raw("POST", `/containers/${active.container}/start`).catch(() => {});
      throw err;
    } finally {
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
  private async activate(app: string, next: Kept, log: Log) {
    const before = this.state[app];
    const old = before?.releases.find((release) => release.id === before.active);
    const releases = [next, ...(before?.releases ?? []).filter((release) => release.id !== next.id)];
    const keep = next.data ? 2 : KEEP;
    this.state[app] = { active: next.id, releases: releases.slice(0, keep) };
    await this.write("apps.json", this.state);
    await this.relay.set(app, next.port);
    log.add("Trafik yeni konteynere çevrildi.");
    if (old && old.id !== next.id) {
      await sleep(10_000);
      await this.docker.raw("POST", `/containers/${old.container}/stop?t=20`, { timeoutMs: 60_000 }).catch(() => {});
    }
    for (const expired of releases.slice(keep)) await this.discard(expired);
  }

  private async discard(kept: Kept) {
    await this.docker.raw("DELETE", `/containers/${kept.container}?force=1&v=0`).catch(() => {});
    await this.docker.raw("DELETE", `/images/${encodeURIComponent(kept.image)}`).catch(() => {});
    if (kept.data) await this.docker.raw("DELETE", `/volumes/${kept.data.volume}`).catch(() => {});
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
    if (deleteData) await fs.rm(this.file("backups", app), { recursive: true, force: true });
    await this.docker.raw("DELETE", `/networks/${NAME_PREFIX}${app}`).catch(() => {});
    delete this.state[app];
    await this.write("apps.json", this.state);
    for (const job of [...this.jobs.values()].filter((item) => item.app === app)) {
      this.jobs.delete(job.id);
      await fs.rm(this.file("releases", `${job.id}.json`), { force: true });
      await fs.rm(this.file("logs", `${job.id}.log`), { force: true });
    }
  }

  private async requireRoom(memoryMb = 1100, diskGb = 5) {
    const { available } = await hostMemoryMb();
    if (available < memoryMb) throw new ReleaseError(`Boş bellek yetersiz: en az ${memoryMb} MB gerekli, ${available} MB var.`);
    const disk = await fs.statfs(this.work);
    const free = Math.floor((disk.bavail * disk.bsize) / 1024 ** 3);
    if (free < diskGb) throw new ReleaseError(`Boş disk yetersiz: en az ${diskGb} GB gerekli, ${free} GB var.`);
  }

  async inspectSource(input: z.infer<typeof sourceInput>): Promise<Plan & { commit: string }> {
    const source = await fs.mkdtemp(this.file("src", "look-"));
    try {
      const { commit, root } = await this.fetchSource(input, source, null);
      return { ...(await detect(root)), commit };
    } catch (err) {
      if (err instanceof ReleaseError || err instanceof DetectError) throw new DockerError(422, err.message);
      throw err;
    } finally {
      await fs.rm(source, { recursive: true, force: true });
    }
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

  private async fetchSource(input: z.infer<typeof sourceInput>, dir: string, log: Log | null) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const env = gitEnv(input.token);
    const git = (args: string[], timeoutMs = 30_000) => execute("git", ["-C", dir, ...args], { env, timeoutMs });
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

  private async build(input: ReleaseInput, plan: Plan, root: string, image: string, log: Log) {
    const names = Object.keys(input.env);
    const args = ["buildx", "build", "--builder", BUILDER, "--load", "--progress=plain", "--provenance=false", "-t", image];
    let dockerfile = path.join(root, "Dockerfile");
    if (plan.kind === "dockerfile") {
      // Bağ olan Dockerfile, agent'ın kendi dosyalarını derlemeye taşıyabilirdi.
      if ((await readInside(root, "Dockerfile")) === null) throw new ReleaseError("Dockerfile okunamadı.");
      // Tarayıcıya zaten açık olan değişkenler; gizli değerler imaj geçmişine yazılmaz.
      for (const name of names.filter((item) => PUBLIC_ENV.test(item))) args.push("--build-arg", name);
    } else {
      dockerfile = `${this.file("src", String(input.id))}.Dockerfile`;
      await fs.writeFile(dockerfile, dockerfileFor(plan, names, input.volumes.map((volume) => volume.path)));
      const hash = createHash("sha256").update(JSON.stringify(input.env)).digest("hex").slice(0, 16);
      args.push("--build-arg", `SP_ENV_HASH=${hash}`);
      for (const name of names) args.push("--secret", `id=${name},env=SP_SECRET_${name}`);
    }
    const env: NodeJS.ProcessEnv = {
      ...(plan.kind === "dockerfile"
        ? Object.fromEntries(names.filter((name) => PUBLIC_ENV.test(name)).map((name) => [name, input.env[name]]))
        : Object.fromEntries(names.map((name) => [`SP_SECRET_${name}`, input.env[name]]))),
      ...this.cliEnv(),
    };
    await this.ensureBuilder(log);
    log.add("Derleme başladı");
    try {
      const { code, timedOut } = await execute("docker", [...args, "-f", dockerfile, root], {
        env,
        timeoutMs: BUILD_TIMEOUT,
        onLine: (line) => log.add(line),
      });
      if (timedOut) throw new ReleaseError("Derleme 20 dakikada bitmediği için durduruldu.");
      if (code !== 0) throw new ReleaseError("Derleme başarısız. Nedeni günlüğün sonunda yazar.");
    } finally {
      await fs.rm(`${this.file("src", String(input.id))}.Dockerfile`, { force: true });
      // Boşta bellek tutmasın; önbelleği bir sonraki derleme için kalır.
      await execute("docker", ["buildx", "stop", BUILDER], { env: this.cliEnv(), timeoutMs: 60_000 });
    }
  }

  private cliEnv(): NodeJS.ProcessEnv {
    return {
      PATH: process.env.PATH,
      HOME: "/tmp",
      DOCKER_CONFIG: "/tmp/docker",
      BUILDX_CONFIG: this.file("buildx"),
      DOCKER_HOST: this.dockerHost,
    };
  }

  /** Derleme, sınırları olan kendi konteynerinde çalışır; siteleri yavaşlatamaz. */
  private async ensureBuilder(log: Log) {
    const cli = (args: string[], timeoutMs = 60_000) => execute("docker", args, { env: this.cliEnv(), timeoutMs });
    if ((await cli(["buildx", "inspect", BUILDER])).code === 0) return;
    const { total } = await hostMemoryMb();
    const memory = Math.min(4096, Math.max(1024, Math.floor(total / 2)));
    const cores = (await this.docker.json<{ NCPU: number }>("GET", "/info")).NCPU;
    const quota = Math.max(1, Math.floor(cores / 2)) * 100_000;
    const config = this.file("buildkitd.toml");
    await fs.writeFile(config, '[worker.oci]\n  gc = true\n  maxUsedSpace = "8GB"\n  minFreeSpace = "5GB"\n');
    log.add(`Derleyici hazırlanıyor (en çok ${memory} MB bellek, ${quota / 100_000} çekirdek)`);
    const created = await cli([
      "buildx", "create", "--name", BUILDER, "--driver", "docker-container", "--buildkitd-config", config,
      "--driver-opt", `memory=${memory}m`, "--driver-opt", `memory-swap=${memory}m`,
      "--driver-opt", "cpu-period=100000", "--driver-opt", `cpu-quota=${quota}`, "--driver-opt", "restart-policy=no",
    ]);
    if (created.code !== 0) throw new ReleaseError(`Derleyici hazırlanamadı: ${created.output.trim().split("\n").pop()?.slice(0, 200)}`);
  }

  private async freePort(): Promise<number> {
    const kept = new Set(Object.values(this.state).flatMap((app) => app.releases.map((release) => release.port)));
    // 32768 ve üstünü Linux giden bağlantılara dağıtır; duran bir sürümün portu
    // orada olsaydı geri dönüşte başkasının elinde olabilirdi.
    for (let port = 28_000; port < 29_000; port++) {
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

  /** Konteyneri açmadan hazırlar. */
  private async create(
    input: Pick<ReleaseInput, "id" | "app" | "env" | "memory_mb" | "cpus">,
    port: number,
    image: string,
    hostPort: number,
    volumes: ReleaseInput["volumes"],
  ): Promise<string> {
    const network = await this.docker.raw("GET", `/networks/${NAME_PREFIX}${input.app}`).catch(() => null);
    if (!network) await this.docker.raw("POST", "/networks/create", { body: { Name: NAME_PREFIX + input.app, Labels: { [MANAGED]: "1" } } });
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
    const Id = await this.create(input, plan.port, image, hostPort, input.volumes);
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

  private async waitHealthy(kept: Kept, log: Log, timeoutMs = HEALTH_TIMEOUT) {
    log.add(`Sağlık kontrolü: ${kept.health_path}`);
    const end = Date.now() + timeoutMs;
    let last = "yanıt yok";
    let good = 0;
    while (Date.now() < end) {
      const { State } = await this.docker.json<{ State: { Running: boolean; ExitCode: number; OOMKilled: boolean; Restarting: boolean } }>(
        "GET",
        `/containers/${kept.container}/json`,
      );
      if (!State.Running || State.Restarting) {
        await this.appLog(kept, log);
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
    await this.appLog(kept, log);
    throw new ReleaseError(
      `Sağlık kontrolü geçmedi (${kept.health_path}: ${last}). Uygulama 0.0.0.0 adresini ve PORT değişkenindeki portu dinlemeli.`,
    );
  }

  private async appLog(kept: Kept, log: Log) {
    const data = await this.docker.raw("GET", `/containers/${kept.container}/logs?stdout=1&stderr=1&tail=60`).catch(() => null);
    if (!data) return;
    log.add("Uygulamanın son satırları:");
    for (const line of demuxLogs(data).split("\n")) log.add(line);
  }
}

/** Depodan yayınlanan uygulamanın kalıcı alanı (panelde lib/apps.ts dataVolume). */
const dataVolume = (app: string) => `${NAME_PREFIX}${app}-veri`;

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

async function planFor(input: ReleaseInput, root: string): Promise<Plan> {
  const plan = await detect(root).catch((err: Error) => {
    // Başlatma komutu elle yazıldıysa package.json içinde "start" olması gerekmez.
    if (err instanceof DetectError && input.start_command) return err.plan;
    throw err;
  });
  const base: Plan = plan ?? {
    kind: "node", install_command: "npm install", build_command: null, start_command: null, output_dir: null, node_version: "24",
    runtime_version: null, system_packages: [], assets: false, port: 3000,
  };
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
  { env, timeoutMs, onLine, maxOutput = 64 * 1024 }: { env: NodeJS.ProcessEnv; timeoutMs: number; onLine?: (line: string) => void; maxOutput?: number },
): Promise<{ code: number; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let rest = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
    }, timeoutMs);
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
      if (rest && onLine) onLine(rest);
      resolve({ code: code ?? 1, output, timedOut });
    });
  });
}
