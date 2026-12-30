# Değişiklikler

## v3.6.0

### Yenilikler
- **Katvo Marka Kimliği ve Tam White-Label Desteği:** Varsayılan ürün adı **Katvo**, teşhis modülü adı **Katvo Teşhis** oldu. Geometrik K monogramlı tam marka seti (açık/koyu/tek renk SVG, şeffaf PNG, çok boyutlu `favicon.ico`, 16–512 px simgeler, mobil uygulama simgesi, GitHub sosyal görsel, `docs/brand/BRAND.md` ve `docs/brand/katvo-brand-kit.zip`) eklendi. Yöneticiler **Panel ayarları → Ad ve logo** üzerinden panel adını, açık tema logosunu, koyu tema logosunu, giriş ekranı logosunu ve favicon'u kaydetmeden önce canlı önizleme ile yönetebilir veya tek tıkla varsayılan markaya dönebilir. Mevcut özel markalı kurulumlar (ör. `Eko Panel`) ve özel logolar yükseltmede aynen korunur.
- **Yenilenen Alan Adı Yönetim Ekranı (`/domains/[id]`):** Alan adı detay sayfası Plesk yoğunluğunda, 3 sütunlu profesyonel çalışma alanına kavuştu. Geniş masaüstü görünümünde sol ana menü varsayılan olarak daraltılır ve sol kenar tutamacı ile tek tıkla açılıp kapatılabilir (`studio-panel:domain-nav-open`); panelin diğer sayfalarındaki sol menü davranışı korunur.
- **Sade Üst Başlık ve Yatay Sekme Şeridi:** Üst bölümde `Ana sayfa › Alan adları` yolu, 30px mavi alan adı başlığı, satır içi aranabilir alan adı değiştirici, sade yayın durumu göstergesi, `⋯` eylemler menüsü ve gizlenebilir sağ sütun düğmesi bulunur. Altındaki sade çizgili sekmeler (*Genel Bakış, Barındırma ve DNS, E-posta, Başlarken, Diğer*) mevcut tüm `?tab=<araç>` derin bağlantılarını geriye dönük korur.
- **3 Sütunlu Genel Bakış ve Gerçek Site Özeti (`GET /api/domains/:id/overview`):**
  - *Sol sütun:* Güvenli 4:3 site önizleme kartı (dış servis veya güvenilmez `iframe` kullanmadan gerçek durum ve tek tıkla DNS'siz önizleme/site açma) ile bu alan adına ait gerçek disk ve aylık trafik kullanımını gösteren **İstatistikler** kutusu.
  - *Orta sütun:* **Dosyalar ve Veritabanları**, **Geliştirici Araçları** ve **Güvenlik** başlıkları altında 3 sütunlu, 42×42px çok tonlu SVG simgeli araç karoları ve canlı alt bilgiler (PHP sürümü / IIS uygulama türü, kayıt sayıları, SSL durumu). Yalnızca kullanıcının rolü, paket yetkileri, ekip üyesi kapsamı ve Linux/Windows platformu kapsamında izin verilen araçlar gösterilir.
  - *Sağ sütun:* İzinli araçlar için hızlı kısayollar ve daraltılabilir **Abonelik Bilgileri** (durum, paket adı, hesap, ince 3px disk/trafik çubukları ve tam `Kullanım ayrıntıları` penceresi).
- **Bağlantı Bilgileri Penceresi ve Alt Teknik Özet Şeridi:** Güvenli bağlantı özeti penceresi parola veya gizli anahtar göstermeden web adresi, site kökü, sunucu IP'si, FTP/FTPS ve veritabanı bağlantı noktalarını kopyalanabilir biçimde sunar. Alt teknik özet şeridi gerçek site kökünü, ilgili sunucu IP'sini (uzak veya Windows sitelerde merkezi Linux IP'sini sızdırmadan), sistem kullanıcısını / Application Pool adını ve önizleme eylemini tek satırda toplar.
- **Gerçek Duruma Dayalı Başlarken Kontrol Listesi:** Yayın, SSL, DNS kayıtları, site dosyaları ve ilk yedek durumunu alan adının gerçek kayıtlarından okuyarak tek tıkla ilgili araca yönlendirir.

### Yöneticinin bilmesi gerekenler
- `deploy/infra-level` değeri **2** olarak korundu; `v3.5.0 → v3.6.0` yükseltmesi çalışan siteleri ve veritabanlarını kesmeden uygulanır.

## v3.5.0

### Yenilikler
- **Birleşik Linux & Windows Hosting Mimarisi:** Hosting paketleri artık *Yalnızca Linux*, *Yalnızca Windows* veya *Linux ve Windows* kipinde yapılandırılabilir. Varsayılan platform, müşterinin platform seçebilme yetkisi, otomatik veya manuel sunucu ataması, izin verilen Linux/Windows sunucuları, 6 teknoloji anahtarı (*PHP, ASP.NET Core, ASP.NET Framework, Classic ASP, MySQL/MariaDB, Microsoft SQL Server*) ve Windows kaynak limitleri (`windows_max_sites`, `windows_max_mssql_dbs`, `windows_disk_mb`, `windows_memory_mb`) paket düzeyinde tanımlanır.
- **Otomatik Paket Sunucu Yetkisi ve Müşteri Bazlı Kısıtlamalar:** Yönetici bir müşteriye paket atadığında platform ve sunucu yetkileri otomatik uygulanır; her müşteri için manuel `server_permissions` tanımlamak zorunlu değildir. Gerektiğinde `customer_server_restrictions` ile müşteri bazlı özel sunucu kısıtı uygulanabilir.
- **Merkezi Sunucu Envanteri ve Akıllı Otomatik Sunucu Seçimi:** Sunucular ekranı **Linux Sunucuları** ve **Windows Sunucuları** olarak iki ayrı kategoride işletim sistemi, IP, sağlık, CPU/RAM/disk, barındırılan alan adı sayısı, kurulu modüller, kullanılabilir kapasite, bakım modu (`maintenance_mode`) ve yeni hesap kabul durumu (`accepting_accounts`) bilgilerini gösterir. Birden fazla uygun sunucu varsa kapasite oranı, CPU/RAM kullanımı ve gecikmeye göre en uygun sunucu otomatik seçilir.
- **10 Adımlı Windows Hosting Kurulum Sihirbazı:** Modül Merkezi içindeki Windows Hosting sihirbazı 10 adıma çıkarıldı: *(1) Bağlantı ve güvenli mTLS eşleştirme → (2) İşletim sistemi ve donanım uyumluluğu → (3) IIS kurulumu → (4) ASP.NET Framework → (5) ASP.NET Core Hosting Bundle → (6) İsteğe bağlı Classic ASP → (7) İsteğe bağlı Microsoft SQL Server → (8) Güvenlik ve ağ doğrulaması → (9) Servis sağlık kontrolleri → (10) Hosting paketlerine sunucu tanımlama*. Yalnız ihtiyaç duyulan bileşenler kurulur; Linux sunucusuna asla Windows paketi kurulmaz.
- **Profesyonel Platform Seçim Kartları (Müşteri Alan Adı Ekleme):** Müşteri alan adı eklerken **Linux Hosting** (PHP, WordPress, Nginx, Apache, MySQL/MariaDB) ve **Windows Hosting** (Microsoft IIS, ASP.NET Framework, ASP.NET Core, Web Forms, Classic ASP, Microsoft SQL Server) kartlarını görür. Windows seçeneği gizlenmez; kullanılamıyorsa pasif gösterilir ve gerçek nedeni açıkça belirtilir (*paket desteği yok*, *altyapı henüz hazır değil*, *bakımda*, *kapasite dolu*). Müşteriye iç sunucu ayrıntısı veya kurulum komutu gösterilmez.
- **Platforma Özel Windows Alan Adı Çalışma Alanı:** Windows alan adlarında yalnızca Windows araçları (IIS site ve Application Pool, ASP.NET/.NET çalışma zamanı, Managed Pipeline Mode, 32-bit, `web.config` XML düzenleyici, Windows dosya ve NTFS durumu, MSSQL veritabanları, HTTP/HTTPS yönlendirme, özel hata sayfaları, IIS/stdout günlükleri, SSL, DNS, yedekleme, Studio Teşhis) gösterilir; desteklenmeyen Linux (Nginx/PHP-FPM/Redis/WordPress) sekmeleri gizlenir.
- **Otomatik Windows Hosting Provisioning ve Atomik Rollback:** Windows alan adı oluşturulurken uygun sunucu otomatik seçilir; IIS sitesi, izole Application Pool, klasör ve NTFS izinleri kurulup doğrulanır. Herhangi bir aşama başarısız olursa yarım kalmış IIS sitesi, havuz, klasör, DNS veya veritabanı kaydı bırakmadan atomik geri alma uygulanır.
- **Genişletilmiş Studio Teşhis Windows Kuralları:** IIS servisi (`W3SVC`), Application Pool durumu, HTTP `500.19`, `500.30`, `500.31`, `502.5`, `503`, eksik .NET runtime, bozuk `web.config`, NTFS izin uyumsuzluğu, MSSQL bağlantı hatası, SSL binding ve ajan erişimi için kanıtlı teşhis kuralları eklendi.

### Yöneticinin bilmesi gerekenler
- `deploy/infra-level` değeri **2** olarak korundu: `v3.4.0 → v3.5.0` yükseltmesi mevcut Linux sitelerini ve veritabanlarını kesmeden uygulanır.
- Eklemeli migration (`1792200000000_unified-linux-windows-hosting.sql`) mevcut paket ve müşterilerin çalışma biçimini korur.

## v3.4.0

### Yenilikler
- **Self-Service Hosting & Müşteri Alan Adı Yönetimi:** Yönetici, alan adı atamadan müşteri hesabı oluşturabilir; yetkisi açık paketli müşteri ve bayiler giriş yaptıklarında kendi ana alan adlarını ekleyip (`max_domains` sınırı dahilinde) yönetebilir ve paket izin veriyorsa tam veri özeti ve alan adı onayıyla silebilir. Hiç alan adı olmayan yeni müşteriler için anlaşılır başlangıç ekranı ve doğrudan **Alan adı ekle** eylemi eklendi.
- **Paket Bazlı 14 Barındırma Yetkisi (`hosting_plans`):** Paket oluşturma ve düzenleme ekranına 14 izin eklendi: *Alan adı ekleme, Alan adı silme, Alt alan adı oluşturma, Alias oluşturma, DNS yönetimi, SSL yönetimi, E-posta yönetimi, FTP yönetimi, Veritabanı oluşturma, WordPress yönetimi, Yedekleme ve geri yükleme, Uygulama yayınlama, Linux hosting* ve *Windows hosting*. Geriye dönük uyumlu migration (`1792100000000_self-service-hosting.sql`) mevcut paketlerin ve müşterilerin yetkilerini bozmaz; yeni yetkiler (`allow_domain_create`, `allow_domain_delete`, `allow_windows_hosting`) mevcut paketlerde varsayılan kapalı gelir.
- **Bayi Yönetimi ve Paylaşılan Üst Hesap Limitleri:** Bayiler kendi müşterilerini açabilir, paket atayabilir ve yetkisi dahilinde kendisi veya müşterisi adına alan adı ekleyebilir. Müşterinin etkin yetkisi `(müşteri paketi) ∩ (bayi paketi)` kesişimidir; bayiye tanımlı kaynak kotaları (`max_domains`, `max_subdomains`, `max_aliases`, `max_databases`, `max_mail_accounts`, `max_ftp_accounts`, `max_cron_jobs`, `disk_mb`, `apps`) bayi ve tüm müşterileri arasında aile kilidiyle (`withFamilyLock`) eşzamanlı yarışa karşı korunarak paylaşılır.
- **Güvenlik, Alan Adı Gasp Koruması ve DNS TXT Doğrulaması:** Çift yönlü `foreignParent` / `foreignChild` sahiplik kontrolü, ayrılmış ad/IP/panel hostname engeli ve yönetici tarafından açılabilen gerçek **DNS TXT alan adı sahiplik doğrulaması** (`_studiopanel-verify.<domain>`) eklendi.
- **Müşteri Bazlı Cloudflare API Anahtarı İzolasyonu:** Sunucunun global `CLOUDFLARE_API_TOKEN` anahtarı artık yalnızca yönetici tarafından kullanılır; müşteri ve bayiler **Hesap güvenliği → Cloudflare bağlantısı** üzerinden yalnızca kendi hesaplarına ait, AES-256-GCM şifreli ve opsiyonel alan adı kapsamı (`allowed_zones`) sınırlandırılmış Cloudflare API anahtarlarını ekleyip DNS eşitleme (`push-to-cloudflare` dahil) yapabilir.
- **Panel Genelinde API + Arayüz Yetki Tutarlılığı:** `GET /api/auth/me` etkin `rights` haritasını döner; sol menü, alan adı araç sekmeleri, ekleme/silme düğmeleri, alt alan adı/alias formları ve Linux/Windows barındırma seçimi API kurallarıyla birebir hizalandı. Silme onay penceresi silinecek tüm verilerin gerçek özetini (`GET /api/domains/:id/delete-preview`) gösterir. Tüm yeni mutasyonlar ve reddedilen denemeler işlem geçmişine (`audit_events`) kaydedilir.

### Yöneticinin bilmesi gerekenler
- `deploy/infra-level` değeri **2** olarak korundu: `v3.3.0 → v3.4.0` geçişi çalışan siteleri ve veritabanlarını kesmeden uygulanır.
- Mevcut paketlerde ve müşterilerde `allow_domain_create`, `allow_domain_delete` ve `allow_windows_hosting` güvenlik gereği varsayılan kapalıdır; müşterilerin kendi alan adlarını ekleyebilmesi için ilgili hosting paketinden **Alan adı ekleme** yetkisini açın.

## v3.3.0

### Yenilikler
- **İsteğe bağlı Windows Hosting modülü (sıfır Linux ayak izi):** Temiz kurulumda ve yükseltmede Windows Hosting yalnızca Modül Merkezi kataloğunda "Kurulu değil" olarak görünür; sol menüye kullanılmayan Windows sayfaları eklenmez ve Linux sunucusuna hiçbir Windows bileşeni, servisi, imajı veya paketi kurulmaz.
- **5 adımlı kurulum sihirbazı ve tek kullanımlık eşleştirme:** Merkez Linux'ta kalır. Mevcut yetkili Windows Server 2022/2025 makinesine kısa süreli, tek kullanımlık eşleştirme kodu ve görsel Windows kurucusu (`windows-agent/installer/`) ile mTLS güven ilişkisi kurulur; kalıcı Windows yönetici parolası saklanmaz.
- **Dar yetkili Windows Service ajanı (`windows-agent/StudioPanel.WindowsAgent`):** Yalnız izin listeli IIS ve MSSQL işlemlerini kabul eder; serbest kabuk/PowerShell/SQL API'si açmaz, RDP/SMB/WinRM/1433 portlarını internete açmaz. Salt okunur uyumluluk taraması, seçici bileşen kurulumu ("Yalnız seçtiğimi kur"), per-site izole Application Pool + NTFS ACL ayrımı, `.aspx`/`.asp` işleyici güvenliği, tekil havuz geri dönüşümü (`iisreset` kullanılmaz), `web.config` doğrulama, yapılandırma geri dönüşü ve açık seçimli site içe aktarma/ayırma içerir.
- **İsteğe bağlı Microsoft SQL Server yönetimi:** Mevcut yetkili örneği bağlama veya Express sürüm sınırlarını (2022: 10 GB / 2025: 50 GB, 1.410 MB tampon, 4 çekirdek) açıkça göstererek kurulum; `sa`/`sysadmin` olmadan DB bazlı `db_owner` kullanıcı, `.bak` yedeği + `RESTORE HEADERONLY` incelemesi ve **farklı veritabanına gerçek geri yükleme (`WITH MOVE`) + örnek satır okuma doğrulaması**.
- **Ortak yönetim ve Studio Teşhis:** Alan adı ekleme penceresinde `Linux Hosting / Windows Hosting (IIS)` seçimi (merkez Linux DNS ve posta MX/TXT/DKIM/DMARC kayıtlarını koruyarak), Studio Teşhis `web.windows_iis` kuralı (IIS 500.19 / 500.30 / 500.31 / 503 kanıt ayrımı) ve gerçek Windows Server 2022 GitHub Actions CI doğrulaması (`windows-hosting`).

### Yöneticinin bilmesi gerekenler
- `deploy/infra-level` değeri **2** olarak korundu; Linux hosting siteleri kesilmez.
- Üretim imzalı Windows Hosting dağıtım paketleri (`studio-panel-windows-agent-<sürüm>-win-x64.zip`, kurucu ve Ed25519 imzalı `windows-hosting-manifest.json`) için GitHub Secrets altında `MODULE_SIGNING_PRIVATE_KEY` tanımlı olmalıdır; imzalama anahtarı olmadan yayın akışı geliştirici çıktısını üretim paketi olarak yayımlamaz.

## v3.2.0

### Yenilikler
- **Linux üzerinde yerleşik ASP.NET Core yayınlama:** `Uygulamalar → Yeni uygulama → ASP.NET Core (Linux)` akışı ile GitHub deposu, kaynak ZIP paketi veya hazır `dotnet publish` paketi yüklenerek Dockerfile yazmadan ve terminal açmadan yayınlama.
- **Resmî .NET 10 LTS ve çok aşamalı güvenli derleme:** Varsayılan güvenli LTS olarak `.NET 10.0` (`mcr.microsoft.com/dotnet/sdk:10.0` yalnız derleme aşamasında, `mcr.microsoft.com/dotnet/aspnet:10.0` yetkisiz `app` kullanıcısı ile çalışma aşamasında). Kullanıcının hedef sürümü izinsiz değiştirilmez; destek dışı `net8.0`/`net9.0` sürümlerinde dürüst Microsoft destek uyarısı gösterilir.
- **Proje ve çözüm algılama:** `.csproj`, `.sln`, `.slnx`, `global.json`, proje referansları ve `Directory.Build.props` algılanır; `package.json` içeren .NET projeleri yanlışlıkla Node.js olarak açılmaz. Birden fazla web projesi olan çözümlerde proje seçici sunulur; statik Blazor WebAssembly ayrıştırılır; klasik ASP.NET Framework 4.x / Web Forms / WPF / WinForms projelerinde net açıklama ve Windows Hosting yönlendirmesi gösterilir.
- **Veri ve oturum sürekliliği:** Her ASP.NET Core uygulaması için uygulama ve hesap bazında yalıtılmış kalıcı Data Protection anahtar hacmi (`/home/app/.aspnet/DataProtection-Keys`), `ASPNETCORE_FORWARDEDHEADERS_ENABLED=true`, Nginx `X-Forwarded-Host` ve SignalR/WebSocket uzun zaman aşımı otomatik yapılandırılır.
- **Özel NuGet, test, veritabanı ve EF Core onayı:** Özel `NuGet.Config` yalnızca derleme anında BuildKit sırrı olarak bağlanır (imaja veya günlüklere yazılmaz); isteğe bağlı `dotnet test`; PostgreSQL / MariaDB / uzak yetkili SQL Server bağlantı yardımcısı; izinsiz şema değişikliği yapılmadan ayrı **EF Core önizleme, yedek ve yetkili onayı** akışı.
- **Satır içi bileşen kurulumu ve Studio Teşhis:** Uygulama çalışma ortamı eksikse `/apps/new` sayfasında form alanları korunarak tek tıkla "Gerekli bileşenleri kur"; Studio Teşhis'te ASP.NET Core (`web.dotnet`) kuralı.
- **Studio Teşhis sadeleştirmesi:** Otomatik "Müşteri yanıtı" taslağı özelliği kaldırıldı; yalnızca kanıtlı **Teknik rapor** korundu.

### Yöneticinin bilmesi gerekenler
- `deploy/infra-level` değeri **2** olarak korundu: `v3.1.0 → v3.2.0` geçişi çalışan siteleri kesmeden uygulanır.
- Windows Hosting modülü kurulmamışken tüm Linux ASP.NET Core işlevleri sıfır Windows ayak izi ile çalışır.

## v3.1.0

### Yenilikler
- **Modül Merkezi (`/tools/modules`):** Güvenlik servisi, Fail2ban, WAF, ClamAV, Rspamd, Ülke IP verisi, Uygulamalar modülü, hesap bazlı uygulama ortamları, WordPress görsel tarayıcı ve Adminer tek çatı altında; Tümü, Kurulu, Kurulabilir, Güncelleme var ve Müdahale gerekiyor süzgeçleri, arama, sunucu seçimi ve işlem geçmişi.
- **Terminal açmadan tek tıkla kurulum:** SSH güvenliği, Güvenlik duvarı, Fail2ban, Uygulamalar, Docker, Mağaza, Çalışma ortamları ve Adminer ekranlarından manuel `sudo bash` komutu kopyalamadan tek tıkla kurulum; gerçek 6 aşamalı ilerleme (`Ön kontrol → İndiriliyor → Doğrulanıyor → Kuruluyor → Sağlık kontrolü → Hazır`).
- **Gerçek envanter ve durum ayrımı:** Kurulu değil, kurulu ama durmuş, bağlantı kesildi, yetki yok, sürüm uyumsuz, kısmi kurulum, kaynak yetersiz ve bilinmiyor durumları gerçek servis envanterinden okunur; bağlantı hatasında otomatik yeniden kurulum yapılmaz.
- **Ayrılmış görev yürütücüsü (`module-runner.sh`):** `panel-updater.sh`'tan ayrı güven sınırında çalışır; temiz kurulumda ve `v3.0.0`'dan yükseltmede kendiliğinden kurulur. Kilit, tekil iş, çift tık tekilleştirmesi, zaman aşımı, yeniden başlatma sonrası toparlama, önceden kurulu paket sahipliğini koruma, geri dönüş ve Ed25519 imzalı manifest doğrulaması (`verify-module-manifest.py`) içerir.
- **Sıfır ayak izi Windows Hosting kataloğu:** Windows Hosting yalnız Modül Merkezi kataloğunda "Kurulu değil" olarak listelenir; Linux sunucusuna hiçbir Windows bileşeni kurulmaz ve sol menüye kullanılmayan sayfalar eklenmez.

### Yöneticinin bilmesi gerekenler
- `deploy/infra-level` değeri **2** olarak korundu: `v3.0.0 → v3.1.0` geçişi çalışan konteyneri ve siteleri kapatmadan (yönetim güncellemesi olarak) uygulanır.

## v3.0.0

Yükseltme rehberi: [docs/UPGRADE_TO_V3_TR.md](docs/UPGRADE_TO_V3_TR.md)

### Yenilikler
- **Studio Teşhis:** 26 kanıtlı teşhis kuralı ile bir alan adındaki DNS, SSL, Nginx, PHP, Apache, izin, disk, veritabanı ve posta sorunlarını kanıtıyla açıklar; onaylı onarım, sonuç ölçümü, geri alma ve müşteri yanıt taslağı sunar.
- **Çoklu PHP ve gelişmiş web barındırma:** Site başına PHP 8.3 / 8.4 / 8.5, ölçülen etkin ayarlar ve eklentiler, site kullanıcısıyla izole Apache (`.htaccess`) kipi, ek alan adları, alt alan adları, 301/302 yönlendirmeler ve özel hata sayfaları.
- **WordPress Merkezi:** Kurulu WordPress sitelerini bulma, sağlık denetimi, önce deneme kopyasında (staging) uygulanan güvenli güncelleme ve otomatik geri dönüş, eklenti/tema yönetimi ve tek tıkla giriş.
- **Gelişmiş e-posta yönetimi:** Dovecot Sieve yönlendirme/takma ad/tatil yanıtı/filtreler, yerel veya harici (Microsoft 365 / Google Workspace DNS önizlemeli) posta yönü, teslimat izi, Autoconfig/Autodiscover, TLS doğrulamalı dış SMTP aktarımı ve sürdürebilir IMAP posta taşıması.
- **Taşıma Merkezi:** cPanel, Plesk, DirectAdmin, Studio Panel ve dosya+SQL yedeklerinden ön analizli, önizlemeli, son fark (delta) destekli, DNS/posta kesimli ve geri alınabilir taşıma.
- **Gelişmiş yedekleme:** Artımlı yedek zinciri, site başına zamanlama ve saklama politikası, parça parça geri yükleme ve çakışma önizlemesi, tam hesap yedeği; `age` ile şifreli DNSSEC, güvenlik ve SMTP aktarım ayarları yedeği (kurtarma anahtarı arşiv dışında).
- **Hesap, ekip ve kaynak yönetimi:** Alan/alan adı bazlı yetkili ekip üyeleri, abonelik yenileme/ek süre/askı etki önizlemesi, cgroup v2 CPU/bellek/süreç/G/Ç ve bağlantı sınırları, ilk kurulum rehberi, hesap kullanım/CSV raporu ve varsayılan kapalı lisans/abonelik sağlayıcısı arayüzü.
- **Yeni arayüz ve dil desteği:** "Dinamik liste" odaklı yeni tasarım, koyu/açık tema, kurulum sihirbazı ve webmail uyumu, tam İngilizce sözlük ve otomatik tarayıcı test paketi (`tests/regression/ui.sh`).
- **Altyapı güvenliği:** Güncelleme öncesi kapsamlı denetim (`update-check.sh`), `hidepid=2` süreç yalıtımı, `/dev/kmsg` 0600, IPv6 ziyaretçi adresi desteği ve tüm root betiklerini sınayan `root-gate` kapı testi.

### Yöneticinin bilmesi gerekenler
- `deploy/infra-level` değeri **2** oldu: v2.x sürümlerinden v3.0.0'a geçişte konteyner bir kez yeniden kurulur ve kısa bakım kesintisi yaşanır. Ayrıntı: [docs/UPGRADE_TO_V3_TR.md](docs/UPGRADE_TO_V3_TR.md).
- Lisans/faturalama sağlayıcısı varsayılan olarak kapalıdır; etkinleştirilse bile çalışan siteleri ve veritabanlarını asla durdurmaz.
- Sorun giderme için yeni [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) rehberi eklendi.

## v2.2.0

### Yenilikler
- Kurulum tarayıcıdan yapılıyor: Linux ve Windows için tek komutlu başlatıcı, gereksinim ölçümü, DNS denetimi, canlı
  ilerleme, yarım kalan kurulumdan devam. Terminal (`--cli`), denetim (`--check`) ve etkileşimsiz (`--unattended`)
  kurulum aynı motoru kullanıyor.
- Güvenlik Merkezi: güvenlik duvarı (onaylanmazsa kendiliğinden geri dönen değişiklikler), Fail2ban, IP engelleme, SSH
  anahtarları ve oturumları, WAF (ModSecurity ve OWASP CRS), zararlı yazılım taraması ve karantina (ClamAV).
- E-posta: mail kuyruğu, hesap ve alan adı başına gönderim limiti, spam filtresi ve karantina (Rspamd), teslimat
  günlükleri, DNS, PTR, sertifika ve kara liste denetimi.
- DNS: DNSSEC (imzalama, DS kaydı ve üst kayıt otoritesinin denetimi), ikincil DNS ve güvenli zone aktarımı, şablonlar,
  toplu düzenleme, içe ve dışa aktarma, kayıt geçmişi ve geri alma, sunucular arası tutarlılık denetimi.
- Erişim kuralları: siteye, panele, FTP'ye ve e-postaya IP ve ülke bazlı kısıtlama. Ülke verisi: DB-IP (CC BY 4.0).
- Web terminali: varsayılan kapalı, yalnız yönetici, parola yeniden sorulur; root yetkisi ve Docker soketi yoktur.
- Güvenlik olayları: giriş, engelleme, WAF, tarama, SSH, spam, disk, SSL, DNS ve servis olayları tek listede.
- Müşteriye ayrı uygulama ortamı: kendi Linux kullanıcısı, Docker'ı, derleme önbelleği ve proje kotası açıksa çekirdeğin
  uyguladığı disk sınırı. Uygulamalar panelden taşınır ve geri alınabilir.

### Düzeltilenler
- Nginx, sitelere 1 MB'tan büyük dosya yüklenmesini engelliyordu (WordPress medya yüklemeleri dahil). Sınır artık 64 MB.
- Var olmayan adrese gelen posta artık kabul anında reddediliyor. Önceden kabul edilip gönderene iade ediliyordu; gönderen
  sahteyse sunucu üçüncü kişilere iade yollayıp kara listeye girebiliyordu.
- Sunucuda başka bir Docker projesi varken kurulan panele ulaşılamayabiliyordu; kurulum artık panelin iç ağ aralığını ayırır.
- Sunucu genelinde başka bir kullanıcının `XDG_RUNTIME_DIR` değeri tanımlıysa uygulama ortamı yeniden başlayınca açılmıyordu.

### Yöneticinin bilmesi gerekenler
- Güncelleme hiçbir yeni korumayı kendiliğinden açmaz. WAF, ClamAV ve Rspamd siz kurana kadar kaynak kullanmaz.
- Ayrı uygulama ortamı hesap hesap, sunucuda açılır; hiçbir uygulama kendiliğinden taşınmaz.
- Güvenlik duvarı, Fail2ban ve SSH ekranları için eski kurulumlarda bir kez
  `sudo bash /opt/studio-panel-installer/security-module.sh enable --fail2ban` gerekir.

## v2.1.0

Geçiş adımları: [docs/MIGRATION_V2_TO_V2_1.md](docs/MIGRATION_V2_TO_V2_1.md)

### Düzeltilenler
- Uygulamaya bağlanan alan adının PHP sürümü, proxy portu ve yayın türü artık kaybolmuyor; bağlantı kalkınca geri geliyor.
- Başarısız güncellemeden dönüş, müşterilerin PostgreSQL veritabanlarını eski yedekle değiştirmiyor.
- Uzak sunucudaki uygulama kendi alan adında ve HTTPS ile açılıyor. v2.0.0'da merkezi Nginx yerel sunucuya bakıyordu.
- Uzak sunucu kurulum betiği temiz bir sunucuda çalışıyor; uygulamaların ihtiyaç duyduğu çekirdek modülünü kendisi yükleyip
  açılışa ekliyor.
- Altyapı güncellemesi, geri dönüş için gereken kopyaları siteler açıkken alıyor; siteler daha kısa kapanıyor.
- Uzak uygulamaların dal listesi, algılaması ve yedekleri o sunucudan okunuyor; yedek kalıcı veriyi de içeriyor.
- DNS, posta veya FTP'den birinin açılamaması konteyneri yeniden başlatma döngüsüne sokmuyor.
- Konteyner dururken veritabanları ve posta düzgün kapanıyor.
- Compose uygulaması başka bir uygulamanın yerel imajını kullanamıyor.
- Sunucunun trafik ölçümü ziyaretçinin yazdığı istek satırına güvenmiyor.
- Yükseltme testi, yeni yayınlanan sürümü kendi üzerine yükseltmiyor.

### Yenilikler
- Panel güncellemesi siteleri, postayı, DNS'i, FTP'yi ve veritabanlarını kapatmıyor (v2.0.0'dan ilk geçiş hariç).
- Her siteye kendi parolalı Redis'i; ortak Redis kapatılabiliyor.
- Dosya sistemi destekliyorsa disk ve dosya sayısı sınırını çekirdek uyguluyor. Kaynak bazında kullanım, geçmiş, %80/%90
  uyarısı, aylık trafik ve aşım politikası.
- Uzak sunucu kendi Nginx'ini ve sertifikalarını taşıyor; merkezi panel kapalıyken yayın sürüyor.
- Müşteriler ve bayiler kendi uygulamalarını ve GitHub bağlantılarını yönetebiliyor. Varsayılan kapalı, paketten açılıyor.

### Yöneticinin bilmesi gerekenler
- Altyapı paketlerinin güvenlik düzeltmeleri artık ayrı kuruluyor: ayda bir `sudo bash update.sh --infra`.
- Eski ortak Redis, siz kapatana kadar çalışmaya devam ediyor.
- Disk kotasını çekirdekte uygulatmak için dosya sisteminde proje kotasını sizin açmanız gerekiyor.

## v2.0.1

Yeni açılan MySQL uygulaması kaldırılabiliyor; Docker 29.10.1 ve güncel bağımlılıklar.

## v2.0.0

Uygulamalar modülü, mağaza, çoklu sunucu, hosting paketleri ve bayiler. Ayrıntı: [docs/ROADMAP.md](docs/ROADMAP.md).

## v1.0.0

İlk sürüm: klasik hosting paneli.
