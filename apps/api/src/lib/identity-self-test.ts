import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { bearerToken, keyProblem } from "./api-keys.js";
import { base32Decode, base32Encode, matchTotp, totpCode } from "./totp.js";

/** Kod üretimini RFC 6238 Ek B vektörleriyle, işlem kaydının kapsamını kayıtlı uçlarla sınar. */
export function runIdentitySelfTest(server: FastifyInstance): void {
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(base32Decode(secret).toString(), "12345678901234567890");
  for (const [seconds, code] of [
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ] as const) {
    assert.equal(totpCode(secret, Math.floor(seconds / 30)), code, `RFC 6238 vektörü: ${seconds}`);
    assert.equal(matchTotp(secret, code, (seconds + 30) * 1000), Math.floor(seconds / 30), "bir dilim gecikme kabul");
    assert.equal(matchTotp(secret, code, (seconds + 90) * 1000), null, "eski kod reddedilmeli");
  }
  assert.equal(matchTotp(secret, "28708", 59_000), null);
  const token = `sp_${"a1".repeat(32)}`;
  assert.equal(bearerToken(`Bearer ${token}`), token);
  for (const bad of [undefined, token, "Bearer sp_kisa", `Bearer ${token}x`]) assert.equal(bearerToken(bad), null);
  for (const route of ["/api/account/password", "/api/account/api-keys", "/api/server/update", "/api/backups/offsite/recovery-key"]) {
    assert.ok(keyProblem(false, "GET", route), `anahtarla kapalı olmalı: ${route}`);
  }
  assert.ok(keyProblem(true, "POST", "/api/domains"));
  assert.equal(keyProblem(true, "GET", "/api/domains"), null);
  assert.equal(keyProblem(false, "POST", "/api/domains"), null);
  assert.deepEqual(server.unlabelledChanges, [], "işlem kaydında adı olmayan uç var (lib/audit.ts CHANGE_LABELS)");
  console.log("✓ kimlik self-test geçti (RFC 6238 vektörleri, API anahtarı sınırları, işlem kaydı bütün değişiklik uçlarını kapsıyor)");
}
