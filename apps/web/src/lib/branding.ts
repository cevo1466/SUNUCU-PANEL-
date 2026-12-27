import type { Branding } from "@/lib/api";

export const DEFAULT_BRANDING: Branding = { name: process.env.NEXT_PUBLIC_PANEL_DISPLAY_NAME ?? "Studio Panel", logo_url: null };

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
