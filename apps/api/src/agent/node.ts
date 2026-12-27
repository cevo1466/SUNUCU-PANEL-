import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import type { HostMetrics } from "@studio-panel/shared";
import { parseCpu, parseDiskstats, parseMeminfo, parseNetDev, ratesBetween, type HostCounters } from "../lib/host-metrics.js";

const execFileAsync = promisify(execFile);

export const AGENT_VERSION = "1.0.0";

export interface NodeServiceStatus {
  name: string;
  label: string;
  running: boolean | null;
  role: string;
  restartable: boolean;
  restart_note?: string;
  log?: NodeLogSource;
}

export const NODE_LOG_SOURCES = ["agent", "docker", "nginx", "system"] as const;
export type NodeLogSource = (typeof NODE_LOG_SOURCES)[number];

const NODE_SERVICES: Array<{
  name: string;
  label: string;
  unit: string;
  role: string;
  restartable: boolean;
  restart_note?: string;
  log?: NodeLogSource;
}> = [
  { name: "docker", label: "Docker", unit: "docker.service", role: "Konteyner çalışma ortamı", restartable: false, log: "docker" },
  { name: "nginx", label: "Nginx", unit: "nginx.service", role: "Web sunucusu ve ters vekil", restartable: true, restart_note: "Web bağlantıları kısa süre kesilir.", log: "nginx" },
  { name: "postfix", label: "Postfix", unit: "postfix.service", role: "E-posta iletimi (SMTP)", restartable: true, restart_note: "Gelen/giden e-posta kuyruğu kısa süre bekler." },
  { name: "dovecot", label: "Dovecot", unit: "dovecot.service", role: "Posta kutusu erişimi (IMAP/POP3)", restartable: true, restart_note: "Açık posta oturumları yeniden bağlanır." },
  { name: "redis", label: "Redis", unit: "redis-server.service", role: "Önbellek servisi", restartable: true, restart_note: "Bellekteki geçici önbellek yenilenir." },
  { name: "mariadb", label: "MariaDB", unit: "mariadb.service", role: "İlişkisel veritabanı (panelden kapatılmaz)", restartable: false },
  { name: "postgresql", label: "PostgreSQL", unit: "postgresql.service", role: "İlişkisel veritabanı (panelden kapatılmaz)", restartable: false },
  { name: "ssh", label: "SSH", unit: "ssh.service", role: "Uzaktan yönetim erişimi (panelden kapatılmaz)", restartable: false },
];

const readText = (file: string) => fs.readFile(file, "utf8").catch(() => "");

let previousCounters: HostCounters | null = null;

/**
 * Düğümün gerçek kaynak kullanımı (/proc ve /sys). Ölçülemeyen değer null döner;
 * hiçbir zaman sahte veya sıfır değer uydurulmaz.
 */
export async function readNodeMetrics(diskPath = "/"): Promise<HostMetrics> {
  const [stat, meminfo, loadavg, uptime, diskstats, disks, netDev, fsStats] = await Promise.all([
    readText("/proc/stat"),
    readText("/proc/meminfo"),
    readText("/proc/loadavg"),
    readText("/proc/uptime"),
    readText("/proc/diskstats"),
    fs.readdir("/sys/block").catch(() => []),
    readText("/proc/net/dev"),
    fs.statfs(diskPath).catch(() => null),
  ]);
  const counters: HostCounters = {
    atMs: Date.now(),
    cpu: parseCpu(stat),
    disk: parseDiskstats(diskstats, disks),
    net: parseNetDev(netDev),
  };
  const rates = ratesBetween(previousCounters, counters);
  previousCounters = counters;

  const load = loadavg.split(" ").slice(0, 3).map(Number);
  const uptimeSeconds = Number.parseFloat(uptime);
  return {
    cpu: { percent: rates.cpuPercent, cores: stat.match(/^cpu\d+ /gm)?.length || null },
    ...parseMeminfo(meminfo),
    load: load.length === 3 && load.every((n) => Number.isFinite(n)) ? [load[0], load[1], load[2]] : null,
    uptimeSeconds: Number.isFinite(uptimeSeconds) && uptimeSeconds > 0 ? Math.floor(uptimeSeconds) : null,
    inodes: fsStats && fsStats.files > 0 ? { total: fsStats.files, used: fsStats.files - fsStats.ffree } : null,
    diskIo: rates.disk,
    network: rates.net,
  };
}

