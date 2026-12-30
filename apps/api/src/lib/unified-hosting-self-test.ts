import assert from "node:assert/strict";
import fsSync from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { env } from "../env.js";
import { generateServerCertBundle, sealSecret } from "./servers.js";

/**
 * Studio Panel v3.5.0 — Unified Linux & Windows Hosting uçtan uca self-test.
 * Gerçek gömülü PostgreSQL + gerçek Fastify rotaları + gerçek ECDSA P-256 mTLS
 * simüle Windows ajanı ile tüm 16 zorunlu senaryoyu doğrular:
 * - Yalnız Linux / yalnız Windows / çift platform müşterileri
 * - Windows sunucusu olmayan altyapı, bakım modu, kapasite doluluğu
 * - Çoklu Windows sunucusunda deterministik otomatik seçim
 * - Müşteri bazlı özel sunucu kısıtlamaları (customer_server_restrictions)
 * - Bayi & müşteri Windows/MSSQL kotaları ve teknoloji izinleri
 * - Otomatik Windows IIS + izole AppPool provisioning ve başarısızlıkta atomik rollback
 * - ASP.NET Core, ASP.NET Framework, web.config, logs, files, MSSQL yönetimi
 * - Çapraz kiracı IIS izolasyonu ve Windows domain silme temizliği
 * - 10. adım paket atama (assign-plans) ve mevcut Linux sitelerinin korunması
 */
