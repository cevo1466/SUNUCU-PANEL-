"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CheckCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";

type Tone = "ok" | "err" | "info";

interface Toast {
  id: number;
  tone: Tone;
  title: string;
  text?: string;
}

interface ToastApi {
  /** İşlem başarıyla bitti. Buton hangi adı taşıyorsa toast da onu kullanır. */
  ok: (title: string, text?: string) => void;
  /** Ne olduğunu ve ne yapılacağını söyler; özür dilemez. */
  error: (title: string, text?: string) => void;
  info: (title: string, text?: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const ICONS: Record<Tone, typeof CheckCircleIcon> = {
  ok: CheckCircleIcon,
  err: ExclamationTriangleIcon,
  info: InformationCircleIcon,
};

/** Hata okunup bir şey yapılmasını ister; kapatılana kadar kalır. */
const DURATION: Record<Tone, number | null> = { ok: 4000, info: 5000, err: null };
const TICK = 250;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const left = useRef(new Map<number, number>());
  const box = useRef<HTMLDivElement>(null);

  const dismiss = useCallback((id: number) => {
    left.current.delete(id);
    setToasts((current) => current.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((tone: Tone, title: string, text?: string) => {
    const id = nextId.current++;
    const duration = DURATION[tone];
    if (duration !== null) left.current.set(id, duration);
    // Aynı hata üst üste binmesin; en çok dört bildirim görünür.
    setToasts((current) => {
      const kept = current.filter((t) => t.title !== title || t.text !== text);
      const next = [...kept.slice(-3), { id, tone, title, text }];
      const alive = new Set(next.map((t) => t.id));
      for (const existing of left.current.keys()) if (!alive.has(existing)) left.current.delete(existing);
      return next;
    });
  }, []);

  // Süre, üzerinde durulurken, odak içindeyken veya sekme arkadayken işlemez.
  const waiting = toasts.some((toast) => toast.tone !== "err");
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (document.hidden || box.current?.matches(":hover, :focus-within")) return;
      for (const [id, ms] of [...left.current]) {
        if (ms <= TICK) dismiss(id);
        else left.current.set(id, ms - TICK);
      }
    }, TICK);
    return () => window.clearInterval(timer);
  }, [waiting, dismiss]);

  const api = useMemo<ToastApi>(
    () => ({
      ok: (title, text) => push("ok", title, text),
      error: (title, text) => push("err", title, text),
      info: (title, text) => push("info", title, text),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div ref={box} className="sp-toasts" role="status" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => {
          const Icon = ICONS[toast.tone];
          return (
            <div key={toast.id} className="sp-toast" data-tone={toast.tone}>
              <Icon aria-hidden="true" />
              <div className="sp-toast-body">
                <div className="sp-toast-title">{toast.title}</div>
                {toast.text && <div className="sp-toast-text">{toast.text}</div>}
              </div>
              <button className="sp-toast-close" onClick={() => dismiss(toast.id)} aria-label="Bildirimi kapat">
                <XMarkIcon aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast, ToastProvider içinde kullanılmalı.");
  return context;
}
