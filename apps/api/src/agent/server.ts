import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import type { ServerOptions as HttpsOptions } from "node:https";
import type { Readable } from "node:stream";
import Fastify from "fastify";
import { z, ZodError } from "zod";
import { demuxLogs, DockerError, summarizeStats, type DockerClient, type RawStats } from "./docker.js";
import { DetectError } from "./detect.js";
import { NODE_LOG_SOURCES, readNodeInfo, readNodeLogs, readNodeMetrics, readNodeServices, restartNodeService } from "./node.js";
import { type AppBackup, appName, archiveId, backupId, branchesInput, importInput, packageInput, releaseInput, rollbackInput, sourceInput, type Releases } from "./releases.js";
import { containerConfig, containerInput, containerUpdateInput, imageRef, limitsInput, MANAGED, NAME_PREFIX, objectId, resourceName } from "./spec.js";
import { type NodeWeb, siteInput, siteName } from "./web.js";

interface RawContainer {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  Created: number;
  Labels: Record<string, string>;
  Ports: Array<{ PrivatePort: number; PublicPort?: number }>;
}

/** Uygulamaların derleyicisi; kullanıcının konteyneri değildir. */
const isBuilder = (item: { Names: string[] }) => item.Names.some((name) => name.startsWith("/buildx_buildkit_"));
const isPrev = (name: string) => name.endsWith(".prev");

interface InspectedContainer {
  Id: string;
  Name: string;
  Config: {
    Image: string;
    Env: string[] | null;
    Labels: Record<string, string> | null;
    ExposedPorts?: Record<string, Record<string, never>> | null;
  };
  HostConfig: {
    PortBindings?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null> | null;
    Memory?: number;
    MemorySwap?: number;
    NanoCpus?: number;
    RestartPolicy?: { Name?: string } | null;
    NetworkMode?: string;
  };
  Mounts?: Array<{
    Type?: string;
    Name?: string;
    Destination: string;
    RW?: boolean;
  }>;
  State?: {
    Running?: boolean;
  };
}

const idParam = z.object({ id: objectId });
const nameBody = z.object({ name: resourceName }).strict();

export interface AgentOptions {
  /** Uzak mTLS kipinde zorunlu taşıyıcı belirteç; yerel Unix soketinde kullanılmaz. */
  authToken?: string;
  /** Tanımlıysa agent HTTPS + mTLS ile dinler. */
  https?: HttpsOptions;
  /** Uzak sunucunun kendi web kapısı. */
  web?: NodeWeb;
}

