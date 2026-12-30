import crypto from "node:crypto";
import dns from "node:dns/promises";
import type { Pool, PoolClient } from "pg";

type Db = Pool | PoolClient;
export type TxtResolver = (host: string) => Promise<string[][]>;

export const VERIFY_FLAG_KEY = "domain_verification_required";
export const VERIFY_SUBDOMAIN = "_studiopanel-verify";
export const VERIFY_VALUE_PREFIX = "studio-panel-verify=";
const VERIFY_TTL_HOURS = 24;

let customResolver: TxtResolver | null = null;

/** Yalnızca otomatik testlerde DNS TXT sorgusu enjekte etmek için kullanılır. */
export function setTxtResolverForTest(resolver: TxtResolver | null): void {
  customResolver = resolver;
}

export async function isDomainVerificationRequired(pg: Db): Promise<boolean> {
  const { rows } = await pg.query<{ value: unknown }>(
    "SELECT value FROM panel_flags WHERE key = $1",
    [VERIFY_FLAG_KEY],
  );
  if (rows[0] !== undefined) {
    return rows[0].value === true || rows[0].value === "true";
  }
  return process.env.REQUIRE_DOMAIN_TXT_VERIFICATION === "1";
}

export async function setDomainVerificationRequired(pg: Db, required: boolean): Promise<boolean> {
  await pg.query(
    `INSERT INTO panel_flags (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = NOW()`,
    [VERIFY_FLAG_KEY, JSON.stringify(Boolean(required))],
  );
  return Boolean(required);
}

export interface VerificationChallenge {
  domain_name: string;
  record_host: string;
  record_type: "TXT";
  record_value: string;
  verified: boolean;
  verified_at: string | null;
  expires_at: string;
}

function formatChallenge(row: {
  domain_name: string;
  token: string;
  verified_at: Date | string | null;
  expires_at: Date | string;
}): VerificationChallenge {
  return {
    domain_name: row.domain_name,
    record_host: `${VERIFY_SUBDOMAIN}.${row.domain_name}`,
    record_type: "TXT",
    record_value: `${VERIFY_VALUE_PREFIX}${row.token}`,
    verified: row.verified_at !== null,
    verified_at: row.verified_at ? new Date(row.verified_at).toISOString() : null,
    expires_at: new Date(row.expires_at).toISOString(),
  };
}

/** Kullanıcı + alan adı için TXT doğrulama jetonu üretir veya geçerli mevcut jetonu döner. */
export async function startDomainVerification(
  pg: Db,
  userId: number,
  domainName: string,
): Promise<VerificationChallenge> {
  const { rows: existing } = await pg.query<{
    domain_name: string;
    token: string;
    verified_at: Date | null;
    expires_at: Date;
  }>(
    `SELECT domain_name, token, verified_at, expires_at
       FROM domain_verifications
      WHERE user_id = $1 AND domain_name = $2 AND expires_at > NOW()`,
    [userId, domainName],
  );
  if (existing[0]) return formatChallenge(existing[0]);

  const token = crypto.randomBytes(20).toString("hex");
  const expiresAt = new Date(Date.now() + VERIFY_TTL_HOURS * 3600 * 1000);
  const { rows } = await pg.query<{
    domain_name: string;
    token: string;
    verified_at: Date | null;
    expires_at: Date;
  }>(
    `INSERT INTO domain_verifications (user_id, domain_name, token, verified_at, expires_at)
     VALUES ($1, $2, $3, NULL, $4)
     ON CONFLICT (user_id, domain_name)
     DO UPDATE SET token = EXCLUDED.token, verified_at = NULL, expires_at = EXCLUDED.expires_at, created_at = NOW()
     RETURNING domain_name, token, verified_at, expires_at`,
    [userId, domainName, token, expiresAt],
  );
  return formatChallenge(rows[0]);
}

/** Gerçek DNS TXT sorgusu ile sahiplik doğrulamasını kontrol eder. */
export async function checkDomainVerification(
  pg: Db,
  userId: number,
  domainName: string,
  resolver?: TxtResolver,
): Promise<{ verified: boolean; challenge: VerificationChallenge; found: string[]; error?: string }> {
  const { rows } = await pg.query<{
    id: number;
    domain_name: string;
    token: string;
    verified_at: Date | null;
    expires_at: Date;
  }>(
    `SELECT id, domain_name, token, verified_at, expires_at
       FROM domain_verifications
      WHERE user_id = $1 AND domain_name = $2`,
    [userId, domainName],
  );
  if (!rows[0] || new Date(rows[0].expires_at).getTime() <= Date.now()) {
    const fresh = await startDomainVerification(pg, userId, domainName);
    return {
      verified: false,
      challenge: fresh,
      found: [],
      error: "Doğrulama süresi dolmuş veya henüz başlatılmamış. Yeni TXT kaydını DNS'e ekleyip yeniden deneyin.",
    };
  }
  const expected = `${VERIFY_VALUE_PREFIX}${rows[0].token}`;
  const host = `${VERIFY_SUBDOMAIN}.${rows[0].domain_name}`;
  if (rows[0].verified_at) {
    return { verified: true, challenge: formatChallenge(rows[0]), found: [expected] };
  }

  const lookup = resolver ?? customResolver ?? ((h: string) => dns.resolveTxt(h));
  let found: string[] = [];
  try {
    const records = await lookup(host);
    found = records.map((chunks) => chunks.join("").trim());
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const reason =
      code === "ENOTFOUND" || code === "ENODATA"
        ? `${host} için TXT kaydı henüz DNS'te görünmüyor. Kaydı eklediyseniz birkaç dakika bekleyip tekrar deneyin.`
        : `DNS TXT sorgusu başarısız oldu (${code ?? (err as Error).message}).`;
    return { verified: false, challenge: formatChallenge(rows[0]), found: [], error: reason };
  }

  if (!found.includes(expected)) {
    return {
      verified: false,
      challenge: formatChallenge(rows[0]),
      found,
      error: `${host} TXT kaydı beklenen doğrulama değeriyle eşleşmedi.`,
    };
  }

  const { rows: updated } = await pg.query<{
    domain_name: string;
    token: string;
    verified_at: Date | null;
    expires_at: Date;
  }>(
    `UPDATE domain_verifications SET verified_at = NOW() WHERE id = $1
     RETURNING domain_name, token, verified_at, expires_at`,
    [rows[0].id],
  );
  return { verified: true, challenge: formatChallenge(updated[0]), found };
}

export async function hasValidDomainVerification(pg: Db, userId: number, domainName: string): Promise<boolean> {
  const { rowCount } = await pg.query(
    `SELECT 1 FROM domain_verifications
      WHERE user_id = $1 AND domain_name = $2 AND verified_at IS NOT NULL AND expires_at > NOW()`,
    [userId, domainName],
  );
  return (rowCount ?? 0) > 0;
}

export async function consumeDomainVerification(pg: Db, userId: number, domainName: string): Promise<void> {
  await pg.query("DELETE FROM domain_verifications WHERE user_id = $1 AND domain_name = $2", [userId, domainName]);
}
