"use client";

import { createContext, useContext, type ReactNode } from "react";
import { ServerStackIcon } from "@heroicons/react/24/outline";
import type { Branding } from "@/lib/api";
import { DEFAULT_BRANDING } from "@/lib/branding";

const BrandContext = createContext<Branding>(DEFAULT_BRANDING);

export function BrandProvider({ value, children }: { value: Branding; children: ReactNode }) {
  return <BrandContext.Provider value={value}>{children}</BrandContext.Provider>;
}

export const useBrand = (): Branding => useContext(BrandContext);

/** Yüklenen logo ya da varsayılan simge. Ad hep yanında yazdığı için süslemedir. */
export function BrandMark({ src }: { src?: string | null }) {
  const brand = useBrand();
  const logo = src === undefined ? brand.logo_url : src;
  return logo ? (
    // eslint-disable-next-line @next/next/no-img-element -- küçük ve panelin kendisinden gelir
    <img className="sp-nav-brand-logo" src={logo} alt="" />
  ) : (
    <span className="sp-nav-brand-mark" aria-hidden="true">
      <ServerStackIcon />
    </span>
  );
}
