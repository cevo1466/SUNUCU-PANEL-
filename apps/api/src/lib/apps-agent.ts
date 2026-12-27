import fs from "node:fs";
import http from "node:http";
import { pipeline } from "node:stream/promises";

/** apps-module.sh enable ile açılan agent'ın soketi. Yoksa modül kapalıdır. */
const SOCKET = process.env.APPS_AGENT_SOCKET ?? "/var/lib/panel-state/apps/agent.sock";
const MAX_BODY = 16 * 1024 * 1024;

export class AppsAgentError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function appsModuleEnabled(): boolean {
  return fs.existsSync(SOCKET);
}

async function readJson<T>(response: http.IncomingMessage): Promise<T> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of response as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY) throw new AppsAgentError(502, "Uygulama servisinin yanıtı çok büyük.");
    parts.push(part);
  }
  const status = response.statusCode ?? 500;
  let data: unknown = null;
  try {
    data = JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    /* aşağıda hata olarak ele alınır */
  }
  if (status < 400 && data !== null) return data as T;
  throw new AppsAgentError(status < 400 ? 502 : status, (data as { error?: string } | null)?.error ?? "Uygulama servisi hata verdi.");
}

const unreachable = (err: Error) =>
  err instanceof AppsAgentError ? err : new AppsAgentError(503, `Uygulama servisine ulaşılamadı (${err.message}).`);

export function callAgent<T>(method: string, path: string, body?: unknown, timeoutMs = 70_000): Promise<T> {
  if (!appsModuleEnabled()) return Promise.reject(new AppsAgentError(409, "Uygulamalar modülü kapalı."));
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        socketPath: SOCKET,
        method,
        path: `/v1${path}`,
        headers: { host: "agent", ...(payload && { "content-type": "application/json", "content-length": payload.length }) },
      },
      (response) => readJson<T>(response).then(resolve, reject),
    );
    const timer = setTimeout(() => request.destroy(new Error("zaman aşımı")), timeoutMs);
    request.on("close", () => clearTimeout(timer));
    request.on("error", (err) => reject(unreachable(err)));
    request.end(payload);
  });
}

/** Büyük dosya: belleğe alınmaz, beş dakika hiç veri akmazsa kesilir. */
function transfer(method: "GET" | "PUT", path: string, file?: string): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const headers = { host: "agent", ...(file && { "content-type": "application/gzip", "content-length": fs.statSync(file).size }) };
    const request = http.request({ socketPath: SOCKET, method, path: `/v1${path}`, headers, timeout: 300_000 }, resolve);
    request.on("timeout", () => request.destroy(new Error("zaman aşımı")));
    request.on("error", (err) => reject(unreachable(err)));
    if (file) pipeline(fs.createReadStream(file), request).catch((err: Error) => reject(unreachable(err)));
    else request.end();
  });
}

export async function downloadFromAgent(path: string, file: string): Promise<void> {
  const response = await transfer("GET", path);
  if (response.statusCode !== 200) await readJson(response);
  await pipeline(response, fs.createWriteStream(file, { mode: 0o600 })).catch((err: Error) => {
    throw unreachable(err);
  });
}

export async function uploadToAgent(path: string, file: string): Promise<void> {
  await readJson(await transfer("PUT", path, file));
}
