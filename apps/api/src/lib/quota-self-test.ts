import assert from "node:assert/strict";
import { planSchema } from "./plans.js";
import { countedTotal, currentMonth, fileLimits, groupOf, levelOf, nextLevel, runtimeLimitMb } from "./quota.js";

const MB = 1024 * 1024;

export function runQuotaSelfTest(): void {
  assert.deepEqual([79, 80, 89, 90, 99, 100, 140].map((used) => levelOf(used, 100)), ["ok", "warning", "warning", "critical", "critical", "full", "full"]);
  assert.equal(levelOf(5, null), "ok", "sınırsız hesap uyarı vermez");
  assert.equal(nextLevel("warning", 78, 100), "warning", "sınırda gidip gelen değer yeni uyarı üretmez");
  assert.equal(nextLevel("warning", 76, 100), "ok");
  assert.equal(nextLevel("ok", 95, 100), "critical", "artış beklemeden bildirilir");
  assert.equal(nextLevel("full", 5, null), "ok", "sınır kalkınca seviye de kalkar");

  // Yedek ve günlük pakete sayılmaz; ölçülemeyen bölüm toplamı eksik işaretler.
  assert.deepEqual(countedTotal({ web: 1, mail: 2, mysql: 4, postgres: 8, apps: 16, volumes: 32 }), { bytes: 63, complete: true });
  const used = { web: 1024 ** 3, mail: 0, mysql: null, postgres: 1, apps: 9e9, volumes: 9e9, ftp: 0, logs: 0, backups: 0 };
  assert.equal(runtimeLimitMb(10_240, used), 10_240 - 1025 + 5120, "ortamın sınırı, dosyalardan ve veritabanından kalan yer ile derleme payıdır");
  assert.equal(runtimeLimitMb(500, used), 5120, "dolu hesapta yalnız derleme payı kalır");
  assert.deepEqual(countedTotal({ web: 1, mail: 2, mysql: null, postgres: 8, apps: 0, volumes: 0 }), { bytes: 11, complete: false });

  const plan = (disk_mb: number | null, max_inodes: number | null = null) => ({ name: "p", disk_mb, max_inodes, traffic_gb: null, traffic_policy: "warn" as const });
  const all = [
    { id: 1, role: "admin", reseller_id: null, plan: plan(1) },
    { id: 2, role: "customer", reseller_id: null, plan: plan(100, 5_000) },
    { id: 3, role: "customer", reseller_id: null, plan: null },
    { id: 4, role: "reseller", reseller_id: null, plan: plan(100) },
    { id: 5, role: "customer", reseller_id: 4, plan: plan(80) },
    { id: 6, role: "customer", reseller_id: 4, plan: null },
    { id: 7, role: "customer", reseller_id: null, plan: plan(10) },
  ];
  const files = new Map([[4, { bytes: 10 * MB, inodes: 1 }], [5, { bytes: 30 * MB, inodes: 1 }], [6, { bytes: 20 * MB, inodes: 1 }]]);
  const other = new Map([[2, 40 * MB], [5, 5 * MB], [7, 25 * MB]]);
  const limits = new Map(fileLimits(all, files, other).map((limit) => [limit.id, limit]));
  assert.deepEqual([...limits.keys()], [2, 4, 5, 6, 7], "yönetici ve sınırsız hesap sınırlanmaz");
  assert.deepEqual(limits.get(2), { id: 2, kb: 60 * 1024, inodes: 5_000 }, "veritabanı alanı aynı sınırdan düşer");
  assert.equal(limits.get(5)!.kb, 65 * 1024, "bayide kalan 35 MB müşterinin kendi sınırından azdır");
  assert.equal(limits.get(6)!.kb, 55 * 1024, "paketsiz müşteri de bayinin sınırına tabidir");
  assert.equal(limits.get(7)!.kb, 1, "dolu hesabın sınırı sıfır (sınırsız) olmaz");
  assert.deepEqual(groupOf(all, all[3]).map((item) => item.id), [4, 5, 6]);

  const old = planSchema.parse({ name: "Eski", max_domains: 1, disk_mb: 5, max_databases: null, max_mail_accounts: null, max_ftp_accounts: null, max_cron_jobs: null });
  assert.deepEqual([old.traffic_policy, old.max_inodes], ["warn", null], "eski istemcinin paketi siteyi durdurmaz");
  assert.equal(currentMonth(new Date(2026, 0, 31)), "2026-01");
}
