# Studio Panel v3.1.0 → v3.2.0 → v3.3.0 Kabul ve Envanter Kaydı

Bu belge, `v3.0.0` (`7e1ab8f7454a4627529d9a18d92c27ff679a0251`) tabanı üzerinde geliştirilen `v3.1.0` (Modül Merkezi), `v3.2.0` (Linux üzerinde ASP.NET Core) ve `v3.3.0` (İsteğe bağlı Windows Hosting) sürümlerinin özellik envanterini, güvenlik sınırlarını, manuel adım sınıflandırmasını, testlerini ve doğrulama kanıtlarını izler.

> Not: Gerçek Windows Server ortamında doğrulanmamış hiçbir özellik "Yeşil / Tamamlandı" olarak işaretlenmez.

## 1. Panel Geneli Manuel Adım Sınıflandırması (v3.1.0 Aşama 1.A)

| Bileşen / Ekran | Eski Davranış (`v3.0.0`) | Sınıflandırma | v3.1.0 Çözümü |
| --- | --- | --- | --- |
| Güvenlik servisi (`security-guard`, SSH / Güvenlik duvarı / Fail2ban) | `sudo bash /opt/studio-panel-installer/security-module.sh enable --fail2ban` komutu kopyalatıyordu | **Panelden güvenle yapılabilir** | `module-runner.sh` + Modül Merkezi + SSH/Güvenlik ekranlarından tek tıkla "Güvenlik servisini kur" (Fail2ban isteğe bağlı) |
| Fail2ban (`fail2ban`) | Guard kuruluysa panelden kurulabiliyordu; Guard yoksa terminal komutu istiyordu | **Panelden güvenle yapılabilir** | Bağımlılık grafiği ile `security-guard` üzerinden veya doğrudan Modül Merkezinden tek tıkla kurulum; kısmi kurulumda çalışan servisler korunur |
| ModSecurity WAF (`waf`) | `/security/waf` ekranından kuruluyordu | **Panelden güvenle yapılabilir** | Modül Merkezi ile ortak katalog ve iş izleme akışına bağlandı |
| ClamAV Zararlı yazılım tarayıcısı (`malware-scanner`) | `/security/malware` ekranından kuruluyordu | **Panelden güvenle yapılabilir** | Modül Merkezi ile ortak katalog ve iş izleme akışına bağlandı |
| Rspamd Spam filtresi (`spam-filter`) | `/mail/spam` ekranından kuruluyordu | **Panelden güvenle yapılabilir** | Modül Merkezi ile ortak katalog ve iş izleme akışına bağlandı |
| Ülke IP verisi (`geoip`) | `/security/access` içinden güncelleniyordu | **Panelden güvenle yapılabilir** | Modül Merkezinden tek tıkla kurulum/güncelleme eklendi |
| Uygulamalar modülü (`apps-runtime`) | `sudo bash apps-module.sh enable` terminal komutu istiyordu | **Panelden güvenle yapılabilir** | `module-runner.sh` + Modül Merkezi + `/apps`, `/docker`, `/store` ekranlarından tek tıkla kurulum ve ön kontrol |
| Hesap bazlı yalıtılmış uygulama ortamı (`apps-account-runtime`) | `sudo bash /opt/studio-panel-installer/apps-accounts.sh enable <id>` istiyordu | **Panelden güvenle yapılabilir** | `/apps/environments` ve Modül Merkezinden tek tıkla hesap ortamı açma/kapatma |
| WordPress görsel tarayıcı (`wp-browser`) | `/wordpress` ayarlarından kuruluyordu | **Panelden güvenle yapılabilir** | Modül Merkezine bağlandı |
| Adminer (`adminer`) | `sudo ops/scripts/install-adminer.sh` terminal komutu istiyordu | **Panelden güvenle yapılabilir** | `root.sh` dar izin listesine alınıp Modül Merkezi ve `/databases` ekranından tek tıkla kurulum eklendi |
| Web terminali (`web-terminal`) | `sudo bash security-module.sh terminal on` | **Bir defalık yönetici yetkilendirmesi gerektirir** | Bilinçli güvenlik sınırı korunur; güvenlik servisi kurulurken kendiliğinden açılmaz |
| Uzak Linux sunucu ajanı (`node-agent-install.sh`) | Yeni uzak sunucuda tek seferlik kurulum betiği | **Bir defalık yönetici yetkilendirmesi gerektirir** | Uzak makinede ilk güven ilişkisi için zorunlu |
| Disk kotaları (`fstab` / proje kotası / remount), işletim sistemi yeniden başlatma, çekirdek `--infra` konteyner güncellemesi, panel alan adı host yeniden yapılandırma | Sunucu/OS katmanı | **Sağlayıcı / işletim sistemi işlemi gerektirir** | Sessizce otomatikleştirilmez; açık açıklama ve kontrol sonucu gösterilir |
| Çekirdek servisler (Nginx, BIND, Postfix/Dovecot, MariaDB, PostgreSQL) | Konteyner çekirdeği | **Çekirdek — bağımsız kaldırma yok** | Güvenli olmayan kaldırma eylemi eklenmez |
| Windows Hosting (`windows-hosting`) | Yok | **İsteğe bağlı modül (sıfır Linux ayak izi)** | Temiz kurulum ve v3.0.0 yükseltmesinde yalnızca Modül Merkezi kataloğunda "Kurulu değil" olarak görünür; Linux'a hiçbir paket/servis/imaj indirilmez |

