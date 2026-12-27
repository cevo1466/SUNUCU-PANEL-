import http from "node:http";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Docker'ın kendi hata iletisini ve durum kodunu taşır. */
export class DockerError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const MAX_BODY = 8 * 1024 * 1024;

interface Options {
  body?: unknown;
  timeoutMs?: number;
}

/**
 * Rootless Docker'ın Engine API'si. Komut satırı kullanılmaz: ortam
 * değişkenleri süreç listesinde görünmez ve komutun kendisini etkileyemez.
 */
export function dockerClient(socketPath: string) {
  function raw(method: string, path: string, { body, timeoutMs = 30_000 }: Options = {}): Promise<Buffer> {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          socketPath,
          method,
          path,
          headers: { host: "docker", ...(payload && { "content-type": "application/json", "content-length": payload.length }) },
        },
        (response) => {
          const parts: Buffer[] = [];
          let size = 0;
          response.on("data", (part: Buffer) => {
            size += part.length;
            if (size > MAX_BODY) request.destroy(new DockerError(502, "Docker yanıtı çok büyük."));
            else parts.push(part);
          });
          response.on("error", reject);
          response.on("end", () => {
            const data = Buffer.concat(parts);
            const status = response.statusCode ?? 500;
            if (status < 400) {
              resolve(data);
              return;
            }
            let message = data.toString("utf8").trim();
            try {
              message = (JSON.parse(message) as { message?: string }).message ?? message;
            } catch {
              /* düz metin hata */
            }
            reject(new DockerError(status, message || `Docker ${status} döndürdü.`));
          });
        },
      );
      const timer = setTimeout(() => request.destroy(new DockerError(504, "Docker zamanında yanıt vermedi.")), timeoutMs);
      request.on("close", () => clearTimeout(timer));
      request.on("error", (err: NodeJS.ErrnoException) =>
        reject(err instanceof DockerError ? err : new DockerError(503, `Ayrı Docker'a ulaşılamadı (${err.code ?? err.message}).`)),
      );
      request.end(payload);
    });
  }

  /**
   * Konteynerdeki klasörü tar akışı olarak okur veya yazar (konteyner duruyorken
   * de çalışır). Veri belleğe alınmaz; büyük klasörlerde de sınır disktir.
   */
  function archive(method: "GET" | "PUT", path: string, source?: Readable): Promise<http.IncomingMessage> {
    return new Promise((resolve, reject) => {
      const request = http.request(
        { socketPath, method, path, headers: { host: "docker", ...(source && { "content-type": "application/x-tar" }) }, timeout: 300_000 },
        (response) => {
          const status = response.statusCode ?? 500;
          if (status < 400) return resolve(response);
          let text = "";
          response.on("data", (part: Buffer) => (text = (text + part.toString("utf8")).slice(0, 2000)));
          response.on("end", () => reject(new DockerError(status, `Veri kopyalanamadı: ${text.trim()}`)));
        },
      );
      request.on("timeout", () => request.destroy(new DockerError(504, "Veri kopyalanırken Docker yanıt vermedi.")));
      request.on("error", (err) => reject(err instanceof DockerError ? err : new DockerError(503, `Veri kopyalanamadı: ${err.message}`)));
      if (source) pipeline(source, request).catch(reject);
      else request.end();
    });
  }

  return {
    raw,
    archive,
    async json<T>(method: string, path: string, options?: Options): Promise<T> {
      const data = await raw(method, path, options);
      return (data.length ? JSON.parse(data.toString("utf8")) : null) as T;
    },
  };
}
export type DockerClient = ReturnType<typeof dockerClient>;

/** Günlük akışını satırlara ayırır: her parçanın başında 8 baytlık başlık vardır. */
export function demuxLogs(data: Buffer): string {
  const parts: Buffer[] = [];
  let at = 0;
  while (at + 8 <= data.length) {
    // Terminalli konteynerin günlüğünde başlık yoktur.
    if (data[at] > 2 || data[at + 1] || data[at + 2] || data[at + 3]) return data.toString("utf8");
    const length = data.readUInt32BE(at + 4);
    parts.push(data.subarray(at + 8, at + 8 + length));
    at += 8 + length;
  }
  return Buffer.concat(parts).toString("utf8");
}

interface CpuStats {
  cpu_usage?: { total_usage?: number };
  system_cpu_usage?: number;
  online_cpus?: number;
}
export interface RawStats {
  cpu_stats?: CpuStats;
  precpu_stats?: CpuStats;
  memory_stats?: { usage?: number; limit?: number; stats?: { inactive_file?: number } };
}

/** Ölçülemeyen değer 0 değil null döner. */
export function summarizeStats(raw: RawStats): { cpu_percent: number | null; memory_bytes: number | null } {
  const { cpu_stats: now, precpu_stats: before, memory_stats: memory } = raw;
  const used = (now?.cpu_usage?.total_usage ?? NaN) - (before?.cpu_usage?.total_usage ?? NaN);
  const system = (now?.system_cpu_usage ?? NaN) - (before?.system_cpu_usage ?? NaN);
  const cpu = system > 0 && used >= 0 ? (used / system) * (now?.online_cpus ?? 1) * 100 : null;
  return {
    cpu_percent: cpu === null ? null : Math.round(cpu * 10) / 10,
    memory_bytes: memory?.usage === undefined ? null : memory.usage - (memory.stats?.inactive_file ?? 0),
  };
}
