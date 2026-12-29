"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";
import { useToast } from "@/components/ui/Toast";

export const messageOf = (err: unknown): string => (err instanceof ApiError ? err.message : "Panele ulaşılamadı. Bağlantınızı kontrol edip yeniden deneyin.");

export interface Resource<T> {
  data: T | null;
  error: string | null;
  /** Yenileme sürüyor; eldeki veri ekranda kalır. */
  loading: boolean;
  reload: () => Promise<void>;
  setData: (data: T) => void;
}

/**
 * Tek bir okuma: yükleniyor, hata ve yeniden deneme durumlarıyla. `everyMs` verilirse sekme açıkken yenilenir.
 * `read` değişince (başka site seçilince) eski sitenin verisi hemen kalkar; geç gelen eski yanıt yok sayılır.
 */
export function useResource<T>(read: () => Promise<T>, everyMs?: number): Resource<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const turn = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++turn.current;
    setState((current) => ({ ...current, loading: true }));
    try {
      const data = await read();
      if (mine === turn.current) setState({ data, error: null, loading: false });
    } catch (err) {
      if (mine === turn.current) setState((current) => ({ data: current.data, error: messageOf(err), loading: false }));
    }
  }, [read]);

  useEffect(() => {
    setState({ data: null, error: null, loading: true });
    void reload();
    const latest = turn;
    return () => {
      latest.current++;
    };
  }, [reload]);
  useEffect(() => {
    if (!everyMs) return;
    const timer = window.setInterval(() => !document.hidden && void reload(), everyMs);
    return () => window.clearInterval(timer);
  }, [reload, everyMs]);

  const setData = useCallback((data: T) => setState({ data, error: null, loading: false }), []);
  return { ...state, reload, setData };
}

/** Bir işlemi çift gönderime karşı kilitleyerek çalıştırır; sonucu bildirimle, hatayı ayrıca ekranda gösterir. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const toast = useToast();

  const run = useCallback(
    async <T,>(work: () => Promise<T>, done?: string | ((result: T) => string), key = "default"): Promise<T | undefined> => {
      if (running.current) return undefined;
      running.current = true;
      setBusy(key);
      setError(null);
      try {
        const result = await work();
        if (done) toast.ok(typeof done === "function" ? done(result) : done);
        return result;
      } catch (err) {
        const text = messageOf(err);
        setError(text);
        toast.error("İşlem yapılamadı", text);
        return undefined;
      } finally {
        running.current = false;
        setBusy(null);
      }
    },
    [toast],
  );
  return { busy, error, run, clear: useCallback(() => setError(null), []) };
}
