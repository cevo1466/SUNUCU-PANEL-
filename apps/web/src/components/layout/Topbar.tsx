"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowRightStartOnRectangleIcon, ArrowTopRightOnSquareIcon, Bars3Icon, CheckIcon, ChevronDownIcon, ChevronUpDownIcon, GlobeAltIcon, LanguageIcon, MagnifyingGlassIcon, MoonIcon, QuestionMarkCircleIcon,
  ShieldCheckIcon, Squares2X2Icon, SunIcon,
} from "@heroicons/react/24/outline";
import { domainHref, toolsFor } from "@/lib/domain-tabs";
import { chooseLang, lang } from "@/lib/i18n";
import { isNavItemVisible, NAV_ITEMS, type NavIcon } from "@/lib/nav";
import { matches } from "@/lib/search";
import { applyTheme, readTheme } from "@/lib/theme";
import { Menu } from "@/components/ui/Menu";
import { useShell } from "./AppShell";
import { Notices, Tasks } from "./Feeds";
import { useSimpleMenu } from "./simpleView";

const ROLE_LABEL = { admin: "Sunucu yöneticisi", reseller: "Bayi", customer: "Müşteri" } as const;

export function Topbar({ onOpenMenu, menuOpen, onLogout }: { onOpenMenu: () => void; menuOpen: boolean; onLogout: () => void }) {
  const domainPage = /^\/domains(?:\/\d+)?$/.test(usePathname());
  return (
    <header className="sp-topbar">
      <button type="button" className="sp-iconbtn sp-topbar-menu" onClick={onOpenMenu} aria-label="Menüyü aç" aria-expanded={menuOpen}>
        <Bars3Icon aria-hidden="true" />
      </button>
      {!domainPage && <DomainScope />}
      <Search />
      <div className="sp-topbar-right">
        <Tasks />
        <Notices />
        <Help />
        <Account onLogout={onLogout} />
      </div>
    </header>
  );
}

/** Çalışılan site. Yöneticide ve bayide siteler müşteriye göre gruplanır, müşterinin adıyla da bulunur. */
function DomainScope() {
  const { domains, domain, selectDomain, user } = useShell();
  const [filter, setFilter] = useState("");
  if (!domains || domains.length === 0) return null;

  const found = domains.filter((item) => matches(filter, item.domain_name, item.customer_email));
  const groups = new Map<string, typeof found>();
  for (const item of found.slice(0, 50)) {
    const owner = user?.role === "customer" ? "" : (item.customer_email ?? "Müşterisi olmayan siteler");
    groups.set(owner, [...(groups.get(owner) ?? []), item]);
  }
  return (
    <div className="sp-scope">
      <Menu
        label={domain ? `Seçili site: ${domain.domain_name}` : "Site seçin"}
        triggerClass="sp-scope-button"
        plain
        wide
        onOpen={() => setFilter("")}
        trigger={
          <>
            <GlobeAltIcon aria-hidden="true" />
            <span translate="no">{domain?.domain_name}</span>
            <ChevronUpDownIcon aria-hidden="true" />
          </>
        }
      >
        {(close) => (
          <>
            <input className="sp-input sp-menu-filter" type="search" aria-label="Sitelerde ara" placeholder={user?.role === "customer" ? "Site ara" : "Site veya müşteri ara"} value={filter} onChange={(event) => setFilter(event.target.value)} />
            {[...groups].map(([owner, items]) => (
              <div key={owner} role="group" aria-label={owner || "Siteler"}>
                {owner && <p className="sp-menu-title">{owner}</p>}
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="sp-menu-item"
                    aria-current={item.id === domain?.id}
                    onClick={() => {
                      close();
                      selectDomain(item.id);
                    }}
                  >
                    <GlobeAltIcon aria-hidden="true" />
                    <span translate="no">{item.domain_name}</span>
                  </button>
                ))}
              </div>
            ))}
            {found.length === 0 && <p className="sp-search-empty">Eşleşen site yok.</p>}
            {found.length > 50 && <p className="sp-search-empty">İlk 50 site görünüyor; aramayı daraltın.</p>}
            <div className="sp-menu-sep" />
            <Link className="sp-menu-item" href="/domains" onClick={close}>
              <Squares2X2Icon aria-hidden="true" />
              <span>Bütün siteler</span>
            </Link>
          </>
        )}
      </Menu>
    </div>
  );
}

