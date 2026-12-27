"use client";

import { useEffect, useRef, useState } from "react";
import { LoadingRow, Note } from "./Bits";

const POLL_MS = 5000;

/**
 * Günlüğün son satırları; açık kaldıkça 5 saniyede bir yenilenir. Kullanıcı yukarı
 * kaydırdıysa veya metin seçtiyse yenileme durur: satır sınırı dolunca her yeni
 * satır baştan bir satır düşürür, okunan yer kayar ve seçim silinirdi.
 *
 * `load` değişince günlük baştan okunur; çağıran taraf useCallback ile sabitler.
 */
export function LogView({ label, load }: { label: string; load: () => Promise<{ lines: string[] }> }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLines(null);
    setError(null);
    atEnd.current = true;
    const reading = () => {
      if (!box.current) return false;
      const selection = window.getSelection();
      const selecting = !!selection && !selection.isCollapsed && box.current.contains(selection.anchorNode);
      return !atEnd.current || selecting;
    };
    async function tick() {
      if (!document.hidden && !reading()) {
        try {
          const result = await load();
          if (cancelled) return;
          setLines(result.lines);
          setError(null);
        } catch (err) {
          if (cancelled) return;
          setError(err instanceof Error && err.message ? err.message : "Panele ulaşılamıyor.");
        }
      }
      if (!cancelled) timer = setTimeout(tick, POLL_MS);
    }
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [load]);

  useEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);

  return (
    <div className="sp-stack">
      {error && (
        <div role="alert">
          <Note tone="warn">Günlük okunamadı: {error}</Note>
        </div>
      )}
      {!lines ? (
        !error && <LoadingRow label="Günlük okunuyor" />
      ) : lines.length === 0 ? (
        <p className="sp-hint">Henüz kayıt yok.</p>
      ) : (
        <>
          <pre
            ref={box}
            className="sp-code"
            style={{ maxHeight: "min(56vh, 520px)", overflowY: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
            tabIndex={0}
            role="region"
            aria-label={label}
            onScroll={(event) => {
              const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
              atEnd.current = scrollHeight - scrollTop - clientHeight < 24;
            }}
          >
            {lines.join("\n")}
          </pre>
          <p className="sp-hint">
            Son {lines.length} satır, 5 saniyede bir yenilenir; yukarı kaydırınca veya metin seçince durur. Parola ve
            anahtarlar gizlenir.
          </p>
        </>
      )}
    </div>
  );
}
