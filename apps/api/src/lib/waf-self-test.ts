import assert from "node:assert/strict";
import { parseWafEvent } from "./waf.js";

const rule = (ruleId: string, tags: string[], data = "") => ({ message: `kural ${ruleId}`, details: { ruleId, tags, data } });
const line = (over: object = {}) =>
  JSON.stringify({
    transaction: {
      client_ip: "203.0.113.9",
      time_stamp: "Mon Dec 28 12:00:00 2026",
      unique_id: "abc",
      is_interrupted: true,
      request: { method: "GET", hostname: "WWW.a.test:443", uri: "/ara?parola=gizli" },
      messages: [rule("942100", ["attack-sqli"]), rule("949110", ["anomaly-evaluation"])],
      ...over,
    },
  });

export function runWafSelfTest(): void {
  const event = parseWafEvent(line());
  assert.ok(event);
  assert.equal(event.domain, "a.test", "www ve port, sitenin adını değiştirmez");
  assert.equal(event.path, "/ara", "sorgu dizesi panele taşınmaz");
  assert.equal(event.at, "2026-12-28T12:00:00.000Z");
  assert.equal(event.blocked, true);
  assert.deepEqual(event.rules.map((item) => [item.id, item.kind]), [["942100", "SQL enjeksiyonu"]], "sonuç kuralı neden diye gösterilmez");

  assert.equal(parseWafEvent(line({ messages: [rule("949110", [])] })), null, "yalnız sonuç kuralı olan satır olay değildir");
  assert.equal(parseWafEvent('{"transaction":{"client_ip":"1'), null, "yarım satır atlanır");
  assert.equal(parseWafEvent(line({ time_stamp: "bozuk" }))?.at, null);
}
