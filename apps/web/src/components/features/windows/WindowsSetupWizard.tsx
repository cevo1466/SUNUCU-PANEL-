"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError, type HostingPlan } from "@/lib/api";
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
  "1. Bağlantı & Eşleştirme",
  "2. Uyumluluk Kontrolü",
  "3. IIS Kurulumu",
  "4. ASP.NET Framework",
  "5. ASP.NET Core Bundle",
  "6. Classic ASP",
  "7. Microsoft SQL Server",
  "8. Güvenlik & Ağ",
  "9. Sağlık Kontrolleri",
  "10. Paketlere Tanımlama",
] as const;

/**
 * 10 adımlı isteğe bağlı Windows Hosting kurulum sihirbazı (v3.5.0).
 * - Linux sunucusuna Windows, IIS veya SQL Server kurmaz.
 * - Kalıcı Windows yönetici parolası saklamaz; tek kullanımlık mTLS eşleştirme kullanır.
 * - Yalnız yöneticinin seçtiği bileşenleri kurar; kullanılmayacak MSSQL/Classic ASP kurulmaz.
 */
export function WindowsSetupWizard({ open, onClose, onFinished }: Props) {
  const [step, setStep] = useState(0);
  const [servers, setServers] = useState<WindowsServerSummary[]>([]);
  const [plans, setPlans] = useState<HostingPlan[]>([]);
  const [limits, setLimits] = useState<Record<"2022" | "2025", MssqlExpressLimit> | null>(null);
  const [selectedServerId, setSelectedServerId] = useState<number | null>(null);

  // Adım 1: Bağlantı ve güvenli agent eşleştirme
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("9445");
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingExpires, setPairingExpires] = useState<string | null>(null);
  const [installerPkg, setInstallerPkg] = useState<string | null>(null);

  // Adım 2: İşletim sistemi & donanım uyumluluğu
  const [compat, setCompat] = useState<WindowsCompatibilityReport | null>(null);

  // Adım 3–7: Seçici bileşenler
  const [installIis, setInstallIis] = useState(true);
  const [urlRewrite, setUrlRewrite] = useState(true);
  const [installAspNetFx, setInstallAspNetFx] = useState(true);
  const [installAspNetCore, setInstallAspNetCore] = useState(true);
  const [installClassicAsp, setInstallClassicAsp] = useState(false);
  const [installMssql, setInstallMssql] = useState(false);
  const [mssqlLicenseAccepted, setMssqlLicenseAccepted] = useState(false);
  const [existingSqlInstance, setExistingSqlInstance] = useState("");

  // Adım 8–9: Kurulum, güvenlik ve sağlık sonucu
  const [installNote, setInstallNote] = useState<string | null>(null);
  const [restartNeeded, setRestartNeeded] = useState(false);
  const [healthOk, setHealthOk] = useState(false);
  const [healthDetail, setHealthDetail] = useState<string | null>(null);

  // Adım 10: Hosting paketlerine tanımlama
  const [selectedPlanIds, setSelectedPlanIds] = useState<number[]>([]);
  const [assignedDone, setAssignedDone] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setAssignedDone(false);
    Promise.all([windowsApi.status(), api.plans().catch(() => ({ plans: [] }))])
      .then(([res, planRes]) => {
        setServers(res.servers);
        setLimits(res.mssql_express_limits);
        setPlans(planRes.plans);
        const online = res.servers.filter((s) => s.status === "online");
        if (online.length === 1) {
          setSelectedServerId(online[0].id);
          setStep(1);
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
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function runCompatibility(advanceToStep?: number) {
    if (!selectedServerId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await windowsApi.checkCompatibility(selectedServerId);
      setCompat(res.report);
      if (!res.online) {
        setError(res.error ?? "Windows sunucusuna ulaşılamadı. Ajanın kurulu ve çalışır olduğundan emin olun.");
      } else if (advanceToStep !== undefined) {
        setStep(advanceToStep);
      }
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function applyFeatureStep(nextStep: number, overrides: Partial<{
    iis_static: boolean;
    aspnet_core_bundle: boolean;
    aspnet_framework_4x: boolean;
    classic_asp: boolean;
    url_rewrite: boolean;
    mssql_express: boolean;
    license_accepted: boolean;
  }> = {}) {
    if (!selectedServerId) return;
    setBusy(true);
    setError(null);
    try {
      const payload = {
        iis_static: overrides.iis_static ?? installIis,
        aspnet_core_bundle: overrides.aspnet_core_bundle ?? installAspNetCore,
        aspnet_framework_4x: overrides.aspnet_framework_4x ?? installAspNetFx,
        classic_asp: overrides.classic_asp ?? installClassicAsp,
        url_rewrite: overrides.url_rewrite ?? urlRewrite,
        mssql_express: overrides.mssql_express ?? installMssql,
        license_accepted: overrides.license_accepted ?? mssqlLicenseAccepted,
      };
      const res = await windowsApi.installFeatures(selectedServerId, payload);
      setInstallNote(res.note);
      setRestartNeeded(res.restart_needed);
      if (existingSqlInstance.trim() && nextStep === 7) {
        await windowsApi.attachMssqlInstance({
          server_id: selectedServerId,
          instance_name: existingSqlInstance.trim(),
          trust_server_certificate: false,
        });
      }
      setStep(nextStep);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function runHealthVerification() {
    if (!selectedServerId) return;
    setBusy(true);
    setError(null);
    try {
      const [testRes, compatRes] = await Promise.all([
        api.testServer(selectedServerId),
        windowsApi.checkCompatibility(selectedServerId),
      ]);
      setCompat(compatRes.report);
      const ok = testRes.ok && compatRes.online && Boolean(compatRes.report?.iis_installed);
      setHealthOk(ok);
      setHealthDetail(
        ok
          ? `Ajan çevrimiçi (${testRes.latency_ms ?? 1} ms) · IIS ${compatRes.report?.iis_running ? "çalışıyor" : "kurulu"}`
          : testRes.error ?? compatRes.error ?? "Servis doğrulaması tamamlanamadı.",
      );
      if (!ok) {
        setError(testRes.error ?? compatRes.error ?? "Servis sağlık kontrolü başarısız oldu.");
      }
    } catch (err) {
      setHealthOk(false);
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function assignToPlans() {
    if (!selectedServerId) return;
    setBusy(true);
    setError(null);
    try {
      if (selectedPlanIds.length > 0) {
        await windowsApi.assignPlans(selectedServerId, {
          plan_ids: selectedPlanIds,
          enable_windows_hosting: true,
          enable_aspnet_core: installAspNetCore,
          enable_aspnet_framework: installAspNetFx,
          enable_classic_asp: installClassicAsp,
          enable_mssql: installMssql || Boolean(existingSqlInstance.trim()),
        });
      }
      setAssignedDone(true);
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
        <div className="sp-stepper sp-stepper--compact" aria-label="Kurulum aşamaları">
          {STEPS.map((label, idx) => (
            <div
              key={label}
              className="sp-stepper-item"
              data-state={idx === step ? "active" : idx < step ? "done" : "idle"}
              title={label}
            >
              <span className="sp-stepper-num">{idx + 1}</span>
              <span className="sp-stepper-label">{label.replace(/^\d+\.\s*/, "")}</span>
            </div>
          ))}
        </div>

        {error && (
          <div role="alert">
            <Note tone="err">{error}</Note>
          </div>
        )}

        {/* Adım 1: Windows Server bağlantısı ve güvenli agent eşleştirme */}
        {step === 0 && (
          <div className="sp-stack">
            <Note tone="info">
              Windows Hosting, Linux sunucusuna Windows paketleri kurmaz; gerçek bir Windows Server 2022/2025 makinesine mTLS korumalı dar
              yetkili ajan ile bağlanır. Mevcut Linux siteleriniz etkilenmez.
            </Note>
            {servers.length > 0 && (
              <Field label="Mevcut bağlı Windows sunucusu seç (isteğe bağlı)">
                <select
                  className="sp-select"
                  value={selectedServerId ?? ""}
                  onChange={(e) => setSelectedServerId(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">— Yeni Windows Server eşleştir —</option>
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.host}:{s.port}) — {s.status}
                    </option>
                  ))}
                </select>
              </Field>
            )}

            {!selectedServerId && (
              <>
                <div className="sp-form-grid">
                  <Field label="Sunucu adı">
                    <input className="sp-input" placeholder="win-iis-01" value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                  <Field label="Kısa ad (slug)">
                    <input className="sp-input sp-mono" placeholder="win-iis-01" value={slug} onChange={(e) => setSlug(e.target.value)} />
                  </Field>
                  <Field label="Windows Server IP / adresi">
                    <input className="sp-input sp-mono" placeholder="203.0.113.50" value={host} onChange={(e) => setHost(e.target.value)} />
                  </Field>
                  <Field label="Ajan mTLS portu" hint="RDP (3389), SMB (445) veya SQL (1433) dışa açılmaz.">
                    <input className="sp-input sp-mono" type="number" value={port} onChange={(e) => setPort(e.target.value)} />
                  </Field>
                </div>
                <div className="sp-row">
                  <Button variant="primary" loading={busy} disabled={!name.trim() || !host.trim()} onClick={() => void createPairing()}>
                    Güvenli eşleştirme kodu üret
                  </Button>
                  <Button variant="secondary" onClick={onClose}>
                    Vazgeç
                  </Button>
                </div>
              </>
            )}

            {pairingCode && (
              <div className="sp-stack">
                <Note tone="ok">
                  Tek kullanımlık eşleştirme kodu üretildi (15 dakika geçerli). Kalıcı Windows yönetici parolası panelde saklanmaz.
                </Note>
                <Field label="Tek kullanımlık eşleştirme kodu" hint={pairingExpires ? `Son kullanma: ${new Date(pairingExpires).toLocaleString("tr-TR")}` : undefined}>
                  <div className="sp-row">
                    <input className="sp-input sp-mono" readOnly value={pairingCode} />
                    <CopyButton size="sm" label="Kopyala" text={pairingCode} />
                  </div>
                </Field>
                <p className="sp-hint">
                  Windows Server üzerinde <span className="sp-mono">{installerPkg ?? "studio-panel-windows-installer"}</span> paketini çalıştırıp bu
                  kodu girin, ardından uyumluluk kontrolüne geçin.
                </p>
              </div>
            )}

            {selectedServerId && (
              <div className="sp-row">
                <Button variant="primary" loading={busy} onClick={() => void runCompatibility(1)}>
                  2. Uyumluluk kontrolüne geç
                </Button>
                <Button variant="secondary" onClick={() => { setSelectedServerId(null); setPairingCode(null); }}>
                  Farklı sunucu gir
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Adım 2: İşletim sistemi ve donanım uyumluluk kontrolü */}
        {step === 1 && (
          <div className="sp-stack">
            <Note tone="info">
              Salt okunur uyumluluk taraması işletim sistemini, çekirdek/RAM/disk kaynaklarını, 80/443 portlarını ve mevcut IIS sitelerini
              değişiklik yapmadan okur.
            </Note>
            {compat ? (
              <div className="sp-stack">
                <div className="sp-row" style={{ flexWrap: "wrap", gap: 8 }}>
                  <Badge tone="ok">{compat.os_caption ?? "Windows Server"}</Badge>
                  {compat.cpu_cores && <Badge tone="neutral">{compat.cpu_cores} çekirdek</Badge>}
                  {compat.memory_total_bytes && <Badge tone="neutral">{Math.round(compat.memory_total_bytes / 1024 ** 3)} GB RAM</Badge>}
                  {compat.disk_c_free_bytes && <Badge tone="neutral">{Math.round(compat.disk_c_free_bytes / 1024 ** 3)} GB boş disk</Badge>}
                  <Badge tone={compat.iis_installed ? "ok" : "warn"}>{compat.iis_installed ? "IIS kurulu" : "IIS kurulacak"}</Badge>
                  {compat.pending_reboot && <Badge tone="warn">Bekleyen yeniden başlatma var</Badge>}
                </div>
                {compat.existing_sites && compat.existing_sites.length > 0 && (
                  <p className="sp-hint">Mevcut IIS siteleri (dokunulmadı): <span className="sp-mono">{compat.existing_sites.join(", ")}</span></p>
                )}
              </div>
            ) : (
              <p className="sp-hint">Devam etmek için hedef Windows Server uyumluluk taramasını çalıştırın.</p>
            )}
            <div className="sp-row">
              <Button variant="secondary" loading={busy} onClick={() => void runCompatibility()}>
                Uyumluluğu tara
              </Button>
              <Button variant="primary" disabled={!compat} onClick={() => setStep(2)}>
                3. IIS kurulumuna geç
              </Button>
              <Button variant="ghost" onClick={() => setStep(0)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {/* Adım 3: IIS kurulumu */}
        {step === 2 && (
          <div className="sp-stack">
            <Note tone="info">Microsoft IIS Web Sunucusu ve isteğe bağlı URL Rewrite modülü yapılandırılır.</Note>
            <label className="sp-check">
              <input type="checkbox" checked={installIis} onChange={(e) => setInstallIis(e.target.checked)} />
              <span>Microsoft IIS Web Sunucusu (statik içerik, varsayılan belgeler, HTTP günlükleri, yönetim araçları)</span>
            </label>
            <label className="sp-check">
              <input type="checkbox" checked={urlRewrite} onChange={(e) => setUrlRewrite(e.target.checked)} />
              <span>IIS URL Rewrite modülü (HTTPS yönlendirme ve SEO kuralları için önerilir)</span>
            </label>
            <div className="sp-row">
              <Button variant="primary" loading={busy} onClick={() => void applyFeatureStep(3, { iis_static: installIis, aspnet_core_bundle: false, aspnet_framework_4x: false, classic_asp: false, mssql_express: false })}>
                IIS uygula ve devam et
              </Button>
              <Button variant="secondary" onClick={() => setStep(3)}>
                Değişiklik yapmadan geç
              </Button>
              <Button variant="ghost" onClick={() => setStep(1)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {/* Adım 4: ASP.NET Framework yapılandırması */}
        {step === 3 && (
          <div className="sp-stack">
            <Note tone="info">Web Forms (.aspx) ve ASP.NET MVC 5 projeleri için .NET Framework 4.x IIS işleyicisi etkinleştirilir.</Note>
            <label className="sp-check">
              <input type="checkbox" checked={installAspNetFx} onChange={(e) => setInstallAspNetFx(e.target.checked)} />
              <span>ASP.NET Framework 4.x (Web Forms / MVC 5) bileşenini kur</span>
            </label>
            <div className="sp-row">
              <Button variant="primary" loading={busy} onClick={() => (installAspNetFx ? void applyFeatureStep(4, { iis_static: false, aspnet_framework_4x: true, aspnet_core_bundle: false, classic_asp: false, mssql_express: false }) : setStep(4))}>
                {installAspNetFx ? "ASP.NET Framework kur ve devam et" : "Kurmadan geç"}
              </Button>
              <Button variant="ghost" onClick={() => setStep(2)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {/* Adım 5: ASP.NET Core Hosting Bundle */}
        {step === 4 && (
          <div className="sp-stack">
            <Note tone="info">Modern .NET / ASP.NET Core uygulamaları için IIS AspNetCoreModuleV2 (ANCM V2) gerekir.</Note>
            <label className="sp-check">
              <input type="checkbox" checked={installAspNetCore} onChange={(e) => setInstallAspNetCore(e.target.checked)} />
              <span>ASP.NET Core Hosting Bundle desteğini etkinleştir</span>
            </label>
            <div className="sp-row">
              <Button variant="primary" loading={busy} onClick={() => (installAspNetCore ? void applyFeatureStep(5, { iis_static: false, aspnet_core_bundle: true, aspnet_framework_4x: false, classic_asp: false, mssql_express: false }) : setStep(5))}>
                {installAspNetCore ? "ASP.NET Core uygula ve devam et" : "Kurmadan geç"}
              </Button>
              <Button variant="ghost" onClick={() => setStep(3)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {/* Adım 6: İsteğe bağlı Classic ASP */}
        {step === 5 && (
          <div className="sp-stack">
            <Note tone="info">Classic ASP (.asp) varsayılan olarak kapalıdır. Yalnız eski Classic ASP siteleri barındıracaksanız kurun.</Note>
            <label className="sp-check">
              <input type="checkbox" checked={installClassicAsp} onChange={(e) => setInstallClassicAsp(e.target.checked)} />
              <span>İsteğe bağlı: Classic ASP (.asp) modülünü kur</span>
            </label>
            <div className="sp-row">
              <Button variant="primary" loading={busy} onClick={() => (installClassicAsp ? void applyFeatureStep(6, { iis_static: false, classic_asp: true, aspnet_core_bundle: false, aspnet_framework_4x: false, mssql_express: false }) : setStep(6))}>
                {installClassicAsp ? "Classic ASP kur ve devam et" : "Kurmadan geç"}
              </Button>
              <Button variant="ghost" onClick={() => setStep(4)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {/* Adım 7: İsteğe bağlı Microsoft SQL Server */}
        {step === 6 && (
          <div className="sp-stack">
            <Note tone="info">
              Microsoft SQL Server isteğe bağlıdır. İhtiyaç yoksa kurulmaz; dilerseniz sunucudaki mevcut bir SQL Server örneğini de
              bağlayabilirsiniz.
            </Note>
            <label className="sp-check">
              <input type="checkbox" checked={installMssql} onChange={(e) => setInstallMssql(e.target.checked)} />
              <span>Microsoft SQL Server Express kurulumunu etkinleştir</span>
            </label>
            {installMssql && limits && (
              <div className="sp-stack">
                <Note tone="warn">
                  Üretime Developer veya Evaluation sürümü kurulmaz. {limits["2022"].edition}: {limits["2022"].max_db_size_gb} GB DB ·{" "}
                  {limits["2025"].edition}: {limits["2025"].max_db_size_gb} GB DB · {limits["2022"].max_buffer_pool_mb} MB tampon bellek.
                </Note>
                <label className="sp-check">
                  <input type="checkbox" checked={mssqlLicenseAccepted} onChange={(e) => setMssqlLicenseAccepted(e.target.checked)} />
                  <span>Microsoft SQL Server Express lisans koşullarını okudum ve onaylıyorum</span>
                </label>
              </div>
            )}
            <Field label="Veya mevcut SQL Server örneğini bağla (isteğe bağlı)" hint="Örn. .\SQLEXPRESS veya localhost\MSSQLSERVER">
              <input
                className="sp-input sp-mono"
                placeholder=".\SQLEXPRESS"
                value={existingSqlInstance}
                onChange={(e) => setExistingSqlInstance(e.target.value)}
              />
            </Field>
            <div className="sp-row">
              <Button
                variant="primary"
                loading={busy}
                disabled={installMssql && !mssqlLicenseAccepted}
                onClick={() =>
                  installMssql || existingSqlInstance.trim()
                    ? void applyFeatureStep(7, {
                        iis_static: false,
                        aspnet_core_bundle: false,
                        aspnet_framework_4x: false,
                        classic_asp: false,
                        mssql_express: installMssql,
                        license_accepted: mssqlLicenseAccepted,
                      })
                    : setStep(7)
                }
              >
                {installMssql || existingSqlInstance.trim() ? "SQL Server uygula ve devam et" : "MSSQL kurmadan geç"}
              </Button>
              <Button variant="ghost" onClick={() => setStep(5)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {/* Adım 8: Güvenlik ve ağ yapılandırması */}
        {step === 7 && (
          <div className="sp-stack">
            <Note tone="ok">Güvenlik ve ağ denetimi: yalnızca izin listeli mTLS kanalı ve site bazlı izolasyon kullanılır.</Note>
            <ul className="sp-plain">
              <li>• Ajan kanalı: mTLS istemci sertifikası + Bearer belirteci + X-SP-Timestamp tekrar oynatma koruması.</li>
              <li>• Serbest PowerShell veya yönetici komutu çalıştırma API&apos;si kapalıdır.</li>
              <li>• Her IIS sitesi kendi ApplicationPoolIdentity hesabı ve devralması kapalı NTFS ACL ile izole edilir.</li>
              <li>• RDP (3389), SMB (445) ve SQL (1433) portlarının internete açılması gerekmez.</li>
              <li>• Port 80 durumu: <strong>{compat?.port_80_free === false ? "IIS tarafından dinleniyor / kullanımda" : "Uygun"}</strong> · Port 443: <strong>{compat?.port_443_free === false ? "Kullanımda" : "Uygun"}</strong></li>
            </ul>
            {installNote && <Note tone="info">{installNote}</Note>}
            {restartNeeded && <Note tone="warn">Bazı Windows bileşenleri için planlı yeniden başlatma gerekiyor. Panel sunucuyu habersiz yeniden başlatmaz.</Note>}
            <div className="sp-row">
              <Button variant="primary" onClick={() => { setStep(8); void runHealthVerification(); }}>
                9. Servis sağlık kontrollerini çalıştır
              </Button>
              <Button variant="ghost" onClick={() => setStep(6)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {/* Adım 9: Servis sağlık kontrolleri */}
        {step === 8 && (
          <div className="sp-stack">
            {healthOk ? (
              <Note tone="ok">{healthDetail ?? "Windows ajanı ve IIS servisleri sağlıklı."}</Note>
            ) : (
              <Note tone="warn">{healthDetail ?? "Sağlık kontrolü bekleniyor veya tamamlanamadı."}</Note>
            )}
            <div className="sp-row">
              <Button variant="secondary" loading={busy} onClick={() => void runHealthVerification()}>
                Sağlık kontrolünü yinele
              </Button>
              <Button variant="primary" onClick={() => setStep(9)}>
                10. Hosting paketlerine tanımla
              </Button>
              <Button variant="ghost" onClick={() => setStep(7)}>
                Geri
              </Button>
            </div>
          </div>
        )}

        {/* Adım 10: Hosting paketlerine sunucu tanımlama */}
        {step === 9 && (
          <div className="sp-stack">
            <Note tone="info">
              Bu Windows sunucusunu hangi hosting paketlerinde kullanıma açmak istediğinizi seçin. Seçilen paketlerde Windows Hosting yetkisi
              otomatik olarak etkinleştirilir.
            </Note>
            {plans.length === 0 ? (
              <p className="sp-hint">Henüz tanımlı hosting paketi yok; daha sonra Paketler ekranından tanımlayabilirsiniz.</p>
            ) : (
              <div className="sp-stack">
                {plans.map((p) => (
                  <label className="sp-check" key={p.id}>
                    <input
                      type="checkbox"
                      checked={selectedPlanIds.includes(p.id)}
                      onChange={(e) =>
                        setSelectedPlanIds((prev) =>
                          e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id),
                        )
                      }
                    />
                    <span>
                      <strong>{p.name}</strong>{" "}
                      <span className="sp-hint">({p.customers} müşteri · mevcut: {p.allow_windows_hosting ? "Windows açık" : "yalnız Linux"})</span>
                    </span>
                  </label>
                ))}
              </div>
            )}

            {assignedDone ? (
              <div className="sp-stack">
                <Note tone="ok">Windows sunucusu kurulumu ve paket tanımlaması tamamlandı.</Note>
                <div className="sp-row">
                  <Link className="sp-btn sp-btn--primary" href="/servers" onClick={onClose}>
                    Sunucular ekranına git
                  </Link>
                  <Button variant="secondary" onClick={onClose}>
                    Kapat
                  </Button>
                </div>
              </div>
            ) : (
              <div className="sp-row">
                <Button variant="primary" loading={busy} onClick={() => void assignToPlans()}>
                  {selectedPlanIds.length > 0 ? `${selectedPlanIds.length} pakete tanımla ve bitir` : "Paket tanımlamadan bitir"}
                </Button>
                <Button variant="ghost" onClick={() => setStep(8)}>
                  Geri
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
