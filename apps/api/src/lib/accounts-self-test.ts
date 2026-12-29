import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { memberProblem, memberScopeSchema, suspendedProblem, type MemberScope } from "./members.js";
import { addDays, addMonths, effectsSchema, termOf } from "./subscriptions.js";
import { userOf } from "./session.js";

/** `routesDir`: ekip üyesine açık uçların listesi gerçek rotalardan çıkarılır, elle tutulmaz. */
export function runAccountsSelfTest(routesDir: string): void {
  assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
  assert.equal(addMonths("2028-01-31", 1), "2028-02-29", "artık yıl");
  assert.equal(addMonths("2027-12-15", 1), "2028-01-15");
  assert.equal(addMonths("2027-03-31", 12), "2028-03-31");
  assert.equal(addDays("2027-02-27", 2), "2027-03-01");

  const sub = { renews_at: "2027-06-10", grace_days: 3, notice_days: 5 };
  const terms = ["2027-06-04", "2027-06-05", "2027-06-10", "2027-06-11", "2027-06-13", "2027-06-14"].map((day) => termOf(sub, day));
  assert.deepEqual(terms, [
    { state: "active", days: 6 }, { state: "soon", days: 5 }, { state: "soon", days: 0 }, { state: "grace", days: 2 }, { state: "grace", days: 0 }, { state: "over", days: 1 },
  ]);
  assert.deepEqual(termOf({ ...sub, renews_at: null }, "2099-01-01"), { state: "none" }, "tarihi olmayan hesabın süresi dolmaz");
  assert.deepEqual(effectsSchema.parse({}), { web: "closed", mail: "no_send", ftp: "closed", cron: "closed", apps: "closed", panel: "readonly" });
  assert.equal(effectsSchema.safeParse({ dns: "closed" }).success, false, "DNS askıyla kapatılamaz");

  // Ekip üyesi: bütün rotalar taranır, yalnız aşağıdakiler açık olabilir.
  const routes: Array<[string, string]> = [];
  for (const file of fs.readdirSync(routesDir).filter((name) => name.endsWith(".ts"))) {
    const text = fs.readFileSync(path.join(routesDir, file), "utf8");
    for (const match of text.matchAll(/fastify\.(get|post|put|patch|delete)\(\s*"([^"]+)"/g)) routes.push([match[1].toUpperCase(), match[2]]);
  }
  assert.ok(routes.length > 250, `rotalar okunamadı (${routes.length})`);
  const open = (scope: MemberScope, id = "7") => routes.filter(([method, route]) => memberProblem(scope, method, route, { id }) === null).map(([method, route]) => `${method} ${route}`);
  const all: MemberScope = memberScopeSchema.parse({
    areas: Object.fromEntries(["files", "web", "dns", "mail", "databases", "ftp", "ssl", "cron", "backups", "diagnose", "wordpress", "apps"].map((area) => [area, "write"])), domains: null,
  });
  const everything = open(all);
  // En geniş yetki bile hesabı, müşterileri ve sunucuyu yönetemez.
  const forbidden = /^(POST|DELETE) \/api\/domains(\/:id)?$|customer|members|api-keys|\/api\/(plans|servers|security|panel|backups|quota|limits|audit|migrations|docker|github|branding\/)|onizleme\/:token\/(?!\*)/;
  assert.deepEqual(everything.filter((entry) => forbidden.test(entry) && !/^GET \/api\/branding|webhooks/.test(entry)), []);
  const readOnly = open({ areas: { files: "read", dns: "read" }, domains: [7] });
  const isSelf = /\/api\/(auth\/|account\/(security|password|two-factor|sessions|notices)|webmail\/|webhooks\/)/;
  assert.deepEqual(readOnly.filter((entry) => !entry.startsWith("GET ") && !isSelf.test(entry)), [], "okuma yetkisi hiçbir değişikliğe izin vermez");
  assert.equal(readOnly.includes("GET /api/domains/:id/files"), true);
  assert.equal(readOnly.includes("GET /api/domains/:id/databases"), false);
  assert.deepEqual(open({ areas: { files: "write" }, domains: [7] }, "8").filter((entry) => entry.includes("/api/domains/:id")), [], "izinsiz alan adında hiçbir uç açılmaz");
  assert.equal(memberScopeSchema.safeParse({ areas: { apps: "read" }, domains: [1] }).success, false);
  assert.equal(memberScopeSchema.safeParse({ areas: {}, domains: null }).success, false);
  assert.equal(memberScopeSchema.safeParse({ areas: { root: "write" }, domains: null }).success, false);

  // Yetkisi bozuk üyenin oturumu yoktur; bayinin üyesi bayi yetkisi taşımaz.
  const row = { id: 9, username: "u", email: "u@example.com", role: "member", owner_id: 4, member_scope: { areas: { files: "read" }, domains: null }, suspended: null };
  assert.deepEqual([userOf(row)?.id, userOf(row)?.loginId, userOf(row)?.role], [4, 9, "customer"]);
  assert.equal(userOf({ ...row, member_scope: null }), null);
  assert.equal(userOf({ ...row, owner_id: null }), null);

  // Askı: salt okunurda yalnız okuma, kendi güvenliği ve yedek alma.
  const suspended = routes.filter(([method, route]) => method !== "GET" && suspendedProblem("readonly", method, route) === null).map(([method, route]) => `${method} ${route}`);
  assert.deepEqual(suspended.filter((entry) => !isSelf.test(entry)).sort(), ["POST /api/domains/:id/backups", "POST /api/domains/:id/backups/verify"].filter((entry) => suspended.includes(entry)));
  assert.notEqual(suspendedProblem("closed", "GET", "/api/domains"), null);
  assert.equal(suspendedProblem("closed", "POST", "/api/auth/logout"), null);
}
