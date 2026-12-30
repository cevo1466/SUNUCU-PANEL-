import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import Fastify from "fastify";
import fp from "fastify-plugin";
import type { Pool } from "pg";
import authPlugin, { type CurrentUser } from "../plugins/auth.js";
import authRoutes from "../routes/auth.js";
import windowsRoutes from "../routes/windows.js";
import { createChallenge } from "./two-factor.js";
import { saveBranding } from "./branding.js";
import { cleanupWindowsDatabasesForDomain } from "./hosting-platforms.js";
import { callWindowsAgent } from "./windows.js";

export async function runSecuritySelfTest() {
  const app = Fastify();
  const queries: string[] = [];
  const remote: string[] = [];
  let collision = true;
  let role: CurrentUser["role"] = "admin";
  const pg = {
    async query(sql: string) {
      queries.push(sql);
      if (sql.includes("FROM managed_servers")) return { rows: [{ id: 1, platform: "windows" }] };
      if (sql.includes("FROM windows_mssql_instances")) return { rows: [{ id: 1, server_id: 1 }] };
      if (sql.includes("LOWER(db_name)") && collision) return { rows: [{}] };
      if (sql.includes("db.domain_id = $1")) return { rows: [{ id: 5, server_id: 1 }] };
      if (sql.includes("INSERT INTO windows_")) throw Object.assign(new Error("çakışma"), { code: "23505" });
      if (sql.includes("account_suspended") && !sql.includes("sessions")) {
        return { rows: [{ id: 2, email: "test@example.test", suspended: "closed" }] };
      }
      return { rows: [] };
    },
  } as unknown as Pool;
  app.register(fp(async (server) => { server.decorate("pg", pg); }, { name: "db" }));
  app.register(authPlugin);
  app.register(authRoutes);
  app.register(async (server) => {
    server.addHook("preHandler", async (request) => {
      request.currentUser = { id: 2, role } as CurrentUser;
    });
    server.register(windowsRoutes, {
      agent: (async (_server, method, url) => {
        remote.push(method + " " + url);
        return { ok: true, database_guid: "test", login_sid: "abcd" };
      }) as typeof callWindowsAgent,
    });
  });
  try {
    const stale = await app.inject({ url: "/api/auth/me", cookies: { studio_session: "expired" } });
    assert.equal(stale.statusCode, 401);
    assert.match(String(stale.headers["set-cookie"]), /studio_session=;.*Path=\/.*1970/i);
    const verify = await app.inject({ method: "POST", url: "/api/auth/login/verify",
      payload: { challenge: createChallenge(2), code: "123456" } });
    assert.equal(verify.statusCode, 403, verify.body);
    assert.ok(!queries.some(q => q.includes("INSERT INTO sessions")));

    const db = () => app.inject({ method: "POST", url: "/api/windows/mssql/databases",
      payload: { instance_id: 1, db_name: "Shop", login_name: "ShopLogin", password: "Example_12345" } });
    const site = (domain_id: number | null) => app.inject({ method: "POST", url: "/api/windows/sites",
      payload: { domain_id, server_id: 1, site_name: "Shop", app_pool_name: "Pool", hostname: "shop.test" } });
    assert.equal((await site(99)).statusCode, 404);
    assert.equal((await db()).statusCode, 409);
    assert.ok(queries.some(q => q.includes("LOWER(db_name)") && q.includes("LOWER(login_name)")));
    assert.deepEqual(remote, []);
    collision = false;
    assert.equal((await db()).statusCode, 409);
    assert.equal((await site(null)).statusCode, 409);
    assert.deepEqual(remote, ["POST /windows/mssql/databases", "POST /windows/mssql/databases/drop",
      "POST /windows/iis/sites", "DELETE /windows/iis/sites/Shop?purge=true"]);
    const features = await app.inject({ method: "POST", url: "/api/windows/servers/1/features",
      payload: { aspnet_core_bundle: true, url_rewrite: true, mssql_express: true, license_accepted: true } });
    assert.deepEqual(features.json().pending_manual, ["aspnet_core_bundle", "url_rewrite", "mssql_express"]);
    assert.ok(!queries.some(q => q.includes("INSERT INTO module_states")));
    await assert.rejects(cleanupWindowsDatabasesForDomain(pg, 1), /etkin değil/);
    assert.ok(!queries.some(q => q.includes("DELETE FROM windows_mssql_databases")));
    for (role of ["reseller", "customer"] as const) {
      const restore = await app.inject({ method: "POST", url: "/api/windows/mssql/backups/1/restore-verify",
        payload: { target_db_name: "TempTest", keep_restored: true } });
      assert.equal(restore.statusCode, 403);
      for (const url of ["/api/windows/sites", "/api/windows/mssql/databases"]) {
        assert.equal((await app.inject({ url })).statusCode, 200);
        assert.equal(queries.at(-1)?.includes("reseller_id = $1"), role === "reseller");
      }
    }
  } finally {
    await app.close();
  }

  for (const name of [undefined, null, "Katvo"]) {
    let written = false;
    await saveBranding({ query: async (sql: string, args: unknown[]) => {
      if (sql.includes("INSERT INTO panel_branding")) {
        assert.match(sql, /name = CASE WHEN \$14 THEN EXCLUDED.name ELSE panel_branding.name END/);
        assert.equal(args[13], name !== undefined);
        written = true;
      }
      return { rows: [] };
    } } as unknown as Pool, { name });
    assert.ok(written);
  }

  // Windows CI dışında da ajan ve kontrol düzlemi arasındaki sözleşmeyi denetle.
  const repoFile = (path: string) => new URL("../../../../" + path, import.meta.url);
  const source = (path: string) => readFileSync(repoFile(path), "utf8");
  if (existsSync(repoFile("windows-agent/StudioPanel.WindowsAgent/MssqlService.cs"))) {
    const agent = (file: string) => source("windows-agent/StudioPanel.WindowsAgent/" + file + ".cs");
    const sql = agent("MssqlService");
    assert.doesNotMatch(sql, /ALTER LOGIN/i);
    assert.match(sql, /DB_ID\(@db\) IS NOT NULL OR SUSER_ID\(@login\) IS NOT NULL[\s\S]*CREATE DATABASE/);
    assert.match(sql, /bool keepRestored = false[\s\S]*finally\s*\{\s*if \(!keepRestored \|\| !verified\) await DropCreatedAsync/);
    assert.match(sql, /SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE/);
    assert.match(sql, /database_guid = @guid/);
    assert.match(agent("Program"), /!requireClientCert \|\| !File.Exists\(serverPfxPath\)/);
    assert.match(agent("Program"), /!long.TryParse\(ctx.Request.Headers\["X-SP-Timestamp"\]/);
    assert.match(agent("IisService"), /ok = pending.Count == 0/);
  }
  const route = (file: string) => source("apps/api/src/routes/" + file + ".ts");
  assert.match(route("databases"), /:dbId\/import", \{ preHandler: diskGuard\(fastify\)/);
  assert.match(source("apps/api/src/lib/dnsProvision.ts"), /serverIp: serverIpOverride \|\| env.SERVER_PUBLIC_IP/);
  assert.match(route("domains"), /serverIpOverride: selectedWindowsServer\?\.public_ip/);
  assert.match(route("domains"), /hosting_platform === "windows"\) \{\s*return reply.code\(409\)/);
  assert.match(route("windows"), /ORDER BY length\(domain_name\) DESC LIMIT 1\s*\) closest WHERE/);
  for (const table of ["windows_sites", "windows_mssql_databases"]) {
    assert.ok(route("customers").includes('client.query("UPDATE ' + table + ' SET user_id = $1 WHERE user_id = $2"'));
  }
}
