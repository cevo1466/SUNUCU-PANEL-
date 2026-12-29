"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { api, request, type DnsProvider, type Domain } from "@/lib/api";
import { windowsApi, type WindowsServerSummary } from "@/lib/windows";
import { useAction } from "@/lib/useResource";
import { useShell } from "@/components/layout/AppShell";
import { Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

const NAME = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const PROVIDERS: Array<{ value: DnsProvider; label: string; hint: string }> = [
  { value: "local", label: "Bu sunucunun DNS'i", hint: "Alan adının ad sunucuları bu sunucuyu gösterecekse seçin." },
  { value: "cloudflare", label: "Cloudflare", hint: "Kayıtlar bağlı Cloudflare hesabınıza yazılır; alan adı orada ekli olmalı." },
  { value: "none", label: "Başka bir yerde", hint: "Kayıtlar yalnız panelde öneri olarak durur, siz kendi sağlayıcınıza eklersiniz." },
];

export function AddDomainDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (id: number) => void }) {
  const { reloadDomains } = useShell();
  const toast = useToast();
  const { busy, error, run, clear } = useAction();
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<DnsProvider>("local");
  const [platform, setPlatform] = useState<"linux" | "windows">("linux");
  const [windowsServers, setWindowsServers] = useState<WindowsServerSummary[]>([]);
  const [windowsServerId, setWindowsServerId] = useState("");
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setName("");
      setPlatform("linux");
      setWindowsServerId("");
      setTouched(false);
      clear();
      windowsApi
        .status()
        .then((res) => {
          const active = res.servers.filter((s) => s.enabled);
          setWindowsServers(active);
          if (active.length === 1) setWindowsServerId(String(active[0].id));
        })
        .catch(() => setWindowsServers([]));
    }
  }, [open, clear]);
  const value = name.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const invalid = touched && !NAME.test(value);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    setTouched(true);
    if (!NAME.test(value)) return;
    if (platform === "windows" && !windowsServerId) return;
    const result = await run(() =>
      api.createDomain({
        domain_name: value,
        dns_provider: provider,
        ...(platform === "windows" ? { hosting_platform: "windows", windows_server_id: Number(windowsServerId) } : {}),
      }),
    );
    if (!result) return;
    await reloadDomains();
    const dns = result.dns_deployment;
    if (provider === "cloudflare" && dns?.status !== "ok") {
      toast.error(`${value} eklendi, DNS yazılamadı`, dns?.status === "zone_not_found" ? "Alan adı Cloudflare hesabınızda yok. Orada ekleyip DNS sayfasından gönderin." : "Cloudflare bağlı değil. Bağladıktan sonra DNS sayfasından gönderin.");
    } else if (provider === "local" && !dns?.applied) toast.error(`${value} eklendi, DNS uygulanamadı`, dns?.apply_error ?? "DNS sayfasından yeniden uygulayın.");
    else toast.ok("Alan adı eklendi", value);
    onAdded(result.domain.id);
    onClose();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      locked={busy !== null}
      title="Alan adı ekle"
      footer={
        <>
          <Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button>
          <Button variant="primary" loading={busy !== null} onClick={() => void submit()}>Alan adı ekle</Button>
        </>
      }
    >
      <form className="sp-stack" onSubmit={submit}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <Field label="Alan adı" hint="Başında www olmadan yazın." error={invalid ? "Alan adı ornek.com biçiminde olmalı." : undefined}>
          <input className="sp-input" placeholder="ornek.com" value={name} aria-invalid={invalid} onChange={(event) => setName(event.target.value)} onBlur={() => name && setTouched(true)} autoComplete="off" spellCheck={false} inputMode="url" />
        </Field>
        <Field label="Barındırma ortamı">
          <div className="sp-row" role="group" aria-label="Barındırma ortamı">
            <Button type="button" size="sm" variant={platform === "linux" ? "primary" : "secondary"} aria-pressed={platform === "linux"} onClick={() => setPlatform("linux")}>
              Linux Hosting
            </Button>
            <Button type="button" size="sm" variant={platform === "windows" ? "primary" : "secondary"} aria-pressed={platform === "windows"} onClick={() => setPlatform("windows")}>
              Windows Hosting (IIS)
            </Button>
          </div>
        </Field>
        {platform === "windows" && (
          windowsServers.length > 0 ? (
            <Field label="Hedef Windows sunucusu" hint="Merkezdeki Linux DNS ve posta kayıtları (MX, TXT, DKIM, DMARC) korunur.">
              <select className="sp-input" value={windowsServerId} onChange={(e) => setWindowsServerId(e.target.value)}>
                <option value="">— Windows sunucusu seçin —</option>
                {windowsServers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.host})
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Note tone="warn">
              <div>Henüz eşleştirilmiş bir Windows Server yok. Linux Hosting kurulumuna devam edebilir veya Windows desteğini kurabilirsiniz.</div>
              <div style={{ marginTop: 8 }}>
                <Link className="sp-btn sp-btn--sm sp-btn--primary" href="/tools/modules?q=windows" onClick={onClose}>
                  Windows desteğini kur
                </Link>
              </div>
            </Note>
          )
        )}
        <fieldset className="sp-radio-group">
          <legend className="sp-label">DNS kayıtları nerede tutulacak?</legend>
          {PROVIDERS.map((option) => (
            <label key={option.value} className="sp-radio-option">
              <input type="radio" name="dns_provider" checked={provider === option.value} onChange={() => setProvider(option.value)} />
              <span>
                <strong>{option.label}</strong>
                <br />
                <span className="sp-hint">{option.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

export function AddSubdomainDialog({ parent, onClose, onAdded }: { parent: Domain | null; onClose: () => void; onAdded: (id: number) => void }) {
  const { reloadDomains } = useShell();
  const toast = useToast();
  const { busy, error, run, clear } = useAction();
  const [label, setLabel] = useState("");
  useEffect(() => {
    if (parent) { setLabel(""); clear(); }
  }, [parent, clear]);
  if (!parent) return null;
  const value = label.trim().toLowerCase();

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!value) return;
    const result = await run(() => request<{ domain: Domain; dns: { added: boolean; error?: string } }>(`/api/domains/${parent!.id}/subdomains`, { method: "POST", body: JSON.stringify({ label: value }) }));
    if (!result) return;
    await reloadDomains();
    if (result.dns.added) toast.ok("Alt alan adı eklendi", result.domain.domain_name);
    else toast.error(`${result.domain.domain_name} eklendi, DNS kaydı eklenemedi`, result.dns.error);
    onAdded(result.domain.id);
    onClose();
  }

  return (
    <Modal
      open
      onClose={onClose}
      locked={busy !== null}
      title="Alt alan adı ekle"
      footer={
        <>
          <Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button>
          <Button variant="primary" loading={busy !== null} disabled={!value} onClick={() => void submit()}>Alt alan adı ekle</Button>
        </>
      }
    >
      <form className="sp-stack" onSubmit={submit}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <Field label="Ad" hint="Kendi klasörü, PHP sürümü ve sertifikası olan ayrı bir site açılır. DNS kaydı da eklenir.">
          <span className="sp-input-affix">
            <input className="sp-input" placeholder="blog" value={label} onChange={(event) => setLabel(event.target.value)} autoComplete="off" spellCheck={false} />
            <span className="sp-input-suffix" translate="no">.{parent.domain_name}</span>
          </span>
        </Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** Adres henüz bu sunucuya yönlenmeden siteyi açar; bağlantı bir saat geçerlidir. */
export function usePreview() {
  const { run, busy } = useAction();
  const toast = useToast();
  return {
    busy: busy !== null,
    open: async (domain: Pick<Domain, "id">) => {
      // Sekme tıklama anında açılır; yanıt beklenirken açılsaydı tarayıcı engellerdi.
      const tab = window.open("", "_blank");
      const result = await run(() => request<{ path: string; expires_at: string }>(`/api/domains/${domain.id}/onizleme`, { method: "POST" }));
      if (!result) return tab?.close();
      if (tab) {
        tab.opener = null;
        tab.location.href = result.path;
      } else toast.info("Önizleme hazır", `${window.location.origin}${result.path}`);
    },
  };
}
