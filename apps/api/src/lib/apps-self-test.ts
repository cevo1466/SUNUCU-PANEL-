import assert from "node:assert/strict";
import crypto from "node:crypto";
import { appFields, containerEnv, mergeEnv, validSignature } from "./apps.js";
import { appBackupStateSchema } from "./app-backup.js";
import { packageInput } from "../agent/releases.js";
import { buildLocationBlock } from "./runtime.js";
import { STORE_APPS } from "./store.js";
import { wordpressConfig } from "./wordpress.js";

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
  assert.match(buildLocationBlock({ ...app, app_name: "magaza", app_account: 12 }), /_apps\/h12\/magaza\.sock;/);
  const promBlock = buildLocationBlock({ ...app, app_name: "prometheus", basic_auth_line: "admin:$6$salt$hash" }, null, "prom.test");
  assert.match(promBlock, /auth_basic "Korumalı alan";/);
  assert.match(promBlock, /auth_basic_user_file \/etc\/nginx\/conf\.d\/\.htpasswd-prom\.test;/);
  assert.deepEqual(containerEnv({ TZ: "Europe/Istanbul", _SP_BASIC_AUTH: "admin:$6$salt$hash" }), { TZ: "Europe/Istanbul" });

  for (const item of STORE_APPS) {
    const input = {
      id: 1, app: item.id, image: item.image, version: item.version, port: item.port, health_path: item.health_path,
      host: "ornek.test", env: item.env("ornek.test"), data_path: item.data_path, memory_mb: item.memory_mb, cpus: 1,
      database: item.database ?? null,
    };
    assert.equal(packageInput.safeParse(input).success, true, `${item.id} agent tarafından kabul edilmeli`);
    assert.ok(item.image.includes(`:${item.version}`), `${item.id} sürümü imajla aynı olmalı`);
    assert.ok(!item.secret || !(item.secret.env in item.env("ornek.test")), `${item.id} için sabit parola yazılmamalı`);
    assert.equal(packageInput.safeParse({ ...input, image: item.image.split("@")[0] }).success, false, "özetsiz imaj reddedilmeli");
    assert.equal(packageInput.safeParse({ ...input, backup: "../1" }).success, false);
  }
  const config = wordpressConfig("ornek.test", { name: "a", user: "a", password: "x'); evil(); \\" });
  assert.ok(config.includes("define('DB_PASSWORD', 'x\\'); evil(); \\\\');"), "parola PHP metninden taşmamalı");

  const backupBase = {
    name: "depo", repo: "ornek/depo", branch: "main", root_dir: "", build_command: null, start_command: null,
    compose_service: "web", port: null, health_path: "/", data_path: null, memory_mb: 256, cpus: 1,
    store_id: null, domain: "ornek.test", env: { SURUM: "iki" }, token: null, auto_deploy: false, data: null,
  };
  assert.equal(appBackupStateSchema.parse(backupBase).commit, null, "eski yedekte commit yoksa null olmalı");
  const sha = "a".repeat(40);
  assert.equal(appBackupStateSchema.parse({ ...backupBase, commit: sha }).commit, sha, "geçerli commit saklanmalı");
  assert.equal(appBackupStateSchema.safeParse({ ...backupBase, commit: "HEAD" }).success, false, "geçersiz commit reddedilmeli");

  console.log("✓ uygulama kuralları self-test geçti");
}
