"use client";

import { useState } from "react";
import { api, type Domain } from "@/lib/api";
import { FormModal } from "@/components/features/docker/shared";
import { useShell } from "@/components/layout/AppShell";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/CopyButton";
import { Modal } from "@/components/ui/Modal";

type Installed = { url: string; admin_user: string; admin_password: string };

/** Boş bir siteye WordPress kurar; üretilen parola bir kez gösterilir. */
export function InstallWordPress({ open, domain, onClose, onInstalled }: { open: boolean; domain?: Domain; onClose: () => void; onInstalled?: () => void }) {
  const [done, setDone] = useState<Installed | null>(null);
  return (
    <>
      {open && <Form domain={domain} onClose={onClose} onDone={(value) => { setDone(value); onInstalled?.(); }} />}
      <Modal open={done !== null} onClose={() => undefined} locked title="WordPress kuruldu" footer={<Button variant="primary" onClick={() => setDone(null)}>Bilgileri kaydettim</Button>}>
        {done && (
          <div className="sp-stack">
            <p>
              Yönetim adresi:{" "}
              <a className="sp-link" href={`${done.url}/wp-admin/`} target="_blank" rel="noreferrer noopener" translate="no">{done.url}/wp-admin/</a>
            </p>
            <Field label="Kullanıcı adı"><input className="sp-input sp-mono" readOnly value={done.admin_user} /></Field>
            <Field label="Parola">
              <span className="sp-row" style={{ flexWrap: "nowrap" }}>
                <input className="sp-input sp-mono" readOnly value={done.admin_password} />
                <CopyButton text={done.admin_password} />
              </span>
            </Field>
            <Note tone="warn">Parola bir daha gösterilmez.</Note>
          </div>
        )}
      </Modal>
    </>
  );
}

function Form({ domain, onClose, onDone }: { domain?: Domain; onClose: () => void; onDone: (value: Installed) => void }) {
  const { domains, user: account } = useShell();
  const [site, setSite] = useState(domain?.id ?? 0);
  const [title, setTitle] = useState("");
  const [user, setUser] = useState("");
  const [email, setEmail] = useState(account?.email ?? "");
  const [tried, setTried] = useState(false);
  const errors = {
    site: site ? undefined : "Alan adı seçin.",
    title: title.trim() ? undefined : "Site başlığını yazın.",
    user: /^[A-Za-z0-9._-]{3,40}$/.test(user.trim()) ? undefined : "3-40 karakter; harf, rakam, nokta, - ve _ kullanılabilir.",
    email: /^\S+@\S+\.\S+$/.test(email.trim()) ? undefined : "Geçerli bir e-posta adresi yazın.",
  };
  const show = (key: keyof typeof errors) => (tried ? errors[key] : undefined);
  return (
    <FormModal
      title="WordPress kur"
      submitLabel="WordPress kur"
      onClose={onClose}
      onSubmit={async () => {
        setTried(true);
        if (Object.values(errors).some(Boolean)) throw new Error("İşaretli alanları düzeltin.");
        onDone(await api.installWordPress(site, { title: title.trim(), admin_user: user.trim(), admin_email: email.trim() }));
      }}
    >
      {domain ? (
        <p>Kurulacak site: <strong translate="no">{domain.domain_name}</strong></p>
      ) : (
        <Field label="Alan adı" hint="Site klasörü boş olmalı." error={show("site")}>
          <select className="sp-select" value={site} onChange={(event) => setSite(Number(event.target.value))}>
            <option value={0}>Seçin</option>
            {domains?.map((item) => <option key={item.id} value={item.id} disabled={item.runtime_type === "app"} translate="no">{item.domain_name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Site başlığı" error={show("title")}><input className="sp-input" value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} /></Field>
      <Field label="Yönetici kullanıcı adı" hint="“admin” yerine tahmin edilmesi zor bir ad seçin. Parolayı panel üretir." error={show("user")}><input className="sp-input" value={user} maxLength={40} autoComplete="off" onChange={(event) => setUser(event.target.value)} /></Field>
      <Field label="Yönetici e-postası" error={show("email")}><input className="sp-input" type="email" value={email} maxLength={100} onChange={(event) => setEmail(event.target.value)} /></Field>
    </FormModal>
  );
}
