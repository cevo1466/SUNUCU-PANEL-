"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Düğmeyle açılan liste. Esc ve dışarı tıklama kapatır, odak düğmeye döner; ok tuşları öğeler arasında gezer.
 * `role="menu"` yalnız eylem listelerinde kullanılır; içinde arama kutusu olan seçicilerde `plain` verilir.
 */
export function Menu({
  label,
  trigger,
  triggerClass = "sp-iconbtn",
  align = "left",
  wide = false,
  plain = false,
  visibleLabel = false,
  onOpen,
  children,
}: {
  label: string;
  trigger: ReactNode;
  triggerClass?: string;
  align?: "left" | "right";
  wide?: boolean;
  plain?: boolean;
  visibleLabel?: boolean;
  onOpen?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  const items = () => [...(wrap.current?.querySelectorAll<HTMLElement>(".sp-menu a[href], .sp-menu button:not(:disabled), .sp-menu input") ?? [])];

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function onKeyDown(event: KeyboardEvent) {
    if (!open) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const list = items(), at = list.indexOf(document.activeElement as HTMLElement);
    list[(at + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
  }

  return (
    <div
      className="sp-menu-wrap"
      ref={wrap}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        // Sekme tuşuyla listeden çıkılınca açık kalmasın.
        if (event.relatedTarget && !wrap.current?.contains(event.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className={triggerClass}
        aria-label={visibleLabel ? undefined : label}
        title={label}
        aria-haspopup={plain ? "dialog" : "menu"}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {trigger}
      </button>
      {open && (
        <div id={id} className={cn("sp-menu", wide && "sp-menu--wide")} data-align={align} role={plain ? "dialog" : "menu"} aria-label={label}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
