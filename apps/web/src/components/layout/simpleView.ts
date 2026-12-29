"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";

/**
 * Kişisel görünüm: yönetici yalnız kendi sitelerini yönetiyorsa müşteri, abonelik ve paket sayfalarını menüden kaldırır.
 * Yetkiyi değiştirmez; sayfalar adresle ve aramayla yine açılır.
 */
const KEY = "studio-panel:simple-view";
interface SimpleView {
  on: boolean;
  toggle: () => void;
}
export const SimpleViewContext = createContext<SimpleView>({ on: false, toggle: () => undefined });
export const useSimpleMenu = () => useContext(SimpleViewContext);

export function useSimpleView(): SimpleView {
  const [on, setOn] = useState(false);
  useEffect(() => {
    try {
      setOn(localStorage.getItem(KEY) === "1");
    } catch {
      /* okunamadı: tam görünüm */
    }
  }, []);
  const toggle = useCallback(
    () =>
      setOn((value) => {
        try {
          localStorage.setItem(KEY, value ? "0" : "1");
        } catch {
          /* saklanamadı: bu sekmede geçerli */
        }
        return !value;
      }),
    [],
  );
  return { on, toggle };
}
