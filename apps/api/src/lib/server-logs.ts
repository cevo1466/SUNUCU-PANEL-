import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { rootArgs } from "./root.js";
import { isServiceUp, SERVICES } from "./server-health.js";
import { PROJECT_ROOT } from "../env.js";

const execFileAsync = promisify(execFile);

/** Panelin kendi yazdığı günlükler; root gerekmeden okunur. */
const PANEL_LOGS = {
  api: "ops/api.log",
  web: "ops/web.log",
  adminer: "ops/adminer.log",
  postgres: "ops/run/postgres.boot.log",
  backup: "ops/backup.log",
  watchdog: "ops/watchdog.log",
  ssl: "ops/ssl-renew.log",
} as const;
/** Root'a ait günlükler; ops/scripts/server-log.sh okur. */
const ROOT_LOGS = ["nginx", "mail", "dns", "ftp", "cron", "php", "mariadb", "docker"] as const;

export type LogSource = keyof typeof PANEL_LOGS | (typeof ROOT_LOGS)[number];
export const LOG_SOURCES = [...Object.keys(PANEL_LOGS), ...ROOT_LOGS] as LogSource[];

const MAX_LINES = 500;
const MAX_BYTES = 512 * 1024;

/**
 * Günlüğe düşmüş parola ve anahtarları gizler. Adres satırındaki
 * `?token=…` ile `Authorization: …` ve `password=…` biçimlerini kapsar.
 */
export function maskSecrets(text: string): string {
  return text
    .replace(
      /\b([\w-]*(?:password|passwd|parola|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w-]*)(["']?\s*[=:]\s*["']?)[^\s"'&,;}]+/gi,
      "$1$2***",
    )
    .replace(/\b(authorization["']?\s*[:=]\s*["']?(?:bearer|basic)?\s*)[^\s"',;}]+/gi, "$1***")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, "$1***@");
}

function lastLines(text: string): string[] {
  // Terminal renk kodları tarayıcıda anlamsız işaretlere dönüşür.
  const clean = maskSecrets(text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, ""));
  return clean.split("\n").filter((line) => line.trim()).slice(-MAX_LINES);
}

async function readTail(file: string): Promise<string> {
  const handle = await fs.open(file, "r").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (!handle) return "";
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - MAX_BYTES);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - start), 0, size - start, start);
    const text = buffer.toString("utf8", 0, bytesRead);
    // Ortadan başlanan ilk satır yarımdır.
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    await handle.close();
  }
}

async function readRootLog(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("sudo", rootArgs("server-log.sh", ...args), {
    timeout: 20_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

export async function readServerLog(source: LogSource): Promise<string[]> {
  const file = PANEL_LOGS[source as keyof typeof PANEL_LOGS];
  return lastLines(file ? await readTail(path.join(PROJECT_ROOT, file)) : await readRootLog(source));
}

export async function readSiteLog(domainName: string, type: "access" | "error"): Promise<string[]> {
  return lastLines(await readRootLog("site", domainName, type));
}

export class ServiceRestartError extends Error {}

const PANEL_SERVICES = ["api", "web", "adminer"];

/** @returns Servis ayrı bir süreçte yeniden başlıyorsa true; sonucu istemci izler. */
export async function restartService(name: string): Promise<boolean> {
  if (!SERVICES.find((service) => service.name === name)?.restart) {
    throw new ServiceRestartError("Bu servis panelden yeniden başlatılamaz.");
  }
  if (PANEL_SERVICES.includes(name)) {
    // API kendini de durdurabildiği için komut ondan bağımsız yaşamalı; kısa
    // gecikme bu isteğin yanıtının tarayıcıya ulaşmasını sağlar.
    spawn("sh", ["-c", 'sleep 1; exec "$0" restart "$1"', path.join(PROJECT_ROOT, "ops/scripts/service.sh"), name], {
      detached: true,
      stdio: "ignore",
    }).unref();
    return true;
  }
  try {
    await execFileAsync("sudo", rootArgs("service-ctl.sh", "restart", name), { timeout: 120_000 });
  } catch (err) {
    const { stderr, message } = err as Error & { stderr?: string };
    throw new ServiceRestartError(stderr?.trim().split("\n").slice(-4).join(" ") || message);
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (await isServiceUp(name)) return false;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new ServiceRestartError("Komut tamamlandı ama servis yanıt vermiyor. Günlüğüne bakın.");
}
