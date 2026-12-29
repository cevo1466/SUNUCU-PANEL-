"use client";

import { useEffect, useState, type ReactNode } from "react";
import { loadEnglish, type Lang } from "@/lib/i18n";

/** İngilizce seçiliyse sözlük gelene kadar bekler; böylece sayfa önce Türkçe görünüp sonra değişmez. */
export function LangGate({ lang, children }: { lang: Lang; children: ReactNode }) {
  const [ready, setReady] = useState(lang === "tr");
  useEffect(() => {
    if (ready) return;
    // Sözlük indirilemezse panel Türkçe açılır; boş sayfa bırakılmaz.
    void loadEnglish().catch(() => undefined).finally(() => setReady(true));
  }, [ready]);
  return ready ? children : null;
}
