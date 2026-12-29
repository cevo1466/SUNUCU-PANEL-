import crypto from "node:crypto";
import type { Pool } from "pg";
import type { CurrentUser } from "../plugins/auth.js";
import { USER_SQL, userOf } from "./session.js";

export const MAX_KEYS_PER_USER = 20;
/** Bir anahtarın dakikada yapabileceği istek. */
export const KEY_REQUESTS_PER_MINUTE = 120;
const TOKEN = /^Bearer (sp_[0-9a-f]{64})$/;
const COLUMNS = "id, name, prefix, read_only, expires_at, last_used_at, created_at";

/**
 * Anahtarla yapılamayanlar: anahtar ele geçerse hesabın kendisi, panelin
 * sürümü ve yedeklerin dış kopyası ele geçmesin.
 */
const BLOCKED = /^\/api\/(auth|account|adminer|security|modules|server\/update|backups\/(offsite|panel))(\/|$)/;

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export interface ApiKeyRow {
  id: number;
  name: string;
  prefix: string;
  read_only: boolean;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

/** Başlıkta anahtar yoksa ya da biçimi tanınmıyorsa null. */
export function bearerToken(header: string | undefined): string | null {
  return TOKEN.exec(header ?? "")?.[1] ?? null;
}

/** İzin yoksa nedenini döner. */
export function keyProblem(readOnly: boolean, method: string, route: string | undefined): string | null {
  if (route && BLOCKED.test(route)) return "Bu işlem API anahtarıyla yapılamaz; panelden giriş yapın.";
  if (readOnly && method !== "GET" && method !== "HEAD") return "Bu API anahtarı yalnız okuyabilir.";
  return null;
}

export async function resolveApiKey(
  pg: Pool,
  token: string,
): Promise<{ user: CurrentUser; key: { id: number; name: string; readOnly: boolean } } | null> {
  const { rows } = await pg.query(
    `SELECT k.id AS key_id, k.name AS key_name, k.read_only, ${USER_SQL},
            (k.last_used_at IS NULL OR k.last_used_at < NOW() - INTERVAL '5 minutes') AS stale
       FROM api_keys k JOIN users u ON u.id = k.user_id
      WHERE k.token_hash = $1 AND (k.expires_at IS NULL OR k.expires_at > NOW())`,
    [hash(token)],
  );
  if (!rows[0]) return null;
  const { key_id, key_name, read_only, stale, ...row } = rows[0];
  const user = userOf(row);
  if (!user) return null;
  if (stale) await pg.query("UPDATE api_keys SET last_used_at = NOW() WHERE id = $1", [key_id]);
  return { user, key: { id: key_id, name: key_name, readOnly: read_only } };
}

export async function listApiKeys(pg: Pool, userId: number): Promise<ApiKeyRow[]> {
  const { rows } = await pg.query<ApiKeyRow>(`SELECT ${COLUMNS} FROM api_keys WHERE user_id = $1 ORDER BY id`, [userId]);
  return rows;
}

/** Anahtar yalnız burada, bir kez döner. Hesap sınırı doluysa null. */
export async function createApiKey(
  pg: Pool,
  userId: number,
  input: { name: string; read_only: boolean; days: number | null },
): Promise<{ key: ApiKeyRow; token: string } | null> {
  const token = `sp_${crypto.randomBytes(32).toString("hex")}`;
  const { rows } = await pg.query<ApiKeyRow>(
    `INSERT INTO api_keys (user_id, name, token_hash, prefix, read_only, expires_at)
     SELECT $1, $2, $3, $4, $5, NOW() + make_interval(days => $6::int)
      WHERE (SELECT COUNT(*) FROM api_keys WHERE user_id = $1) < ${MAX_KEYS_PER_USER}
     RETURNING ${COLUMNS}`,
    [userId, input.name, hash(token), token.slice(0, 9), input.read_only, input.days],
  );
  return rows[0] ? { key: rows[0], token } : null;
}

/** Yönetici parolayı yenilediğinde eski anahtarlar da geçersiz olur. */
export async function deleteAllApiKeys(pg: Pool, userId: number): Promise<void> {
  await pg.query("DELETE FROM api_keys WHERE user_id = $1", [userId]);
}

export async function deleteApiKey(pg: Pool, userId: number, id: number | null): Promise<boolean> {
  const { rowCount } = await pg.query("DELETE FROM api_keys WHERE id = $1 AND user_id = $2", [id, userId]);
  return Boolean(rowCount);
}
