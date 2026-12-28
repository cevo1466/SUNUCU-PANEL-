import assert from "node:assert/strict";
import { runtimeOf } from "./publishing.js";
import { intersectRights, type AppRights } from "./app-access.js";
import { buildLocationBlock, isReservedPort, nodeMark, nodeProxy, type DomainRuntime } from "./runtime.js";

export function runPublishingSelfTest(): void {
  // Panelin yazdığı dosyadan okunan ayar, onu yazdıran ayarla aynı olmalı.
  for (const runtime of [
    { runtime_type: "static", php_version: null, proxy_port: null },
    { runtime_type: "php", php_version: "8.4", proxy_port: null },
    { runtime_type: "proxy", php_version: null, proxy_port: 4100 },
  ] as const) {
    assert.deepEqual(runtimeOf(buildLocationBlock(runtime as unknown as DomainRuntime), runtime.php_version), runtime);
  }
  assert.deepEqual([80, 1023, 3001, 5433, 6379, 9000, 4100, 28_000].map(isReservedPort), [true, true, true, true, true, true, false, false]);
  assert.equal(isReservedPort(null), false);

  // Uzak sunucuya giden bağlantı her zaman karşılıklı TLS ile ve o sunucunun kendi CA'sıyla doğrulanır.
  for (const [host, target] of [["10.0.0.5", "https://10.0.0.5:9444;"], ["2001:db8::5", "https://[2001:db8::5]:9444;"], ["web.example.test", "https://$sp_node:9444;"]]) {
    const node = { id: 7, host, port: 9443 };
    const block = buildLocationBlock({ runtime_type: "app", app_name: "vitrin", node } as unknown as DomainRuntime);
    for (const line of [`proxy_pass ${target}`, "proxy_ssl_verify on;", `proxy_ssl_name ${host};`, "/.node-7/ca.crt;", "/.node-7/client.key;", nodeMark(node)]) {
      assert.ok(block.includes(line), `${host}: '${line}' yok`);
    }
    assert.ok(!block.includes("_apps/"), "uzak uygulama yerel sokete yönlenmemeli");
  }
  for (const host of ["a;b", "a b", "a{", "$x", ""]) assert.throws(() => nodeProxy({ id: 1, host, port: 9443 }), "ayara satır eklenebiliyor");

  // Bayi, kendisinde olmayan izni ve sınırı müşterisine veremez.
  const all: AppRights = { enabled: true, reason: null, github: true, auto_deploy: true, store: true, compose: true, servers: [0, 3], build_minutes: 20, max_builds: 3, daily_deploys: null, disk_mb: null };
  assert.deepEqual(
    intersectRights(all, { ...all, compose: false, servers: [3, 9], build_minutes: 5, max_builds: 1, daily_deploys: 4, disk_mb: 500 }),
    { ...all, compose: false, servers: [3], build_minutes: 5, max_builds: 1, daily_deploys: 4, disk_mb: 500 },
  );
  assert.equal(intersectRights({ ...all, disk_mb: 100 }, { ...all, disk_mb: 500 }).disk_mb, 100);
  const closed = intersectRights(all, { ...all, enabled: false });
  assert.deepEqual([closed.enabled, closed.github, closed.store, closed.servers.length], [false, false, false, 0]);
  assert.equal(intersectRights({ ...all, enabled: false }, all).enabled, false);
}
