import assert from "node:assert/strict";
import crypto from "node:crypto";
import { appFields, mergeEnv, validSignature } from "./apps.js";
import { buildLocationBlock } from "./runtime.js";

/** Sunucu gerektirmeyen kurallar. Uçtan uca akış tests/apps-panel-test.sh içindedir. */
export function runAppsSelfTest(): void {
  const base = { name: "magaza", repo: "https://github.com/ornek/depo.git", branch: "main" };
  const parsed = appFields.parse({ ...base, root_dir: "/apps/web/", start_command: " " });
  assert.deepEqual([parsed.repo, parsed.root_dir, parsed.start_command, parsed.memory_mb], ["ornek/depo", "apps/web", null, 512]);
  for (const change of [
    { repo: "https://gitlab.com/ornek/depo" },
    { repo: "ornek" },
    { name: "Magaza" },
    { name: "../x" },
    { health_path: "saglik" },
    { data_path: "/veri/../etc" },
    { data_path: "/proc/1" },
    { env: { "A B": "x" } },
  ]) {
    assert.equal(appFields.safeParse({ ...base, ...change }).success, false, `${JSON.stringify(change)} reddedilmeli`);
  }

  assert.deepEqual(mergeEnv({ A: "yeni", B: null }, { A: "eski", B: "kalir", C: "silinir" }), { A: "yeni", B: "kalir" });
  assert.throws(() => mergeEnv({ YOK: null }, {}), /YOK için değer yazın/);
  assert.throws(() => mergeEnv({ constructor: null }, {}), /değer yazın/);

  const body = Buffer.from('{"ref":"refs/heads/main"}');
  const sign = (secret: string) => `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
  assert.equal(validSignature("sir", body, sign("sir")), true);
  assert.equal(validSignature("sir", body, sign("baska")), false);
  assert.equal(validSignature("sir", Buffer.from("{}"), sign("sir")), false);
  assert.equal(validSignature("sir", body, undefined), false);

  const app = { runtime_type: "app" as const, php_version: null, proxy_port: null };
  assert.match(buildLocationBlock({ ...app, app_name: "magaza" }), /proxy_pass http:\/\/unix:\/var\/www\/vhosts\/_apps\/magaza\.sock;/);
  assert.throws(() => buildLocationBlock({ ...app, app_name: "x; }" }), /geçersiz/);
  console.log("✓ uygulama kuralları self-test geçti");
}
