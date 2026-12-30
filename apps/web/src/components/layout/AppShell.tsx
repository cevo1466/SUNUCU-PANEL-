"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { api, ApiError, type CurrentUser, type Domain } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Note } from "@/components/ui/Bits";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { SimpleViewContext, useSimpleView } from "./simpleView";
import { Drawer, Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";

export type DbState = "ok" | "err" | "idle";

interface ShellContextValue {
  user: CurrentUser | null;
  domains: Domain[] | null;
  domainsError: string | null;
  /** Sunucunun genel adresi; A kayıtlarının göstereceği yer. */
  serverIp: string | null;
  /** Uygulama yayınlanabiliyor mu: yöneticide modül, müşteride paket. */
  appsModule: boolean;
  /** Domain listesini yeniden çeker. Ekleme/silme sonrası çağrılır. */
  reloadDomains: () => Promise<void>;
  /** Üst çubukta seçili alan adı; servis sayfaları bununla açılır. */
  domain: Domain | null;
  selectDomain: (id: number) => void;
}

const ShellContext = createContext<ShellContextValue | null>(null);

/** Kabuğun bir kez yüklediği oturum ve domain listesine erişim. */
export function useShell(): ShellContextValue {
  const context = useContext(ShellContext);
  if (!context) throw new Error("useShell, AppShell içinde kullanılmalı.");
  return context;
}

const DOMAIN_KEY = "studio-panel:domain";
const DOMAIN_NAV_KEY = "studio-panel:domain-nav-open";
function remembered(): number | null {
  try {
    return Number(localStorage.getItem(DOMAIN_KEY)) || null;
  } catch {
    return null;
  }
}
function rememberedDomainNavOpen(): boolean {
  try {
    return localStorage.getItem(DOMAIN_NAV_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Panelin dış kabuğu: sol menü, üst bar, mobil çekmece. app/(panel)/layout.tsx içinde bir kez durur; sayfa değişince
 * yeniden kurulmaz, oturum ve domain listesi yeniden çekilmez.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const params = useParams<{ id?: string }>();
  const query = useSearchParams();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [domainsError, setDomainsError] = useState<string | null>(null);
  const [serverIp, setServerIp] = useState<string | null>(null);
  const [dbState, setDbState] = useState<DbState>("idle");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [domainNavOpen, setDomainNavOpen] = useState(false);
  const [appsModule, setAppsModule] = useState(false);
  const [lastDomain, setLastDomain] = useState<number | null>(null);
  // Oturum çözülene kadar sayfa içeriği ÇİZİLMEZ. middleware.ts çerezi olmayanı sunucuda çeviriyor; bu, çerezi olup
  // da oturumu geçersiz olan durumu (süresi dolmuş / silinmiş oturum) kapatır.
  const [session, setSession] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  const main = useRef<HTMLElement>(null);
  const simple = useSimpleView();

  const reloadDomains = useCallback(async () => {
    try {
      const list = await api.listDomains();
      setDomains(list.domains);
      setServerIp(list.server_ip);
      setDomainsError(null);
    } catch (err) {
      setDomainsError(err instanceof ApiError ? err.message : "Domain listesi alınamadı.");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLastDomain(remembered());
    setDomainNavOpen(rememberedDomainNavOpen());
    setSession("loading");
    api.me().then(
      (me) => {
        if (cancelled) return;
        setUser(me.user);
        setSession("ready");
        void reloadDomains();
        // Okunamazsa menü modülsüz kalır; panelin geri kalanı etkilenmez.
        if (!me.user.member || me.user.member.areas.apps) {
          api.appAccess().then(
            (access) => !cancelled && setAppsModule(access.admin ? access.module_enabled || access.servers.length > 0 : access.rights?.enabled === true),
            () => undefined,
          );
        }
      },
      (err: unknown) => {
        if (cancelled) return;
        // Yönlendirme tamamlanana kadar "loading" kalır, içerik çizilmez.
        if (err instanceof ApiError && err.status === 401) router.replace("/login");
        else setSession("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [router, reloadDomains, attempt]);

  // Sağlık durumu tek seferlik değildir: API/DB toparlandığında sayfayı elle yenilemeden göstergeler normale döner.
  useEffect(() => {
    let cancelled = false;
    async function checkHealth() {
      if (document.hidden) return;
      const state: DbState = await api.health().then((health) => (health.db === "connected" ? "ok" : "err"), () => "err");
      if (!cancelled) setDbState(state);
    }
    void checkHealth();
    const timer = window.setInterval(() => void checkHealth(), 30_000);
    document.addEventListener("visibilitychange", checkHealth);
    window.addEventListener("online", checkHealth);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkHealth);
      window.removeEventListener("online", checkHealth);
    };
  }, []);

  // Sayfa değişince çekmece kapanır ve klavye odağı yeni içeriğe geçer; ilk açılışta odak yerinden oynatılmaz.
  const previousPath = useRef(pathname);
  useEffect(() => {
    setDrawerOpen(false);
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);

  // Adres hangi siteyi gösteriyorsa seçili site odur; adreste yoksa son seçilen.
  const inPath = pathname.startsWith("/domains/") ? Number(params.id) || null : null;
  const inQuery = Number(query.get("domain")) || null;
  const wanted = inPath ?? inQuery ?? lastDomain;
  const domain = useMemo(() => domains?.find((item) => item.id === wanted) ?? domains?.[0] ?? null, [domains, wanted]);
  useEffect(() => {
    const id = inPath ?? inQuery;
    if (id === null) return;
    setLastDomain(id);
    try {
      localStorage.setItem(DOMAIN_KEY, String(id));
    } catch {
      /* saklanamadı: seçim bu sekmede geçerli */
    }
  }, [inPath, inQuery]);

  /** Aynı aracı başka sitede açar: /domains/1?tab=dns → /domains/2?tab=dns, /files → /files?domain=2. */
  const selectDomain = useCallback(
    (id: number) => {
      const next = new URLSearchParams(query.toString());
      if (inPath !== null) {
        next.delete("domain");
        const tab = next.get("tab");
        router.push(`/domains/${id}${tab ? `?tab=${tab}` : ""}`);
      } else if (/^\/(files|databases|mail|dns)(\/(history|dnssec|health))?$/.test(pathname)) {
        next.set("domain", String(id));
        router.push(`${pathname}?${next}`);
      } else router.push(`/domains/${id}`);
    },
    [router, query, pathname, inPath],
  );

  const context = useMemo(
    () => ({ user, domains, domainsError, serverIp, appsModule, reloadDomains, domain, selectDomain }),
    [user, domains, domainsError, serverIp, appsModule, reloadDomains, domain, selectDomain],
  );

  const toggleDomainNav = useCallback((open: boolean) => {
    setDomainNavOpen(open);
    try {
      localStorage.setItem(DOMAIN_NAV_KEY, open ? "1" : "0");
    } catch {
      /* tercih kaydedilemese de bu oturumda geçerli */
    }
  }, []);

  async function logout() {
    try {
      await api.logout();
    } finally {
      router.replace("/login");
    }
  }

  if (session !== "ready") {
    return (
      <div className="sp-boot" role="status" aria-live="polite">
        {session === "loading" ? (
          <>
            <span className="sp-boot-spinner" aria-hidden="true" />
            <span className="sp-boot-text">Oturum doğrulanıyor</span>
          </>
        ) : (
          <div className="sp-stack" style={{ maxWidth: 420, padding: 16 }}>
            <Note tone="err">Panel şu anda yanıt vermiyor. Siteleriniz ve e-postalarınız panelden ayrı çalışır; bu durum onları durdurmaz.</Note>
            <Button variant="primary" onClick={() => setAttempt((value) => value + 1)}>
              Yeniden dene
            </Button>
          </div>
        )}
      </div>
    );
  }

  const isDomainDetail = /^\/domains\/\d+$/.test(pathname);
  const navCollapsed = isDomainDetail && !domainNavOpen;

  const nav = { pathname, domainCount: domains?.length ?? null, dbState, user, appsModule };
  return (
    <SimpleViewContext.Provider value={simple}>
      <ShellContext.Provider value={context}>
        <a className="sp-skip" href="#icerik">
          İçeriğe geç
        </a>
        <div className={`sp-shell${navCollapsed ? " sp-shell--nav-collapsed" : ""}`}>
          <Sidebar {...nav} onCollapse={isDomainDetail ? () => toggleDomainNav(false) : undefined} />
          {navCollapsed && (
            <button
              type="button"
              className="sp-nav-handle"
              onClick={() => toggleDomainNav(true)}
              aria-label="Ana menüyü aç"
              aria-expanded={false}
              title="Ana menüyü aç"
            >
              <ChevronRightIcon aria-hidden="true" />
            </button>
          )}
          {drawerOpen && <Drawer {...nav} onClose={() => setDrawerOpen(false)} />}
          <div className="sp-main" inert={drawerOpen}>
            <Topbar onOpenMenu={() => setDrawerOpen(true)} menuOpen={drawerOpen} onLogout={logout} />
            <main className="sp-content" id="icerik" ref={main} tabIndex={-1}>
              {user?.suspended && (
                <div role="status" style={{ marginBottom: 16 }}>
                  <Note tone="warn">
                    <strong>Aboneliğiniz askıda.</strong> Verilerinizi görebilir, yedek alıp indirebilirsiniz; değişiklik yapamazsınız. Yeniden açılması için hosting sağlayıcınızla görüşün.
                  </Note>
                </div>
              )}
              {children}
            </main>
          </div>
        </div>
      </ShellContext.Provider>
    </SimpleViewContext.Provider>
  );
}

/** Yalnız araç dizininden açılan sayfaların üst bağlantısı. */
export const ToolsCrumb = <Link href="/tools">Araçlar ve ayarlar</Link>;

/** Sayfa başlığı. İçeriğin ilk elemanı olarak sayfanın kendisi render eder. */
export function PageHeader({ title, breadcrumb, sub, actions }: { title: ReactNode; breadcrumb?: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="sp-page-head">
      <div>
        {breadcrumb && (
          <nav className="sp-crumb" aria-label="Bulunduğunuz yer">
            {breadcrumb}
          </nav>
        )}
        <h1 className="sp-page-title">{title}</h1>
        {sub && <p className="sp-page-sub">{sub}</p>}
      </div>
      {actions && <div className="sp-page-actions">{actions}</div>}
    </div>
  );
}
