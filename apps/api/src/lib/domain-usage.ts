import fs from "node:fs/promises";
import { domainRootPath } from "./domain.js";
import { domainsDiskUsage } from "./disk-usage.js";

// Attribute only processes whose working directory is in this vhost.
// Shared nginx, mail and database processes cannot be split reliably.
export async function domainUsage(names: string[]) {
  const roots = new Map(names.map(n => [domainRootPath(n), n]));
  const stats = new Map(names.map(n => [n, { processes: 0, rss: 0, cpu: 0 }]));
  const sample = async () => {
    const result = new Map<string, { domain: string; rss: number; time: number }>();
    for (const pid of await fs.readdir("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const dir = "/proc/" + pid;
        const cwd = await fs.readlink(dir + "/cwd");
        const domain = [...roots].find(([root]) => cwd === root || cwd.startsWith(root + "/"))?.[1];
        if (!domain) continue;
        const [status, sched] = await Promise.all([fs.readFile(dir + "/status", "utf8"), fs.readFile(dir + "/schedstat", "utf8")]);
        const rss = Number(status.match(/VmRSS:\s+(\d+)/)?.[1] ?? 0) * 1024;
        result.set(pid, { domain, rss, time: Number(sched.split(" ")[0]) });
      } catch { /* process exited or is inaccessible */ }
    }
    return result;
  };
  const start = performance.now();
  const first = await sample();
  await new Promise(resolve => setTimeout(resolve, 500));
  const second = await sample();
  const duration = (performance.now() - start) * 1e6;
  for (const [pid, item] of second) {
    const totals = stats.get(item.domain)!;
    totals.processes++;
    totals.rss += item.rss;
    const prev = first.get(pid);
    if (prev?.domain === item.domain) totals.cpu += Math.max(0, item.time - prev.time) * 100 / duration;
  }
  return (await domainsDiskUsage(names)).map(row => ({ ...row, ...stats.get(row.domain_name) }));
}
