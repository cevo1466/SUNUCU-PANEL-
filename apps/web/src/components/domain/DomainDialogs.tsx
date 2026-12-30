"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  api,
  ApiError,
  request,
  type Customer,
  type CustomerCloudflareMeta,
  type DnsProvider,
  type Domain,
  type DomainVerificationChallenge,
} from "@/lib/api";
import { windowsApi, type WindowsServerSummary } from "@/lib/windows";
import { useAction } from "@/lib/useResource";
import { useShell } from "@/components/layout/AppShell";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/CopyButton";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";

const NAME = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const PROVIDERS: Array<{ value: DnsProvider; label: string; hint: string }> = [
  { value: "local", label: "Bu sunucunun DNS'i", hint: "Alan adının ad sunucuları bu sunucuyu gösterecekse seçin." },
  { value: "cloudflare", label: "Cloudflare", hint: "Kayıtlar bağlı Cloudflare hesabınıza yazılır; alan adı orada ekli olmalı." },
  { value: "none", label: "Başka bir yerde", hint: "Kayıtlar yalnız panelde öneri olarak durur, siz kendi sağlayıcınıza eklersiniz." },
];

export function AddDomainDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (id: number) => void }) {
  const { reloadDomains, user } = useShell();
  const isAdmin = user?.role === "admin";
  const isReseller = user?.role === "reseller";
  const canLinux = isAdmin || user?.rights?.linux_hosting !== false;
  const canWindows = isAdmin || user?.rights?.windows_hosting === true;
  const canDns = isAdmin || user?.rights?.dns !== false;

  const toast = useToast();
  const { busy, error, run, clear } = useAction();
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<DnsProvider>(canDns ? "local" : "none");
  const [platform, setPlatform] = useState<"linux" | "windows">(canLinux ? "linux" : "windows");
  const [windowsServers, setWindowsServers] = useState<WindowsServerSummary[]>([]);
  const [windowsServerId, setWindowsServerId] = useState("");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [ownerId, setOwnerId] = useState("");
  const [cfMeta, setCfMeta] = useState<CustomerCloudflareMeta | null>(null);
  const [txtRequired, setTxtRequired] = useState(false);
  const [challenge, setChallenge] = useState<DomainVerificationChallenge | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName("");
    setPlatform(canLinux ? "linux" : "windows");
    setProvider(canDns ? "local" : "none");
    setWindowsServerId("");
    setOwnerId("");
    setChallenge(null);
    setVerifyMsg(null);
    setTouched(false);
    clear();

    if (canWindows) {
      windowsApi
        .status()
        .then((res) => {
          const active = res.servers.filter((s) => s.enabled);
          setWindowsServers(active);
          if (active.length === 1) setWindowsServerId(String(active[0].id));
        })
        .catch(() => setWindowsServers([]));
    } else {
      setWindowsServers([]);
    }

    if (isAdmin || isReseller) {
      api.customers().then((res) => setCustomers(res.customers), () => setCustomers([]));
    } else {
      setCustomers([]);
    }

    if (!isAdmin && canDns) {
      api.accountCloudflare().then((res) => setCfMeta(res.cloudflare), () => setCfMeta(null));
    } else {
      setCfMeta(null);
    }

    if (!isAdmin) {
      api.domainVerificationPolicy().then((res) => setTxtRequired(res.required), () => setTxtRequired(false));
    } else {
      setTxtRequired(false);
    }
  }, [open, clear, canLinux, canWindows, canDns, isAdmin, isReseller]);

  const value = name.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.+$/, "");
  const invalid = touched && !NAME.test(value);
  const cfUnavailable = !isAdmin && provider === "cloudflare" && !cfMeta?.configured;

  // Alan adı değişince önceki TXT doğrulama oturumu sıfırlanır.
  useEffect(() => {
    if (challenge && challenge.domain_name !== value) {
      setChallenge(null);
      setVerifyMsg(null);
    }
  }, [value, challenge]);

  async function startVerification() {
    setTouched(true);
    if (!NAME.test(value)) return;
    setVerifyMsg(null);
    const res = await run(() => api.startDomainVerification(value, ownerId ? Number(ownerId) : null), undefined, "verify-start");
    if (res) setChallenge(res.challenge);
  }

  async function checkVerification() {
    if (!NAME.test(value)) return;
    setVerifyMsg(null);
    const res = await run(() => api.checkDomainVerification(value), undefined, "verify-check");
    if (!res) return;
    setChallenge(res.challenge);
    if (res.verified) {
      toast.ok("Alan adı sahipliği doğrulandı", value);
      setVerifyMsg(null);
    } else {
      setVerifyMsg(res.error ?? "TXT kaydı henüz eşleşmedi.");
    }
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    setTouched(true);
    if (!NAME.test(value)) return;
    if (platform === "windows" && !windowsServerId) return;
    if (cfUnavailable) return;
    try {
      const result = await run(
        () =>
          api.createDomain({
            domain_name: value,
            dns_provider: canDns ? provider : "none",
            ...(platform === "windows" ? { hosting_platform: "windows", windows_server_id: Number(windowsServerId) } : { hosting_platform: "linux" }),
            ...(ownerId ? { user_id: Number(ownerId) } : {}),
          }),
        undefined,
        "submit",
      );
      if (!result) return;
      await reloadDomains();
      const dns = result.dns_deployment;
      if (provider === "cloudflare" && dns?.status !== "ok") {
        toast.error(
          `${value} eklendi, DNS yazılamadı`,
          dns?.status === "zone_not_found"
            ? "Alan adı Cloudflare hesabınızda yok. Orada ekleyip DNS sayfasından gönderin."
            : "Cloudflare bağlı değil. Bağladıktan sonra DNS sayfasından gönderin.",
        );
      } else if (provider === "local" && !dns?.applied) {
        toast.error(`${value} eklendi, DNS uygulanamadı`, dns?.apply_error ?? "DNS sayfasından yeniden uygulayın.");
      } else {
        toast.ok("Alan adı eklendi", value);
      }
      onAdded(result.domain.id);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 412 && err.body && typeof err.body === "object" && "challenge" in err.body) {
        setTxtRequired(true);
        setChallenge((err.body as { challenge: DomainVerificationChallenge }).challenge);
      }
    }
  }

  const visibleProviders = canDns ? PROVIDERS : PROVIDERS.filter((item) => item.value === "none");

  return (
    <Modal
      open={open}
      onClose={onClose}
      locked={busy !== null}
      title="Alan adı ekle"
      footer={
        <>
          <Button onClick={onClose} disabled={busy !== null}>Vazgeç</Button>
          <Button
            variant="primary"
            loading={busy === "submit"}
            disabled={busy !== null || cfUnavailable || (txtRequired && !challenge?.verified) || (platform === "windows" && !windowsServerId)}
            onClick={() => void submit()}
          >
            Alan adı ekle
          </Button>
        </>
      }
    >
      <form className="sp-stack" onSubmit={submit}>
        {error && <div role="alert"><Note tone="err">{error}</Note></div>}
        <Field label="Alan adı" hint="Başında www olmadan yazın." error={invalid ? "Alan adı ornek.com biçiminde olmalı." : undefined}>
          <input
            className="sp-input"
            placeholder="ornek.com"
            value={name}
            aria-invalid={invalid}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => name && setTouched(true)}
            autoComplete="off"
            spellCheck={false}
            inputMode="url"
          />
        </Field>

        {(isAdmin || isReseller) && customers.length > 0 && (
          <Field label="Hesap sahibi" hint="Boş bırakırsanız kendi hesabınıza eklenir.">
            <select className="sp-select" value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
              <option value="">Kendi hesabım</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.username} ({customer.email})
                </option>
              ))}
            </select>
          </Field>
        )}

        {(canLinux || canWindows) && (
          <Field label="Barındırma ortamı">
            <div className="sp-row" role="group" aria-label="Barındırma ortamı">
              {canLinux && (
                <Button type="button" size="sm" variant={platform === "linux" ? "primary" : "secondary"} aria-pressed={platform === "linux"} onClick={() => setPlatform("linux")}>
                  Linux Hosting
                </Button>
              )}
              {canWindows && (isAdmin || windowsServers.length > 0) && (
                <Button type="button" size="sm" variant={platform === "windows" ? "primary" : "secondary"} aria-pressed={platform === "windows"} onClick={() => setPlatform("windows")}>
                  Windows Hosting (IIS)
                </Button>
              )}
            </div>
          </Field>
        )}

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
              <div>Henüz eşleştirilmiş bir Windows Server yok. {isAdmin ? "Linux Hosting kurulumuna devam edebilir veya Windows desteğini kurabilirsiniz." : "Windows sunucusu için hosting sağlayıcınızla görüşün."}</div>
              {isAdmin && (
                <div style={{ marginTop: 8 }}>
                  <Link className="sp-btn sp-btn--sm sp-btn--primary" href="/tools/modules?q=windows" onClick={onClose}>
                    Windows desteğini kur
                  </Link>
                </div>
              )}
            </Note>
          )
        )}

        {txtRequired && !isAdmin && (
          <div className="sp-stack" style={{ padding: 12, border: "1px solid var(--sp-line)", borderRadius: 4 }}>
            <div className="sp-row" style={{ justifyContent: "space-between" }}>
              <strong>Alan adı sahiplik doğrulaması (DNS TXT)</strong>
              {challenge?.verified && <Badge tone="ok">Doğrulandı</Badge>}
            </div>
            {!challenge ? (
              <div className="sp-stack">
                <p className="sp-hint">Bu alan adını eklemeden önce DNS TXT kaydı ile sahipliğinizi doğrulamanız gerekiyor.</p>
                <div>
                  <Button type="button" size="sm" loading={busy === "verify-start"} disabled={!NAME.test(value) || busy !== null} onClick={() => void startVerification()}>
                    Doğrulama kaydı üret
                  </Button>
                </div>
              </div>
            ) : !challenge.verified ? (
              <div className="sp-stack">
                <p className="sp-hint">Aşağıdaki TXT kaydını alan adınızın DNS sağlayıcısına ekleyin, ardından doğrulamayı denetleyin:</p>
                <div className="sp-row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <code className="sp-mono" translate="no" style={{ wordBreak: "break-all" }}>{challenge.record_host}</code>
                  <CopyButton size="sm" text={challenge.record_host} label="Adı kopyala" />
                </div>
                <div className="sp-row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <code className="sp-mono" translate="no" style={{ wordBreak: "break-all" }}>{challenge.record_value}</code>
                  <CopyButton size="sm" text={challenge.record_value} label="Değeri kopyala" />
                </div>
                {verifyMsg && <Note tone="warn">{verifyMsg}</Note>}
                <div>
                  <Button type="button" size="sm" variant="primary" loading={busy === "verify-check"} disabled={busy !== null} onClick={() => void checkVerification()}>
                    TXT kaydını doğrula
                  </Button>
                </div>
              </div>
            ) : (
              <p className="sp-hint">Sahiplik doğrulandı; artık alan adını ekleyebilirsiniz.</p>
            )}
          </div>
        )}

        <fieldset className="sp-radio-group">
          <legend className="sp-label">DNS kayıtları nerede tutulacak?</legend>
          {visibleProviders.map((option) => (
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

        {cfUnavailable && (
          <Note tone="warn">
            <div>Cloudflare seçeneği için kendi kapsamı sınırlı Cloudflare API anahtarınızı eklemeniz gerekir. Sunucunun yönetici anahtarı kullanılmaz.</div>
            <div style={{ marginTop: 8 }}>
              <Link className="sp-btn sp-btn--sm sp-btn--secondary" href="/account" onClick={onClose}>
                Hesap güvenliğinden Cloudflare bağla
              </Link>
            </div>
          </Note>
        )}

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