---

## 2. Aşama 1 — v3.1.0 | Modül Merkezi Kabul Tablosu

| Kimlik | Özellik | Ön Koşullar | UI / API / Servis Bağlantısı | Hata ve Güvenlik Durumları | Testler | Durum |
| --- | --- | --- | --- | --- | --- | --- |
| M1 | Modül Merkezi kataloğu, süzgeçler, arama, sunucu seçimi, geçmiş | Yönetici oturumu | `/tools/modules` → `GET /api/modules`, `GET /api/modules/jobs` | Müşteri/bayi/ekip üyesi/API anahtarı 403; 9 gerçek durum ayrımı | `modules-self-test.ts`, `regression/modules.sh`, `regression/ui.sh` | **Geçti (PR #22, CI 84/84)** |
| M2 | Güvenli host görev yürütücüsü (`module-runner.sh`) | Temiz kurulum veya v3.0.0 yükseltmesi (`update.sh`) | `data/state/modules/requests` → `studio-panel-modules.path` → `module-runner.sh` | Yalnız izinli katalog kimlikleri; kilit, tekil iş, çift tık koruması, zaman aşımı, yeniden başlatma toparlama, sahiplik koruma | `tests/module-runner-test.sh` | **Geçti (ubuntu-22.04 & 24.04)** |
| M3 | İmzalı manifest ve paket bütünlük doğrulaması | Ed25519 üretim genel anahtarları; depoda gizli anahtar yok | `lib/module-manifest.ts`, `ops/scripts/verify-module-manifest.py` | Bozuk SHA-256, geçersiz imza, dev anahtarı üretimde ret, eski çekirdek sürüm uyumsuzluğu | `modules-self-test.ts`, `tests/module-runner-test.sh` | **Geçti** |
| M4 | SSH / Güvenlik / Uygulamalar ekranlarından tek tıkla kurulum | Yönetici oturumu | `security/shared.tsx`, `apps/shared.tsx`, `apps/environments`, `AdminerSettings` | 503 yerine gerçek envanter durumu; bağlantı hatasında oto-yeniden kurulum yok; Fail2ban kısmi hatasında çalışan servisler korunur; duvar/terminal otomatik açılmaz | `regression/modules.sh` (29/29), `regression/security.sh`, `regression/ui.sh` | **Geçti (PR #22)** |
| M5 | "Hiç kurmadım" sıfır ayak izi kanıtı (Windows) | Temiz kurulum ve v3.0.0 yükseltmesi | Modül Merkezi kataloğu | Windows paket/servis/dinleyici/imaj/dış indirme yok; sol menüde Windows sayfası yok | `regression/modules.sh`, `upgrade (v3.0.0 → HEAD)` | **Geçti (PR #22)** |

---

## 3. Aşama 2 — v3.2.0 | Linux Üzerinde ASP.NET Core Kabul Tablosu

| Kimlik | Özellik | Ön Koşullar | UI / API / Servis Bağlantısı | Testler | Durum |
| --- | --- | --- | --- | --- | --- |
| D1 | `.csproj`/`.sln`/`.slnx`/`global.json` algılama, çok projeli seçim, Blazor WASM ayrımı, Windows-özel uyarı, güvenli ZIP açıcı | Uygulamalar modülü | `agent/dotnet.ts`, `agent/zip.ts`, `agent/detect.ts`, `/apps/new` | `agent/self-test.ts`, `tests/apps-dotnet-test.sh` | **Geçti (PR #23, CI 87/87)** |
| D2 | İzole .NET 10 LTS derleme & çalışma, Kestrel/Nginx proxy headers, HTTPS, SignalR/WebSocket, Data Protection kalıcı anahtarları | Rootless Docker | `agent/releases.ts`, `lib/runtime.ts`, `routes/apps.ts`, `diagnose/rules.ts` | `tests/apps-dotnet-test.sh` (40/40), `diagnose/self-test.ts` | **Geçti (PR #23, CI 87/87)** |
| D3 | PostgreSQL / MariaDB / uzak SQL Server bağlantısı, onaylı EF Core migration önizleme, satır içi kurulumda form koruma, geri dönüş veri koruma, Müşteri yanıtı kaldırma | Hedef DB erişimi | `routes/apps.ts`, `AppFields.tsx`, `apps/new`, `apps/[id]`, `SiteDiagnosis.tsx` | `tests/apps-dotnet-test.sh`, `regression/ui.sh`, `regression/diagnose.sh` | **Geçti (PR #23, CI 87/87)** |

---

## 4. Aşama 3 — v3.3.0 | İsteğe Bağlı Windows Hosting Kabul Tablosu

| Kimlik | Özellik | Ön Koşullar | UI / API / Servis Bağlantısı | Testler | Durum |
| --- | --- | --- | --- | --- | --- |
| W1 | İsteğe bağlı kurulum sihirbazı, tek kullanımlık eşleştirme, salt-okunur uyumluluk taraması | Yetkili Windows Server hedefi | `/tools/modules`, `/servers`, `WindowsSetupWizard`, `routes/windows.ts` | `windows-self-test.ts`, `regression/modules.sh`, `regression/ui.sh` | Geliştirildi (CI bekleniyor) |
| W2 | Dar yetkili Windows Service ajanı, mTLS + replay koruması, kurucu/kaldırıcı, sürümlü dağıtım paketi | Windows Server 2022/2025 | `windows-agent/`, `.github/workflows/release.yml` | `windows-hosting (windows-2022 real IIS & MSSQL)` | Geliştirildi (Gerçek Windows CI bekleniyor) |
| W3 | IIS site, izole App Pool + NTFS ACL ayrımı, .NET Framework 4.x (.aspx) işleme kanıtı, işleyici güvenliği, tekil havuz yenileme, geri dönüş, ayırma | Gerçek IIS hedefi | `IisService.cs`, `routes/windows.ts`, `WindowsServerWorkspace` | `windows-hosting (windows-2022 real IIS & MSSQL)` | Geliştirildi (Gerçek Windows CI bekleniyor) |
| W4 | İsteğe bağlı MSSQL bağlama, Express sınırları, non-`sa` `db_owner` kullanıcı, `.bak` + `RESTORE HEADERONLY`, farklı DB'ye gerçek geri yükleme & okuma doğrulaması | Gerçek SQL Server örneği | `MssqlService.cs`, `routes/windows.ts`, `WindowsServerWorkspace` | `windows-hosting (windows-2022 real IIS & MSSQL)` | Geliştirildi (Gerçek Windows CI bekleniyor) |
| W5 | "Hiç kurmadım" (sıfır Linux ayak izi), "Yalnız seçtiğimi kur", Studio Teşhis `web.windows_iis` | İzole Linux & Windows | `modules.ts`, `diagnose/rules.ts`, `DomainDialogs.tsx` | `regression/modules.sh`, `diagnose/self-test.ts`, `windows-2022` | Geliştirildi (CI bekleniyor) |

---

## 5. Sürüm ve Oturum İzleme

- **Taban sürüm:** `v3.0.0` (`7e1ab8f7454a4627529d9a18d92c27ff679a0251`)
- **Aşama 1 (`v3.1.0` — Modül Merkezi):** PR #22 birleştirildi (`2a27af5`), CI 84/84 yeşil, Release `v3.1.0` yayımlandı (`https://github.com/cevo1466/SUNUCU-PANEL-/releases/tag/v3.1.0`).
- **Aşama 2 (`v3.2.0` — Linux üzerinde ASP.NET Core):** PR #23 birleştirildi (`b59d475`), CI `52545776142` 87/87 yeşil (`apps-module dotnet` 40/40, `upgrade v3.1.0 → HEAD`), Release akışı `52550227768`.
- **Aşama 3 (`v3.3.0` — İsteğe Bağlı Windows Hosting):** Dal `gelistirme/v3.3.0-windows-hosting`, gerçek `windows-2022` CI işi eklendi. **Yayın kapısı notu:** GitHub deposunda üretim Ed25519 imzalama sırrı (`MODULE_SIGNING_PRIVATE_KEY`) henüz tanımlı olmadığı için geliştirici/imzasız paket üretim Latest olarak yayımlanmayacak, gerçek üretim imzalama anahtarı eklendiğinde `release.yml` ile imzalı paketler üretilip yayımlanacaktır.
