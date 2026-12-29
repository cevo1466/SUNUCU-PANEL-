"use client";

import type { Credentials } from "@/lib/accounts";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/CopyButton";
import { Modal } from "@/components/ui/Modal";

/** Bir kez gösterilen giriş bilgisi. Yanlışlıkla kapanmasın diye yalnız düğmeyle kapanır. */
export function CredentialsDialog({ title, text, access, onClose }: { title: string; text: string; access: Credentials | null; onClose: () => void }) {
  return (
    <Modal open={access !== null} locked onClose={() => undefined} title={title} footer={<Button variant="primary" onClick={onClose}>Bilgileri kaydettim</Button>}>
      {access && (
        <div className="sp-stack">
          <p>{text}</p>
          <Field label="E-posta"><input className="sp-input sp-mono" readOnly value={access.email} /></Field>
          <Field label="Parola"><input className="sp-input sp-mono" readOnly value={access.password} /></Field>
          <div><CopyButton text={`${typeof window === "undefined" ? "" : window.location.origin}\n${access.email}\n${access.password}`} label="Panel adresi ve bilgileri kopyala" /></div>
          <Note tone="warn">Parola bir daha gösterilmez.</Note>
        </div>
      )}
    </Modal>
  );
}