export async function readNodeInfo(): Promise<{
  hostname: string;
  os_info: string;
  cpu_cores: number;
  memory_total_bytes: number;
  uptime_seconds: number;
  agent_version: string;
}> {
  const osRelease = await readText("/etc/os-release");
  const pretty = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osRelease)?.[1] ?? `${os.platform()} ${os.release()}`;
  return {
    hostname: os.hostname(),
    os_info: pretty.slice(0, 160),
    cpu_cores: os.cpus().length,
    memory_total_bytes: os.totalmem(),
    uptime_seconds: Math.floor(os.uptime()),
    agent_version: AGENT_VERSION,
  };
}

async function systemdUnitState(unit: string): Promise<boolean | null> {
  try {
    const { stdout } = await execFileAsync("systemctl", ["is-active", unit], { timeout: 3000 });
    return stdout.trim() === "active";
  } catch (err) {
    const out = String((err as { stdout?: string }).stdout ?? "").trim();
    if (out === "inactive" || out === "failed" || out === "deactivating") return false;
    // systemd yoksa veya birim bu sunucuda kurulu değilse dürüstçe null döner.
    return null;
  }
}

export async function readNodeServices(): Promise<NodeServiceStatus[]> {
  const allowRestart = process.env.AGENT_ALLOW_SERVICE_RESTART === "1";
  const rows = await Promise.all(
    NODE_SERVICES.map(async (svc) => ({
      name: svc.name,
      label: svc.label,
      running: await systemdUnitState(svc.unit),
      role: svc.role,
      restartable: allowRestart && svc.restartable,
      ...(svc.restart_note && { restart_note: svc.restart_note }),
      ...(svc.log && { log: svc.log }),
    })),
  );
  return rows;
}

export async function restartNodeService(name: string): Promise<{ ok: boolean; error?: string; status?: number }> {
  const svc = NODE_SERVICES.find((item) => item.name === name);
  if (!svc) return { ok: false, status: 404, error: "Bilinmeyen servis." };
  if (!svc.restartable) return { ok: false, status: 409, error: "Bu servis güvenlik nedeniyle uzaktan yeniden başlatılamaz." };
  if (process.env.AGENT_ALLOW_SERVICE_RESTART !== "1") {
    return { ok: false, status: 409, error: "Bu düğümde uzaktan servis yeniden başlatma kapalı (AGENT_ALLOW_SERVICE_RESTART=1 ile açılır)." };
  }
  try {
    await execFileAsync("sudo", ["-n", "systemctl", "restart", svc.unit], { timeout: 20_000 });
    return { ok: true };
  } catch (err) {
    return { ok: false, status: 500, error: `Servis yeniden başlatılamadı: ${(err as Error).message.slice(0, 200)}` };
  }
}

const REDACT_LOG = /(Authorization:\s*Bearer\s+|token[=:]\s*|password[=:]\s*|secret[=:]\s*)([^\s"',]+)/gi;

export async function readNodeLogs(source: NodeLogSource, maxLines = 200): Promise<string[]> {
  const lines = Math.max(10, Math.min(300, maxLines));
  const unitMap: Record<NodeLogSource, string[]> = {
    agent: ["-u", "studio-panel-node-agent.service"],
    docker: ["-u", "docker.service"],
    nginx: ["-u", "nginx.service"],
    system: ["-p", "warning"],
  };
  try {
    const { stdout } = await execFileAsync(
      "journalctl",
      [...unitMap[source], "-n", String(lines), "--no-pager", "-o", "short-iso"],
      { timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
    );
    const out = stdout
      .split("\n")
      .map((line) => line.replace(REDACT_LOG, "$1***"))
      .filter(Boolean);
    if (out.length > 0) return out;
  } catch {
    /* journalctl yetkisiz veya konteynerde yok; aşağıda dosya yedeği denenir */
  }
  const fallbackFiles: Partial<Record<NodeLogSource, string>> = {
    nginx: "/var/log/nginx/error.log",
    system: "/var/log/syslog",
  };
  const file = fallbackFiles[source];
  if (file) {
    const text = await readText(file);
    if (text) {
      return text
        .split("\n")
        .filter(Boolean)
        .slice(-lines)
        .map((line) => line.replace(REDACT_LOG, "$1***"));
    }
  }
  return [`${source} günlüğü bu düğümde henüz okunabilir kayıt içermiyor.`];
}
