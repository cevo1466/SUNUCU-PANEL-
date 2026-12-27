import fs from "node:fs/promises";
import type { HostMetrics } from "@studio-panel/shared";

/**
 * Sunucunun (panel konteynerinin değil) kaynak kullanımı.
 *
 * /proc/stat, meminfo, loadavg, uptime ve diskstats konteyner içinden de
 * sunucunun tamamını gösterir. Ağ sayaçları ise ağ ad alanına bağlıdır: buradan
 * yalnız panel konteynerinin trafiği okunabilir. Bütün siteler, posta ve DNS o
 * konteynerden geçtiği için bu değer "barındırma trafiği"dir, sunucu toplamı değil.
 *
 * Okunamayan değer null döner; sıfır yazılmaz.
 */

export interface HostCounters {
  atMs: number;
  /** Bütün çekirdeklerin toplam ve boşta geçen süresi (tick). */
  cpu: { total: number; idle: number } | null;
  /** Fiziksel disklerin toplam okunan/yazılan baytı. */
  disk: { read: number; write: number } | null;
  net: { rx: number; tx: number } | null;
}

export function parseCpu(stat: string): HostCounters["cpu"] {
  const values = /^cpu\s+(.+)$/m.exec(stat)?.[1].trim().split(/\s+/).map(Number);
  if (!values || values.length < 5 || values.some((value) => !Number.isFinite(value))) return null;
  // guest süreleri user/nice içinde zaten sayılır; ilk 8 alan toplamı verir.
  const total = values.slice(0, 8).reduce((sum, value) => sum + value, 0);
  return { total, idle: values[3] + values[4] };
}

export function parseMeminfo(meminfo: string): Pick<HostMetrics, "memory" | "swap"> {
  const bytes = (key: string): number | null => {
    const match = new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(meminfo);
    return match ? Number(match[1]) * 1024 : null;
  };
  const total = bytes("MemTotal");
  const available = bytes("MemAvailable");
  const swapTotal = bytes("SwapTotal");
  const swapFree = bytes("SwapFree");
  return {
    memory: total && available !== null ? { totalBytes: total, usedBytes: total - available } : null,
    swap: swapTotal !== null && swapFree !== null ? { totalBytes: swapTotal, usedBytes: swapTotal - swapFree } : null,
  };
}

/** @param disks /sys/block içindeki adlar; bölümler burada olmadığı için iki kez sayılmaz. */
export function parseDiskstats(diskstats: string, disks: string[]): HostCounters["disk"] {
  // Sanal aygıtların trafiği altındaki fiziksel diskte zaten sayılır.
  const physical = new Set(disks.filter((name) => !/^(loop|ram|zram|dm-|md|sr|fd|nbd)/.test(name)));
  let found = false;
  const sum = { read: 0, write: 0 };
  for (const line of diskstats.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (!physical.has(fields[2])) continue;
    found = true;
    // Çekirdek, aygıttan bağımsız olarak 512 baytlık sektör sayar.
    sum.read += Number(fields[5]) * 512;
    sum.write += Number(fields[9]) * 512;
  }
  return found ? sum : null;
}

export function parseNetDev(netDev: string): HostCounters["net"] {
  const match = /^\s*eth0:\s*(.+)$/m.exec(netDev);
  if (!match) return null;
  const fields = match[1].trim().split(/\s+/).map(Number);
  return { rx: fields[0], tx: fields[8] };
}

const perSecond = (now: number, before: number, elapsedMs: number): number | null =>
  // Sayaç geri gittiyse (aygıt değişti, taştı) oran uydurulmaz.
  now < before || elapsedMs <= 0 ? null : Math.round(((now - before) / elapsedMs) * 1000);

export function ratesBetween(before: HostCounters | null, now: HostCounters) {
  const elapsed = before ? now.atMs - before.atMs : 0;
  const ticks = before?.cpu && now.cpu ? now.cpu.total - before.cpu.total : 0;
  const idle = before?.cpu && now.cpu ? now.cpu.idle - before.cpu.idle : 0;
  return {
    cpuPercent: ticks > 0 ? Number(Math.min(100, Math.max(0, (1 - idle / ticks) * 100)).toFixed(1)) : null,
    disk:
      before?.disk && now.disk
        ? {
            readBps: perSecond(now.disk.read, before.disk.read, elapsed),
            writeBps: perSecond(now.disk.write, before.disk.write, elapsed),
          }
        : { readBps: null, writeBps: null },
    net:
      before?.net && now.net
        ? { rxBps: perSecond(now.net.rx, before.net.rx, elapsed), txBps: perSecond(now.net.tx, before.net.tx, elapsed) }
        : { rxBps: null, txBps: null },
  };
}

const read = (file: string) => fs.readFile(file, "utf8").catch(() => "");

let previous: HostCounters | null = null;

/** Yalnız örnekleyici çağırır: ikinci bir okuyucu hız penceresini bozar. */
export async function sampleHost(diskPath: string): Promise<HostMetrics> {
  const [stat, meminfo, loadavg, uptime, diskstats, disks, netDev, fsStats] = await Promise.all([
    read("/proc/stat"),
    read("/proc/meminfo"),
    read("/proc/loadavg"),
    read("/proc/uptime"),
    read("/proc/diskstats"),
    fs.readdir("/sys/block").catch(() => []),
    read("/proc/net/dev"),
    fs.statfs(diskPath).catch(() => null),
  ]);
  const counters: HostCounters = {
    atMs: Date.now(),
    cpu: parseCpu(stat),
    disk: parseDiskstats(diskstats, disks),
    net: parseNetDev(netDev),
  };
  const rates = ratesBetween(previous, counters);
  previous = counters;

  const load = loadavg.split(" ").slice(0, 3).map(Number);
  const uptimeSeconds = Number.parseFloat(uptime);
  return {
    cpu: { percent: rates.cpuPercent, cores: stat.match(/^cpu\d+ /gm)?.length || null },
    ...parseMeminfo(meminfo),
    load: load.length === 3 && load.every(Number.isFinite) ? (load as [number, number, number]) : null,
    uptimeSeconds: Number.isFinite(uptimeSeconds) ? Math.floor(uptimeSeconds) : null,
    // btrfs gibi dosya sistemleri inode sınırı bildirmez (files = 0).
    inodes: fsStats && fsStats.files > 0 ? { total: fsStats.files, used: fsStats.files - fsStats.ffree } : null,
    diskIo: rates.disk,
    network: rates.net,
  };
}