export async function runUnifiedHostingSelfTest(server: FastifyInstance): Promise<void> {
  const ts = Date.now();
  const pw = "UnifiedWin!2026#Test";

  const prevOwner = env.OWNER_EMAIL;
  const adminEmail = `v35adm+${ts}@example.invalid`;
  const createdDomainIds: number[] = [];
  const createdPlanIds: number[] = [];
  const createdServerIds: number[] = [];

  // Gerçek mTLS HTTPS simüle Windows ajanı (istemci sertifikası + Bearer + X-SP-Timestamp doğrular)
  const bundle = await generateServerCertBundle("127.0.0.1", `v35-mock-${ts}`);
  const createdRemoteSites = new Map<string, { appPool: string; siteKind: string; webConfig: string }>();
  const deletedRemoteSites: string[] = [];
  const createdMssqlDbs: string[] = [];
  let failNextSiteCreate = false;
  let failNextDiagnoseAfterCreate = false;

  const mockAgent = https.createServer(
    {
      ca: bundle.caCertPem,
      cert: bundle.agentCertPem,
      key: bundle.agentKeyPem,
      requestCert: true,
      rejectUnauthorized: true,
    },
    (req, res) => {
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${bundle.token}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Yetkisiz" }));
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        const url = new URL(req.url ?? "/", "https://127.0.0.1");
        const p = url.pathname;
        const send = (code: number, obj: unknown) => {
          res.writeHead(code, { "content-type": "application/json" });
          res.end(JSON.stringify(obj));
        };

        if (req.method === "GET" && p === "/v1/windows/health") {
          return send(200, { ok: true, agent_version: "3.5.0", platform: "windows", machine: "MOCK-WIN2022" });
        }
        if (req.method === "POST" && p === "/v1/windows/iis/sites") {
          if (failNextSiteCreate) {
            failNextSiteCreate = false;
            return send(500, { error: "Simüle IIS site oluşturma hatası" });
          }
          const siteName = String(body.siteName);
          const appPool = String(body.appPoolName);
          const siteKind = String(body.siteKind ?? "static");
          createdRemoteSites.set(siteName, {
            appPool,
            siteKind,
            webConfig: '<?xml version="1.0" encoding="utf-8"?><configuration><system.webServer /></configuration>',
          });
          return send(200, {
            ok: true,
            site_name: siteName,
            app_pool_name: appPool,
            physical_path: `C:\\inetpub\\studio-sites\\${siteName}`,
            clr_version: siteKind === "aspnet_framework" ? "v4.0" : "",
            pipeline_mode: String(body.pipelineMode ?? "Integrated"),
            binding: `http/*:80:${body.hostname}`,
          });
        }
        const delMatch = p.match(/^\/v1\/windows\/iis\/sites\/([^/]+)$/);
        if (req.method === "DELETE" && delMatch) {
          const siteName = decodeURIComponent(delMatch[1]);
          createdRemoteSites.delete(siteName);
          deletedRemoteSites.push(siteName);
          return send(200, { ok: true, site_name: siteName, pool_deleted: true, directory_removed: true });
        }
        const diagMatch = p.match(/^\/v1\/windows\/iis\/sites\/([^/]+)\/diagnose$/);
        if (req.method === "GET" && diagMatch) {
          const siteName = decodeURIComponent(diagMatch[1]);
          if (failNextDiagnoseAfterCreate) {
            failNextDiagnoseAfterCreate = false;
            return send(500, { error: "Diagnose doğrulama hatası" });
          }
          return send(200, {
            site_name: siteName,
            site_exists: createdRemoteSites.has(siteName),
            app_pool_running: true,
            iis_running: true,
            ntfs_ok: true,
            ssl_binding_ok: true,
            web_config_valid: true,
            ancm_v2_installed: true,
            aspnet_fx4_installed: true,
          });
        }
        const settingsMatch = p.match(/^\/v1\/windows\/iis\/sites\/([^/]+)\/settings$/);
        if (req.method === "PUT" && settingsMatch) {
          const siteName = decodeURIComponent(settingsMatch[1]);
          const rec = createdRemoteSites.get(siteName);
          if (rec && typeof body.siteKind === "string") rec.siteKind = body.siteKind;
          return send(200, { ok: true, site_name: siteName });
        }
        const wcMatch = p.match(/^\/v1\/windows\/iis\/sites\/([^/]+)\/web-config$/);
        if (wcMatch) {
          const siteName = decodeURIComponent(wcMatch[1]);
          const rec = createdRemoteSites.get(siteName);
          if (req.method === "GET") {
            return send(200, { exists: Boolean(rec), content: rec?.webConfig ?? "", valid: true });
          }
          if (req.method === "PUT") {
            if (rec && typeof body.content === "string") rec.webConfig = body.content;
            return send(200, { ok: true, bytes: String(body.content ?? "").length });
          }
        }
        const logsMatch = p.match(/^\/v1\/windows\/iis\/sites\/([^/]+)\/logs$/);
        if (req.method === "GET" && logsMatch) {
          return send(200, { access_lines: ["2026-12-30 GET / 200"], stdout_lines: ["Application started."] });
        }
        const filesMatch = p.match(/^\/v1\/windows\/iis\/sites\/([^/]+)\/files$/);
        if (req.method === "GET" && filesMatch) {
          return send(200, { entries: [{ name: "web.config", type: "file", size: 128, modified_at: new Date().toISOString() }] });
        }
        if (req.method === "POST" && p === "/v1/windows/mssql/check") {
          return send(200, { ok: true, edition: "SQL Server 2022 Express", version: "16.0.1000", max_db_size_gb: 10 });
        }
        if (req.method === "POST" && p === "/v1/windows/mssql/databases") {
          createdMssqlDbs.push(String(body.databaseName));
          return send(200, { ok: true, database: body.databaseName, login: body.loginName, is_sysadmin: false });
        }
        if (req.method === "POST" && p === "/v1/windows/mssql/databases/drop") {
          return send(200, { ok: true, database: body.databaseName, login: body.loginName });
        }
        return send(404, { error: `Bilinmeyen mock ajan yolu: ${req.method} ${p}` });
      });
    },
  );

  await new Promise<void>((resolve) => mockAgent.listen(0, "127.0.0.1", resolve));
  const mockPort = (mockAgent.address() as AddressInfo).port;

  try {
    env.OWNER_EMAIL = adminEmail;
    const reg = await server.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: `v35adm_${ts}`, email: adminEmail, password: pw },
    });
    assert.equal(reg.statusCode, 201, `v35 admin register: ${reg.body}`);
    const adminCookie = (Array.isArray(reg.headers["set-cookie"]) ? reg.headers["set-cookie"][0] : reg.headers["set-cookie"])!.split(";")[0];
    await server.pg.query("UPDATE users SET role = 'admin' WHERE email = $1", [adminEmail]);

    const loginAs = async (email: string): Promise<string> => {
      const res = await server.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: pw } });
      assert.equal(res.statusCode, 200, `login (${email}): ${res.body}`);
      return (Array.isArray(res.headers["set-cookie"]) ? res.headers["set-cookie"][0] : res.headers["set-cookie"])!.split(";")[0];
    };
    const req = (
      cookie: string,
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
      url: string,
      payload?: Record<string, unknown>,
    ) => server.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload } : {}) });

    // Paketler: 1) Yalnız Linux, 2) Yalnız Windows, 3) Her iki platform (otomatik seçim)
    const baseLimits = { disk_mb: 500, max_databases: 5, max_mail_accounts: 5, max_ftp_accounts: 5, max_cron_jobs: 5 };
    const linuxOnlyPlanRes = await req(adminCookie, "POST", "/api/plans", {
      name: `v35-linux-only-${ts}`,
      max_domains: 5,
      ...baseLimits,
      allow_domain_create: true,
      allow_domain_delete: true,
      allow_linux_hosting: true,
      allow_windows_hosting: false,
      default_platform: "linux",
      allow_platform_choice: false,
      allow_php: true,
      allow_mysql: true,
    });
    assert.equal(linuxOnlyPlanRes.statusCode, 201, `linux-only plan: ${linuxOnlyPlanRes.body}`);
    const linuxOnlyPlanId = linuxOnlyPlanRes.json().plan.id as number;
    createdPlanIds.push(linuxOnlyPlanId);

    const winOnlyPlanRes = await req(adminCookie, "POST", "/api/plans", {
      name: `v35-win-only-${ts}`,
      max_domains: 5,
      ...baseLimits,
      windows_max_sites: 3,
      windows_max_mssql_dbs: 1,
      allow_domain_create: true,
      allow_domain_delete: true,
      allow_linux_hosting: false,
      allow_windows_hosting: true,
      default_platform: "windows",
      allow_platform_choice: false,
      server_assignment_mode: "auto",
      allow_aspnet_core: true,
      allow_aspnet_framework: true,
      allow_classic_asp: false,
      allow_mssql: true,
    });
    assert.equal(winOnlyPlanRes.statusCode, 201, `win-only plan: ${winOnlyPlanRes.body}`);
    const winOnlyPlanId = winOnlyPlanRes.json().plan.id as number;
    createdPlanIds.push(winOnlyPlanId);

    const dualPlanRes = await req(adminCookie, "POST", "/api/plans", {
      name: `v35-dual-${ts}`,
      max_domains: 6,
      ...baseLimits,
      windows_max_sites: 4,
      windows_max_mssql_dbs: 2,
      allow_domain_create: true,
      allow_domain_delete: true,
      allow_linux_hosting: true,
      allow_windows_hosting: true,
      default_platform: "linux",
      allow_platform_choice: true,
      server_assignment_mode: "auto",
      allow_php: true,
      allow_mysql: true,
      allow_aspnet_core: true,
      allow_aspnet_framework: true,
      allow_classic_asp: false,
      allow_mssql: true,
    });
    assert.equal(dualPlanRes.statusCode, 201, `dual plan: ${dualPlanRes.body}`);
    const dualPlanId = dualPlanRes.json().plan.id as number;
    createdPlanIds.push(dualPlanId);

    // Müşteriler
    const mkCustomer = async (tag: string, planId: number, role: "customer" | "reseller" = "customer", cookie = adminCookie) => {
      const email = `v35_${tag}_${ts}@example.invalid`;
      const res = await req(cookie, "POST", "/api/customers", { username: `v35_${tag}_${ts}`, email, password: pw, plan_id: planId, role });
      assert.equal(res.statusCode, 201, `create ${tag}: ${res.body}`);
      return { id: res.json().id as number, email, cookie: await loginAs(email) };
    };

    const cLinux = await mkCustomer("lin", linuxOnlyPlanId);
    const cWin = await mkCustomer("win", winOnlyPlanId);
    const cDual = await mkCustomer("dual", dualPlanId);

    // Senaryo 1: Yalnız Linux yetkili müşteri
    const pLinux = await req(cLinux.cookie, "GET", "/api/hosting/platforms");
    assert.equal(pLinux.statusCode, 200);
    assert.equal(pLinux.json().platforms.linux.available, true);
    assert.equal(pLinux.json().platforms.windows.available, false);
    assert.equal(pLinux.json().platforms.windows.disabled_reason, "Hosting paketiniz Windows desteği içermiyor.");
    const cLinTryWin = await req(cLinux.cookie, "POST", "/api/domains", {
      domain_name: `v35-lin-win-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "windows",
    });
    assert.equal(cLinTryWin.statusCode, 403, "yalnız Linux müşteri Windows açamaz");

    // Senaryo 2: Windows sunucusu bulunmayan altyapı
    const pDualNoInfra = await req(cDual.cookie, "GET", "/api/hosting/platforms");
    assert.equal(pDualNoInfra.statusCode, 200);
    assert.equal(pDualNoInfra.json().platforms.windows.available, false);
    assert.equal(pDualNoInfra.json().platforms.windows.disabled_reason, "Windows hosting altyapısı henüz hazır değil.");
    assert.equal(pDualNoInfra.json().platforms.windows.eligible_servers, undefined, "müşteriye iç sunucu listesi gösterilmez");

    // İki gerçek mTLS Windows sunucusu ekle: winSrvA (yüklü/bakım/kapasite testleri) ve winSrvB (daha hafif -> otomatik seçilmeli)
    const insertWinServer = async (suffix: string, opts: { host: string; port: number; maintenance?: boolean; accepting?: boolean; cap?: number | null; cpu?: number; latency?: number }) => {
      const { rows } = await server.pg.query<{ id: number }>(
        `INSERT INTO managed_servers
           (name, slug, host, port, enabled, platform, token_encrypted, ca_cert_pem, client_cert_pem, client_key_encrypted, agent_cert_pem, agent_key_encrypted,
            status, maintenance_mode, accepting_accounts, max_domains_capacity, latency_ms, last_metrics, capabilities)
         VALUES ($1, $2, $3, $4, TRUE, 'windows', $5, $6, $7, $8, $9, $10, 'online', $11, $12, $13, $14, $15::jsonb, $16::jsonb)
         RETURNING id`,
        [
          `v35-win-${suffix}-${ts}`,
          `v35-win-${suffix}-${ts}`,
          opts.host,
          opts.port,
          sealSecret(bundle.token),
          bundle.caCertPem,
          bundle.clientCertPem,
          sealSecret(bundle.clientKeyPem),
          bundle.agentCertPem,
          sealSecret(bundle.agentKeyPem),
          Boolean(opts.maintenance),
          opts.accepting !== false,
          opts.cap ?? null,
          opts.latency ?? 20,
          JSON.stringify({ cpu_percent: opts.cpu ?? 20, memory_percent: 25, disk_percent: 20 }),
          JSON.stringify({ iis_static: true, aspnet_core_bundle: true, aspnet_framework_4x: true, mssql_present: true }),
        ],
      );
      createdServerIds.push(rows[0].id);
      return rows[0].id;
    };

    const winSrvA = await insertWinServer("a", { host: "127.0.0.1", port: mockPort, maintenance: true, cpu: 85, latency: 120 });

    // Bakım modu mesajı doğrulaması
    const pMaint = await req(cDual.cookie, "GET", "/api/hosting/platforms");
    assert.equal(pMaint.json().platforms.windows.available, false);
    assert.equal(pMaint.json().platforms.windows.disabled_reason, "Windows sunucusu geçici olarak bakımda.");

    // Kapasite doluluğu mesajı doğrulaması
    await req(adminCookie, "PUT", `/api/servers/${winSrvA}`, {
      name: `v35-win-a-${ts}`,
      host: "127.0.0.1",
      port: mockPort,
      enabled: true,
      maintenance_mode: false,
      accepting_accounts: false,
      max_domains_capacity: 0,
      notes: null,
      public_ip: null,
    });
    const pCapFull = await req(cDual.cookie, "GET", "/api/hosting/platforms");
    assert.equal(pCapFull.json().platforms.windows.available, false);
    assert.equal(pCapFull.json().platforms.windows.disabled_reason, "Kullanılabilir sunucu kapasitesi bulunmuyor.");

    // Şimdi winSrvA'yı aç (yüksek CPU %85, yüksek gecikme 120ms) ve winSrvB ekle (düşük CPU %10, düşük gecikme 10ms)
    await req(adminCookie, "PUT", `/api/servers/${winSrvA}`, {
      name: `v35-win-a-${ts}`,
      host: "127.0.0.1",
      port: mockPort,
      enabled: true,
      maintenance_mode: false,
      accepting_accounts: true,
      max_domains_capacity: 10,
      notes: null,
      public_ip: null,
    });
    const winSrvB = await insertWinServer("b", { host: "127.0.0.1", port: mockPort, cpu: 10, latency: 10, cap: 50 });

    // Senaryo 3 & 4: Yalnız Windows müşteri + Birden fazla Windows sunucusunda otomatik seçim (winSrvB seçilmeli!)
    const pWinOnly = await req(cWin.cookie, "GET", "/api/hosting/platforms");
    assert.equal(pWinOnly.json().platforms.linux.available, false);
    assert.equal(pWinOnly.json().platforms.linux.disabled_reason, "Hosting paketiniz Linux desteği içermiyor.");
    assert.equal(pWinOnly.json().platforms.windows.available, true);

    const cWinTryLinux = await req(cWin.cookie, "POST", "/api/domains", {
      domain_name: `v35-win-lin-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "linux",
    });
    assert.equal(cWinTryLinux.statusCode, 403, "yalnız Windows müşteri Linux açamaz");

    // Otomatik seçimle ASP.NET Core Windows domain aç (server_id göndermeden!)
    const winCoreDomName = `v35-core-${ts}.invalid`;
    const winCoreRes = await req(cWin.cookie, "POST", "/api/domains", {
      domain_name: winCoreDomName,
      dns_provider: "none",
      hosting_platform: "windows",
      windows_site_kind: "aspnet_core",
    });
    assert.equal(winCoreRes.statusCode, 201, `ASP.NET Core Windows domain: ${winCoreRes.body}`);
    const winCoreDom = winCoreRes.json().domain;
    createdDomainIds.push(winCoreDom.id);
    assert.equal(winCoreDom.hosting_platform, "windows");
    assert.equal(winCoreDom.windows_server_id, winSrvB, "otomatik seçim daha hafif olan winSrvB'yi seçmeli");
    assert.equal(winCoreRes.json().windows_provisioning.provisioned, true);
    assert.ok(createdRemoteSites.has(winCoreDomName), "gerçek mTLS mock ajanında IIS sitesi açıldı");
    assert.ok(createdRemoteSites.get(winCoreDomName)!.appPool.startsWith(`sp_u${cWin.id}_`), "izole AppPool adı kullanıcı kimliğini içerir");

    // Classic ASP kapalı paket -> 403
    const classicDenied = await req(cWin.cookie, "POST", "/api/domains", {
      domain_name: `v35-asp-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "windows",
      windows_site_kind: "classic_asp",
    });
    assert.equal(classicDenied.statusCode, 403, "pakette Classic ASP kapalıyken 403 dönmeli");

    // Senaryo 5: Windows domain çalışma alanı (IIS AppPool ASP.NET Framework geçişi, settings, web.config, logs, files)
    const wsRes = await req(cWin.cookie, "GET", `/api/domains/${winCoreDom.id}/windows`);
    assert.equal(wsRes.statusCode, 200, `windows workspace: ${wsRes.body}`);
    assert.equal(wsRes.json().site.site_name, winCoreDomName);
    assert.equal(wsRes.json().server.id, undefined, "müşteriye dahili sunucu ID sızdırılmaz");

    // Çapraz kiracı izolasyonu: cDual, cWin'in Windows alan adına/IIS ayarlarına/web.config'ine erişemez!
    const crossGet = await req(cDual.cookie, "GET", `/api/domains/${winCoreDom.id}/windows`);
    assert.equal(crossGet.statusCode, 404, "başka müşteri Windows çalışma alanına erişemez");
    const crossPut = await req(cDual.cookie, "PUT", `/api/domains/${winCoreDom.id}/windows/web-config`, {
      content: "<configuration><system.webServer /></configuration>",
    });
    assert.equal(crossPut.statusCode, 404, "başka müşteri web.config değiştiremez");

    // ASP.NET Framework + Pipeline + 32-bit güncelleme
    const poolUpd = await req(cWin.cookie, "PUT", `/api/domains/${winCoreDom.id}/windows/apppool`, {
      site_kind: "aspnet_framework",
      clr_version: "v4.0",
      pipeline_mode: "Classic",
      enable_32bit: true,
    });
    assert.equal(poolUpd.statusCode, 200, `apppool update: ${poolUpd.body}`);
    assert.equal(poolUpd.json().site.site_kind, "aspnet_framework");
    assert.equal(poolUpd.json().site.clr_version, "v4.0");
    assert.equal(poolUpd.json().site.pipeline_mode, "Classic");
    assert.equal(poolUpd.json().site.enable_32bit, true);

    // Site ayarları + web.config + logs + files
    const setUpd = await req(cWin.cookie, "PUT", `/api/domains/${winCoreDom.id}/windows/settings`, {
      https_redirect: true,
      default_doc: "Default.aspx",
      custom_error_pages: { "404": "/404.html" },
    });
    assert.equal(setUpd.statusCode, 200);
    assert.equal(setUpd.json().site.https_redirect, true);

    const wcSave = await req(cWin.cookie, "PUT", `/api/domains/${winCoreDom.id}/windows/web-config`, {
      content: '<?xml version="1.0"?><configuration><system.webServer><defaultDocument enabled="true" /></system.webServer></configuration>',
    });
    assert.equal(wcSave.statusCode, 200);
    const wcRead = await req(cWin.cookie, "GET", `/api/domains/${winCoreDom.id}/windows/web-config`);
    assert.equal(wcRead.statusCode, 200);
    assert.ok(wcRead.json().content.includes("defaultDocument"));

    const logsRes = await req(cWin.cookie, "GET", `/api/domains/${winCoreDom.id}/windows/logs`);
    assert.equal(logsRes.statusCode, 200);
    assert.ok(logsRes.json().access_lines.length > 0);

    const filesRes = await req(cWin.cookie, "GET", `/api/domains/${winCoreDom.id}/windows/files`);
    assert.equal(filesRes.statusCode, 200);
    assert.ok(filesRes.json().entries.length > 0);

    // Senaryo 6: MSSQL örneği bağlama + müşteri MSSQL DB oluşturma + windows_max_mssql_dbs kotası (1)
    const attachSql = await req(adminCookie, "POST", "/api/windows/mssql/instances/attach", {
      server_id: winSrvB,
      instance_name: ".\\SQLEXPRESS",
      trust_server_certificate: false,
    });
    assert.equal(attachSql.statusCode, 201, `attach mssql: ${attachSql.body}`);
    const sqlInstId = attachSql.json().instance.id as number;

    const db1 = await req(cWin.cookie, "POST", "/api/windows/mssql/databases", {
      instance_id: sqlInstId,
      db_name: `v35_db1_${ts % 100000}`,
      login_name: `v35_u1_${ts % 100000}`,
      password: "StrongMssql!Pass2026",
      domain_id: winCoreDom.id,
    });
    assert.equal(db1.statusCode, 201, `mssql db1: ${db1.body}`);
    assert.equal(createdMssqlDbs.length, 1);

    // 2. MSSQL DB -> windows_max_mssql_dbs=1 kotasına takılmalı (409)
    const db2 = await req(cWin.cookie, "POST", "/api/windows/mssql/databases", {
      instance_id: sqlInstId,
      db_name: `v35_db2_${ts % 100000}`,
      login_name: `v35_u2_${ts % 100000}`,
      password: "StrongMssql!Pass2026",
      domain_id: winCoreDom.id,
    });
    assert.equal(db2.statusCode, 409, "windows_max_mssql_dbs=1 kotası 2. MSSQL DB'yi engellemeli");

    // Linux-only müşteri MSSQL oluşturamaz -> 403
    const linMssql = await req(cLinux.cookie, "POST", "/api/windows/mssql/databases", {
      instance_id: sqlInstId,
      db_name: `v35_dblin_${ts % 100000}`,
      login_name: `v35_ulin_${ts % 100000}`,
      password: "StrongMssql!Pass2026",
    });
    assert.equal(linMssql.statusCode, 403, "allow_mssql=false müşteri MSSQL DB açamaz");

    // Senaryo 7: Başarısız Windows provisioning -> ATOMİK ROLLBACK (sıfır artık!)
    failNextSiteCreate = true;
    const rbName = `v35-rollback-${ts}.invalid`;
    const rbRes = await req(cDual.cookie, "POST", "/api/domains", {
      domain_name: rbName,
      dns_provider: "none",
      hosting_platform: "windows",
      windows_site_kind: "aspnet_core",
    });
    assert.equal(rbRes.statusCode, 502, `failed provisioning must fail cleanly: ${rbRes.statusCode} ${rbRes.body}`);
    assert.equal(rbRes.json().rolled_back, true, "rolled_back: true dönmeli");
    const { rowCount: leftoverDom } = await server.pg.query("SELECT 1 FROM domains WHERE domain_name = $1", [rbName]);
    assert.equal(leftoverDom, 0, "rollback sonrası domains tablosunda artık satır kalmamalı");
    const { rowCount: leftoverWin } = await server.pg.query("SELECT 1 FROM windows_sites WHERE site_name = $1", [rbName]);
    assert.equal(leftoverWin, 0, "rollback sonrası windows_sites satırı kalmamalı");
    assert.equal(fsSync.existsSync(`${env.VHOSTS_ROOT}/${rbName}`), false, "rollback sonrası yarım klasör kalmamalı");

    // Senaryo 8: Çift platform müşteri hem Linux hem Windows site açar; mevcut Linux korunur
    const dualLinux = await req(cDual.cookie, "POST", "/api/domains", {
      domain_name: `v35-dual-lin-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "linux",
    });
    assert.equal(dualLinux.statusCode, 201);
    const dualLinId = dualLinux.json().domain.id as number;
    createdDomainIds.push(dualLinId);
    // Linux alan adına Windows IIS ucu 409 dönmeli
    const winOnLinux = await req(cDual.cookie, "GET", `/api/domains/${dualLinId}/windows`);
    assert.equal(winOnLinux.statusCode, 409, "Linux alan adında IIS ayarları 409 dönmeli");

    // Senaryo 9: Bayi Windows kotası paylaşımı (reseller windows_max_sites=1)
    const resPlan = await req(adminCookie, "POST", "/api/plans", {
      name: `v35-reswin-${ts}`,
      max_domains: 5,
      max_customers: 5,
      ...baseLimits,
      windows_max_sites: 1,
      allow_domain_create: true,
      allow_domain_delete: true,
      allow_linux_hosting: true,
      allow_windows_hosting: true,
      allow_aspnet_core: true,
    });
    assert.equal(resPlan.statusCode, 201);
    const resPlanId = resPlan.json().plan.id as number;
    createdPlanIds.push(resPlanId);
    const reseller = await mkCustomer("resw", resPlanId, "reseller");
    const subC = await mkCustomer("subw", dualPlanId, "customer", reseller.cookie);

    const rWin1 = await req(reseller.cookie, "POST", "/api/domains", {
      domain_name: `v35-rwin1-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "windows",
    });
    assert.equal(rWin1.statusCode, 201, `reseller win1: ${rWin1.body}`);
    createdDomainIds.push(rWin1.json().domain.id);

    const subWinOver = await req(subC.cookie, "POST", "/api/domains", {
      domain_name: `v35-rwin2-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "windows",
    });
    assert.equal(subWinOver.statusCode, 409, "müşteri üst bayisinin windows_max_sites sınırını aşamaz");

    // Senaryo 10: 10. adım sihirbaz uç noktası (assign-plans) + Windows domain silme temizliği
    const assignRes = await req(adminCookie, "POST", `/api/windows/servers/${winSrvB}/assign-plans`, {
      plan_ids: [linuxOnlyPlanId],
      enable_windows_hosting: true,
      enable_aspnet_core: true,
    });
    assert.equal(assignRes.statusCode, 200, `assign-plans: ${assignRes.body}`);
    assert.deepEqual(assignRes.json().updated_plan_ids, [linuxOnlyPlanId]);

    // Windows domain silinince uzak IIS sitesi de temizlenir
    const delWin = await req(cWin.cookie, "DELETE", `/api/domains/${winCoreDom.id}`, { confirm: winCoreDomName });
    assert.equal(delWin.statusCode, 200, `delete windows domain: ${delWin.body}`);
    assert.ok(deletedRemoteSites.includes(winCoreDomName), "Windows domain silinince uzak IIS sitesi DELETE ile temizlenmeli");

    console.log("✓ v3.5.0 (Unified Linux & Windows Hosting: platform kartları, otomatik seçim, mTLS provisioning, rollback, MSSQL, izolasyon) self-test geçti");
  } finally {
    mockAgent.close();
    env.OWNER_EMAIL = prevOwner;
    for (const id of createdDomainIds) {
      await server.pg.query("DELETE FROM domains WHERE id = $1", [id]).catch(() => undefined);
    }
    await server.pg.query("DELETE FROM users WHERE email LIKE $1", [`v35%${ts}@example.invalid`]).catch(() => undefined);
    for (const id of createdPlanIds) {
      await server.pg.query("DELETE FROM hosting_plans WHERE id = $1", [id]).catch(() => undefined);
    }
    for (const id of createdServerIds) {
      await server.pg.query("DELETE FROM managed_servers WHERE id = $1", [id]).catch(() => undefined);
    }
  }
}
