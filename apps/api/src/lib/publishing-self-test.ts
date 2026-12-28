import assert from "node:assert/strict";
import { runtimeOf } from "./publishing.js";
import { buildLocationBlock, isReservedPort, type DomainRuntime } from "./runtime.js";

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
}
