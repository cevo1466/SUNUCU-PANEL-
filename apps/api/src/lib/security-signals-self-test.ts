import assert from "node:assert/strict";
import { KINDS, loginLevel, logTime, wafSignals } from "./security-signals.js";
import type { WafEvent } from "./waf.js";

const event = (at: string, blocked: boolean, address = "203.0.113.5"): WafEvent => ({
  id: at, at, domain: "ornek.test", address, method: "GET", path: "/", blocked, rules: [{ id: "942100", message: "", kind: "SQL enjeksiyonu", match: "" }],
});

export function runSecuritySignalsSelfTest(): void {
  const since = new Date("2026-01-01T10:00:00Z");
  const found = wafSignals([event("2026-01-01T09:59:00Z", true), event("2026-01-01T10:01:00Z", true), event("2026-01-01T10:03:00Z", true), event("2026-01-01T10:02:00Z", false)], since);
  assert.deepEqual(found.map((row) => [row.kind, row.level, row.count, row.at.toISOString()]), [
    ["waf_blocked", 1, 2, "2026-01-01T10:03:00.000Z"],
    ["waf_passed", 2, 1, "2026-01-01T10:02:00.000Z"],
  ], "okunmuş olay yeniden sayılmaz, siteye ulaşan istek daha önemlidir");
  assert.deepEqual([1, 4, 5, 49, 50].map(loginLevel), [null, null, 1, 1, 2], "birkaç hatalı parola olay sayılmaz");
  assert.equal(logTime("Dec 31 23:59:00", new Date("2027-01-01T00:05:00Z")).toISOString(), "2026-12-31T23:59:00.000Z", "yılbaşında aralık satırı geçen yıla aittir");
  assert.equal(logTime("Jan  1 00:04:00", new Date("2027-01-01T00:05:00Z")).toISOString(), "2027-01-01T00:04:00.000Z");
  for (const [kind, info] of Object.entries(KINDS)) assert.ok(info.impact && info.advice && info.href.startsWith("/"), `${kind}: etki, öneri ve bağlantı yazılı`);
}
