import assert from "node:assert/strict";
import { parseCpu, parseDiskstats, parseMeminfo, parseNetDev, ratesBetween, type HostCounters } from "./host-metrics.js";
import { averageSamples } from "./metrics-history.js";
import { maskSecrets } from "./server-logs.js";
import { rateLimitAddress } from "./client-ip.js";
import type { MonitoringSample } from "@studio-panel/shared";

/** Çekirdek dosyalarının ayrıştırılmasını bilinen içerikle sınar. */
export function runMonitoringSelfTest(): void {
  // Giriş sınırı: IPv4 tek tek, IPv6 /64 bloğuyla sayılır; yazım farkı sayacı değiştirmez.
  assert.equal(rateLimitAddress("203.0.113.7"), "203.0.113.7");
  assert.equal(rateLimitAddress("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(rateLimitAddress("2001:db8:1:2::5"), "2001:db8:1:2::/64");
  assert.equal(rateLimitAddress("2001:0DB8:0001:0002:ffff:1:2:3"), "2001:db8:1:2::/64");
  assert.equal(rateLimitAddress("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(rateLimitAddress("::1"), "0:0:0:0::/64");
  assert.equal(rateLimitAddress("64:ff9b::192.0.2.1"), "64:ff9b:0:0::/64");

  // guest (9. alan) user içinde zaten sayılır, toplama girmemeli.
  assert.deepEqual(parseCpu("cpu  100 0 50 800 50 0 0 0 30 0\ncpu0 1 1 1 1 1\n"), { total: 1000, idle: 850 });
  assert.equal(parseCpu(""), null);

  const memory = parseMeminfo("MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 400 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n");
  assert.deepEqual(memory.memory, { totalBytes: 1_024_000, usedBytes: 614_400 });
  assert.deepEqual(memory.swap, { totalBytes: 0, usedBytes: 0 });
  assert.deepEqual(parseMeminfo(""), { memory: null, swap: null });

  const diskstats = [
    "   8       0 sda 10 0 100 0 20 0 200 0 0 0 0",
    "   8       1 sda1 10 0 100 0 20 0 200 0 0 0 0",
    " 253       0 dm-0 10 0 100 0 20 0 200 0 0 0 0",
    " 259       0 nvme0n1 1 0 1 0 1 0 2 0 0 0 0",
  ].join("\n");
  assert.deepEqual(parseDiskstats(diskstats, ["sda", "dm-0", "nvme0n1", "loop0"]), { read: 101 * 512, write: 202 * 512 });
  assert.equal(parseDiskstats(diskstats, []), null, "disk bulunamadıysa sıfır değil null");

  const net = "Inter-| Receive\n face |bytes\n  lo: 5 0 0 0 0 0 0 0 5 0\n  eth0: 1000 1 0 0 0 0 0 0 2000 2\n";
  assert.deepEqual(parseNetDev(net), { rx: 1000, tx: 2000 });
  assert.equal(parseNetDev("  lo: 5 0"), null);

  const at = (atMs: number, scale: number): HostCounters => ({
    atMs,
    cpu: { total: 1000 * scale, idle: 750 * scale },
    disk: { read: 0, write: 10_000 * scale },
    net: { rx: 5_000 * scale, tx: 0 },
  });
  assert.deepEqual(ratesBetween(null, at(0, 1)), {
    cpuPercent: null,
    disk: { readBps: null, writeBps: null },
    net: { rxBps: null, txBps: null },
  });
  assert.deepEqual(ratesBetween(at(0, 1), at(5000, 2)), {
    cpuPercent: 25,
    disk: { readBps: 0, writeBps: 2000 },
    net: { rxBps: 1000, txBps: 0 },
  });
  assert.equal(ratesBetween(at(0, 2), at(5000, 1)).disk.writeBps, null, "geri giden sayaçtan hız uydurulmaz");

  const sample = (cpu: number | null) => ({ t: 1, cpu, mem: null }) as MonitoringSample;
  const average = averageSamples([sample(10), sample(null), sample(30)], 60_000);
  assert.equal(average.cpu, 20, "ölçülemeyen örnek ortalamayı düşürmez");
  assert.equal(average.mem, null);
  assert.equal(average.t, 60_000);

  for (const [line, hidden] of [
    ["GET /geri?token=abc123&x=1 HTTP/1.1", "abc123"],
    ['{"password":"gizli-1","user":"ali"}', "gizli-1"],
    ["Authorization: Bearer eyJhbGci.x.y", "eyJhbGci"],
    ["postgres://studio:parola9@127.0.0.1:5433/db", "parola9"],
    ["CLOUDFLARE_API_TOKEN=cf-998877", "cf-998877"],
  ]) {
    assert.ok(!maskSecrets(line).includes(hidden), `günlükte gizlenmeli: ${line}`);
  }
  assert.equal(maskSecrets("GET /geri?token=abc&x=1"), "GET /geri?token=***&x=1");
  assert.equal(maskSecrets("postfix/smtpd[12]: connect from a.test"), "postfix/smtpd[12]: connect from a.test");
  console.log("✓ izleme self-test geçti (CPU, bellek, disk, ağ ayrıştırma; eksik ölçümler; günlükte sır gizleme)");
}
