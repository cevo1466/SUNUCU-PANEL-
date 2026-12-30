import { installedPanelName } from "@studio-panel/shared";
import type { Pool } from "pg";
import { z } from "zod";

export const MAX_LOGO_BYTES = 256 * 1024;
export const MAX_FAVICON_BYTES = 128 * 1024;
const DEFAULT_NAME = installedPanelName(process.env.PANEL_DISPLAY_NAME);

export type BrandAssetKind = "logo" | "logo_dark" | "favicon" | "login_logo";

interface BrandingCache {
  name: string | null;
  logoVersion: string | null;
  logoDarkVersion: string | null;
  faviconVersion: string | null;
  loginLogoVersion: string | null;
}

// Telegram, e-posta ve iki adımlı giriş de aynı adı kullanır; her seferinde veritabanına sorulmaz.
let current: BrandingCache = {
  name: null,
  logoVersion: null,
  logoDarkVersion: null,
  faviconVersion: null,
  loginLogoVersion: null,
};

export const brandNameSchema = z.string().trim().min(1).max(40).regex(/^[^\p{Cc}<>]+$/u, "ad geçersiz karakter içeriyor");

/** Özel marka (ör. Eko Panel) korunur; eski varsayılan "Studio Panel" Katvo olarak gösterilir. */
export const panelName = (): string => installedPanelName(current.name ?? DEFAULT_NAME);

export const publicBranding = () => ({
  name: panelName(),
  logo_url: current.logoVersion ? `/api/branding/logo?v=${current.logoVersion}` : null,
  logo_dark_url: current.logoDarkVersion ? `/api/branding/logo-dark?v=${current.logoDarkVersion}` : null,
  favicon_url: current.faviconVersion ? `/api/branding/favicon?v=${current.faviconVersion}` : null,
  login_logo_url: current.loginLogoVersion ? `/api/branding/login-logo?v=${current.loginLogoVersion}` : null,
  is_custom: Boolean(
    (current.name && current.name !== "Studio Panel" && current.name !== DEFAULT_NAME) ||
      current.logoVersion ||
      current.logoDarkVersion ||
      current.faviconVersion ||
      current.loginLogoVersion,
  ),
});

