import assert from "node:assert/strict";
import { planBulk, planRecords, planUndo, revision, type DnsChange, type NewRecord, type StoredRecord } from "./dns-plan.js";
import { fillTemplate, BUILTIN_TEMPLATES } from "./dns-templates.js";
import { parseCanonical, unquoteTxt } from "./dns-zone-import.js";

const D = "ornek.test";
let nextId = 1;
const stored = (record_type: StoredRecord["record_type"], name: string, content: string, more: Partial<StoredRecord> = {}): StoredRecord => ({
  id: nextId++, record_type, name, content, ttl: 3600, priority: record_type === "MX" ? 10 : null, weight: null, port: null, proxied: false, cloudflare_id: null, ...more,
});
const short = (changes: DnsChange[]) => changes.map(({ before, after }) => `${before ? "-" : ""}${after ? "+" : ""}${(after ?? before)!.record_type} ${(after ?? before)!.content}`).sort();

export function runDnsPlanSelfTest(): void {
  const mail = stored("MX", D, "mail.ornek.test");
  const spf = stored("TXT", "@", "v=spf1 a mx -all");
  const site = stored("A", D, "203.0.113.1");
  const verify = stored("TXT", "@", "google-site-verification=abc");
  const current = [mail, spf, site, verify];

  const google = fillTemplate(BUILTIN_TEMPLATES.find((item) => item.id === "google")!.records, D, undefined);
  const plan = planRecords(current, google, D);
  assert.deepEqual(short(plan), ["+MX smtp.google.com", "+TXT v=spf1 include:_spf.google.com ~all", "-MX mail.ornek.test", "-TXT v=spf1 a mx -all"], "eski MX ve SPF kalkar, site ve doğrulama kaydı kalır");
  assert.deepEqual(planRecords([stored("MX", "@", "SMTP.google.com.", { priority: 1 })], [google[0]], D), [], "aynı kayıt yeniden yazılmaz");
  const alias: NewRecord = { record_type: "CNAME", name: "www", content: D, ttl: 3600 };
  assert.deepEqual(short(planRecords([stored("A", `www.${D}`, "203.0.113.1"), site], [alias], D)), ["+CNAME ornek.test", "-A 203.0.113.1"], "CNAME yanında başka kayıt kalmaz");
  assert.deepEqual(short(planRecords(current, [alias], D, true)).length, 5, "tam içe aktarma listede olmayanı kaldırır");
  assert.throws(() => fillTemplate([{ record_type: "A", name: "@", content: "{ip}" }], D, undefined), /IP adresi tanımlı değil/);
  assert.equal(fillTemplate([{ record_type: "MX", name: "@", content: "{domain-tire}.mail.test", priority: 0 }], D, undefined)[0].content, "ornek-test.mail.test");

  const near = stored("A", "a", "203.0.113.10");
  assert.deepEqual(short(planBulk([site, near], { kind: "content", ids: [site.id, near.id], from: "203.0.113.1", to: "203.0.113.2" })), ["-+A 203.0.113.2"], "benzer adres değişmez");
  assert.deepEqual(planBulk([site], { kind: "delete", ids: [999] }), [], "başka domainin kaydı seçilemez");

  const moved = { ...site, content: "203.0.113.9" };
  assert.deepEqual(short(planUndo([moved], [{ before: site, after: moved }], D)!), ["-+A 203.0.113.1"]);
  assert.equal(planUndo([{ ...site, content: "203.0.113.50" }], [{ before: site, after: moved }], D), null, "sonradan değişen kaydın üstüne yazılmaz");
  assert.deepEqual(short(planUndo([], [{ before: mail, after: null }], D)!), ["+MX mail.ornek.test"]);
  assert.deepEqual(planUndo([mail], [{ before: mail, after: null }], D), [], "zaten geri gelmiş kayıt ikilenmez");
  assert.notEqual(revision(plan), revision(plan.slice(1)));

  assert.equal(unquoteTxt('"v=DKIM1; k=rsa; " "p=ab\\"c\\195\\167"'), 'v=DKIM1; k=rsa; p=ab"cç');
  assert.deepEqual(parseCanonical(`${D}.\t300 IN MX\t5 posta.${D}.`, D), { record_type: "MX", name: "@", content: `posta.${D}`, ttl: 300, proxied: false, priority: 5 });
  assert.deepEqual(parseCanonical(`x.${D}. 300 IN SSHFP 1 1 AB`, D), { skipped: `SSHFP x.${D}` });
  assert.equal(parseCanonical(`${D}. 300 IN NS ns1.baska.test.`, D), null, "bölgenin kendi NS kayıtlarını panel yazar");
}
