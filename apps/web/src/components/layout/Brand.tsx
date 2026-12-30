"use client";

import { createContext, useContext, type ReactNode } from "react";
import { ServerStackIcon } from "@heroicons/react/24/outline";
import type { Branding } from "@/lib/api";
import { DEFAULT_BRANDING, hasProductLogo, KATVO_ARM, KATVO_STEM } from "@/lib/branding";

const BrandContext = createContext<Branding>(DEFAULT_BRANDING);

export function BrandProvider({ value, children }: { value: Branding; children: ReactNode }) {
  return <BrandContext.Provider value={value}>{children}</BrandContext.Provider>;
}

export const useBrand = (): Branding => useContext(BrandContext);

export type BrandSurface = "sidebar" | "login" | "light" | "dark";

export interface BrandMarkProps {
  /** Geriye dönük uyumlu tek logo geçersiz kılma (ör. önizleme). */
  src?: string | null;
  srcLight?: string | null;
  srcDark?: string | null;
  srcLogin?: string | null;
  name?: string;
  variant?: BrandSurface;
}

function KatvoVectorLockup({ dark }: { dark?: boolean }) {
  const stem = dark ? "#6896FF" : "var(--katvo-blue, #0B45F5)";
  const arm = dark ? "#12E4C1" : "var(--katvo-mint, #00DDB5)";
  return (
    <>
      <svg className="sp-katvo-mark" width="28" height="25" viewBox="0 0 418 368" aria-hidden="true">
        <path d={KATVO_STEM} fill={stem} />
        <path d={KATVO_ARM} fill={arm} />
      </svg>
      <svg className="sp-katvo-word" width="70" height="19" viewBox="0 0 1039 284" fill="currentColor" fillRule="evenodd" aria-hidden="true">
        <path d="M0 4H70V117L168 4H252L134 135 253 278H166L70 160V278H0Z" />
        <path d="M246 215C246 167 283 149 335 149Q359 149 382 154V149C382 129 366 118 339 118Q308 118 280 138L257 91C282 76 312 65 347 65C410 65 446 94 446 143V278H382V252C368 271 348 282 318 282C274 282 246 255 246 215ZM310 212C310 227 322 236 341 236C364 236 382 220 382 197V191Q367 188 347 188C322 188 310 197 310 212Z" />
        <path d="M486 18H552V71H596V118H552V198Q552 225 575 225Q590 225 605 216V270Q584 282 552 282C510 282 486 257 486 212V118H455V71H486Z" />
        <path d="M604 70H673L719 206 766 70H834L752 279H683Z" />
        <path d="M819 174C819 111 867 64 929 64S1039 111 1039 174 991 284 929 284 819 237 819 174ZM885 174C885 203 903 225 929 225S973 203 973 174 955 123 929 123 885 145 885 174Z" />
      </svg>
    </>
  );
}

/**
 * Yüklenen özel logolar (açık tema, koyu tema, giriş ekranı) her zaman önceliklidir.
 * Özel logo yoksa ve panel adı Katvo ise resmi Katvo vektör logosu kullanılır.
 */
export function BrandMark({ src, srcLight, srcDark, srcLogin, name, variant = "sidebar" }: BrandMarkProps) {
  const brand = useBrand();
  const effectiveName = name ?? brand.name;
  const light = srcLight !== undefined ? srcLight : src !== undefined ? src : brand.logo_url;
  const dark = srcDark !== undefined ? srcDark : brand.logo_dark_url ?? null;
  const login = srcLogin !== undefined ? srcLogin : brand.login_logo_url ?? null;

  const chosen =
    variant === "sidebar" || variant === "dark"
      ? (dark ?? light)
      : variant === "login"
        ? (login ?? light ?? dark)
        : (light ?? dark);

  if (!chosen && hasProductLogo({ name: effectiveName, logo_url: null })) {
    return <KatvoVectorLockup dark={variant === "sidebar" || variant === "dark"} />;
  }

  // Giriş ekranında hem açık hem koyu logo yüklüyse (ve ayrı giriş logosu yoksa) CSS ile temaya göre seçilir.
  if (variant === "login" && !login && light && dark) {
    return (
      <>
        {/* eslint-disable-next-line @next/next/no-img-element -- küçük ve panelin kendisinden gelir */}
        <img className="sp-nav-brand-logo sp-brand-img-light" src={light} alt="" />
        {/* eslint-disable-next-line @next/next/no-img-element -- küçük ve panelin kendisinden gelir */}
        <img className="sp-nav-brand-logo sp-brand-img-dark" src={dark} alt="" />
      </>
    );
  }

  return chosen ? (
    // eslint-disable-next-line @next/next/no-img-element -- küçük ve panelin kendisinden gelir
    <img className="sp-nav-brand-logo" src={chosen} alt="" />
  ) : (
    <span className="sp-nav-brand-mark" aria-hidden="true">
      <ServerStackIcon />
    </span>
  );
}
