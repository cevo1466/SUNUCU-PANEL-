import crypto from "node:crypto";
import type { Pool } from "pg";
import type { Role } from "@studio-panel/shared";

export const SESSION_COOKIE_NAME = "studio_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 gün

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function createSession(
  pg: Pool,
  userId: number,
  client: { ip: string; userAgent: string | undefined },
): Promise<{ token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await pg.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, ip, user_agent, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, NOW())`,
    [userId, tokenHash, expiresAt, client.ip.slice(0, 45), client.userAgent?.slice(0, 300) ?? null],
  );
  // Süresi dolmuş oturumları temizlemenin tek yeri burası: ayrı bir iş gerektirmez.
  await pg.query("DELETE FROM sessions WHERE expires_at <= NOW()");

  return { token, expiresAt };
}

export interface ResolvedSession {
  sessionId: string;
  user: { id: number; username: string; email: string; role: Role };
}

export async function resolveSession(pg: Pool, token: string): Promise<ResolvedSession | null> {
  const { rows } = await pg.query(
    `SELECT s.id AS session_id, u.id, u.username, u.email, u.role,
            (s.last_seen_at IS NULL OR s.last_seen_at < NOW() - INTERVAL '5 minutes') AS stale
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [hashToken(token)],
  );
  if (!rows[0]) return null;
  const { session_id, stale, ...user } = rows[0];
  // Panel kendini saniyeler içinde yokluyor; her istekte yazmak gereksiz.
  if (stale) await pg.query("UPDATE sessions SET last_seen_at = NOW() WHERE id = $1", [session_id]);
  return { sessionId: session_id, user };
}

/** Bir hesabın oturumlarını kapatır; `exceptId` verilirse o oturum açık kalır. */
export async function destroyUserSessions(pg: Pool, userId: number, exceptId?: string | null): Promise<number> {
  const { rowCount } = await pg.query(
    "DELETE FROM sessions WHERE user_id = $1 AND ($2::uuid IS NULL OR id <> $2::uuid)",
    [userId, exceptId ?? null],
  );
  return rowCount ?? 0;
}

export async function destroySession(pg: Pool, token: string): Promise<void> {
  const tokenHash = hashToken(token);
  await pg.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
}
