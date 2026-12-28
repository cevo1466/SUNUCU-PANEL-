import assert from "node:assert/strict";
import { parseStats } from "./redis.js";

export function runRedisSelfTest(): void {
  const stats = parseStats("domain=a.test\nrunning=1\nused_memory=10\ngürültü\ndomain=b.test\nrunning=0\n");
  assert.deepEqual([...stats.keys()], ["a.test", "b.test"]);
  assert.deepEqual(stats.get("a.test"), { running: "1", used_memory: "10" }, "bir sitenin değeri diğerine yazılmaz");
  assert.deepEqual(stats.get("b.test"), { running: "0" });
  assert.equal(parseStats("running=1\n").size, 0, "sahipsiz satır siteye yazılmaz");
}