interface Hit {
  key: string;
  href: string;
  label: string;
  note?: string;
  icon: NavIcon;
  own?: boolean;
}

/** Site, sayfa ve "site + araç" araması. Yalnız kabuğun yüklediği (kullanıcının görebildiği) siteler aranır. */
function Search() {
  const router = useRouter();
  const { user, domains, appsModule } = useShell();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const needle = query.trim();

  const groups = useMemo<Array<{ title: string; hits: Hit[] }>>(() => {
    if (!needle) return [];
    const sites = (domains ?? []).filter((domain) => matches(needle, domain.domain_name)).slice(0, 5);
    // "ornek dns": ilk sözcük siteyi, kalanı aracı bulur.
    const [first, ...rest] = needle.split(/\s+/), tool = rest.join(" ");
    const combined = !tool ? [] : (domains ?? [])
      .filter((domain) => matches(first, domain.domain_name))
      .flatMap((domain) => toolsFor(user, domain).filter((item) => matches(tool, item.label, item.keywords)).map((item) => ({ domain, item })))
      .slice(0, 5);
    const pages = NAV_ITEMS.filter((item) => isNavItemVisible(item, user, appsModule) && matches(needle, item.label, ...item.keywords)).slice(0, 5);
    return [
      { title: "Siteler", hits: sites.map((domain) => ({ key: `d${domain.id}`, href: domainHref(domain.id), label: domain.domain_name, icon: GlobeAltIcon, own: true })) },
      { title: "Site araçları", hits: combined.map(({ domain, item }) => ({ key: `t${domain.id}${item.id}`, href: domainHref(domain.id, item.id), label: item.label, note: domain.domain_name, icon: item.icon })) },
      { title: "Sayfalar", hits: pages.map((item) => ({ key: item.href, href: item.href, label: item.label, note: item.description, icon: item.icon })) },
    ].filter((group) => group.hits.length > 0);
  }, [needle, domains, user, appsModule]);
  const hits = groups.flatMap((group) => group.hits);

  useEffect(() => setCursor(0), [query]);
  useEffect(() => {
    // Ctrl/⌘+K aramayı odaklar.
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", outside);
    };
  }, []);

  function go(hit: Hit) {
    setOpen(false);
    setQuery("");
    input.current?.blur();
    router.push(hit.href);
  }
  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!hits.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setCursor((at) => (at + (event.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(hits[cursor]);
    }
  }
  const shown = open && needle.length > 0;

  return (
    <div className="sp-search" ref={wrap} onBlur={(event) => event.relatedTarget && !wrap.current?.contains(event.relatedTarget as Node) && setOpen(false)}>
      <div className="sp-search-box">
        <MagnifyingGlassIcon aria-hidden="true" />
        <input
          ref={input}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Site, araç veya sayfa ara"
          aria-label="Panelde ara"
          aria-expanded={shown}
          aria-controls="sp-search-results"
          aria-activedescendant={shown && hits[cursor] ? `hit-${cursor}` : undefined}
          role="combobox"
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
        />
        <kbd className="sp-search-hint" translate="no">
          Ctrl K
        </kbd>
      </div>
      {shown && (
        <div className="sp-search-results" id="sp-search-results" role="listbox" aria-label="Arama sonuçları">
          {hits.length === 0 && <p className="sp-search-empty">Sonuç yok. Site adının bir kısmını veya “dns”, “yedek” gibi bir araç adını deneyin.</p>}
          {groups.map((group) => (
            <div key={group.title} role="group" aria-label={group.title}>
              <p className="sp-search-group">{group.title}</p>
              {group.hits.map((hit) => {
                const index = hits.indexOf(hit);
                return (
                  <button key={hit.key} id={`hit-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === cursor} data-active={index === cursor} className="sp-search-result" onPointerMove={() => setCursor(index)} onClick={() => go(hit)}>
                    <hit.icon aria-hidden="true" />
                    <span translate={hit.own ? "no" : undefined}>{hit.label}</span>
                    {hit.note && <small>{hit.note}</small>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const DOCS = "https://github.com/cevo1466/SUNUCU-PANEL-/blob/main/docs";
function Help() {
  const { user, domain } = useShell();
  const canDiagnose = domain && toolsFor(user).some((tool) => tool.id === "diagnosis");
  return (
    <Menu label="Yardım" align="right" trigger={<QuestionMarkCircleIcon aria-hidden="true" />}>
      {(close) => (
        <>
          {canDiagnose && (
            <Link role="menuitem" className="sp-menu-item" href={domainHref(domain.id, "diagnosis")} onClick={close}>
              <ShieldCheckIcon aria-hidden="true" />
              <span>Seçili siteyi teşhis et</span>
            </Link>
          )}
          {user?.role === "admin" && (
            <>
              <a role="menuitem" className="sp-menu-item" href={`${DOCS}/TROUBLESHOOTING.md`} target="_blank" rel="noreferrer noopener" onClick={close}>
                <ArrowTopRightOnSquareIcon aria-hidden="true" />
                <span>Sorun giderme rehberi</span>
              </a>
              <a role="menuitem" className="sp-menu-item" href={`${DOCS}/UPGRADE_TO_V3_TR.md`} target="_blank" rel="noreferrer noopener" onClick={close}>
                <ArrowTopRightOnSquareIcon aria-hidden="true" />
                <span>v3 geçiş rehberi</span>
              </a>
            </>
          )}
          <div className="sp-menu-sep" />
          <p className="sp-search-empty" style={{ maxWidth: 260 }}>
            Aramayı açmak için <kbd className="sp-search-hint" translate="no">Ctrl K</kbd> basın. “ornek dns” yazınca sitenin DNS kayıtları çıkar.
          </p>
        </>
      )}
    </Menu>
  );
}

function Account({ onLogout }: { onLogout: () => void }) {
  const { user } = useShell();
  const simple = useSimpleMenu();
  const [dark, setDark] = useState(false);
  const role = user ? (user.member ? "Ekip üyesi" : ROLE_LABEL[user.role]) : "";
  return (
    <Menu
      label="Hesap menüsü"
      visibleLabel
      align="right"
      triggerClass="sp-user"
      onOpen={() => setDark(readTheme() === "dark")}
      trigger={
        <>
          <span className="sp-avatar" aria-hidden="true" translate="no">
            {user?.username.slice(0, 2).toLocaleUpperCase("tr") ?? "··"}
          </span>
          <span className="sp-user-name" translate="no">
            {user?.username}
          </span>
          <span className="sr-only">Hesap menüsü</span>
          <ChevronDownIcon aria-hidden="true" />
        </>
      }
    >
      {(close) => (
        <>
          <div className="sp-user-head" role="none">
            <strong translate="no">{user?.username}</strong>
            <span translate="no">{user?.email}</span>
            <br />
            <span>{role}</span>
          </div>
          <div className="sp-menu-sep" />
          <Link role="menuitem" className="sp-menu-item" href="/account" onClick={close}>
            <ShieldCheckIcon aria-hidden="true" />
            <span>Hesap güvenliği</span>
          </Link>
          <button
            type="button"
            role="menuitem"
            className="sp-menu-item"
            onClick={() => {
              applyTheme(dark ? "light" : "dark");
              setDark(!dark);
            }}
          >
            {dark ? <SunIcon aria-hidden="true" /> : <MoonIcon aria-hidden="true" />}
            <span>{dark ? "Açık temaya geç" : "Koyu temaya geç"}</span>
          </button>
          <button type="button" role="menuitem" className="sp-menu-item" lang={lang() === "tr" ? "en" : "tr"} onClick={() => chooseLang(lang() === "tr" ? "en" : "tr")}>
            <LanguageIcon aria-hidden="true" />
            <span translate="no">{lang() === "tr" ? "English" : "Türkçe"}</span>
          </button>
          {user?.role === "admin" && (
            <button type="button" role="menuitemcheckbox" aria-checked={simple.on} className="sp-menu-item" onClick={simple.toggle} title="Müşteri, abonelik ve paket sayfalarını menüden kaldırır. Yetkileri değiştirmez.">
              {simple.on ? <CheckIcon aria-hidden="true" /> : <Squares2X2Icon aria-hidden="true" />}
              <span>Kişisel görünüm</span>
            </button>
          )}
          <div className="sp-menu-sep" />
          <button type="button" role="menuitem" className="sp-menu-item" onClick={onLogout}>
            <ArrowRightStartOnRectangleIcon aria-hidden="true" />
            <span>Çıkış yap</span>
          </button>
        </>
      )}
    </Menu>
  );
}
