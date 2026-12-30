import { installedPanelName, PRODUCT_NAME } from "@studio-panel/shared";
import type { Branding } from "@/lib/api";

export const DEFAULT_BRANDING: Branding = {
  name: installedPanelName(process.env.NEXT_PUBLIC_PANEL_DISPLAY_NAME),
  logo_url: null,
  logo_dark_url: null,
  favicon_url: null,
  login_logo_url: null,
  is_custom: false,
};

export const KATVO_STEM = "M0 0H120V192H260L418 368H248L120 210V368H0Z";
export const KATVO_ARM = "M124 172 264 0H408L268 172Z";

export const hasProductLogo = ({ name, logo_url }: Pick<Branding, "name" | "logo_url">): boolean =>
  !logo_url && name === PRODUCT_NAME;

// Sadece paketteki sabit şekiller. Yüklenen logolar kendi güvenli API adresini kullanır.
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 448"><g transform="translate(15 40)"><path fill="#0B45F5" d="${KATVO_STEM}"/><path fill="#00DDB5" d="${KATVO_ARM}"/></g></svg>`;
export const KATVO_FAVICON_DATA = `data:image/svg+xml,${encodeURIComponent(icon)}`;

export function brandIcon(brand: Branding): string | null {
  if (brand.favicon_url) return brand.favicon_url;
  if (hasProductLogo(brand)) return KATVO_FAVICON_DATA;
  return brand.logo_url ?? brand.logo_dark_url ?? null;
}

/** Sunucu tarafında okunur: ad ve logo ilk HTML'de gelir, sonradan değişip titremez. */
export async function readBranding(): Promise<Branding> {
  try {
    const response = await fetch(`${process.env.INTERNAL_API_URL ?? "http://127.0.0.1:3001"}/api/branding`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
    return response.ok ? ((await response.json()) as Branding) : DEFAULT_BRANDING;
  } catch {
    return DEFAULT_BRANDING;
  }
}
