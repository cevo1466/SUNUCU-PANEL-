import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { CurrentUser } from "../plugins/auth.js";
import { CloudflareClient, getCloudflareClient } from "./cloudflare.js";
import { secretBox } from "./secret-box.js";

type Db = Pool | PoolClient;
const box = secretBox("cloudflare-tokens.key");

const zoneName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/, "Geçersiz alan adı.");

export const customerCloudflareInputSchema = z
  .object({
    api_token: z
      .string()
      .trim()
      .min(20, "Cloudflare API anahtarı en az 20 karakter olmalı.")
      .max(256, "Cloudflare API anahtarı çok uzun.")
      .regex(/^\S+$/, "Cloudflare API anahtarı boşluk içeremez."),
    label: z.string().trim().max(80).optional().default(""),
    allowed_zones: z
      .array(zoneName)
      .max(100)
      .optional()
      .default([])
      .transform((zones) => [...new Set(zones)].sort()),
  })
  .strict();

export interface CustomerCloudflareMeta {
  configured: boolean;
  label: string;
  allowed_zones: string[];
  updated_at: string | null;
}

export async function getCustomerCloudflareMeta(pg: Db, userId: number): Promise<CustomerCloudflareMeta> {
  const { rows } = await pg.query<{ label: string; allowed_zones: string[]; updated_at: Date }>(
    "SELECT label, allowed_zones, updated_at FROM cloudflare_credentials WHERE user_id = $1",
    [userId],
  );
  if (!rows[0]) {
    return { configured: false, label: "", allowed_zones: [], updated_at: null };
  }
  return {
    configured: true,
    label: rows[0].label,
    allowed_zones: rows[0].allowed_zones ?? [],
    updated_at: rows[0].updated_at.toISOString(),
  };
}

export async function saveCustomerCloudflare(
  pg: Db,
  userId: number,
  input: z.infer<typeof customerCloudflareInputSchema>,
): Promise<CustomerCloudflareMeta> {
  const encrypted = box.encrypt(input.api_token);
  const { rows } = await pg.query<{ label: string; allowed_zones: string[]; updated_at: Date }>(
    `INSERT INTO cloudflare_credentials (user_id, token_encrypted, label, allowed_zones, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (user_id)
     DO UPDATE SET token_encrypted = EXCLUDED.token_encrypted, label = EXCLUDED.label, allowed_zones = EXCLUDED.allowed_zones, updated_at = NOW()
     RETURNING label, allowed_zones, updated_at`,
    [userId, encrypted, input.label, input.allowed_zones],
  );
  return {
    configured: true,
    label: rows[0].label,
    allowed_zones: rows[0].allowed_zones ?? [],
    updated_at: rows[0].updated_at.toISOString(),
  };
}

export async function deleteCustomerCloudflare(pg: Db, userId: number): Promise<boolean> {
  const { rowCount } = await pg.query("DELETE FROM cloudflare_credentials WHERE user_id = $1", [userId]);
  return (rowCount ?? 0) > 0;
}

export interface ResolvedCloudflare {
  client: CloudflareClient;
  scope: "global" | "customer";
  configured: boolean;
  reason?: string;
}

/**
 * Global sunucu CLOUDFLARE_API_TOKEN'ı YALNIZ yönetici tarafından kullanılır.
 * Müşteri ve bayi yalnızca kendi `cloudflare_credentials` kaydını kullanır;
 * bayi müşterisinin anahtarına erişemez, müşteri de yönetici veya bayinin
 * anahtarına asla erişemez.
 */
export async function resolveCloudflareForActor(
  pg: Db,
  actor: CurrentUser,
  domainName: string,
): Promise<ResolvedCloudflare> {
  if (actor.role === "admin" && !actor.member) {
    const client = getCloudflareClient();
    return { client, scope: "global", configured: client.isConfigured };
  }

  const emptyClient = new CloudflareClient({ apiToken: "" });
  const { rows } = await pg.query<{ token_encrypted: string; allowed_zones: string[] }>(
    "SELECT token_encrypted, allowed_zones FROM cloudflare_credentials WHERE user_id = $1",
    [actor.id],
  );
  if (!rows[0]) {
    return {
      client: emptyClient,
      scope: "customer",
      configured: false,
      reason: "Hesabınıza tanımlı bir Cloudflare API anahtarı yok. Hesap güvenliği sayfasından kendi kapsamı sınırlı anahtarınızı ekleyin.",
    };
  }
  const zones = rows[0].allowed_zones ?? [];
  const normalized = domainName.toLowerCase();
  if (zones.length > 0 && !zones.includes(normalized)) {
    return {
      client: emptyClient,
      scope: "customer",
      configured: false,
      reason: `${normalized}, Cloudflare API anahtarınızın izinli alan adı listesinde değil.`,
    };
  }
  try {
    const token = box.decrypt(rows[0].token_encrypted);
    return {
      client: new CloudflareClient({ apiToken: token }),
      scope: "customer",
      configured: true,
    };
  } catch {
    return {
      client: emptyClient,
      scope: "customer",
      configured: false,
      reason: "Cloudflare API anahtarı okunamadı. Hesap güvenliği sayfasından yeniden kaydedin.",
    };
  }
}

/**
 * Arka plan / yardımcı işlemlerde (mail DNS, SSL DNS, toplu DNS, uzak düğüm DNS)
 * alan adının sahibine göre Cloudflare istemcisini çözer. Müşteri/bayi alan adları
 * asla global sunucu CLOUDFLARE_API_TOKEN'ını kullanmaz.
 */
export async function resolveCloudflareForDomainOwner(
  pg: Db,
  domainId: number,
  domainName: string,
): Promise<ResolvedCloudflare> {
  const { rows } = await pg.query<{ id: number; role: "admin" | "reseller" | "customer" }>(
    "SELECT u.id, u.role FROM domains d JOIN users u ON u.id = d.user_id WHERE d.id = $1",
    [domainId],
  );
  if (!rows[0] || rows[0].role === "admin") {
    const client = getCloudflareClient();
    return { client, scope: "global", configured: client.isConfigured };
  }
  return resolveCloudflareForActor(
    pg,
    { id: rows[0].id, loginId: rows[0].id, username: "", email: "", role: rows[0].role, member: null, suspended: null },
    domainName,
  );
}
