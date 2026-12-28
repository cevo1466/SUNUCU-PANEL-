import type { ComposeService } from "./compose.js";
import type { DockerClient } from "./docker.js";
import { DetectError } from "./detect.js";
import { containerConfig, MANAGED, NAME_PREFIX } from "./spec.js";

/** Uygulamanın web dışındaki servisi (veritabanı, kuyruk, işçi). Sürümler arasında çalışmaya devam eder. */
export interface Side {
  container: string;
  image: string;
  /** Tanımının özeti; değişmediyse servis yeniden başlatılmaz. */
  hash: string;
}

/** Bütün veri alanları yardımcı konteynerde bu klasörün altında toplanır. */
export const DATA_ROOT = "/sp-data";
/** Uygulama adında _ olamaz: "a" uygulamasının alanı "a-b" uygulamasınınkiyle karışmaz. */
export const volumePrefix = (app: string) => `${NAME_PREFIX}${app}_`;

/**
 * Müşterinin Compose projesinde uygulamanın sınırı bütün servislerin toplamıdır;
 * yoksa on servisli proje paketin on katını kullanırdı. Dosyada kendi sınırı
 * yazan servis onu alır, kalanı ötekiler eşit bölüşür.
 */
export function shareLimits(services: ComposeService[], memory_mb: number, cpus: number): (service: ComposeService) => { memory_mb: number; cpus: number } {
  const fixed = services.reduce((sum, service) => sum + (service.memory_mb ?? 0), 0);
  const open = services.filter((service) => service.memory_mb === null).length;
  const each = open ? Math.floor((memory_mb - fixed) / open) : 0;
  if (fixed > memory_mb || (open && each < 32)) {
    throw new DetectError(`${memory_mb} MB bellek ${services.length} servise yetmiyor. Uygulamanın belleğini artırın veya Compose dosyasındaki sınırları küçültün.`);
  }
  const cpu = Math.max(0.05, Math.floor((cpus / services.length) * 100) / 100);
  return (service) => ({ memory_mb: service.memory_mb ?? each, cpus: cpu });
}

interface ServiceInput {
  app: string;
  service: ComposeService;
  name: string;
  image: string;
  volumes: Record<string, string>;
  memory_mb: number;
  cpus: number;
  web?: { port: number; hostPort: number };
}

export function serviceBody({ app, service, name, image, volumes, memory_mb, cpus, web }: ServiceInput) {
  const config = containerConfig({
    name, image, env: service.env, port: web?.port ?? null, volumes: [], network: app,
    memory_mb: Math.min(service.memory_mb ?? memory_mb, memory_mb), cpus, restart: !service.job,
  });
  const health = service.healthcheck;
  return {
    ...config,
    ...(service.command && { Cmd: service.command }),
    ...(service.entrypoint && { Entrypoint: service.entrypoint }),
    ...(service.user && { User: service.user }),
    ...(service.working_dir && { WorkingDir: service.working_dir }),
    ...(health && {
      Healthcheck: {
        ...(health.test.length && { Test: health.test }),
        Interval: health.interval, Timeout: health.timeout, Retries: health.retries, StartPeriod: health.start_period,
      },
    }),
    Labels: { ...config.Labels, "studio-panel.app": app, "studio-panel.service": service.name },
    HostConfig: {
      ...config.HostConfig,
      Mounts: service.volumes.map((volume) => ({
        Type: "volume", Source: volumes[volume.name], Target: volume.path, ReadOnly: volume.read_only,
        VolumeOptions: { Labels: { [MANAGED]: "1" } },
      })),
      ...(service.tmpfs.length && { Tmpfs: Object.fromEntries(service.tmpfs.map((folder) => [folder, ""])) }),
      ...(web && { PortBindings: { [`${web.port}/tcp`]: [{ HostIp: "127.0.0.1", HostPort: String(web.hostPort) }] } }),
    },
    // Servisler birbirine Compose'daki adlarıyla ulaşır.
    NetworkingConfig: { EndpointsConfig: { [NAME_PREFIX + app]: { Aliases: [service.name] } } },
  };
}

export async function createService(docker: DockerClient, input: ServiceInput): Promise<string> {
  const { Id } = await docker.json<{ Id: string }>("POST", `/containers/create?name=${NAME_PREFIX}${input.name}`, { body: serviceBody(input) });
  return Id;
}

/** Hiç başlatılmayan konteyner: veri alanlarını yalnız kopyalamak için bir araya getirir. */
export async function withVolumes<T>(docker: DockerClient, app: string, image: string, volumes: Record<string, string>, use: (container: string) => Promise<T>): Promise<T> {
  const { Id } = await docker.json<{ Id: string }>("POST", "/containers/create", {
    body: {
      Image: image,
      Cmd: ["true"],
      Labels: { [MANAGED]: "1", "studio-panel.app": app },
      HostConfig: {
        NetworkMode: "none",
        Mounts: Object.entries(volumes).map(([key, volume]) => ({
          Type: "volume", Source: volume, Target: `${DATA_ROOT}/${key}`, VolumeOptions: { NoCopy: true, Labels: { [MANAGED]: "1" } },
        })),
      },
    },
  });
  try {
    return await use(Id);
  } finally {
    await docker.raw("DELETE", `/containers/${Id}?force=1&v=0`).catch(() => {});
  }
}

export const readData = (docker: DockerClient, container: string) =>
  docker.archive("GET", `/containers/${container}/archive?path=${encodeURIComponent(DATA_ROOT)}`);
export async function writeData(docker: DockerClient, container: string, source: import("node:stream").Readable): Promise<void> {
  (await docker.archive("PUT", `/containers/${container}/archive?copyUIDGID=1&path=%2F`, source)).resume();
}

/** Servis dururken çağrılır; kaynağa yazmaz. */
export const copyVolume = (docker: DockerClient, app: string, image: string, key: string, from: string, to: string) =>
  withVolumes(docker, app, image, { [key]: from }, (source) =>
    withVolumes(docker, app, image, { [key]: to }, async (target) => writeData(docker, target, await readData(docker, source))),
  );

export async function appVolumes(docker: DockerClient, app: string): Promise<string[]> {
  const { Volumes } = await docker.json<{ Volumes: Array<{ Name: string }> | null }>("GET", "/volumes");
  return (Volumes ?? []).map((volume) => volume.Name).filter((name) => name.startsWith(volumePrefix(app)));
}
