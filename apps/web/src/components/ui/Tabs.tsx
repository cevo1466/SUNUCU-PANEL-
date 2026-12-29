"use client";

import { useEffect, useRef, type ComponentType, type SVGProps } from "react";

export interface TabDef<T extends string> {
  id: T;
  label: string;
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  /** Sekme başlığında gösterilen sayaç (DNS kayıt adedi gibi). */
  count?: number;
}

/**
 * WAI-ARIA sekme deseni: ok tuşları yalnız odağı taşır, Enter veya boşluk seçer (gezinirken her
 * sekme sunucudan veri okumasın). Seçili sekme URL'de `?tab=` olarak tutulur; bunu çağıran sayfa yönetir.
 * `sub`: seçili grubun altındaki araçlar; aynı desen, daha küçük görünüm.
 */
export function Tabs<T extends string>({
  tabs,
  active,
  onChange,
  label,
  sub = false,
}: {
  tabs: TabDef<T>[];
  active: T;
  onChange: (id: T) => void;
  label: string;
  sub?: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  // Dar ekranda sekmeler yana kayar; bağlantıyla açılan sekme görünür olsun.
  // scrollIntoView sayfayı da kaydırabildiği için yalnız şerit kaydırılır.
  useEffect(() => {
    const list = listRef.current;
    const tab = list?.querySelector<HTMLElement>("[aria-selected=true]");
    if (!list || !tab) return;
    const box = list.getBoundingClientRect();
    const item = tab.getBoundingClientRect();
    if (item.left < box.left || item.right > box.right) {
      list.scrollLeft += item.left - box.left - (box.width - item.width) / 2;
    }
  }, [active]);

  function onKeyDown(event: React.KeyboardEvent) {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("[role=tab]") ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    if (next < 0) return;

    event.preventDefault();
    buttons[next]?.focus();
  }

  return (
    <div className={sub ? "sp-subtabs" : "sp-tabs"} role="tablist" aria-label={label} ref={listRef} onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          type="button"
          id={`tab-${tab.id}`}
          aria-selected={tab.id === active}
          aria-controls={tab.id === active ? `panel-${tab.id}` : undefined}
          tabIndex={tab.id === active ? 0 : -1}
          className={sub ? "sp-subtab" : "sp-tab"}
          onClick={() => onChange(tab.id)}
        >
          {tab.icon && <tab.icon aria-hidden="true" />}
          {tab.label}
          {typeof tab.count === "number" && <span className="sp-tab-count">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({
  id,
  active,
  children,
}: {
  id: string;
  active: boolean;
  children: React.ReactNode;
}) {
  if (!active) return null;
  return (
    <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} tabIndex={0}>
      {children}
    </div>
  );
}
