import assert from "node:assert/strict";
import { checkBlocklist, checkPtr } from "./mail-health.js";

/** Sahte liste: yalnız verilen adları çözer, gerisi "yok" der. */
const fakeList = (known: Record<string, string>) => async (host: string) => {
  if (known[host]) return [known[host]];
  throw Object.assign(new Error("yok"), { code: "ENOTFOUND" });
};

export async function runMailHealthSelfTest(): Promise<void> {
  const check = (known: Record<string, string>, ip = "203.0.113.9") => checkBlocklist(ip, "liste.test", "Deneme", fakeList(known)).then((row) => row.state);
  const alive = { "2.0.0.127.liste.test": "127.0.0.2" };
  assert.equal(await check(alive), "ok");
  assert.equal(await check({ ...alive, "9.113.0.203.liste.test": "127.0.0.2" }), "err");
  assert.equal(await check({}), "unknown", "listenin yanıt vermediği durum temiz sayılmaz");
  assert.equal(await check({ "2.0.0.127.liste.test": "127.255.255.254" }), "unknown", "engellenen sorgu temiz sayılmaz");
  assert.equal(await check(alive, "2001:db8::1"), "unknown");
  assert.equal((await checkPtr(undefined)).state, "unknown");
}
