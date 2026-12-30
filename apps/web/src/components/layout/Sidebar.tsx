"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { ChevronLeftIcon } from "@heroicons/react/24/outline";
import type { CurrentUser } from "@/lib/api";
import { activeNavHref, isNavItemVisible, NAV_GROUPS } from "@/lib/nav";
import { StatusDot } from "@/components/ui/Bits";
import { BrandMark, useBrand } from "./Brand";
import { useSimpleMenu } from "./simpleView";
import type { DbState } from "./AppShell";

interface SidebarProps {
  pathname: string;
  domainCount: number | null;
  /** /api/health sonucundan gelir; sabit "her şey yolunda" yazısı yok. */
  dbState: DbState;
  user: CurrentUser | null;
  appsModule: boolean;
  onCollapse?: () => void;
}
const DB_TEXT: Record<DbState, string> = { ok: "Veritabanı bağlı", err: "Veritabanına ulaşılamıyor", idle: "Durum kontrol ediliyor" };
const PROVIDER_PAGES = ["/customers", "/subscriptions", "/plans", "/members"];

function SidebarContent({ pathname, domainCount, dbState, user, appsModule, onNavigate, onCollapse }: SidebarProps & { onNavigate?: () => void }) {
  const brand = useBrand();
  const { on: simple } = useSimpleMenu();
  const groups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => isNavItemVisible(item, user, appsModule) && !(simple && user?.role === "admin" && PROVIDER_PAGES.includes(item.href))),
  })).filter((group) => group.items.length > 0);
  const active = activeNavHref(pathname, groups.flatMap((group) => group.items));

  return (
    <>
      <div className="sp-nav-head">
        <Link href="/dashboard" className="sp-nav-brand" onClick={onNavigate} title={brand.name}>
          <BrandMark />
          <span className="sp-nav-brand-name" translate="no">
            {brand.name}
          </span>
        </Link>
        {onCollapse && (
          <button
            type="button"
            className="sp-nav-collapse-btn"
            onClick={onCollapse}
            aria-label="Ana menüyü daralt"
            title="Ana menüyü daralt"
          >
            <ChevronLeftIcon aria-hidden="true" />
          </button>
        )}
      </div>

      <nav className="sp-nav-scroll" aria-label="Ana menü">
        {groups.map((group) => (
          <div className="sp-nav-group" key={group.title} role="group" aria-label={group.title || undefined}>
            {group.title && <p className="sp-nav-group-title">{group.title}</p>}
            {group.items.map((item) => (
              <Link key={item.href} href={item.href} className="sp-nav-item" title={item.label} aria-current={item.href === active ? "page" : undefined} onClick={onNavigate}>
                <item.icon aria-hidden="true" />
                <span className="sp-nav-item-label">{item.label}</span>
                {item.href === "/domains" && domainCount !== null && <span className="sp-nav-count">{domainCount}</span>}
              </Link>
            ))}
          </div>
        ))}
      </nav>

      <div className="sp-nav-foot" title={DB_TEXT[dbState]}>
        <StatusDot state={dbState} />
        <span>{DB_TEXT[dbState]}</span>
      </div>
    </>
  );
}

export function Sidebar(props: SidebarProps) {
  return (
    <aside className="sp-nav">
      <SidebarContent {...props} />
    </aside>
  );
}

/** Dar ekranda menü. Açıkken odak içinde kalır, kapanınca açan düğmeye döner; arkadaki sayfa kaymaz. */
export function Drawer({ onClose, ...props }: SidebarProps & { onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  const navigated = useRef(false);
  close.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    (box.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? box.current?.querySelector<HTMLElement>("a"))?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        return close.current();
      }
      if (event.key !== "Tab") return;
      const links = [...(box.current?.querySelectorAll<HTMLElement>("a[href]") ?? [])];
      const edge = event.shiftKey ? links[0] : links.at(-1);
      if (document.activeElement !== edge) return;
      event.preventDefault();
      (event.shiftKey ? links.at(-1) : links[0])?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      // Sayfa geçişinde odağı AppShell ana içeriğe verir; yalnız vazgeçince açan düğmeye dönülür.
      if (!navigated.current) requestAnimationFrame(() => opener?.isConnected && opener.focus());
    };
  }, []);

  return (
    <>
      <div className="sp-drawer-backdrop" onClick={onClose} />
      <div className="sp-drawer" role="dialog" aria-modal="true" aria-label="Menü" ref={box}>
        <SidebarContent {...props} onNavigate={() => { navigated.current = true; onClose(); }} />
      </div>
    </>
  );
}
