import Fastify from "fastify";
import { z, ZodError } from "zod";
import { demuxLogs, DockerError, summarizeStats, type DockerClient, type RawStats } from "./docker.js";
import { containerConfig, containerInput, imageRef, MANAGED, NAME_PREFIX, objectId, resourceName } from "./spec.js";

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

const idParam = z.object({ id: objectId });
const nameBody = z.object({ name: resourceName }).strict();

/**
 * Agent: ham Docker API'sini geçirmez, yalnız aşağıdaki işlemleri yapar.
 * Ulaşabildiği tek Docker, sp-apps kullanıcısının rootless Docker'ıdır.
 */
export function buildAgent(docker: DockerClient) {
  const app = Fastify({ logger: { level: "warn" }, bodyLimit: 8 * 1024 * 1024 });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ZodError) {
      reply.code(400).send({ error: err.issues[0]?.message ?? "Geçersiz istek." });
    } else if (err instanceof DockerError) {
      reply.code(err.status).send({ error: err.message });
    } else {
      app.log.error(err);
      reply.code(500).send({ error: "Uygulama servisi beklenmeyen bir hata verdi." });
    }
  });

  const listContainers = (all = true) => docker.json<RawContainer[]>("GET", `/containers/json?all=${all}`);

  app.get("/v1/info", async () => {
    const info = await docker.json<Record<string, unknown>>("GET", "/info");
    return {
      version: info.ServerVersion,
      containers: info.Containers,
      running: info.ContainersRunning,
      images: info.Images,
      cpus: info.NCPU,
      memory_bytes: info.MemTotal,
    };
  });

  app.get("/v1/containers", async () =>
    (await listContainers()).map((item) => ({
      id: item.Id.slice(0, 12),
      name: item.Names[0]?.replace(/^\//, "") ?? item.Id.slice(0, 12),
      image: item.Image,
      state: item.State,
      status: item.Status,
      created_at: new Date(item.Created * 1000).toISOString(),
      ports: [...new Set(item.Ports.map((port) => port.PrivatePort))],
      project: item.Labels["com.docker.compose.project"] ?? null,
    })),
  );

  app.get("/v1/stats", async () => {
    const running = await listContainers(false);
    return Promise.all(
      running.map(async ({ Id }) => {
        const raw = await docker.json<RawStats>("GET", `/containers/${Id}/stats?stream=false`).catch(() => ({}));
        return { id: Id.slice(0, 12), ...summarizeStats(raw) };
      }),
    );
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

  app.delete("/v1/containers/:id", async (request) => {
    const { id } = idParam.parse(request.params);
    // v=0: adsız veri alanları da kendiliğinden silinmez.
    await docker.raw("DELETE", `/containers/${id}?force=1&v=0`, { timeoutMs: 60_000 });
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

  app.post("/v1/images/pull", async (request) => {
    const { image } = z.object({ image: imageRef }).strict().parse(request.body);
    const ref = /[:@][^/]+$/.test(image) ? image : `${image}:latest`;
    const output = await docker.raw("POST", `/images/create?fromImage=${encodeURIComponent(ref)}`, { timeoutMs: 600_000 });
    // İndirme hatası 200 yanıtının içinde, son satırda gelir.
    const failed = /"error":"((?:[^"\\]|\\.)*)"/.exec(output.toString("utf8"));
    if (failed) throw new DockerError(502, `İmaj indirilemedi: ${failed[1]}`);
    return { ok: true };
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

  return app;
}
