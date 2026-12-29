import type { ReactNode } from "react";
import { Button } from "./button";
import { Note } from "./Bits";

/** Uzun formun altı: hata, neyin değişeceği ve tek ana düğme. Değişiklik yokken kaydedilmez. */
export function SaveBar({ dirty, busy, error, onSave, onReset, label = "Kaydet", note }: { dirty: boolean; busy: boolean; error?: string | null; onSave: () => void; onReset?: () => void; label?: string; note?: ReactNode }) {
  return (
    <div className="sp-stack">
      {error && <div role="alert"><Note tone="err">{error}</Note></div>}
      <div className="sp-row">
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={onSave}>{label}</Button>
        {onReset && dirty && <Button variant="ghost" disabled={busy} onClick={onReset}>Değişiklikleri geri al</Button>}
        {note && <span className="sp-hint">{note}</span>}
      </div>
    </div>
  );
}
