import assert from "node:assert/strict";
import { cronJobInputSchema, cronMatches, nextCronRun, parseCron } from "@studio-panel/shared";

export function runCronSelfTest(): void {
  const next = (expression: string, from: string) => {
    const date = nextCronRun(parseCron(expression)!, new Date(from));
    if (!date) return null;
    const two = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
  };
  // 2026-03-04 çarşamba
  assert.equal(next("*/15 * * * *", "2026-03-04T10:07:30"), "2026-03-04 10:15");
  assert.equal(next("0 3 * * *", "2026-03-04T03:00:00"), "2026-03-05 03:00");
  assert.equal(next("30 9 * * 1-5", "2026-03-06T10:00:00"), "2026-03-09 09:30");
  assert.equal(next("0 0 1 1 *", "2026-03-04T10:00:00"), "2027-01-01 00:00");
  assert.equal(next("0 0 29 2 *", "2026-03-04T10:00:00"), "2028-02-29 00:00");
  assert.equal(next("0 0 30 2 *", "2026-03-04T10:00:00"), null);
  assert.equal(next("0 0 * * 7", "2026-03-04T10:00:00"), "2026-03-08 00:00", "7 de pazardır");
  // İki gün alanı birden doluysa biri yeterli.
  assert.equal(next("0 0 20 * 5", "2026-03-04T10:00:00"), "2026-03-06 00:00");
  assert.equal(next("5,50 8-10/2 * * *", "2026-03-04T08:51:00"), "2026-03-04 10:05");
  assert.ok(cronMatches(parseCron("* * * * *")!, new Date()));
  for (const bad of ["", "* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "*/0 * * * *", "5/10 * * * *", "9-3 * * * *", "a * * * *", "@daily", "-1 * * * *"]) {
    assert.equal(parseCron(bad), null, `reddedilmeli: ${bad}`);
  }
  const input = { name: "x", schedule: "0 3 * * *", command: "php a.php" };
  assert.ok(cronJobInputSchema.safeParse(input).success);
  assert.ok(!cronJobInputSchema.safeParse({ ...input, command: "a\nb" }).success, "çok satırlı komut");
  assert.ok(!cronJobInputSchema.safeParse({ ...input, schedule: "0 0 30 2 *" }).success, "hiç çalışmayacak zamanlama");
  console.log("✓ zamanlanmış görev self-test geçti (zaman eşleme, geçersiz biçimler)");
}
