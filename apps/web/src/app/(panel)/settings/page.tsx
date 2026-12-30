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
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Dosya okunamadı."));
    reader.readAsDataURL(file);
  });

function BrandingPanel() {
  const brand = useBrand();
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(brand.name);
  /** data: adresi = yeni logo, null = kaldır, undefined = değişmedi. */
  const [logo, setLogo] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = logo === undefined ? brand.logo_url : logo;

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    if (!LOGO_TYPES.includes(file.type)) return setError("Logo PNG, JPEG veya WebP olmalı.");
    if (file.size > MAX_LOGO_BYTES) return setError("Logo en çok 256 KB olabilir.");
    try {
      setLogo(await readFile(file));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await api.saveBranding({ name: name.trim() || null, logo: logo && logo.slice(logo.indexOf(",") + 1) });
      setName(saved.name);
      setLogo(undefined);
      router.refresh();
      toast.ok("Görünüm kaydedildi", "Ad ve logo giriş ekranında da değişti.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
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
        <form className="sp-stack" onSubmit={save} style={{ maxWidth: 420 }}>
          {error && (
            <div role="alert">
              <Note tone="err">{error}</Note>
            </div>
          )}
          <Field label="Panel adı" hint="Menüde, giriş ekranında, tarayıcı sekmesinde ve bildirimlerde görünür. Boş bırakırsanız kurulumdaki ada döner.">
            <input className="sp-input" value={name} maxLength={40} autoComplete="off" onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="Logo" hint="PNG, JPEG veya WebP; en çok 256 KB. Koyu menüde de okunan, şeffaf zeminli bir logo seçin.">
            <input className="sp-input" type="file" accept={LOGO_TYPES.join(",")} onChange={pick} />
          </Field>
          <div>
            <p className="sp-hint">Menüde böyle görünür</p>
            <div className="sp-brand-preview">
              <BrandMark src={shown} name={name.trim() || brand.name} />
              <span className="sp-nav-brand-name" translate="no">{name.trim() || brand.name}</span>
            </div>
          </div>
          <div className="sp-row">
            <Button type="submit" variant="primary" loading={busy}>
              Kaydet
            </Button>
            {shown && (
              <Button variant="ghost" disabled={busy} onClick={() => setLogo(null)}>
                Logoyu kaldır
              </Button>
            )}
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
