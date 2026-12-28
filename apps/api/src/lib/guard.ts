import net from "node:net";
import type { FastifyRequest } from "fastify";
import { env } from "../env.js";
import { clientIp } from "./client-ip.js";

/**
 * Sunucudaki güvenlik servisiyle (guard/, security-module.sh) konuşma.
 *
 * Panel güvenlik duvarına kendisi dokunmaz: tanımlı bir işlemi ister, neyin
 * uygulanacağına ve neyin reddedileceğine servis karar verir. Yönetim portlarını
 * koruyan denetimler bu yüzden orada durur.
 */
export class GuardError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

const MAX_ANSWER = 8 * 1024 * 1024;

function exchange(line: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(env.GUARD_SOCKET);
    const chunks: Buffer[] = [];
    let size = 0;
    socket.setTimeout(timeoutMs, () => socket.destroy(new GuardError("Güvenlik servisi yanıt vermedi.", 504)));
    socket.on("connect", () => socket.write(line));
    socket.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_ANSWER) socket.destroy(new GuardError("Güvenlik servisinin yanıtı çok büyük.", 502));
      else chunks.push(chunk);
    });
    socket.on("error", (err: NodeJS.ErrnoException) => {
      const absent = err.code === "ENOENT" || err.code === "ECONNREFUSED";
      reject(absent ? new GuardError("Güvenlik servisi bu sunucuda çalışmıyor.", 503) : err);
    });
    socket.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

export interface GuardActor {
  name: string;
  ip: string;
}

export async function askGuard<T>(op: string, args: Record<string, unknown> = {}, actor?: GuardActor, timeoutMs = 45_000): Promise<T> {
  const raw = await exchange(`${JSON.stringify({ op, args, actor })}\n`, timeoutMs);
  let answer: { ok: boolean; result?: T; error?: string; status?: number };
  try {
    answer = JSON.parse(raw);
  } catch {
    throw new GuardError("Güvenlik servisi yanıt vermedi.", 502);
  }
  if (!answer.ok) throw new GuardError(answer.error ?? "İşlem yapılamadı.", answer.status ?? 500);
  return answer.result as T;
}

export const guardActor = (request: FastifyRequest): GuardActor => ({
  name: request.currentUser?.email ?? "panel",
  ip: clientIp(request),
});

/** Hatalı panel girişini Fail2ban'a bildirir. Servis yoksa giriş akışı etkilenmez. */
export function reportFailedLogin(request: FastifyRequest): void {
  askGuard("logins.panel", { address: clientIp(request) }, undefined, 3_000).catch((err: unknown) => {
    if (!(err instanceof GuardError)) request.log.warn({ err }, "hatalı giriş güvenlik servisine bildirilemedi");
  });
}