function tokenMatches(expected: string, header: unknown): boolean {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(expected);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

/**
 * Agent: ham Docker API'sini geçirmez, yalnız aşağıdaki işlemleri yapar.
 * Ulaşabildiği tek Docker, sp-apps kullanıcısının rootless Docker'ıdır.
 */
export function buildAgent(docker: DockerClient, releases: Releases, options: AgentOptions = {}) {
  const app = Fastify({
    logger: { level: "warn" },
    bodyLimit: 8 * 1024 * 1024,
    ...(options.https ? { https: options.https } : {}),
  });

  if (options.authToken) {
    const expected = options.authToken;
    app.addHook("onRequest", async (request, reply) => {
      if (!tokenMatches(expected, request.headers.authorization)) {
        reply.code(401).send({ error: "Yetkisiz agent isteği." });
        return reply;
      }
    });
  }

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ZodError) {
      reply.code(400).send({ error: err.issues[0]?.message ?? "Geçersiz istek." });
    } else if (err instanceof DetectError) {
      reply.code(422).send({ error: err.message, ...(err.plan ? { plan: err.plan } : {}) });
    } else if (err instanceof DockerError) {
      reply.code(err.status).send({ error: err.message });
    } else {
      app.log.error(err);
      reply.code(500).send({ error: "Uygulama servisi beklenmeyen bir hata verdi." });
    }
  });

  const listContainers = async (all = true) =>
    (await docker.json<RawContainer[]>("GET", `/containers/json?all=${all}`)).filter((item) => !isBuilder(item));

  async function pullImage(ref: string): Promise<void> {
    let output: Buffer;
    try {
      output = await docker.raw("POST", `/images/create?fromImage=${encodeURIComponent(ref)}`, { timeoutMs: 600_000 });
    } catch (err) {
      throw new DockerError(400, (err as Error).message.slice(0, 300));
    }
    const failed = /"error":"((?:[^"\\]|\\.)*)"/.exec(output.toString("utf8"));
    if (failed) throw new DockerError(400, failed[1].slice(0, 300));
  }

  app.get("/v1/info", async () => {
    const info = await docker.json<Record<string, unknown>>("GET", "/info");
    return {
      version: info.ServerVersion,
      containers: info.Containers,
      running: info.ContainersRunning,
      images: info.Images,
      cpus: info.NCPU,
      memory_bytes: info.MemTotal,
      busy: releases.busy(),
    };
  });

  const requireWeb = () => {
    if (!options.web) throw new DockerError(409, "Bu sunucuda alan adı yayını kurulu değil. Kurulum betiğini yeniden çalıştırın.");
    return options.web;
  };
  const siteOf = (request: { params: unknown }) => siteName.parse((request.params as { domain: string }).domain);
  app.get("/v1/web", () => requireWeb().status());
  app.put("/v1/web/sites/:domain", async (request) => {
    await requireWeb().publish(siteOf(request), siteInput.parse(request.body));
    return { ok: true };
  });
  app.delete("/v1/web/sites/:domain", async (request) => {
    await requireWeb().unpublish(siteOf(request));
    return { ok: true };
  });
  app.post("/v1/web/sites/:domain/certificate", async (request) => {
    await requireWeb().issueNow(siteOf(request));
    return { ok: true };
  });

  app.get("/v1/containers", async () => {
    const items = await listContainers();
    const prevMap = new Map<string, { id: string; image: string }>();
    for (const item of items) {
      const cleanName = item.Names[0]?.replace(/^\//, "") ?? item.Id.slice(0, 12);
      if (isPrev(cleanName)) {
        prevMap.set(cleanName.slice(0, -5), { id: item.Id, image: item.Image });
      }
    }
    return items
      .filter((item) => {
        const cleanName = item.Names[0]?.replace(/^\//, "") ?? item.Id.slice(0, 12);
        return !isPrev(cleanName);
      })
      .map((item) => {
        const cleanName = item.Names[0]?.replace(/^\//, "") ?? item.Id.slice(0, 12);
        return {
          id: item.Id.slice(0, 12),
          name: cleanName,
          image: item.Image,
          state: item.State,
          status: item.Status,
          created_at: new Date(item.Created * 1000).toISOString(),
          ports: [...new Set(item.Ports.map((port) => port.PrivatePort))],
          project: item.Labels["com.docker.compose.project"] ?? null,
          app: item.Labels["studio-panel.app"] ?? null,
          can_rollback: prevMap.has(cleanName),
          previous_image: prevMap.get(cleanName)?.image ?? null,
        };
      });
  });

  app.get("/v1/stats", async () => {
    const running = await listContainers(false);
    return Promise.all(
      running.map(async ({ Id }) => {
        const raw = await docker.json<RawStats>("GET", `/containers/${Id}/stats?stream=false`).catch(() => ({}));
        return { id: Id.slice(0, 12), ...summarizeStats(raw) };
      }),
    );
  });

  app.get("/v1/containers/:id", async (request) => {
    const { id } = idParam.parse(request.params);
    const item = await docker.json<{
      Id: string;
      Name: string;
      Config: { Image: string; Env: string[] | null };
      HostConfig: { Memory: number; NanoCpus: number };
      Mounts: Array<{ Name?: string; Destination: string }>;
      State: { ExitCode: number; OOMKilled: boolean; Health?: { Status: string } };
      NetworkSettings: { Networks: Record<string, unknown> };
    }>("GET", `/containers/${id}/json`);
    return {
      id: item.Id.slice(0, 12),
      name: item.Name.replace(/^\//, ""),
      image: item.Config.Image,
      memory_mb: item.HostConfig.Memory ? Math.round(item.HostConfig.Memory / 1048576) : null,
      cpus: item.HostConfig.NanoCpus ? item.HostConfig.NanoCpus / 1e9 : null,
      // Değerler parola taşıyabilir; yalnız adlar gösterilir.
      env_names: (item.Config.Env ?? []).map((line) => line.split("=")[0]),
      volumes: item.Mounts.map((mount) => ({ name: mount.Name ?? null, path: mount.Destination })),
      networks: Object.keys(item.NetworkSettings.Networks),
      health: item.State.Health?.Status ?? null,
      exit_code: item.State.ExitCode,
      out_of_memory: item.State.OOMKilled,
    };
  });

  app.put("/v1/containers/:id/limits", async (request) => {
    const { id } = idParam.parse(request.params);
    const { memory_mb, cpus } = limitsInput.parse(request.body);
    const bytes = memory_mb * 1024 * 1024;
    await docker.raw("POST", `/containers/${id}/update`, {
      body: { Memory: bytes, MemorySwap: bytes, NanoCpus: Math.round(cpus * 1e9) },
    });
    return { ok: true };
  });

  app.get("/v1/containers/:id/logs", async (request) => {
    const { id } = idParam.parse(request.params);
    const { tail } = z.object({ tail: z.coerce.number().int().min(1).max(2000).default(300) }).parse(request.query);
    const data = await docker.raw("GET", `/containers/${id}/logs?stdout=1&stderr=1&timestamps=1&tail=${tail}`);
    return { lines: demuxLogs(data).split("\n").filter(Boolean) };
  });

  app.post("/v1/containers", async (request, reply) => {
    const input = containerInput.parse(request.body);
    const name = NAME_PREFIX + input.name;
    const { Id } = await docker.json<{ Id: string }>("POST", `/containers/create?name=${name}`, { body: containerConfig(input) });
    try {
      await docker.raw("POST", `/containers/${Id}/start`);
    } catch (err) {
      // Açılamayan konteyner adı işgal etmesin; adlı veri alanları durur.
      await docker.raw("DELETE", `/containers/${Id}?force=1`).catch(() => {});
      throw err;
    }
    reply.code(201);
    return { id: Id.slice(0, 12), name };
  });

  for (const action of ["start", "stop", "restart"] as const) {
    app.post(`/v1/containers/:id/${action}`, async (request) => {
      const { id } = idParam.parse(request.params);
      await docker.raw("POST", `/containers/${id}/${action}${action === "start" ? "" : "?t=15"}`, { timeoutMs: 60_000 });
      return { ok: true };
    });
  }

  app.post("/v1/containers/:id/update", async (request) => {
    const { id } = idParam.parse(request.params);
    const { image, pull } = containerUpdateInput.parse(request.body);
    const ref = /[:@][^/]+$/.test(image) ? image : `${image}:latest`;
    const info = await docker.json<InspectedContainer>("GET", `/containers/${id}/json`);
    const cleanName = info.Name.replace(/^\//, "");
    if (info.Config.Labels?.["studio-panel.app"]) {
      throw new DockerError(409, "Bu konteyner bir uygulamanın sürümü. Uygulamalarım sayfasından yönetin.");
    }
    if (isPrev(cleanName)) {
      throw new DockerError(409, "Önceki sürüm konteyneri doğrudan güncellenemez.");
    }

    let hasLocal = false;
    if (!pull) {
      try {
        await docker.raw("GET", `/images/${encodeURIComponent(ref)}/json`);
        hasLocal = true;
      } catch {
        hasLocal = false;
      }
    }
    if (pull || !hasLocal) {
      await pullImage(ref);
    }

    const prevName = `${cleanName}.prev`;
    await docker.raw("DELETE", `/containers/${encodeURIComponent(prevName)}?force=1&v=0`, { timeoutMs: 60_000 }).catch(() => {});

    const wasRunning = Boolean(info.State?.Running);
    if (wasRunning) {
      await docker.raw("POST", `/containers/${info.Id}/stop?t=15`, { timeoutMs: 60_000 });
    }
    try {
      await docker.raw("POST", `/containers/${info.Id}/rename?name=${encodeURIComponent(prevName)}`);
    } catch (err) {
      if (wasRunning) {
        await docker.raw("POST", `/containers/${info.Id}/start`, { timeoutMs: 60_000 }).catch(() => {});
      }
      throw new DockerError(400, `Konteyner güncellenemedi, önceki sürüm korundu: ${(err as Error).message}`);
    }

    const portBindings: Record<string, Array<{ HostIp: string; HostPort: string }>> = {};
    for (const [port, bindings] of Object.entries(info.HostConfig.PortBindings ?? {})) {
      if (Array.isArray(bindings) && bindings.some((binding) => binding.HostIp === "127.0.0.1")) {
        portBindings[port] = [{ HostIp: "127.0.0.1", HostPort: "" }];
      }
    }

    const mounts = (info.Mounts ?? [])
      .filter((mount): mount is { Type: string; Name: string; Destination: string; RW?: boolean } => mount.Type === "volume" && Boolean(mount.Name))
      .map((mount) => ({
        Type: "volume",
        Source: mount.Name,
        Target: mount.Destination,
        ReadOnly: Boolean(mount.RW === false),
        VolumeOptions: { Labels: { [MANAGED]: "1" } },
      }));

    const memory = info.HostConfig.Memory || 256 * 1024 * 1024;
    const createBody = {
      Image: ref,
      Env: info.Config.Env ?? [],
      Labels: {
        [MANAGED]: "1",
        ...(info.Config.Labels?.["studio-panel.name"] ? { "studio-panel.name": info.Config.Labels["studio-panel.name"] } : {}),
      },
      ...(info.Config.ExposedPorts && Object.keys(info.Config.ExposedPorts).length > 0 ? { ExposedPorts: info.Config.ExposedPorts } : {}),
      HostConfig: {
        ...(Object.keys(portBindings).length > 0 ? { PortBindings: portBindings } : {}),
        Mounts: mounts,
        Memory: memory,
        MemorySwap: info.HostConfig.MemorySwap || memory,
        NanoCpus: info.HostConfig.NanoCpus || 500_000_000,
        PidsLimit: 512,
        CapDrop: ["NET_RAW", "MKNOD", "AUDIT_WRITE"],
        SecurityOpt: ["no-new-privileges"],
        RestartPolicy: info.HostConfig.RestartPolicy?.Name === "unless-stopped" ? { Name: "unless-stopped" } : { Name: "no" },
        ...(info.HostConfig.NetworkMode && info.HostConfig.NetworkMode.startsWith(NAME_PREFIX)
          ? { NetworkMode: info.HostConfig.NetworkMode }
          : {}),
      },
    };

    let newId: string | null = null;
    try {
      const created = await docker.json<{ Id: string }>("POST", `/containers/create?name=${encodeURIComponent(cleanName)}`, { body: createBody });
      newId = created.Id;
      if (wasRunning) {
        await docker.raw("POST", `/containers/${newId}/start`, { timeoutMs: 60_000 });
      }
    } catch (err) {
      if (newId) {
        await docker.raw("DELETE", `/containers/${newId}?force=1&v=0`, { timeoutMs: 60_000 }).catch(() => {});
      }
      await docker.raw("POST", `/containers/${info.Id}/rename?name=${encodeURIComponent(cleanName)}`).catch(() => {});
      if (wasRunning) {
        await docker.raw("POST", `/containers/${info.Id}/start`, { timeoutMs: 60_000 }).catch(() => {});
      }
      throw new DockerError(400, `Konteyner güncellenemedi, önceki sürüm korundu: ${(err as Error).message}`);
    }

    return { id: newId.slice(0, 12), name: cleanName, image: ref, previous_image: info.Config.Image };
  });

  app.post("/v1/containers/:id/rollback", async (request) => {
    const { id } = idParam.parse(request.params);
    const info = await docker.json<InspectedContainer>("GET", `/containers/${id}/json`);
    const cleanName = info.Name.replace(/^\//, "");
    if (info.Config.Labels?.["studio-panel.app"]) {
      throw new DockerError(409, "Bu konteyner bir uygulamanın sürümü. Uygulamalarım sayfasından yönetin.");
    }
    if (isPrev(cleanName)) {
      throw new DockerError(409, "Önceki sürüm konteyneri doğrudan geri döndürülemez.");
    }

    const prevName = `${cleanName}.prev`;
    let prev: InspectedContainer;
    try {
      prev = await docker.json<InspectedContainer>("GET", `/containers/${encodeURIComponent(prevName)}/json`);
    } catch (err) {
      if (err instanceof DockerError && err.status === 404) {
        throw new DockerError(404, "Bu konteynerin geri dönülecek önceki sürümü yok.");
      }
      throw err;
    }

    const wasRunning = Boolean(info.State?.Running);
    if (wasRunning) {
      await docker.raw("POST", `/containers/${info.Id}/stop?t=15`, { timeoutMs: 60_000 });
    }

    const tmpName = `${cleanName}.rb-tmp`;
    await docker.raw("DELETE", `/containers/${encodeURIComponent(tmpName)}?force=1&v=0`, { timeoutMs: 60_000 }).catch(() => {});

    let renamedCurrent = false;
    let renamedPrev = false;
    try {
      await docker.raw("POST", `/containers/${info.Id}/rename?name=${encodeURIComponent(tmpName)}`);
      renamedCurrent = true;
      await docker.raw("POST", `/containers/${prev.Id}/rename?name=${encodeURIComponent(cleanName)}`);
      renamedPrev = true;
      if (wasRunning) {
        await docker.raw("POST", `/containers/${prev.Id}/start`, { timeoutMs: 60_000 });
      }
    } catch (err) {
      if (renamedPrev) {
        await docker.raw("POST", `/containers/${prev.Id}/rename?name=${encodeURIComponent(prevName)}`).catch(() => {});
      }
      if (renamedCurrent) {
        await docker.raw("POST", `/containers/${info.Id}/rename?name=${encodeURIComponent(cleanName)}`).catch(() => {});
      }
      if (wasRunning) {
        await docker.raw("POST", `/containers/${info.Id}/start`, { timeoutMs: 60_000 }).catch(() => {});
      }
      throw new DockerError(400, `Önceki sürüme dönülemedi: ${(err as Error).message}`);
    }

    await docker.raw("DELETE", `/containers/${encodeURIComponent(tmpName)}?force=1&v=0`, { timeoutMs: 60_000 }).catch(() => {});
    return { id: prev.Id.slice(0, 12), name: cleanName, image: prev.Config.Image };
  });

  app.delete("/v1/containers/:id", async (request) => {
    const { id } = idParam.parse(request.params);
    const { Name, Config } = await docker.json<{ Name: string; Config: { Labels: Record<string, string> | null } }>(
      "GET",
      `/containers/${id}/json`,
    );
    if (Config.Labels?.["studio-panel.app"]) {
      throw new DockerError(409, "Bu konteyner bir uygulamanın sürümü. Uygulamalarım sayfasından yönetin.");
    }
    const cleanName = Name.replace(/^\//, "");
    // v=0: adsız veri alanları da kendiliğinden silinmez.
    await docker.raw("DELETE", `/containers/${id}?force=1&v=0`, { timeoutMs: 60_000 });
    await docker.raw("DELETE", `/containers/${encodeURIComponent(`${cleanName}.prev`)}?force=1&v=0`, { timeoutMs: 60_000 }).catch(() => {});
    return { ok: true };
  });

  app.get("/v1/images", async () => {
    const images = await docker.json<Array<{ Id: string; RepoTags: string[] | null; Size: number; Created: number }>>("GET", "/images/json");
    return images.map((image) => ({
      id: image.Id.replace("sha256:", "").slice(0, 12),
      tags: (image.RepoTags ?? []).filter((tag) => tag !== "<none>:<none>"),
      size_bytes: image.Size,
      created_at: new Date(image.Created * 1000).toISOString(),
    }));
  });

  // İndirme dakikalar sürebilir: istek beklemez, sonuç /v1/pulls ile okunur.
  const pulls = new Map<string, { image: string; status: "running" | "ok" | "failed"; error: string | null }>();
  app.get("/v1/pulls", async () => [...pulls.values()]);
  app.post("/v1/images/pull", async (request, reply) => {
    const { image } = z.object({ image: imageRef }).strict().parse(request.body);
    const ref = /[:@][^/]+$/.test(image) ? image : `${image}:latest`;
    const active = [...pulls.values()].filter((pull) => pull.status === "running");
    if (active.some((pull) => pull.image === ref)) throw new DockerError(409, "Bu imaj zaten indiriliyor.");
    if (active.length >= 2) throw new DockerError(409, "Aynı anda en çok 2 imaj indirilebilir.");
    pulls.delete(ref);
    pulls.set(ref, { image: ref, status: "running", error: null });
    for (const key of [...pulls.keys()].slice(0, -20)) pulls.delete(key);
    void docker
      .raw("POST", `/images/create?fromImage=${encodeURIComponent(ref)}`, { timeoutMs: 1_800_000 })
      .then((output) => {
        // İndirme hatası 200 yanıtının içinde, son satırda gelir.
        const failed = /"error":"((?:[^"\\]|\\.)*)"/.exec(output.toString("utf8"));
        if (failed) throw new Error(failed[1]);
        pulls.set(ref, { image: ref, status: "ok", error: null });
      })
      .catch((err: Error) => pulls.set(ref, { image: ref, status: "failed", error: err.message.slice(0, 300) }));
    reply.code(202);
    return { image: ref };
  });

  app.delete("/v1/images/:id", async (request) => {
    const { id } = idParam.parse(request.params);
    await docker.raw("DELETE", `/images/${id}`);
    return { ok: true };
  });

  app.get("/v1/volumes", async () => {
    const [volumes, containers] = await Promise.all([
      docker.json<{ Volumes: Array<{ Name: string; CreatedAt?: string }> | null }>("GET", "/volumes"),
      docker.json<Array<RawContainer & { Mounts: Array<{ Name?: string }> }>>("GET", "/containers/json?all=true"),
    ]);
    return (volumes.Volumes ?? []).map((volume) => ({
      name: volume.Name,
      created_at: volume.CreatedAt ?? null,
      used_by: containers
        .filter((item) => item.Mounts.some((mount) => mount.Name === volume.Name))
        .map((item) => item.Names[0]?.replace(/^\//, "")),
    }));
  });

  app.get("/v1/disk", async () => releases.disk());

  app.get("/v1/networks", async () => {
    const networks = await docker.json<Array<{ Id: string; Name: string; Driver: string; IPAM?: { Config?: Array<{ Subnet?: string }> } }>>("GET", "/networks");
    return networks.map((network) => ({
      id: network.Id.slice(0, 12),
      name: network.Name,
      driver: network.Driver,
      subnet: network.IPAM?.Config?.[0]?.Subnet ?? null,
      system: ["bridge", "host", "none"].includes(network.Name),
    }));
  });

  for (const [kind, path] of [["volumes", "/volumes/create"], ["networks", "/networks/create"]] as const) {
    app.post(`/v1/${kind}`, async (request, reply) => {
      const { name } = nameBody.parse(request.body);
      await docker.raw("POST", path, { body: { Name: NAME_PREFIX + name, Labels: { [MANAGED]: "1" } } });
      reply.code(201);
      return { name: NAME_PREFIX + name };
    });
    app.delete(`/v1/${kind}/:id`, async (request) => {
      const { id } = idParam.parse(request.params);
      await docker.raw("DELETE", `/${kind}/${id}`);
      return { ok: true };
    });
  }

  app.get("/v1/apps", async () => releases.apps());
  app.delete("/v1/apps/:name", async (request) => {
    const { data } = z.object({ data: z.enum(["keep", "delete"]).default("keep") }).parse(request.query);
    await releases.remove(appName.parse((request.params as { name: string }).name), data === "delete");
    return { ok: true };
  });
  app.post("/v1/apps/:name/start", async (request) => {
    const { disk_mb } = z.object({ disk_mb: z.number().int().positive().nullable().optional() }).strict().parse(request.body ?? {});
    await releases.restart(appName.parse((request.params as { name: string }).name), disk_mb);
    return { ok: true };
  });
  for (const action of ["park", "unpark"] as const) {
    app.post(`/v1/apps/:name/${action}`, async (request) => {
      await releases.park(appName.parse((request.params as { name: string }).name), action === "park");
      return { ok: true };
    });
  }
  app.post("/v1/packages", async (request, reply) => {
    reply.code(202);
    return releases.deployPackage(packageInput.parse(request.body));
  });
  const backupParams = z.object({ name: appName, id: backupId });
  /** Veritabanı parolası yalnız panelin kendi arşivine gider, yedek listesine girmez. */
  const listed = ({ db_password: _hidden, ...backup }: AppBackup) => backup;
  app.get("/v1/apps/:name/backups", async (request) => (await releases.backups(appName.parse((request.params as { name: string }).name))).map(listed));
  app.post("/v1/apps/:name/backups", async (request, reply) => {
    const { temporary } = z.object({ temporary: z.enum(["0", "1"]).default("0") }).strict().parse(request.query);
    reply.code(201);
    const backup = await releases.backup(appName.parse((request.params as { name: string }).name), { temporary: temporary === "1" });
    return temporary === "1" ? backup : listed(backup);
  });
  app.get("/v1/apps/:name/backups/:id/data", async (request, reply) => {
    const { name, id } = backupParams.parse(request.params);
    const { file, meta } = await releases.checkedBackup(name, id);
    return reply.header("content-length", meta.size_bytes).type("application/gzip").send(createReadStream(file));
  });
  // Gövde belleğe alınmaz, olduğu gibi diske akar.
  app.addContentTypeParser("application/gzip", (_request, payload, done) => done(null, payload));
  app.addContentTypeParser("application/zip", (_request, payload, done) => done(null, payload));
  app.addContentTypeParser("application/octet-stream", (_request, payload, done) => done(null, payload));
  app.post("/v1/archives", { bodyLimit: 210 * 1024 * 1024 }, async (request, reply) => {
    const query = z
      .object({
        root: sourceInput.shape.root.optional(),
        project_path: sourceInput.shape.project_path.optional(),
        limited: z.enum(["0", "1"]).optional(),
      })
      .parse(request.query ?? {});
    const saved = await releases.saveArchive(request.body as Readable, {
      root: query.root ?? "",
      project_path: query.project_path ?? null,
      limited: query.limited === "1",
    });
    reply.code(201);
    return saved;
  });
  app.post("/v1/archives/:id/detect", async (request) => {
    const id = archiveId.parse((request.params as { id: string }).id);
    const body = z
      .object({
        root: sourceInput.shape.root.default(""),
        project_path: sourceInput.shape.project_path,
      })
      .strict()
      .parse(request.body ?? {});
    return releases.inspectArchive(id, body.root, body.project_path);
  });
  app.delete("/v1/archives/:id", async (request) => {
    await releases.deleteArchive(archiveId.parse((request.params as { id: string }).id));
    return { ok: true };
  });
  app.put("/v1/apps/:name/backups/:id/data", { bodyLimit: Number.MAX_SAFE_INTEGER }, async (request, reply) => {
    const { name, id } = backupParams.parse(request.params);
    const meta = importInput.parse({ ...(request.query as object), id });
    reply.code(201);
    return listed(await releases.importBackup(name, meta, request.body as Readable));
  });
  app.delete("/v1/apps/:name/backups/:id", async (request) => {
    const { name, id } = backupParams.parse(request.params);
    await releases.deleteBackup(name, id);
    return { ok: true };
  });
  app.post("/v1/branches", async (request) => releases.branches(branchesInput.parse(request.body)));
  app.post("/v1/detect", async (request) => {
    const { limited, ...source } = sourceInput.extend({ limited: z.boolean().default(false) }).strict().parse(request.body);
    return releases.inspectSource(source, limited);
  });
  app.post("/v1/releases", async (request, reply) => {
    reply.code(202);
    return releases.deploy(releaseInput.parse(request.body));
  });
  app.post("/v1/rollback", async (request, reply) => {
    reply.code(202);
    return releases.rollback(rollbackInput.parse(request.body));
  });
  const releaseId = z.object({ id: z.coerce.number().int().positive() });
  app.get("/v1/releases/:id", async (request) => {
    const release = releases.get(releaseId.parse(request.params).id);
    if (!release) throw new DockerError(404, "Yayınlama kaydı bulunamadı.");
    return release;
  });
  app.get("/v1/releases/:id/logs", async (request) => ({ lines: await releases.log(releaseId.parse(request.params).id) }));

  // Çoklu sunucu düğüm uçları: gerçek host metrikleri, izinli servisler ve günlükler.
  app.get("/v1/host/info", async () => readNodeInfo());
  app.get("/v1/host/metrics", async () => readNodeMetrics(process.env.AGENT_DISK_PATH ?? "/"));
  app.get("/v1/host/services", async () => ({ services: await readNodeServices() }));
  app.post("/v1/host/services/:name/restart", async (request, reply) => {
    const { name } = z.object({ name: z.string().regex(/^[a-z0-9-]+$/) }).parse(request.params);
    const result = await restartNodeService(name);
    if (!result.ok) {
      reply.code(result.status ?? 409);
      return { error: result.error ?? "Servis yeniden başlatılamadı." };
    }
    return { ok: true };
  });
  app.get("/v1/host/logs/:source", async (request, reply) => {
    const { source } = request.params as { source: string };
    const known = NODE_LOG_SOURCES.find((item) => item === source);
    if (!known) {
      reply.code(404);
      return { error: "Bilinmeyen günlük kaynağı." };
    }
    const { lines } = z.object({ lines: z.coerce.number().int().min(10).max(300).default(200) }).parse(request.query);
    return { lines: await readNodeLogs(known, lines) };
  });

  return app;
}