/** Dosya adına ve bildirilen türe güvenilmez. SVG betik taşıyabildiği için kabul edilmez. */
export function imageType(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** Favicon için PNG, WebP veya klasik ICO (00 00 01 00) kabul edilir; SVG kabul edilmez. */
export function faviconType(data: Buffer): string | null {
  const img = imageType(data);
  if (img === "image/png" || img === "image/webp") return img;
  if (data.length >= 6 && data[0] === 0x00 && data[1] === 0x00 && data[2] === 0x01 && data[3] === 0x00) {
    return "image/x-icon";
  }
  return null;
}

export async function loadBranding(pg: Pool): Promise<void> {
  try {
    const { rows } = await pg.query<{
      name: string | null;
      logo_v: string | null;
      logo_dark_v: string | null;
      favicon_v: string | null;
      login_logo_v: string | null;
    }>(
      `SELECT name,
              CASE WHEN logo IS NOT NULL THEN (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint::text END AS logo_v,
              CASE WHEN logo_dark IS NOT NULL THEN (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint::text END AS logo_dark_v,
              CASE WHEN favicon IS NOT NULL THEN (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint::text END AS favicon_v,
              CASE WHEN login_logo IS NOT NULL THEN (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint::text END AS login_logo_v
         FROM panel_branding`,
    );
    const row = rows[0];
    current = {
      name: row?.name ?? null,
      logoVersion: row?.logo_v ?? null,
      logoDarkVersion: row?.logo_dark_v ?? null,
      faviconVersion: row?.favicon_v ?? null,
      loginLogoVersion: row?.login_logo_v ?? null,
    };
  } catch {
    // Eski şemada yeni sütunlar henüz yoksa geriye dönük uyumlu okuma
    const { rows } = await pg.query<{ name: string | null; version: string | null }>(
      `SELECT name, CASE WHEN logo IS NOT NULL THEN (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint::text END AS version
         FROM panel_branding`,
    );
    current = {
      name: rows[0]?.name ?? null,
      logoVersion: rows[0]?.version ?? null,
      logoDarkVersion: null,
      faviconVersion: null,
      loginLogoVersion: null,
    };
  }
}

export interface SaveBrandingInput {
  name?: string | null;
  logo?: Buffer | null;
  logo_dark?: Buffer | null;
  favicon?: Buffer | null;
  login_logo?: Buffer | null;
  reset?: boolean;
}

/** Her görsel alanı: Buffer = değiştir, null = kaldır, undefined = dokunma. `reset: true` hepsini varsayılana döndürür. */
export async function saveBranding(pg: Pool, input: SaveBrandingInput): Promise<void> {
  if (input.reset) {
    await pg.query(
      `INSERT INTO panel_branding (id, name, logo, logo_type, logo_dark, logo_dark_type, favicon, favicon_type, login_logo, login_logo_type, updated_at)
       VALUES (1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NOW())
       ON CONFLICT (id) DO UPDATE SET
         name = NULL,
         logo = NULL, logo_type = NULL,
         logo_dark = NULL, logo_dark_type = NULL,
         favicon = NULL, favicon_type = NULL,
         login_logo = NULL, login_logo_type = NULL,
         updated_at = NOW()`,
    );
    await loadBranding(pg);
    return;
  }

  const logoType = input.logo ? imageType(input.logo) : null;
  const logoDarkType = input.logo_dark ? imageType(input.logo_dark) : null;
  const favType = input.favicon ? faviconType(input.favicon) : null;
  const loginLogoType = input.login_logo ? imageType(input.login_logo) : null;

  await pg.query(
    `INSERT INTO panel_branding (
       id, name,
       logo, logo_type,
       logo_dark, logo_dark_type,
       favicon, favicon_type,
       login_logo, login_logo_type
     ) VALUES (1, $1, $2, $3, $5, $6, $8, $9, $11, $12)
     ON CONFLICT (id) DO UPDATE SET
       name = CASE WHEN $14 THEN EXCLUDED.name ELSE panel_branding.name END,
       updated_at = NOW(),
       logo = CASE WHEN $4 THEN EXCLUDED.logo ELSE panel_branding.logo END,
       logo_type = CASE WHEN $4 THEN EXCLUDED.logo_type ELSE panel_branding.logo_type END,
       logo_dark = CASE WHEN $7 THEN EXCLUDED.logo_dark ELSE panel_branding.logo_dark END,
       logo_dark_type = CASE WHEN $7 THEN EXCLUDED.logo_dark_type ELSE panel_branding.logo_dark_type END,
       favicon = CASE WHEN $10 THEN EXCLUDED.favicon ELSE panel_branding.favicon END,
       favicon_type = CASE WHEN $10 THEN EXCLUDED.favicon_type ELSE panel_branding.favicon_type END,
       login_logo = CASE WHEN $13 THEN EXCLUDED.login_logo ELSE panel_branding.login_logo END,
       login_logo_type = CASE WHEN $13 THEN EXCLUDED.login_logo_type ELSE panel_branding.login_logo_type END`,
    [
      input.name,
      input.logo ?? null,
      logoType,
      input.logo !== undefined,
      input.logo_dark ?? null,
      logoDarkType,
      input.logo_dark !== undefined,
      input.favicon ?? null,
      favType,
      input.favicon !== undefined,
      input.login_logo ?? null,
      loginLogoType,
      input.login_logo !== undefined,
      input.name !== undefined,
    ],
  );
  await loadBranding(pg);
}

const ASSET_COLUMNS: Record<BrandAssetKind, { data: string; type: string }> = {
  logo: { data: "logo", type: "logo_type" },
  logo_dark: { data: "logo_dark", type: "logo_dark_type" },
  favicon: { data: "favicon", type: "favicon_type" },
  login_logo: { data: "login_logo", type: "login_logo_type" },
};

export async function readBrandAsset(pg: Pool, kind: BrandAssetKind): Promise<{ data: Buffer; type: string } | null> {
  const cols = ASSET_COLUMNS[kind];
  const { rows } = await pg.query<{ data: Buffer; type: string }>(
    `SELECT ${cols.data} AS data, ${cols.type} AS type FROM panel_branding WHERE ${cols.data} IS NOT NULL`,
  );
  return rows[0] ? { data: rows[0].data, type: rows[0].type } : null;
}

export async function readLogo(pg: Pool): Promise<{ data: Buffer; type: string } | null> {
  return readBrandAsset(pg, "logo");
}
