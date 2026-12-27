import fs from "node:fs";
import http from "node:http";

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
      (response) => {
        const parts: Buffer[] = [];
        let size = 0;
        response.on("data", (part: Buffer) => {
          size += part.length;
          if (size > MAX_BODY) request.destroy(new Error("yanıt çok büyük"));
          else parts.push(part);
        });
        response.on("error", reject);
        response.on("end", () => {
          const status = response.statusCode ?? 500;
          let data: unknown = null;
          try {
            data = JSON.parse(Buffer.concat(parts).toString("utf8"));
          } catch {
            /* aşağıda hata olarak ele alınır */
          }
          if (status < 400 && data !== null) resolve(data as T);
          else reject(new AppsAgentError(status < 400 ? 502 : status, (data as { error?: string } | null)?.error ?? "Uygulama servisi hata verdi."));
        });
      },
    );
    const timer = setTimeout(() => request.destroy(new Error("zaman aşımı")), timeoutMs);
    request.on("close", () => clearTimeout(timer));
    request.on("error", (err) =>
      reject(err instanceof AppsAgentError ? err : new AppsAgentError(503, `Uygulama servisine ulaşılamadı (${err.message}).`)),
    );
    request.end(payload);
  });
}
