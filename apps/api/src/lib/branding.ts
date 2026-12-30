import { installedPanelName } from "@studio-panel/shared";
import type { Pool } from "pg";
import { z } from "zod";

export const MAX_LOGO_BYTES = 256 * 1024;
const DEFAULT_NAME = installedPanelName(process.env.PANEL_DISPLAY_NAME);

// Telegram ve iki adımlı giriş de aynı adı kullanır; her seferinde veritabanına sorulmaz.
let current: { name: string | null; logoVersion: string | null } = { name: null, logoVersion: null };

export const brandNameSchema = z.string().trim().min(1).max(40).regex(/^[^\p{Cc}<>]+$/u, "ad geçersiz karakter içeriyor");

export const panelName = (): string => current.name ?? DEFAULT_NAME;

export const publicBranding = () => ({
  name: panelName(),
  logo_url: current.logoVersion && `/api/branding/logo?v=${current.logoVersion}`,
});

/** Dosya adına ve bildirilen türe güvenilmez. SVG betik taşıyabildiği için kabul edilmez. */
export function imageType(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

export async function loadBranding(pg: Pool): Promise<void> {
  const { rows } = await pg.query<{ name: string | null; version: string | null }>(
    `SELECT name, CASE WHEN logo IS NOT NULL THEN (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint::text END AS version
       FROM panel_branding`,
  );
  current = { name: rows[0]?.name ?? null, logoVersion: rows[0]?.version ?? null };
}

/** `logo`: Buffer = değiştir, null = kaldır, undefined = dokunma. */
export async function saveBranding(pg: Pool, input: { name: string | null; logo?: Buffer | null }): Promise<void> {
  const type = input.logo ? imageType(input.logo) : null;
  await pg.query(
    `INSERT INTO panel_branding (id, name, logo, logo_type) VALUES (1, $1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = NOW(),
       logo = CASE WHEN $4 THEN EXCLUDED.logo ELSE panel_branding.logo END,
       logo_type = CASE WHEN $4 THEN EXCLUDED.logo_type ELSE panel_branding.logo_type END`,
    [input.name, input.logo ?? null, type, input.logo !== undefined],
  );
  await loadBranding(pg);
}

export async function readLogo(pg: Pool): Promise<{ data: Buffer; type: string } | null> {
  const { rows } = await pg.query<{ logo: Buffer; logo_type: string }>(
    "SELECT logo, logo_type FROM panel_branding WHERE logo IS NOT NULL",
  );
  return rows[0] ? { data: rows[0].logo, type: rows[0].logo_type } : null;
}
