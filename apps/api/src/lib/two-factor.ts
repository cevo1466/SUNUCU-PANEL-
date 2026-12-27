import crypto from "node:crypto";
import type { Pool } from "pg";
import { panelName } from "./branding.js";
import { hitRateLimit } from "./rate-limit.js";
import { secretBox } from "./secret-box.js";
import { base32Encode, matchTotp } from "./totp.js";

const box = secretBox("panel-secret.key");
const RECOVERY_CODE_COUNT = 10;
const CHALLENGE_TTL_MS = 5 * 60_000;
const CHALLENGE_ATTEMPTS = 5;

const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

/** Yeni anahtar üretir; doğrulama kodu girilene kadar giriş akışını değiştirmez. */
export async function beginSetup(pg: Pool, user: { id: number; email: string }) {
  const secret = base32Encode(crypto.randomBytes(20));
  const { rowCount } = await pg.query(
    "UPDATE users SET totp_secret_enc = $1, totp_last_step = NULL WHERE id = $2 AND totp_enabled_at IS NULL",
    [box.encrypt(secret), user.id],
  );
  if (!rowCount) return null;
  const issuer = panelName();
  const params = new URLSearchParams({ secret, issuer }).toString().replaceAll("+", "%20");
  return { secret, uri: `otpauth://totp/${encodeURIComponent(`${issuer}:${user.email}`)}?${params}` };
}

/** Doğrulama uygulamasının kodu. Aynı kod iki istekte birden kabul edilmez. */
export async function verifyTotp(pg: Pool, userId: number, code: string): Promise<boolean> {
  const { rows } = await pg.query("SELECT totp_secret_enc FROM users WHERE id = $1", [userId]);
  if (!rows[0]?.totp_secret_enc) return false;
  const step = matchTotp(box.decrypt(rows[0].totp_secret_enc), code);
  if (step === null) return false;
  const { rowCount } = await pg.query(
    "UPDATE users SET totp_last_step = $1 WHERE id = $2 AND (totp_last_step IS NULL OR totp_last_step < $1)",
    [step, userId],
  );
  return rowCount === 1;
}

/** Uygulama kodu veya tek kullanımlık kurtarma kodu. */
export async function verifySecondFactor(pg: Pool, userId: number, input: string): Promise<"totp" | "recovery" | null> {
  const code = input.replace(/[\s-]/g, "").toUpperCase();
  if (/^\d{6}$/.test(code)) return (await verifyTotp(pg, userId, code)) ? "totp" : null;
  const { rowCount } = await pg.query(
    "UPDATE user_recovery_codes SET used_at = NOW() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL",
    [userId, sha256(code)],
  );
  return rowCount === 1 ? "recovery" : null;
}

/** Eski kurtarma kodlarını geçersiz kılar, yenilerini bir kez gösterilmek üzere döndürür. */
export async function renewRecoveryCodes(pg: Pool, userId: number, enable = false): Promise<string[]> {
  // 80 bit rastgele: parola karması gerektirmeyecek kadar geniş bir alan.
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => base32Encode(crypto.randomBytes(10)));
  const client = await pg.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM user_recovery_codes WHERE user_id = $1", [userId]);
    await client.query(
      "INSERT INTO user_recovery_codes (user_id, code_hash) SELECT $1, unnest($2::text[])",
      [userId, codes.map(sha256)],
    );
    if (enable) await client.query("UPDATE users SET totp_enabled_at = NOW() WHERE id = $1", [userId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return codes.map((code) => code.match(/.{4}/g)!.join("-"));
}

export async function disableTwoFactor(pg: Pool, userId: number): Promise<void> {
  await pg.query("DELETE FROM user_recovery_codes WHERE user_id = $1", [userId]);
  await pg.query(
    "UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = $1",
    [userId],
  );
}

/** Bir hesabın ikinci adımında art arda deneme sınırı. */
export function secondFactorLimited(userId: number): boolean {
  return hitRateLimit(`2fa:${userId}`, 10, 10 * 60_000);
}

/**
 * Parolası doğrulanmış ama ikinci adımı bekleyen girişler. Bellekte durur:
 * API yeniden başlarsa kullanıcı parolasını yeniden girer.
 */
const challenges = new Map<string, { userId: number; expiresAt: number; attempts: number }>();

export function createChallenge(userId: number): string {
  const now = Date.now();
  for (const [key, value] of challenges) if (value.expiresAt <= now) challenges.delete(key);
  const token = crypto.randomBytes(32).toString("hex");
  challenges.set(sha256(token), { userId, expiresAt: now + CHALLENGE_TTL_MS, attempts: 0 });
  return token;
}

/** Bekleyen girişin sahibi; süresi dolmuş veya deneme hakkı bitmişse null. */
export function takeChallenge(token: string): number | null {
  const key = sha256(token);
  const entry = challenges.get(key);
  if (!entry) return null;
  entry.attempts += 1;
  if (entry.expiresAt <= Date.now() || entry.attempts > CHALLENGE_ATTEMPTS) {
    challenges.delete(key);
    return null;
  }
  return entry.userId;
}

export function dropChallenge(token: string): void {
  challenges.delete(sha256(token));
}
