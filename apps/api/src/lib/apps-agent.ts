import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";

/** apps-module.sh enable ile açılan agent'ın soketi. Yoksa modül kapalıdır. */
const SOCKET = process.env.APPS_AGENT_SOCKET ?? "/var/lib/panel-state/apps/agent.sock";
/** Hesabın kendi çalışma ortamı (apps-accounts.sh enable <hesap no>). */
const socketOf = (account: number | null) => (account === null ? SOCKET : path.join(path.dirname(SOCKET), `h${account}`, "agent.sock"));
const MAX_BODY = 16 * 1024 * 1024;

export class AppsAgentError extends Error {
  constructor(
    public status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export function appsModuleEnabled(): boolean {
  return fs.existsSync(SOCKET);
}
/** Kendi ortamı açık olan hesaplar. */
export function accountRuntimes(): number[] {
  try {
    return fs.readdirSync(path.dirname(SOCKET)).flatMap((name) => {
      const account = Number(/^h(\d{1,9})$/.exec(name)?.[1] ?? NaN);
      return account && accountRuntimeReady(account) ? [account] : [];
    });
  } catch {
    return [];
  }
}
export const accountRuntimeReady = (account: number): boolean => fs.existsSync(socketOf(account));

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
  const obj = data as { error?: string; plan?: unknown } | null;
  throw new AppsAgentError(
    status < 400 ? 502 : status,
    obj?.error ?? "Uygulama servisi hata verdi.",
    obj?.plan !== undefined ? { plan: obj.plan } : undefined,
  );
}

const unreachable = (err: Error) =>
  err instanceof AppsAgentError ? err : new AppsAgentError(503, `Uygulama servisine ulaşılamadı (${err.message}).`);

const missing = (account: number | null) =>
  new AppsAgentError(409, account === null ? "Uygulamalar modülü kapalı." : "Hesabın ayrı çalışma ortamı kapalı.");

export function callAgent<T>(account: number | null, method: string, path: string, body?: unknown, timeoutMs = 70_000): Promise<T> {
  const socketPath = socketOf(account);
  if (!fs.existsSync(socketPath)) return Promise.reject(missing(account));
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        socketPath,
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
function transfer(
  account: number | null,
  method: "GET" | "PUT" | "POST",
  path: string,
  file?: string,
  contentType = "application/gzip",
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const socketPath = socketOf(account);
    if (!fs.existsSync(socketPath)) return reject(missing(account));
    const headers = { host: "agent", ...(file && { "content-type": contentType, "content-length": fs.statSync(file).size }) };
    const request = http.request({ socketPath, method, path: `/v1${path}`, headers, timeout: 300_000 }, resolve);
    request.on("timeout", () => request.destroy(new Error("zaman aşımı")));
    request.on("error", (err) => reject(unreachable(err)));
    if (file) pipeline(fs.createReadStream(file), request).catch((err: Error) => reject(unreachable(err)));
    else request.end();
  });
}

export async function downloadFromAgent(account: number | null, path: string, file: string): Promise<void> {
  const response = await transfer(account, "GET", path);
  if (response.statusCode !== 200) await readJson(response);
  await pipeline(response, fs.createWriteStream(file, { mode: 0o600 })).catch((err: Error) => {
    throw unreachable(err);
  });
}

export async function uploadToAgent(account: number | null, path: string, file: string): Promise<void> {
  await readJson(await transfer(account, "PUT", path, file));
}

export async function postArchiveToAgent<T>(account: number | null, path: string, file: string): Promise<T> {
  return readJson<T>(await transfer(account, "POST", path, file, "application/zip"));
}
