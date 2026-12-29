"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import {
  windowsApi,
  type MssqlExpressLimit,
  type WindowsCompatibilityReport,
  type WindowsServerSummary,
} from "@/lib/windows";
import { Badge, Field, Note } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/CopyButton";
import { Modal } from "@/components/ui/Modal";

interface Props {
  open: boolean;
  onClose: () => void;
  onFinished?: () => void | Promise<void>;
}

const STEPS = [
  "1. Windows Server bağlantısı",
  "2. Tek kullanımlık eşleştirme",
  "3. Uyumluluk taraması",
  "4. Kurulacak bileşenler",
  "5. Hazır",
] as const;

/**
 * 5 adımlı isteğe bağlı Windows Hosting kurulum sihirbazı.
 * - Linux sunucusuna Windows, IIS veya SQL Server kurmaz.
 * - Kalıcı Windows yönetici parolası istemez; tek kullanımlık eşleştirme kodu kullanır.
 * - Yalnızca seçilen IIS/SQL bileşenlerini etkinleştirir ("Yalnız seçtiğimi kur").
 */
export function WindowsSetupWizard({ open, onClose, onFinished }: Props) {
  const [step, setStep] = useState(0);
  const [servers, setServers] = useState<WindowsServerSummary[]>([]);
  const [limits, setLimits] = useState<Record<"2022" | "2025", MssqlExpressLimit> | null>(null);
  const [selectedServerId, setSelectedServerId] = useState<number | null>(null);

  // Adım 1-2: Yeni hedef
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("9445");
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingExpires, setPairingExpires] = useState<string | null>(null);
  const [installerPkg, setInstallerPkg] = useState<string | null>(null);

  // Adım 3: Uyumluluk taraması (salt okunur)
  const [compat, setCompat] = useState<WindowsCompatibilityReport | null>(null);

  // Adım 4: Seçici kurulum ("Yalnız seçtiğimi kur")
  const [iisStatic, setIisStatic] = useState(true);
  const [aspnetCore, setAspnetCore] = useState(false);
  const [aspnetFx4, setAspnetFx4] = useState(false);
  const [classicAsp, setClassicAsp] = useState(false);
  const [urlRewrite, setUrlRewrite] = useState(false);
  const [mssqlExpress, setMssqlExpress] = useState(false);
  const [licenseAccepted, setLicenseAccepted] = useState(false);
  const [installNote, setInstallNote] = useState<string | null>(null);
  const [restartNeeded, setRestartNeeded] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    windowsApi
      .status()
      .then((res) => {
        setServers(res.servers);
        setLimits(res.mssql_express_limits);
        const online = res.servers.filter((s) => s.status === "online");
        if (online.length === 1) {
          setSelectedServerId(online[0].id);
          setStep(2);
        } else {
          setStep(0);
        }
      })
      .catch(() => undefined);
  }, [open]);

  function errMsg(err: unknown) {
    return err instanceof ApiError ? err.message : err instanceof Error ? err.message : "İşlem tamamlanamadı.";
  }

  async function createPairing() {
    setBusy(true);
    setError(null);
    try {
      const cleanSlug =
        slug.trim().toLowerCase() ||
        name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 36);
      const res = await windowsApi.startPairing({
        name: name.trim(),
        slug: cleanSlug,
        host: host.trim(),
        port: Number(port) || 9445,
      });
      setSelectedServerId(res.server.id);
      setPairingCode(res.pairing_code);
      setPairingExpires(res.expires_at);
      setInstallerPkg(res.installer_package);
      setStep(1);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function runCompatibility() {
    if (!selectedServerId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await windowsApi.checkCompatibility(selectedServerId);
      setCompat(res.report);
      if (!res.online) {
        setError(res.error ?? "Windows sunucusuna ulaşılamadı. Ajanın kurulu ve çalışır olduğundan emin olun.");
      } else {
        setStep(2);
      }
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function applyFeatures() {
    if (!selectedServerId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await windowsApi.installFeatures(selectedServerId, {
        iis_static: iisStatic,
        aspnet_core_bundle: aspnetCore,
        aspnet_framework_4x: aspnetFx4,
        classic_asp: classicAsp,
        url_rewrite: urlRewrite,
        mssql_express: mssqlExpress,
        license_accepted: licenseAccepted,
      });
      setInstallNote(res.note);
      setRestartNeeded(res.restart_needed);
      setStep(4);
      await onFinished?.();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} wide title="Windows Hosting Kurulum Sihirbazı">
      <div className="sp-stack">
        <div className="sp-row" style={{ flexWrap: "wrap", gap: 6 }}>
          {STEPS.map((label, idx) => (
            <Badge key={label} tone={idx === step ? "info" : idx < step ? "ok" : "neutral"}>
              {label}
            </Badge>
          ))}
        </div>

        {error && (
          <div role="alert">
            <Note tone="err">{error}</Note>
          </div>
        )}

        {step === 0 && (
          <div className="sp-stack">
            <Note tone="info">
              Merkez panel Linux sunucunuzda kalır. Windows Hosting, Linux sunucusuna IIS veya SQL Server kurmaz; yetkili bir Windows Server
              2022/2025 makinesine dar yetkili ajan ile bağlanır. Mevcut Linux siteleriniz, DNS ve posta hizmetleriniz etkilenmez.
            </Note>
            {servers.length > 0 && (
              <Field label="Mevcut kayıtlı Windows hedefi seç (isteğe bağlı)">
                <select
                  className="sp-input"
                  value={selectedServerId ?? ""}
                  onChange={(e) => {
                    const id = e.target.value ? Number(e.target.value) : null;
                    setSelectedServerId(id);
                  }}
                >
                  <option value="">— Yeni Windows Server bağla —</option>
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.host}:{s.port}) — {s.status}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {selectedServerId ? (
              <div className="sp-row">
                <Button variant="primary" loading={busy} onClick={() => void runCompatibility()}>
                  Uyumluluğu kontrol et
                </Button>
                <Button variant="secondary" onClick={() => setSelectedServerId(null)}>
                  Yeni sunucu ekle
                </Button>
              </div>
            ) : (
              <>
                <div className="sp-grid-2">
                  <Field label="Sunucu adı">
                    <input className="sp-input" placeholder="win-iis-01" value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                  <Field label="Kısa ad (slug)">
                    <input className="sp-input sp-mono" placeholder="win-iis-01" value={slug} onChange={(e) => setSlug(e.target.value)} />
                  </Field>
                </div>
                <div className="sp-grid-2">
                  <Field label="Windows Server adresi (IP veya alan adı)">
                    <input className="sp-input sp-mono" placeholder="203.0.113.50" value={host} onChange={(e) => setHost(e.target.value)} />
                  </Field>
                  <Field label="Ajan mTLS portu" hint="RDP (3389), SMB (445) veya SQL (1433) internete açılmaz.">
                    <input className="sp-input sp-mono" type="number" value={port} onChange={(e) => setPort(e.target.value)} />
                  </Field>
                </div>
                <p className="sp-hint">
                  Windows Server makineniz yoksa bu adımı tamamlayamazsınız; Studio Panel otomatik sunucu satın almaz ve Windows olmadan kurulumu
                  başarılı göstermez.
                </p>
                <div className="sp-row">
                  <Button variant="primary" loading={busy} disabled={!name.trim() || !host.trim()} onClick={() => void createPairing()}>
                    Tek kullanımlık eşleştirme kodu üret
                  </Button>
                  <Button variant="secondary" onClick={onClose}>
                    Vazgeç
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="sp-stack">
            <Note tone="ok">
              Hedefe bağlı tek kullanımlık eşleştirme kodu oluşturuldu (15 dakika geçerlidir). Kalıcı Windows yönetici parolası panelde saklanmaz.
            </Note>
            <Field label="Tek kullanımlık eşleştirme kodu" hint={pairingExpires ? `Son kullanma: ${new Date(pairingExpires).toLocaleString("tr-TR")}` : undefined}>
              <div className="sp-row">
                <input className="sp-input sp-mono" readOnly value={pairingCode ?? ""} />
                {pairingCode && <CopyButton size="sm" label="Kopyala" text={pairingCode} />}
              </div>
            </Field>
            <p className="sp-hint">
              Windows Server üzerinde görsel kurulum paketini (<span className="sp-mono">{installerPkg ?? "studio-panel-windows-installer"}</span>)
              yönetici onayıyla çalıştırın ve yukarıdaki kodu girin. Hazır ajan varsa tekrar kurulum yapmaz.
            </p>
            <div className="sp-row">
              <Button variant="primary" loading={busy} onClick={() => void runCompatibility()}>
                Uyumluluğu kontrol et
              </Button>
              <Button variant="secondary" onClick={() => setStep(0)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="sp-stack">
            <Note tone="info">
              İlk tarama salt okunurdur. Sunucuda önceden kurulmuş IIS siteleri ve SQL örnekleri kullanıcı açıkça seçmeden yönetime alınmaz.
            </Note>
            {compat ? (
              <div className="sp-stack">
                <div className="sp-row" style={{ flexWrap: "wrap", gap: 8 }}>
                  <Badge tone="ok">{compat.os_caption ?? "Windows Server"}</Badge>
                  <Badge tone={compat.iis_installed ? "ok" : "warn"}>{compat.iis_installed ? "IIS kurulu" : "IIS kurulu değil"}</Badge>
                  <Badge tone={compat.port_80_free ? "ok" : "neutral"}>{compat.port_80_free ? "80 portu boş" : "80 kullanımda"}</Badge>
                  {compat.pending_reboot && <Badge tone="warn">Bekleyen yeniden başlatma var</Badge>}
                </div>
                {compat.existing_sites && compat.existing_sites.length > 0 && (
                  <p className="sp-hint">
                    Mevcut IIS siteleri (dokunulmadı): <span className="sp-mono">{compat.existing_sites.join(", ")}</span>
                  </p>
                )}
              </div>
            ) : (
              <p className="sp-hint">Hedef Windows sunucusunun donanım, IIS, port, sertifika ve .NET durumunu okumak için taramayı çalıştırın.</p>
            )}
            <div className="sp-row">
              <Button variant="secondary" loading={busy} onClick={() => void runCompatibility()}>
                Yeniden tara
              </Button>
              <Button variant="primary" disabled={!compat} onClick={() => setStep(3)}>
                Bileşen seçimine geç
              </Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="sp-stack">
            <Note tone="info">
              Yalnızca kullanacağınız bileşenleri seçin. Örneğin statik IIS sitesi için SQL Server, ASP.NET Core Hosting Bundle veya Classic ASP
              kurulmaz.
            </Note>
            <label className="sp-row">
              <input type="checkbox" checked={iisStatic} onChange={(e) => setIisStatic(e.target.checked)} />
              IIS Web Sunucusu (statik içerik, varsayılan belgeler, yönetim araçları)
            </label>
            <label className="sp-row">
              <input type="checkbox" checked={aspnetCore} onChange={(e) => setAspnetCore(e.target.checked)} />
              ASP.NET Core Hosting Bundle (ANCM V2)
            </label>
            <label className="sp-row">
              <input type="checkbox" checked={aspnetFx4} onChange={(e) => setAspnetFx4(e.target.checked)} />
              ASP.NET Framework 4.x (.aspx Web Forms / MVC 5)
            </label>
            <label className="sp-row">
              <input type="checkbox" checked={urlRewrite} onChange={(e) => setUrlRewrite(e.target.checked)} />
              IIS URL Rewrite modülü
            </label>
            <label className="sp-row">
              <input type="checkbox" checked={classicAsp} onChange={(e) => setClassicAsp(e.target.checked)} />
              Classic ASP (.asp) — isteğe bağlı, varsayılan kapalı
            </label>
            <label className="sp-row">
              <input type="checkbox" checked={mssqlExpress} onChange={(e) => setMssqlExpress(e.target.checked)} />
              Microsoft SQL Server Express (isteğe bağlı — mevcut SQL örneği bağlamak da mümkündür)
            </label>
            {mssqlExpress && limits && (
              <div className="sp-stack">
                <Note tone="warn">
                  Üretime Developer veya Evaluation sürümü kurulmaz. {limits["2022"].edition}: en çok {limits["2022"].max_db_size_gb} GB DB ·{" "}
                  {limits["2025"].edition}: en çok {limits["2025"].max_db_size_gb} GB DB · {limits["2022"].max_buffer_pool_mb} MB bellek tamponu ·{" "}
                  {limits["2022"].max_compute}.
                </Note>
                <label className="sp-row">
                  <input type="checkbox" checked={licenseAccepted} onChange={(e) => setLicenseAccepted(e.target.checked)} />
                  Microsoft SQL Server Express lisans koşullarını okudum ve kabul ediyorum
                </label>
              </div>
            )}
            <div className="sp-row">
              <Button
                variant="primary"
                loading={busy}
                disabled={mssqlExpress && !licenseAccepted}
                onClick={() => void applyFeatures()}
              >
                Seçili bileşenleri kur
              </Button>
              <Button variant="secondary" onClick={() => setStep(2)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="sp-stack">
            <Note tone="ok">{installNote ?? "Windows sunucusu hazır."}</Note>
            {restartNeeded && (
              <Note tone="warn">
                Bazı Windows bileşenleri için planlı yeniden başlatma gerekiyor. Studio Panel sunucuyu habersiz yeniden başlatmaz.
              </Note>
            )}
            <div className="sp-row">
              <Link className="sp-btn sp-btn--primary" href="/servers" onClick={onClose}>
                Windows sunucusunu yönet
              </Link>
              <Button variant="secondary" onClick={onClose}>
                Kapat
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
