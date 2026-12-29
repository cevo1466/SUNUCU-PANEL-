"use client";

import { useState, type ReactNode } from "react";
import { ArrowPathIcon, EyeIcon, EyeSlashIcon } from "@heroicons/react/24/outline";
import { makePassword } from "@/lib/password";
import { Button } from "./button";
import { Field } from "./Bits";

/** Parola alanı: göster/gizle ve (istenirse) güvenli parola üretme. Üretilen parola okunabilsin diye açık gösterilir. */
export function PasswordField({ label, value, onChange, hint, error, generate = false, autoComplete = generate ? "new-password" : "current-password" }: { label: string; value: string; onChange: (value: string) => void; hint?: ReactNode; error?: ReactNode; generate?: boolean; autoComplete?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="sp-password">
      <Field label={label} hint={hint} error={error}>
        <input className="sp-input" type={shown ? "text" : "password"} value={value} autoComplete={autoComplete} spellCheck={false} onChange={(event) => onChange(event.target.value)} />
      </Field>
      <div className="sp-row">
        <Button size="sm" variant="ghost" aria-pressed={shown} onClick={() => setShown((on) => !on)}>{shown ? <EyeSlashIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}{shown ? "Gizle" : "Göster"}</Button>
        {generate && <Button size="sm" variant="ghost" onClick={() => { onChange(makePassword()); setShown(true); }}><ArrowPathIcon aria-hidden="true" />Güvenli parola üret</Button>}
      </div>
    </div>
  );
}
