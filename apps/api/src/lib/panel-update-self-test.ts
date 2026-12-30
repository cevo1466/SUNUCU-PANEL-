import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { env } from "../env.js";
import { createSession, SESSION_COOKIE_NAME } from "./session.js";

/**
 * Paneldeki güncelleme uçları: yetki, istek dosyası ve servis kurulu değilken
 * davranış. Kurulumun kendisi host'taki panel-updater.sh'tadır
 * (tests/panel-updater-test.sh ve tests/upgrade-test.sh).
 */
export async function runPanelUpdateSelfTest(server: FastifyInstance): Promise<void> {
  const bridge = await fs.mkdtemp(path.join(os.tmpdir(), "panel-update-"));
  const originalBridge = env.UPDATE_BRIDGE_DIR;
  const stamp = Date.now();

  async function login(role: "admin" | "customer") {
    const { rows } = await server.pg.query<{ id: number }>(
      "INSERT INTO users (username, email, password_hash, role) VALUES ($1, $2, 'x', $3) RETURNING id",
      [`upd_${role}_${stamp}`, `selftest-update-${role}+${stamp}@example.invalid`, role],
    );
    const session = await createSession(server.pg, rows[0].id, { ip: "127.0.0.1", userAgent: "self-test" });
    return { [SESSION_COOKIE_NAME]: session.token };
  }
  const requestFile = path.join(bridge, "requests", "update");
  const exists = (file: string) => fs.lstat(file).then(() => true, () => false);

  try {
    const admin = await login("admin");
    const customer = await login("customer");
    const get = (cookies?: Record<string, string>) =>
      server.inject({ method: "GET", url: "/api/server/update", cookies });
    const install = (version: unknown, cookies?: Record<string, string>) =>
      server.inject({ method: "POST", url: "/api/server/update", cookies, payload: { version } });

    // Eski kurulum: host'ta güncelleme servisi yok. Buton sessizce boşa düşmemeli.
    env.UPDATE_BRIDGE_DIR = path.join(bridge, "yok");
    assert.equal((await get(admin)).json().available, false);
    assert.equal((await install("v1.1.0", admin)).statusCode, 409);

    env.UPDATE_BRIDGE_DIR = bridge;
    await fs.mkdir(path.join(bridge, "requests"));
    const status = {
      state: "idle",
      step: null,
      current: { version: "v1.0.0", commit: "abc1234" },
      latest: { version: "v1.1.0", name: "Sürüm 1.1", notes: "Notlar", published_at: null, url: null },
      update_available: true,
      checked_at: "2026-12-25T00:00:00Z",
      check_error: null,
      last_update: null,
    };
    const write = (patch: object) =>
      fs.writeFile(path.join(bridge, "status.json"), JSON.stringify({ ...status, ...patch }));
    await write({});

    assert.equal((await get()).statusCode, 401);
    assert.equal((await get(customer)).statusCode, 403, "müşteri sürüm bilgisini görüyor");
    assert.equal((await install("v1.1.0", customer)).statusCode, 403, "müşteri güncelleme başlatabiliyor");
    const check = await server.inject({ method: "POST", url: "/api/server/update/check", cookies: customer });
    assert.equal(check.statusCode, 403);
    assert.equal(await exists(requestFile), false, "yetkisiz istek host'a ulaştı");

    const seen = await get(admin);
    assert.equal(seen.statusCode, 200);
    assert.equal(seen.json().available, true);
    assert.equal(seen.json().status.latest.version, "v1.1.0");
    assert.equal(seen.json().pending, false);

    // Yalnız ekranda gösterilen sürüm kurulabilir.
    assert.equal((await install("v1.0.9", admin)).statusCode, 409);
    assert.equal((await install("v1.1.0; rm -rf /", admin)).statusCode, 400);
    assert.equal(await exists(requestFile), false);

    assert.equal((await install("v1.1.0", admin)).statusCode, 202);
    assert.equal(await fs.readFile(requestFile, "utf8"), "v1.1.0");
    assert.equal((await get(admin)).json().pending, true, "bekleyen istek görünmeli");
    assert.equal((await install("v1.1.0", admin)).statusCode, 409, "çift tıklama ikinci istek açtı");
    await fs.rm(requestFile);

    const dev = "dev-" + "a".repeat(40);
    assert.equal((await install(dev, admin)).statusCode, 409);
    await write({ update_available: false, development: { version: dev, available: true, subject: "test", maintenance: false } });
    assert.equal((await install(dev, customer)).statusCode, 403);
    assert.equal((await install("dev-main", admin)).statusCode, 400);
    assert.equal((await install("dev-" + "b".repeat(40), admin)).statusCode, 409);
    assert.equal((await install(dev, admin)).statusCode, 202);
    assert.equal(await fs.readFile(requestFile, "utf8"), dev);
    await fs.rm(requestFile);

    // Host isteği aldı ama denetim sürüyor: ekran beklemeyi bırakmamalı.
    await write({ checking: true });
    assert.equal((await get(admin)).json().pending, true, "süren denetim görünmeli");
    await write({ checking: false });
    assert.equal((await get(admin)).json().pending, false);

    await write({ state: "updating", step: "Panel durduruluyor" });
    assert.equal((await install("v1.1.0", admin)).statusCode, 409, "süren güncelleme üstüne istek açıldı");
    await write({ update_available: false });
    assert.equal((await install("v1.1.0", admin)).statusCode, 409, "güncel panel yeniden kuruldu");

    await fs.writeFile(path.join(bridge, "status.json"), "{bozuk");
    assert.equal((await get(admin)).json().available, false, "bozuk durum dosyası paneli düşürmemeli");

    console.log("✓ panel güncelleme uçları self-test geçti (yetki, sürüm eşleşmesi, çift istek, kurulu olmayan servis)");
  } finally {
    env.UPDATE_BRIDGE_DIR = originalBridge;
    await fs.rm(bridge, { recursive: true, force: true });
    await server.pg.query("DELETE FROM users WHERE email LIKE $1", [`selftest-update-%+${stamp}@example.invalid`]);
  }
}
