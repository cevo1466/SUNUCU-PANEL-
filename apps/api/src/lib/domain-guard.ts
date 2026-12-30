import net from "node:net";
import type { Pool, PoolClient } from "pg";
import { env } from "../env.js";
import { assertValidDomainName, InvalidDomainError } from "./domain.js";
import { foreignParent, nameInUse } from "./web-hosting.js";

type Db = Pool | PoolClient;

export class DomainGuardError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const RESERVED_TLDS = new Set(["local", "localhost", "internal", "home", "arpa", "lan"]);

export function normalizeDomainName(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.+$/, "");
}

/**
 * Ana alan adı biçim ve güvenlik doğrulaması.
 * - IP adresi, `www.*`, `localhost`, ayrılmış yerel TLD'ler ve panel/posta adları reddedilir.
 */
export function validateRootDomainName(raw: string): string {
  const name = normalizeDomainName(raw);
  try {
    assertValidDomainName(name);
  } catch (err) {
    throw new DomainGuardError(400, err instanceof InvalidDomainError ? err.message : "Geçersiz alan adı.");
  }
  if (net.isIP(name) !== 0) {
    throw new DomainGuardError(400, "IP adresi alan adı olarak eklenemez.");
  }
  const labels = name.split(".");
  if (labels.length < 2) {
    throw new DomainGuardError(400, "Alan adı ornek.com biçiminde olmalı.");
  }
  if (labels[0] === "www") {
    throw new DomainGuardError(400, "Alan adını başında www olmadan yazın.");
  }
  const tld = labels[labels.length - 1];
  if (RESERVED_TLDS.has(tld) || /^\d+$/.test(tld)) {
    throw new DomainGuardError(400, "Bu alan adı uzantısı barındırma için kullanılamaz.");
  }
  const reserved = [env.PANEL_HOSTNAME, env.MAIL_HOSTNAME].filter(Boolean).map((item) => item!.toLowerCase());
  for (const host of reserved) {
    if (name === host || name === `www.${host}`) {
      throw new DomainGuardError(409, `${name} panelin kendi sistem hizmeti için ayrılmış.`);
    }
  }
  return name;
}

/**
 * Başka bir hesabın bu alan adının altında (alt alan adı veya alias olarak)
 * kayıtlı bir adı var mı? Varsa üst alan adının gasp edilmesini engeller.
 */
export async function foreignChild(pg: Db, name: string, ownerUserId: number): Promise<string | null> {
  const suffix = `%.${name}`;
  const { rows } = await pg.query<{ name: string }>(
    `SELECT domain_name AS name FROM domains WHERE lower(domain_name) LIKE $1 AND user_id <> $2
     UNION
     SELECT a.name FROM domain_aliases a JOIN domains d ON d.id = a.domain_id WHERE lower(a.name) LIKE $1 AND d.user_id <> $2
     LIMIT 1`,
    [suffix, ownerUserId],
  );
  return rows[0]?.name ?? null;
}

/**
 * Alan adı ekleme, alt alan adı veya alias oluşturma öncesinde tam çakışma ve
 * çapraz müşteri gasp koruması.
 */
export async function assertDomainAvailable(
  pg: Pool,
  domainName: string,
  ownerUserId: number,
  options: { ownDomain?: string; allowSameOwnerHierarchy?: boolean } = {},
): Promise<void> {
  const name = normalizeDomainName(domainName);
  const candidates = [name, `www.${name}`];

  const { rows: existing } = await pg.query<{ name: string; user_id: number }>(
    `SELECT domain_name AS name, user_id FROM domains WHERE lower(domain_name) = ANY($1)
     UNION
     SELECT a.name, d.user_id FROM domain_aliases a JOIN domains d ON d.id = a.domain_id WHERE lower(a.name) = ANY($1)
     LIMIT 1`,
    [candidates],
  );
  if (existing[0]) {
    throw new DomainGuardError(409, `${name} bu sunucuda zaten kayıtlı.`);
  }

  const nginxConflict = nameInUse(name, options.ownDomain ?? name);
  if (nginxConflict) {
    throw new DomainGuardError(409, `${name} bu sunucuda zaten kullanılıyor (${nginxConflict}).`);
  }

  const parent = await foreignParent(pg, name, ownerUserId);
  if (parent) {
    throw new DomainGuardError(409, `${name}, başka bir hesaba ait olan ${parent} alan adının altında; eklenemez.`);
  }

  const child = await foreignChild(pg, name, ownerUserId);
  if (child) {
    throw new DomainGuardError(409, `${name} altında başka bir hesaba ait ${child} kaydı bulunuyor; eklenemez.`);
  }
}
