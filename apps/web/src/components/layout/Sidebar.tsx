"use client";

import Link from "next/link";
import type { Role } from "@studio-panel/shared";
import { BrandMark, useBrand } from "@/components/layout/Brand";
import { NAV_GROUPS, isNavItemActive, isNavItemVisible } from "@/lib/nav";
import { StatusDot } from "@/components/ui/Bits";

export function SidebarContent({
  pathname,
  domainCount,
  dbState,
  isAdmin,
  role,
  appsModule,
  onNavigate,
}: {
  pathname: string;
  domainCount: number | null;
  /** /api/health sonucundan gelir; sabit "her şey yolunda" yazısı yok. */
  dbState: "ok" | "err" | "idle";
  isAdmin: boolean;
  role?: Role;
  appsModule: boolean;
  onNavigate?: () => void;
}) {
  const brand = useBrand();
  const actor = role ?? isAdmin;
  return (
    <>
      <Link href="/dashboard" className="sp-nav-brand" onClick={onNavigate}>
        <BrandMark />
        <span className="sp-nav-brand-name">{brand.name}</span>
      </Link>

      <nav className="sp-nav-scroll" aria-label="Ana menü">
        {NAV_GROUPS.map((group) => ({
          ...group,
          items: group.items.filter((item) => isNavItemVisible(item, actor, appsModule)),
        })).filter((group) => group.items.length > 0).map((group) => (
          <div className="sp-nav-group" key={group.title}>
            <p className="sp-nav-group-title">{group.title}</p>
            {group.items.map((item) => {
              const active = isNavItemActive(item.href, pathname);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="sp-nav-item"
                  aria-current={active ? "page" : undefined}
                  onClick={onNavigate}
                >
                  <item.icon aria-hidden="true" />
                  {item.label}
                  {item.href === "/domains" && domainCount !== null && (
                    <span className="sp-nav-count">{domainCount}</span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="sp-nav-foot">
        <StatusDot state={dbState} />
        <span>
          {dbState === "ok"
            ? "Veritabanı bağlı"
            : dbState === "err"
              ? "Veritabanına ulaşılamıyor"
              : "Durum kontrol ediliyor"}
        </span>
      </div>
    </>
  );
}

export function Sidebar(props: Parameters<typeof SidebarContent>[0]) {
  return (
    <aside className="sp-nav">
      <SidebarContent {...props} />
    </aside>
  );
}
