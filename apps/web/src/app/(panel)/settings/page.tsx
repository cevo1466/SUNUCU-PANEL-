"use client";

import { useState, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { SwatchIcon } from "@heroicons/react/24/outline";
import { api } from "@/lib/api";
import { errorText } from "@/components/features/docker/shared";
import { BrandMark, useBrand } from "@/components/layout/Brand";
import { EmptyState, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { PageHeader, useShell, ToolsCrumb } from "@/components/layout/AppShell";
import { Panel, PanelBody, PanelHead } from "@/components/ui/Panel";
import { CopyButton } from "@/components/ui/CopyButton";
import { readOnboarding } from "@/lib/onboarding";
import { useAction, useResource } from "@/lib/useResource";
import { useToast } from "@/components/ui/Toast";

const MAX_LOGO_BYTES = 256 * 1024;
const MAX_FAVICON_BYTES = 128 * 1024;
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const FAVICON_TYPES = ["image/png", "image/webp", "image/x-icon", "image/vnd.microsoft.icon"];

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Dosya okunamadı."));
    reader.readAsDataURL(file);
  });

function stripDataPrefix(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const idx = value.indexOf(",");
  return idx >= 0 ? value.slice(idx + 1) : value;
}

function BrandingPanel() {
  const brand = useBrand();
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(brand.name);
  /** data: adresi = yeni görsel, null = kaldır, undefined = değişmedi. */
  const [logoLight, setLogoLight] = useState<string | null | undefined>(undefined);
  const [logoDark, setLogoDark] = useState<string | null | undefined>(undefined);
  const [favicon, setFavicon] = useState<string | null | undefined>(undefined);
  const [loginLogo, setLoginLogo] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "reset" | null>(null);

  const shownLight = logoLight === undefined ? brand.logo_url : logoLight;
  const shownDark = logoDark === undefined ? (brand.logo_dark_url ?? null) : logoDark;
  const shownFavicon = favicon === undefined ? (brand.favicon_url ?? null) : favicon;
  const shownLogin = loginLogo === undefined ? (brand.login_logo_url ?? null) : loginLogo;
  const previewName = name.trim() || brand.name;

  async function pickImage(
    event: ChangeEvent<HTMLInputElement>,
    setter: (value: string) => void,
    kind: "logo" | "favicon",
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    if (kind === "favicon") {
      const okType = FAVICON_TYPES.includes(file.type) || file.name.toLowerCase().endsWith(".ico");
      if (!okType) return setError("Favicon PNG, WebP veya ICO olmalı.");
      if (file.size > MAX_FAVICON_BYTES) return setError("Favicon en çok 128 KB olabilir.");
    } else {
      if (!LOGO_TYPES.includes(file.type)) return setError("Logo PNG, JPEG veya WebP olmalı.");
      if (file.size > MAX_LOGO_BYTES) return setError("Logo en çok 256 KB olabilir.");
    }
    try {
      setter(await readFile(file));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy("save");
    setError(null);
    try {
      const saved = await api.saveBranding({
        name: name.trim() || null,
        logo: stripDataPrefix(logoLight),
        logo_dark: stripDataPrefix(logoDark),
        favicon: stripDataPrefix(favicon),
        login_logo: stripDataPrefix(loginLogo),
      });
      setName(saved.name);
      setLogoLight(undefined);
      setLogoDark(undefined);
      setFavicon(undefined);
      setLoginLogo(undefined);
      router.refresh();
      toast.ok("Marka ayarları kaydedildi", "Ad, logolar ve favicon tüm ekranlarda güncellendi.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function resetToDefault() {
    setBusy("reset");
    setError(null);
    try {
      const saved = await api.saveBranding({ reset: true });
      setName(saved.name);
      setLogoLight(undefined);
      setLogoDark(undefined);
      setFavicon(undefined);
      setLoginLogo(undefined);
      router.refresh();
      toast.ok("Varsayılan markaya dönüldü", "Özel logolar ve özel ad kaldırıldı.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel>
      <PanelHead
        title={
          <>
            <SwatchIcon aria-hidden="true" />
            Ad ve logo
          </>
        }
      />
      <PanelBody>
        <form className="sp-stack" onSubmit={save}>
          {error && (
            <div role="alert">
              <Note tone="err">{error}</Note>
            </div>
          )}

          <div className="sp-form-grid">
            <Field label="Panel adı" hint="Menüde, giriş ekranında, tarayıcı sekmesinde ve bildirimlerde görünür. Boş bırakırsanız kurulumdaki ada döner.">
              <input className="sp-input" value={name} maxLength={40} autoComplete="off" onChange={(event) => setName(event.target.value)} />
            </Field>

            <Field label="Favicon" hint="PNG, WebP veya ICO; en çok 128 KB. Tarayıcı sekmesi simgesi olarak kullanılır.">
              <div className="sp-row">
                <input className="sp-input" type="file" accept=".png,.webp,.ico,image/png,image/webp,image/x-icon" onChange={(e) => void pickImage(e, setFavicon, "favicon")} />
                {shownFavicon && (
                  <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setFavicon(null)}>
                    Kaldır
                  </Button>
                )}
              </div>
            </Field>

            <Field label="Açık tema logosu" hint="PNG, JPEG veya WebP; en çok 256 KB. Açık zeminlerde ve koyu logo yoksa her yerde kullanılır.">
              <div className="sp-row">
                <input className="sp-input" type="file" accept={LOGO_TYPES.join(",")} onChange={(e) => void pickImage(e, setLogoLight, "logo")} />
                {shownLight && (
                  <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setLogoLight(null)}>
                    Kaldır
                  </Button>
                )}
              </div>
            </Field>

            <Field label="Koyu tema logosu" hint="PNG, JPEG veya WebP; en çok 256 KB. Koyu sol menüde ve koyu temada kullanılır.">
              <div className="sp-row">
                <input className="sp-input" type="file" accept={LOGO_TYPES.join(",")} onChange={(e) => void pickImage(e, setLogoDark, "logo")} />
                {shownDark && (
                  <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setLogoDark(null)}>
                    Kaldır
                  </Button>
                )}
              </div>
            </Field>

            <Field label="Giriş ekranı logosu" hint="İsteğe bağlı. Boş bırakılırsa açık/koyu tema logosu kullanılır.">
              <div className="sp-row">
                <input className="sp-input" type="file" accept={LOGO_TYPES.join(",")} onChange={(e) => void pickImage(e, setLoginLogo, "logo")} />
                {shownLogin && (
                  <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setLoginLogo(null)}>
                    Kaldır
                  </Button>
                )}
              </div>
            </Field>
          </div>

          <div>
            <p className="sp-hint">Kaydetmeden önce canlı önizleme</p>
            <div className="sp-brand-previews">
              <div className="sp-brand-preview-card">
                <span className="sp-brand-preview-label">Sol menü</span>
                <div className="sp-brand-preview">
                  <BrandMark variant="sidebar" srcLight={shownLight} srcDark={shownDark} name={previewName} />
                  <span className="sp-nav-brand-name" translate="no">{previewName}</span>
                </div>
              </div>

              <div className="sp-brand-preview-card">
                <span className="sp-brand-preview-label">Açık tema / Giriş</span>
                <div className="sp-brand-preview sp-brand-preview--light">
                  <BrandMark variant="login" srcLight={shownLight} srcDark={shownDark} srcLogin={shownLogin} name={previewName} />
                  <span className="sp-nav-brand-name" translate="no">{previewName}</span>
                </div>
              </div>

              <div className="sp-brand-preview-card">
                <span className="sp-brand-preview-label">Koyu tema</span>
                <div className="sp-brand-preview sp-brand-preview--dark">
                  <BrandMark variant="dark" srcLight={shownLight} srcDark={shownDark} name={previewName} />
                  <span className="sp-nav-brand-name" translate="no">{previewName}</span>
                </div>
              </div>

              <div className="sp-brand-preview-card">
                <span className="sp-brand-preview-label">Tarayıcı sekmesi</span>
                <div className="sp-brand-tab-preview">
                  {/* eslint-disable-next-line @next/next/no-img-element -- küçük favicon önizlemesi */}
                  <img
                    className="sp-brand-tab-ico"
                    src={shownFavicon ?? shownLight ?? "/katvo-icon.svg"}
                    alt=""
                  />
                  <span className="sp-brand-tab-title" translate="no">{previewName}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="sp-row">
            <Button type="submit" variant="primary" loading={busy === "save"} disabled={busy !== null}>
              Kaydet
            </Button>
            <Button type="button" variant="secondary" loading={busy === "reset"} disabled={busy !== null} onClick={() => void resetToDefault()}>
              Varsayılan markaya dön
            </Button>
          </div>
        </form>
      </PanelBody>
    </Panel>
  );
}

/** Adres sunucudaki betikle değişir: sertifika, posta adı ve DNS denetimi birlikte yapılır. */
function AddressPanel() {
  const data = useResource(readOnboarding);
  const ready = data.data?.steps.find((step) => step.key === "panel_domain")?.done;
  const command = `sudo bash /opt/studio-panel-installer/${ready ? "configure-panel-host.sh" : "configure-domain.sh"}`;
  return (
    <Panel>
      <PanelHead title="Panel adresi" note={ready === undefined ? undefined : ready ? "Alan adı bağlı" : "Alan adı bekliyor"} />
      <PanelBody>
        <div className="sp-stack">
          <p>{ready === false ? "Panel henüz bir alan adına bağlı değil. Alan adının A kaydını bu sunucuya yönlendirdikten sonra aşağıdaki komutu sunucuda çalıştırın; sertifikayı da kendisi alır." : "Panelin adresini değiştirmek için aşağıdaki komutu sunucuda çalıştırın. Siteler ve posta etkilenmez."}</p>
          <pre className="sp-code" translate="no">{command}</pre>
          <div><CopyButton size="sm" text={command} label="Komutu kopyala" /></div>
          <p className="sp-hint">Komut sunucunun kendisinde, SSH ile çalışır; panelin web terminalinde bulunmaz.</p>
        </div>
      </PanelBody>
    </Panel>
  );
}

/** Müşteri/bayi yeni ana alan adı eklerken DNS TXT sahiplik doğrulaması zorunlu olsun mu? */
function DomainVerificationPanel() {
  const data = useResource(api.domainVerificationPolicy);
  const { busy, error, run } = useAction();
  const required = data.data?.required ?? false;

  async function toggle(next: boolean) {
    const res = await run(() => api.setDomainVerificationPolicy(next), next ? "DNS TXT sahiplik doğrulaması zorunlu yapıldı" : "DNS TXT sahiplik doğrulaması isteğe bağlı yapıldı");
    if (res) await data.reload();
  }

  return (
    <Panel>
      <PanelHead title="Alan adı sahiplik doğrulaması" note={required ? "Zorunlu" : "Kapalı"} />
      <PanelBody>
        <div className="sp-stack">
          <p className="sp-hint">
            Açıldığında müşteri ve bayiler yeni bir ana alan adı eklemeden önce <span className="sp-mono" translate="no">_studiopanel-verify.&lt;alan-adi&gt;</span> TXT kaydını DNS sağlayıcılarına ekleyip sahipliklerini doğrulamak zorunda kalır.
          </p>
          {error && <div role="alert"><Note tone="err">{error}</Note></div>}
          <label className="sp-check">
            <input
              type="checkbox"
              checked={required}
              disabled={busy !== null || !data.data}
              onChange={(event) => void toggle(event.target.checked)}
            />
            <span>Müşteri ve bayilerin yeni alan adı eklemesinde DNS TXT sahiplik doğrulamasını zorunlu tut</span>
          </label>
        </div>
      </PanelBody>
    </Panel>
  );
}

function SettingsContent() {
  const { user } = useShell();
  return (
    <>
      <PageHeader title="Panel ayarları" breadcrumb={ToolsCrumb} />
      {user?.role === "admin" ? <div className="sp-stack"><AddressPanel /><DomainVerificationPanel /><BrandingPanel /></div> : <EmptyState icon={SwatchIcon} title="Bu sayfa yalnız yöneticiye açık" />}
    </>
  );
}

export default function SettingsPage() {
  return <SettingsContent />;
}
