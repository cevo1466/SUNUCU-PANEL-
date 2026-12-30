import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { env } from "../env.js";
import { resetCloudflareClient } from "./cloudflare.js";
import { setTxtResolverForTest, VERIFY_SUBDOMAIN } from "./domain-verification.js";

/**
 * Studio Panel v3.4.0 — Self-Service Hosting & Customer Management uçtan uca self-test.
 * Gerçek PostgreSQL + gerçek Fastify rotaları ile yönetici, bayi, müşteri, ekip üyesi,
 * paket yetkileri, eşzamanlı kota yarışı, çapraz kiracı izolasyonu, alan adı gaspı,
 * DNS TXT doğrulaması, müşteri Cloudflare izolasyonu, Linux/Windows barındırma,
 * askıya alma ve işlem geçmişini doğrular.
 */
export async function runSelfServiceSelfTest(server: FastifyInstance): Promise<void> {
  const ts = Date.now();
  const pw = "SelfService!2026#Test";

  async function loginAs(email: string, password = pw): Promise<string> {
    const res = await server.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password },
    });
    assert.equal(res.statusCode, 200, `giriş başarısız (${email}): ${res.statusCode} ${res.body}`);
    const setCookie = res.headers["set-cookie"];
    const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    assert.ok(raw, `oturum çerezi yok (${email})`);
    return raw.split(";")[0];
  }

  // Geçici yönetici oturumu oluştur (OWNER_EMAIL ile eşleşmeli).
  const prevOwner = env.OWNER_EMAIL;
  const adminEmail = `v34admin+${ts}@example.invalid`;
  const createdDomainIds: number[] = [];
  const createdPlanIds: number[] = [];
  const createdServerIds: number[] = [];

  try {
    env.OWNER_EMAIL = adminEmail;
    const reg = await server.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: `v34adm_${ts}`, email: adminEmail, password: pw },
    });
    assert.equal(reg.statusCode, 201, `admin kaydı: ${reg.body}`);
    const adminCookie = (Array.isArray(reg.headers["set-cookie"]) ? reg.headers["set-cookie"][0] : reg.headers["set-cookie"])!.split(";")[0];
    await server.pg.query("UPDATE users SET role = 'admin' WHERE email = $1", [adminEmail]);

    const req = (
      cookie: string,
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
      url: string,
      payload?: Record<string, unknown>,
    ) =>
      server.inject({
        method,
        url,
        headers: { cookie },
        ...(payload !== undefined ? { payload } : {}),
      });

    // 1. Geriye dönük uyumlu paket + tam yetkili paket + kısıtlı paket
    const legacyPlanRes = await req(adminCookie, "POST", "/api/plans", {
      name: `v34-legacy-${ts}`,
      max_domains: 2,
      disk_mb: 500,
      max_databases: 2,
      max_mail_accounts: 2,
      max_ftp_accounts: 2,
      max_cron_jobs: 2,
    });
    assert.equal(legacyPlanRes.statusCode, 201, `legacy plan: ${legacyPlanRes.body}`);
    const legacyPlan = legacyPlanRes.json().plan;
    createdPlanIds.push(legacyPlan.id);
    assert.equal(legacyPlan.allow_domain_create, false, "eski paket biçiminde alan adı ekleme varsayılan kapalı");
    assert.equal(legacyPlan.allow_domain_delete, false, "eski paket biçiminde alan adı silme varsayılan kapalı");
    assert.equal(legacyPlan.allow_windows_hosting, false, "eski paket biçiminde Windows hosting varsayılan kapalı");
    assert.equal(legacyPlan.allow_dns, true, "eski paket biçiminde DNS varsayılan açık");
    assert.equal(legacyPlan.allow_ssl, true, "eski paket biçiminde SSL varsayılan açık");
    assert.equal(legacyPlan.allow_mail, true, "eski paket biçiminde e-posta varsayılan açık");
    assert.equal(legacyPlan.allow_ftp, true, "eski paket biçiminde FTP varsayılan açık");
    assert.equal(legacyPlan.allow_databases, true, "eski paket biçiminde veritabanı varsayılan açık");
    assert.equal(legacyPlan.allow_wordpress, true, "eski paket biçiminde WordPress varsayılan açık");
    assert.equal(legacyPlan.allow_backups, true, "eski paket biçiminde yedekleme varsayılan açık");
    assert.equal(legacyPlan.allow_subdomains, true, "eski paket biçiminde alt alan adı varsayılan açık");
    assert.equal(legacyPlan.allow_aliases, true, "eski paket biçiminde alias varsayılan açık");
    assert.equal(legacyPlan.allow_linux_hosting, true, "eski paket biçiminde Linux hosting varsayılan açık");

    const fullPlanRes = await req(adminCookie, "POST", "/api/plans", {
      name: `v34-full-${ts}`,
      max_domains: 2,
      max_subdomains: 2,
      max_aliases: 2,
      disk_mb: 1000,
      max_databases: 2,
      max_mail_accounts: 2,
      max_ftp_accounts: 2,
      max_cron_jobs: 2,
      allow_domain_create: true,
      allow_domain_delete: true,
      allow_subdomains: true,
      allow_aliases: true,
      allow_dns: true,
      allow_ssl: true,
      allow_mail: true,
      allow_ftp: true,
      allow_databases: true,
      allow_wordpress: true,
      allow_backups: true,
      allow_linux_hosting: true,
      allow_windows_hosting: true,
    });
    assert.equal(fullPlanRes.statusCode, 201, `full plan: ${fullPlanRes.body}`);
    const fullPlanId = fullPlanRes.json().plan.id as number;
    createdPlanIds.push(fullPlanId);

    const restrictedPlanRes = await req(adminCookie, "POST", "/api/plans", {
      name: `v34-restricted-${ts}`,
      max_domains: 3,
      disk_mb: 500,
      max_databases: 5,
      max_mail_accounts: 5,
      max_ftp_accounts: 5,
      max_cron_jobs: 5,
      allow_domain_create: true,
      allow_domain_delete: false,
      allow_subdomains: false,
      allow_aliases: false,
      allow_dns: false,
      allow_ssl: false,
      allow_mail: false,
      allow_ftp: false,
      allow_databases: false,
      allow_wordpress: false,
      allow_backups: false,
      allow_linux_hosting: true,
      allow_windows_hosting: false,
    });
    assert.equal(restrictedPlanRes.statusCode, 201, `restricted plan: ${restrictedPlanRes.body}`);
    const restrictedPlanId = restrictedPlanRes.json().plan.id as number;
    createdPlanIds.push(restrictedPlanId);

    // Özel limitlerle izin alanları aşılamamalı
    const cLegacyRes = await req(adminCookie, "POST", "/api/customers", {
      username: `v34leg_${ts}`,
      email: `v34leg+${ts}@example.invalid`,
      password: pw,
      plan_id: legacyPlan.id,
    });
    assert.equal(cLegacyRes.statusCode, 201, `legacy customer: ${cLegacyRes.body}`);
    const cLegacyId = cLegacyRes.json().id as number;
    const overrideBad = await req(adminCookie, "PUT", `/api/customers/${cLegacyId}/subscription`, {
      overrides: { allow_domain_create: 1 },
      renews_at: null,
      period_months: null,
      grace_days: 7,
      notice_days: 14,
      on_expiry: "notify",
      note: "",
    });
    assert.equal(overrideBad.statusCode, 400, "yetki alanı özel limit yapılamamalı");

    // 2. Alan adı atamadan yeni müşteri hesabı oluştur + /api/auth/me yetkilerini doğrula
    const c1Res = await req(adminCookie, "POST", "/api/customers", {
      username: `v34c1_${ts}`,
      email: `v34c1+${ts}@example.invalid`,
      password: pw,
      plan_id: fullPlanId,
    });
    assert.equal(c1Res.statusCode, 201, `c1 create: ${c1Res.body}`);
    const c1Id = c1Res.json().id as number;
    const c1Cookie = await loginAs(`v34c1+${ts}@example.invalid`);

    const me1 = await req(c1Cookie, "GET", "/api/auth/me");
    assert.equal(me1.statusCode, 200);
    assert.equal(me1.json().user.rights.domain_create, true);
    assert.equal(me1.json().user.rights.domain_delete, true);
    assert.equal(me1.json().user.rights.windows_hosting, true);

    const emptyDomains = await req(c1Cookie, "GET", "/api/domains");
    assert.equal(emptyDomains.statusCode, 200);
    assert.equal(emptyDomains.json().domains.length, 0, "yeni müşteri 0 alan adı ile başlar");

    // Eski paketli müşteri alan adı ekleyemez (geriye dönük uyumluluk)
    const cLegacyCookie = await loginAs(`v34leg+${ts}@example.invalid`);
    const legacyAdd = await req(cLegacyCookie, "POST", "/api/domains", {
      domain_name: `v34-leg-${ts}.invalid`,
      dns_provider: "none",
    });
    assert.equal(legacyAdd.statusCode, 403, "allow_domain_create=false müşteri alan adı ekleyemez");

    // 3. Müşteri kendi alan adını ekler + eşzamanlı kota yarışı testi (max_domains = 2)
    const raceResponses = await Promise.all(
      [1, 2, 3, 4].map((i) =>
        req(c1Cookie, "POST", "/api/domains", {
          domain_name: `v34-race-${ts}-${i}.invalid`,
          dns_provider: "none",
        }),
      ),
    );
    const createdRace = raceResponses.filter((r) => r.statusCode === 201);
    const rejectedRace = raceResponses.filter((r) => r.statusCode === 409);
    assert.equal(createdRace.length, 2, `eşzamanlı 4 istekten tam 2 tanesi başarılı olmalı (aldı: ${raceResponses.map((r) => r.statusCode).join(",")})`);
    assert.equal(rejectedRace.length, 2, "kalan 2 istek 409 kota sınırına takılmalı");
    const d1 = createdRace[0].json().domain;
    const d2 = createdRace[1].json().domain;
    createdDomainIds.push(d1.id, d2.id);

    // 4. Alan adı gasp koruması (çapraz müşteri foreignParent / foreignChild / ayrılmış ad)
    const c2Res = await req(adminCookie, "POST", "/api/customers", {
      username: `v34c2_${ts}`,
      email: `v34c2+${ts}@example.invalid`,
      password: pw,
      plan_id: fullPlanId,
    });
    assert.equal(c2Res.statusCode, 201);
    const c2Cookie = await loginAs(`v34c2+${ts}@example.invalid`);

    const hijackSub = await req(c2Cookie, "POST", "/api/domains", {
      domain_name: `shop.${d1.domain_name}`,
      dns_provider: "none",
    });
    assert.equal(hijackSub.statusCode, 409, "başkasının ana alan adı altında domain açılamamalı (foreignParent)");

    // c2 bir alt ad eklerse c1 veya başka müşteri üstünü gasp edemez (foreignChild)
    const c2ChildRes = await req(c2Cookie, "POST", "/api/domains", {
      domain_name: `app.v34parent-${ts}.invalid`,
      dns_provider: "none",
    });
    assert.equal(c2ChildRes.statusCode, 201, `c2 child: ${c2ChildRes.body}`);
    const c2ChildId = c2ChildRes.json().domain.id as number;
    createdDomainIds.push(c2ChildId);

    // c1 için önce d2'yi silerek kota aç (aynı zamanda silme önizlemesi ve silme yetkisini test eder)
    const previewRes = await req(c1Cookie, "GET", `/api/domains/${d2.id}/delete-preview`);
    assert.equal(previewRes.statusCode, 200, `delete preview: ${previewRes.body}`);
    assert.equal(previewRes.json().domain_name, d2.domain_name);
    assert.equal(previewRes.json().is_subdomain, false);

    // c2 başka müşterinin silme önizlemesini ve silme ucunu çağıramaz
    const foreignPreview = await req(c2Cookie, "GET", `/api/domains/${d2.id}/delete-preview`);
    assert.equal(foreignPreview.statusCode, 404, "başka müşteri silme önizlemesi göremez");
    const foreignDelete = await req(c2Cookie, "DELETE", `/api/domains/${d2.id}`, { confirm: d2.domain_name });
    assert.equal(foreignDelete.statusCode, 403, "başka müşteri domain silemez");

    // Yanlış onay metni reddedilir, doğru onay metniyle c1 kendi domainini siler
    const badConfirm = await req(c1Cookie, "DELETE", `/api/domains/${d2.id}`, { confirm: "yanlis.invalid" });
    assert.equal(badConfirm.statusCode, 400);
    const delOk = await req(c1Cookie, "DELETE", `/api/domains/${d2.id}`, { confirm: d2.domain_name });
    assert.equal(delOk.statusCode, 200, `c1 domain delete: ${delOk.body}`);

    // Şimdi c1, c2'nin child domain'inin üst alan adını gasp etmeye çalışsın -> 409 (foreignChild)
    const hijackParent = await req(c1Cookie, "POST", "/api/domains", {
      domain_name: `v34parent-${ts}.invalid`,
      dns_provider: "none",
    });
    assert.equal(hijackParent.statusCode, 409, "başkasının alt alan adının üstü gasp edilememeli (foreignChild)");

    // Ayrılmış adlar (www.*, IP, localhost) reddedilir
    for (const badName of ["www.deneme.invalid", "127.0.0.1", "site.localhost"]) {
      const badRes = await req(c1Cookie, "POST", "/api/domains", { domain_name: badName, dns_provider: "none" });
      assert.equal(badRes.statusCode, 400, `${badName} reddedilmeli (aldı ${badRes.statusCode})`);
    }

    // 5. Kısıtlı paket yetkileri testi (API + /api/auth/me tutarlılığı)
    const cRestRes = await req(adminCookie, "POST", "/api/customers", {
      username: `v34rst_${ts}`,
      email: `v34rst+${ts}@example.invalid`,
      password: pw,
      plan_id: restrictedPlanId,
    });
    assert.equal(cRestRes.statusCode, 201);
    const cRestCookie = await loginAs(`v34rst+${ts}@example.invalid`);

    const meRest = await req(cRestCookie, "GET", "/api/auth/me");
    assert.equal(meRest.json().user.rights.domain_create, true);
    assert.equal(meRest.json().user.rights.domain_delete, false);
    assert.equal(meRest.json().user.rights.dns, false);
    assert.equal(meRest.json().user.rights.ssl, false);
    assert.equal(meRest.json().user.rights.mail, false);
    assert.equal(meRest.json().user.rights.ftp, false);
    assert.equal(meRest.json().user.rights.databases, false);
    assert.equal(meRest.json().user.rights.wordpress, false);
    assert.equal(meRest.json().user.rights.backups, false);
    assert.equal(meRest.json().user.rights.windows_hosting, false);

    // DNS yetkisi kapalıyken dns_provider='local' reddedilir, 'none' kabul edilir
    const restLocalDns = await req(cRestCookie, "POST", "/api/domains", {
      domain_name: `v34-rst-${ts}.invalid`,
      dns_provider: "local",
    });
    assert.equal(restLocalDns.statusCode, 403, "DNS yetkisi kapalıyken local DNS açılamaz");
    const restDomRes = await req(cRestCookie, "POST", "/api/domains", {
      domain_name: `v34-rst-${ts}.invalid`,
      dns_provider: "none",
    });
    assert.equal(restDomRes.statusCode, 201, `restricted domain create: ${restDomRes.body}`);
    const restDomId = restDomRes.json().domain.id as number;
    createdDomainIds.push(restDomId);

    const deniedChecks: Array<[string, "GET" | "POST" | "DELETE", string, Record<string, unknown>?]> = [
      ["domain_delete", "DELETE", `/api/domains/${restDomId}`, { confirm: `v34-rst-${ts}.invalid` }],
      ["subdomains", "POST", `/api/domains/${restDomId}/subdomains`, { label: "blog" }],
      ["aliases", "POST", `/api/domains/${restDomId}/aliases`, { name: `alias-${ts}.invalid`, kind: "alias" }],
      ["dns", "GET", `/api/domains/${restDomId}/dns`],
      ["ssl", "GET", `/api/domains/${restDomId}/ssl`],
      ["mail", "GET", `/api/domains/${restDomId}/mail`],
      ["ftp", "GET", `/api/domains/${restDomId}/ftp`],
      ["databases", "GET", `/api/domains/${restDomId}/databases`],
      ["wordpress", "GET", "/api/wordpress/sites"],
      ["backups", "GET", `/api/domains/${restDomId}/backups`],
    ];
    for (const [label, method, url, body] of deniedChecks) {
      const r = await req(cRestCookie, method, url, body);
      assert.equal(r.statusCode, 403, `kapalı yetki (${label}) 403 dönmeli, aldı: ${r.statusCode} ${r.body}`);
    }

    // 6. Bayi yönetimi ve paylaşılan aile limitleri (reseller ∩ customer)
    const resellerPlanRes = await req(adminCookie, "POST", "/api/plans", {
      name: `v34-reseller-${ts}`,
      max_domains: 2,
      max_customers: 5,
      disk_mb: 1000,
      max_databases: 1,
      max_mail_accounts: 2,
      max_ftp_accounts: 2,
      max_cron_jobs: 2,
      allow_domain_create: true,
      allow_domain_delete: false, // bayide silme KAPALI -> müşterisi de silememeli!
      allow_dns: true,
      allow_linux_hosting: true,
      allow_windows_hosting: false,
    });
    assert.equal(resellerPlanRes.statusCode, 201);
    const resellerPlanId = resellerPlanRes.json().plan.id as number;
    createdPlanIds.push(resellerPlanId);

    const resellerRes = await req(adminCookie, "POST", "/api/customers", {
      username: `v34res_${ts}`,
      email: `v34res+${ts}@example.invalid`,
      password: pw,
      plan_id: resellerPlanId,
      role: "reseller",
    });
    assert.equal(resellerRes.statusCode, 201);
    const resellerCookie = await loginAs(`v34res+${ts}@example.invalid`);

    // Bayi kendi müşterisini fullPlan ile açar (allow_domain_delete=true olsa da bayide false!)
    const subCustRes = await req(resellerCookie, "POST", "/api/customers", {
      username: `v34sub_${ts}`,
      email: `v34sub+${ts}@example.invalid`,
      password: pw,
      plan_id: fullPlanId,
    });
    assert.equal(subCustRes.statusCode, 201, `reseller customer create: ${subCustRes.body}`);
    const subCustId = subCustRes.json().id as number;
    const subCustCookie = await loginAs(`v34sub+${ts}@example.invalid`);

    const subMe = await req(subCustCookie, "GET", "/api/auth/me");
    assert.equal(subMe.json().user.rights.domain_create, true, "ortak yetki açık");
    assert.equal(subMe.json().user.rights.domain_delete, false, "bayide kapalı yetki müşteride de kapalı (kesişim)");
    assert.equal(subMe.json().user.rights.windows_hosting, false, "bayide kapalı Windows yetkisi müşteride de kapalı");

    // Bayi kendi için 1 domain, müşterisi adına 1 domain ekler -> toplam 2 (bayi sınırı doldu!)
    const rDom1 = await req(resellerCookie, "POST", "/api/domains", {
      domain_name: `v34-r1-${ts}.invalid`,
      dns_provider: "none",
    });
    assert.equal(rDom1.statusCode, 201, `reseller own domain: ${rDom1.body}`);
    createdDomainIds.push(rDom1.json().domain.id);

    const rDom2 = await req(resellerCookie, "POST", "/api/domains", {
      domain_name: `v34-r2-${ts}.invalid`,
      dns_provider: "none",
      user_id: subCustId,
    });
    assert.equal(rDom2.statusCode, 201, `reseller for customer domain: ${rDom2.body}`);
    const subDomId = rDom2.json().domain.id as number;
    createdDomainIds.push(subDomId);

    // Müşterinin kendi paketinde 2 hakkı var (yalnız 1 kullandı), ama bayisinin toplam 2 sınırı DOLDU -> 409!
    const subOverReseller = await req(subCustCookie, "POST", "/api/domains", {
      domain_name: `v34-r3-${ts}.invalid`,
      dns_provider: "none",
    });
    assert.equal(subOverReseller.statusCode, 409, "müşteri üst bayisinin toplam alan adı sınırını aşamaz");
    assert.ok(subOverReseller.json().error.includes("Hosting sağlayıcınızın"), "üst bayi kotası mesajı dönmeli");

    // Bayi müşterisi kendi domainini silemez çünkü bayide allow_domain_delete=false
    const subDelDenied = await req(subCustCookie, "DELETE", `/api/domains/${subDomId}`, {
      confirm: `v34-r2-${ts}.invalid`,
    });
    assert.equal(subDelDenied.statusCode, 403, "bayide kapalı silme yetkisi müşteride de 403");

    // 7. Global Cloudflare token izolasyonu + Müşteri bazlı Cloudflare token kapsamı
    const realCfToken = env.CLOUDFLARE_API_TOKEN;
    try {
      env.CLOUDFLARE_API_TOKEN = "admin-global-secret-cf-token-1234567890";
      resetCloudflareClient();

      // Müşteri global token'ı ASLA göremez/kullanamaz
      const cfStatusNoOwn = await req(c1Cookie, "GET", `/api/domains/${d1.id}/dns/cloudflare-status`);
      assert.equal(cfStatusNoOwn.statusCode, 200);
      assert.equal(cfStatusNoOwn.json().status, "not_configured", "müşteri global admin Cloudflare token'ını kullanamaz");
      assert.equal(cfStatusNoOwn.json().scope, "customer");

      const cfCreateNoOwn = await req(c1Cookie, "POST", "/api/domains", {
        domain_name: `v34-cfno-${ts}.invalid`,
        dns_provider: "cloudflare",
      });
      assert.equal(cfCreateNoOwn.statusCode, 409, "kendi Cloudflare token'ı olmayan müşteri cloudflare ile domain açamaz");

      // Müşteri kendi kapsamlı token'ını kaydeder (yalnız d1.domain_name izinli)
      const saveCf = await req(c1Cookie, "PUT", "/api/account/cloudflare", {
        api_token: "cust-scoped-cf-token-abcdefghijklmnopqrstuvwxyz",
        label: "Müşteri CF",
        allowed_zones: [d1.domain_name],
      });
      assert.equal(saveCf.statusCode, 200, `save customer cf: ${saveCf.body}`);
      assert.equal(saveCf.json().cloudflare.configured, true);
      assert.equal(saveCf.body.includes("cust-scoped-cf-token"), false, "ham token asla API yanıtında dönmemeli");

      // İzinli listede olmayan başka bir alan adı için reddedilir
      const cfOutOfScope = await req(c1Cookie, "POST", "/api/domains", {
        domain_name: `v34-cfother-${ts}.invalid`,
        dns_provider: "cloudflare",
      });
      assert.equal(cfOutOfScope.statusCode, 409, "allowed_zones dışındaki alan adı için Cloudflare token kullanılmaz");
      assert.ok(cfOutOfScope.json().error.includes("izinli alan adı listesinde değil"));

      // Başka müşteri c1'in token'ını göremez
      const c2Cf = await req(c2Cookie, "GET", "/api/account/cloudflare");
      assert.equal(c2Cf.statusCode, 200);
      assert.equal(c2Cf.json().cloudflare.configured, false);

      // Token temizle
      const delCf = await req(c1Cookie, "DELETE", "/api/account/cloudflare");
      assert.equal(delCf.statusCode, 200);
      assert.equal(delCf.json().removed, true);
    } finally {
      env.CLOUDFLARE_API_TOKEN = realCfToken;
      resetCloudflareClient();
    }

    // 8. DNS TXT sahiplik doğrulaması akışı
    try {
      const policyOn = await req(adminCookie, "PUT", "/api/settings/domain-verification", { required: true });
      assert.equal(policyOn.statusCode, 200);
      assert.equal(policyOn.json().required, true);

      const txtDomain = `v34-txt-${ts}.invalid`;
      const blockedBeforeTxt = await req(c1Cookie, "POST", "/api/domains", {
        domain_name: txtDomain,
        dns_provider: "none",
      });
      assert.equal(blockedBeforeTxt.statusCode, 412, "TXT doğrulama zorunluyken doğrulanmamış domain 412 dönmeli");
      const challenge = blockedBeforeTxt.json().challenge;
      assert.equal(challenge.record_host, `${VERIFY_SUBDOMAIN}.${txtDomain}`);

      // Yanlış TXT kaydı -> verified: false
      setTxtResolverForTest(async () => [["wrong-value"]]);
      const checkFail = await req(c1Cookie, "POST", "/api/domains/verify/check", { domain_name: txtDomain });
      assert.equal(checkFail.statusCode, 200);
      assert.equal(checkFail.json().verified, false);

      // Doğru TXT kaydı -> verified: true -> domain oluşturma başarılı 201!
      setTxtResolverForTest(async (host) => (host === challenge.record_host ? [[challenge.record_value]] : []));
      const checkOk = await req(c1Cookie, "POST", "/api/domains/verify/check", { domain_name: txtDomain });
      assert.equal(checkOk.statusCode, 200);
      assert.equal(checkOk.json().verified, true);

      const createdAfterTxt = await req(c1Cookie, "POST", "/api/domains", {
        domain_name: txtDomain,
        dns_provider: "none",
      });
      assert.equal(createdAfterTxt.statusCode, 201, `TXT sonrası domain oluşturma: ${createdAfterTxt.body}`);
      const txtDomId = createdAfterTxt.json().domain.id as number;
      createdDomainIds.push(txtDomId);

      // Temizlemek için sil (kota aç)
      await req(c1Cookie, "DELETE", `/api/domains/${txtDomId}`, { confirm: txtDomain });
    } finally {
      setTxtResolverForTest(null);
      await req(adminCookie, "PUT", "/api/settings/domain-verification", { required: false });
    }

    // 9. Ekip üyesi (member) kısıtları
    const addMember = await req(c1Cookie, "POST", "/api/account/members", {
      username: `v34mem_${ts}`,
      email: `v34mem+${ts}@example.invalid`,
      password: pw,
      confirm_password: pw,
      scope: { areas: { files: "write", dns: "write", web: "write" }, domains: [d1.id] },
    });
    assert.equal(addMember.statusCode, 201, `member create: ${addMember.body}`);
    const memCookie = await loginAs(`v34mem+${ts}@example.invalid`);

    const memMe = await req(memCookie, "GET", "/api/auth/me");
    assert.equal(memMe.json().user.rights.domain_create, false, "ekip üyesi domain_create alamaz");
    assert.equal(memMe.json().user.rights.domain_delete, false, "ekip üyesi domain_delete alamaz");

    const memCreate = await req(memCookie, "POST", "/api/domains", { domain_name: `v34-mem-${ts}.invalid`, dns_provider: "none" });
    assert.equal(memCreate.statusCode, 403);
    const memDelete = await req(memCookie, "DELETE", `/api/domains/${d1.id}`, { confirm: d1.domain_name });
    assert.equal(memDelete.statusCode, 403);
    const memCf = await req(memCookie, "GET", "/api/account/cloudflare");
    assert.equal(memCf.statusCode, 403);

    // 10. Windows Hosting senaryosu (paket otomatik yetkisi + müşteri bazlı kısıtlama + kapalı paket)
    const { rows: winSrv } = await server.pg.query<{ id: number }>(
      `INSERT INTO managed_servers (name, slug, host, port, enabled, platform, token_encrypted, ca_cert_pem, client_cert_pem, client_key_encrypted, agent_cert_pem, agent_key_encrypted, status)
       VALUES ($1, $2, '192.0.2.55', 9445, TRUE, 'windows', 'x', 'x', 'x', 'x', 'x', 'x', 'online')
       RETURNING id`,
      [`v34-win-${ts}`, `v34-win-${ts}`],
    );
    const winSrvId = winSrv[0].id;
    createdServerIds.push(winSrvId);

    // c1 için bu sunucuya özel 'deny' kısıtı ekle -> 403
    const denyRes = await req(adminCookie, "PUT", `/api/customers/${c1Id}/server-restrictions`, {
      restrictions: [{ server_id: winSrvId, mode: "deny" }],
    });
    assert.equal(denyRes.statusCode, 200, `server restriction deny: ${denyRes.body}`);
    const winNoPerm = await req(c1Cookie, "POST", "/api/domains", {
      domain_name: `v34-win-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "windows",
      windows_server_id: winSrvId,
    });
    assert.equal(winNoPerm.statusCode, 403, "müşteri kısıtlaması varken Windows alan adı açılamaz");

    // Kısıtı kaldır -> paket allow_windows_hosting=true olduğu için manuel server_permissions gerekmeden otomatik açılır!
    await req(adminCookie, "PUT", `/api/customers/${c1Id}/server-restrictions`, { restrictions: [] });
    const winOk = await req(c1Cookie, "POST", "/api/domains", {
      domain_name: `v34-win-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "windows",
      windows_server_id: winSrvId,
    });
    assert.equal(winOk.statusCode, 201, `Windows hosting domain: ${winOk.body}`);
    assert.equal(winOk.json().domain.hosting_platform, "windows");
    assert.equal(winOk.json().domain.windows_server_id, winSrvId);
    createdDomainIds.push(winOk.json().domain.id);

    // Kısıtlı müşteri (allow_windows_hosting=false) Windows seçemez -> 403
    const winDeniedPlan = await req(cRestCookie, "POST", "/api/domains", {
      domain_name: `v34-winno-${ts}.invalid`,
      dns_provider: "none",
      hosting_platform: "windows",
      windows_server_id: winSrvId,
    });
    assert.equal(winDeniedPlan.statusCode, 403, "allow_windows_hosting=false iken Windows açılamaz");

    // 11. Askıya alınmış hesap işlem yapamaz
    const susp = await req(adminCookie, "POST", `/api/customers/${c1Id}/suspension`, { note: "test askı" });
    assert.equal(susp.statusCode, 200, `suspend c1: ${susp.body}`);
    const suspAdd = await req(c1Cookie, "POST", "/api/domains", {
      domain_name: `v34-susp-${ts}.invalid`,
      dns_provider: "none",
    });
    assert.equal(suspAdd.statusCode, 403, "askıdaki hesap yeni alan adı ekleyemez");
    const suspDel = await req(c1Cookie, "DELETE", `/api/domains/${d1.id}`, { confirm: d1.domain_name });
    assert.equal(suspDel.statusCode, 403, "askıdaki hesap alan adı silemez");
    await req(adminCookie, "DELETE", `/api/customers/${c1Id}/suspension`);

    // 12. Audit log kayıtlarının gerçekten yazıldığını doğrula
    const audit = await req(adminCookie, "GET", "/api/audit?limit=100");
    assert.equal(audit.statusCode, 200);
    const events: Array<{ action: string; outcome: string }> = audit.json().events;
    assert.ok(events.some((e) => e.action === "POST /api/domains" && e.outcome === "ok"), "domain oluşturma audit kaydı");
    assert.ok(events.some((e) => e.action === "DELETE /api/domains/:id" && e.outcome === "ok"), "domain silme audit kaydı");
    assert.ok(events.some((e) => e.action === "POST /api/domains" && e.outcome === "denied"), "reddedilen domain isteği audit kaydı");
    assert.ok(events.some((e) => e.action === "cloudflare.saved"), "kişisel Cloudflare kaydı audit kaydı");

    console.log("✓ v3.4.0 (self-service hosting, paket yetkileri, bayi kotası, TXT doğrulama, CF izolasyonu, Windows) self-test geçti");
  } finally {
    env.OWNER_EMAIL = prevOwner;
    setTxtResolverForTest(null);
    for (const id of createdDomainIds) {
      await server.pg.query("DELETE FROM domains WHERE id = $1", [id]).catch(() => undefined);
    }
    await server.pg.query("DELETE FROM users WHERE email LIKE $1", [`v34%${ts}@example.invalid`]).catch(() => undefined);
    for (const id of createdPlanIds) {
      await server.pg.query("DELETE FROM hosting_plans WHERE id = $1", [id]).catch(() => undefined);
    }
    for (const id of createdServerIds) {
      await server.pg.query("DELETE FROM managed_servers WHERE id = $1", [id]).catch(() => undefined);
    }
  }
}
