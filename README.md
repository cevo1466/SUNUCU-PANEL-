# Katvo

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/katvo-dark.svg">
  <img src="docs/brand/katvo.svg" width="228" alt="Katvo">
</picture>

Tek bir Linux VDS üzerinde web sitelerini, uygulamaları, DNS'i, e-postayı ve veritabanlarını yöneten Türkçe öncelikli hosting paneli (Türkçe ve İngilizce arayüz). Ayırt edici özelliği, bir alan adının sorununu kanıtıyla açıklayan ve onaylı onarım sunan **Katvo Teşhis**'tir. Kurulum tarayıcıdan, görsel bir sihirbazla yapılır; terminalde yalnız bir komut çalışır.

Önceki adı Studio Panel olan projenin varsayılan adı artık **Katvo**. Özel ad ve logolar korunur. Yönetici hesabınızla **Araçlar ve ayarlar → Panel ayarları → Ad ve logo** bölümünden panel adı, açık/koyu tema logosu, giriş ekranı logosu ve favicon'u canlı önizleme ile özelleştirebilirsiniz. Marka kullanım kılavuzu ve tüm logo/simge dosyaları: [BRAND.md](docs/brand/BRAND.md) · [katvo-brand-kit.zip](docs/brand/katvo-brand-kit.zip). Servis adları, kurulum dizinleri ve yedek biçimleri değişmedi.

![Kurulum sihirbazı, ilerleme ekranı](docs/images/kurulum-ilerleme.webp)

## Kurulum

Temiz bir VDS'nin IP adresi ve SSH erişimi (root veya sudo yetkili kullanıcı) yeterlidir. Desteklenen sistemler [aşağıda](#ön-koşullar). Komutlardan **birini** seçin:

**Linux Mint, Ubuntu masaüstü (kendi bilgisayarınızda):**

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/kur.sh)
```

**Windows 10/11, PowerShell (kendi bilgisayarınızda):**

```powershell
irm https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/kur.ps1 | iex
```

**Sunucuya SSH ile bağlandıysanız (sunucuda; `root` iseniz `sudo` yazmayın):**

```bash
curl -fsSL https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/bootstrap.sh | sudo bash
```

İlk iki komut sunucu adresini sorar, sisteminizin kendi `ssh` istemcisiyle bağlanır ve sihirbazı tarayıcıda açar. SSH parolanızı yalnız `ssh` sorar. Üçüncü komut, kendi bilgisayarınızda çalıştıracağınız tünel komutunu, yerel adresi ve 15 dakika geçerli kodu ekrana yazar. Sihirbaz internete açılmaz.

> Linux başlatıcısı ve sunucu komutu temiz bir Ubuntu 24.04 sanal makinesinde uçtan uca denendi. Windows başlatıcısı PowerShell 7.6 ile Linux'ta denendi; gerçek Windows 10/11 ve Linux Mint masaüstünde henüz denenmedi. Ayrıntı: [test raporu](docs/TEST_REPORT.md).

### Adım adım

| | |
| --- | --- |
| **1. Sunucu ölçülür.** İşletim sistemi, bellek, disk, portlar ve ağ sunucudan okunur. Uygun olmayan bir şey varsa nedeni yazar. | ![Sistem gereksinimleri](docs/images/kurulum-gereksinimler.webp) |
| **2. Alan adı ve DNS.** Eklemeniz gereken kayıtlar kopyalanabilir tabloda durur. Alan adınız yoksa sonra ekleyebilirsiniz. | ![Alan adı ve DNS](docs/images/kurulum-dns.webp) |
| **3. Yönetici hesabı ve profil.** İki adımlı giriş kurulumda açılabilir. | ![Kurulum profili](docs/images/kurulum-profil.webp) |
| **4. Özet.** **Kurulumu başlat**'a basana kadar sunucuda hiçbir şey değişmez. | ![Kurulum özeti](docs/images/kurulum-ozet.webp) |
| **5. Panele git.** HTTPS henüz hazır değilse panel SSH tünelinden açılır, parolanız açık ağdan geçmez. | ![Kurulum tamamlandı](docs/images/kurulum-tamam.webp) |

Koyu tema ve telefon görünümü de vardır: [koyu](docs/images/kurulum-koyu.webp), [telefon](docs/images/kurulum-mobil.webp).

Tarayıcı kapanırsa veya bağlantı koparsa kurulum sunucuda sürer; aynı komut kaldığı yeri açar. Ayrıntılar: [tarayıcıdan kurulum](docs/WEB_INSTALLER.md), [terminalden ve etkileşimsiz kurulum](docs/CLI_INSTALLER.md).

Sunucuda `curl` yoksa önce kurun: `sudo apt-get install -y curl` (AlmaLinux, Rocky: `sudo dnf install -y curl`).

### Alan adını sonradan eklemek

Alan adı olmadan e-posta teslimatı ve güvenilir SSL sertifikası kullanılamaz. O zamana kadar panele `ssh -L 8485:127.0.0.1:80 <kullanıcı>@<sunucu-ip>` tüneliyle `http://127.0.0.1:8485` adresinden girin. `panel.` ve `mail.` A kayıtlarını sunucuya yönlendirdikten sonra mevcut kurulumu ve verileri silmeden:

```bash
sudo bash /opt/studio-panel-installer/configure-domain.sh
```

Mevcut kurulumun panel adresi yanlış seçildiyse, paneli yeniden kurmadan `panel.<ana-alan-adı>` olarak değiştirmek ve sertifikayı denemek için:

```bash
sudo bash /opt/studio-panel-installer/configure-panel-host.sh
```

Panel adresi, **Domainler** ekranındaki web sitelerinden ayrıdır. O ad için ayrı bir web sitesi Nginx'te yayındaysa adres çakışır; betik bunu bildirir ve site dosyalarını silmez.

## Güncelleme

Mevcut kurulumu, domainleri ve veritabanını koruyarak yeni panel sürümüne geçirmek için:

1. Panelde yönetici hesabıyla **Sunucu → Güncellemeler** sayfasını aç (v2.1.0 ve öncesinde **Sunucu sağlığı**).
2. **Panel sürümü** kutusunda yeni sürüm görünüyorsa **Güncelle**'ye bas.

Aynı işi sunucudan yapmak için: `sudo bash /opt/studio-panel-installer/panel-updater.sh update`

Güncelle butonu olmayan eski kurulumlarda bir kez şu komutu çalıştır; sonraki güncellemeler panelden yapılır:

```bash
sudo bash -c 'cd /opt/studio-panel-installer && git pull --ff-only origin main && bash update.sh'
```

Panel güncellemesi yeni sürümü çalışan panelin yanında açar, verilerin kopyasıyla dener ve istekleri ona aktarır; siteler, posta, DNS, FTP ve veritabanları çalışmaya devam eder. Yeni sürüm denemeyi geçemezse eski panel hizmeti sürdürür. Veritabanları her güncellemeden önce yedeklenir, ama hiçbir geri dönüş müşteri verisini eski yedekle değiştirmez. **v2.x → v3.0.0** (`deploy/infra-level = 2`), **v2.0.0'dan ilk geçişte** ve Nginx, PHP, veritabanı gibi altyapı paketleri yenilenirken siteler bir kez kısa süre kapanır; panel bunu baştan söyler ([v3.0.0 yükseltme rehberi](docs/UPGRADE_TO_V3_TR.md), [güncelleme türleri](docs/UPGRADE_AND_ROLLBACK.md)). Altyapı güvenlik düzeltmeleri için ayda bir bakım saatinde `sudo bash update.sh --infra` çalıştırın. Panelden başlatılan güncellemenin ortasında sunucu kapanırsa açılışta kendiliğinden toparlanır: yeni sürüm sağlıklı açıldıysa güncelleme tamamlanır, değilse eski sürüme dönülür. `update.sh` elle çalıştırılırken kapandıysa aynı komutu yeniden çalıştır; önce toparlar, sonra günceller. Son üç güncellemenin yedeği `data/upgrade-backups` altında kalır. İşlem günlüğü: `journalctl -u studio-panel-update`.

### İsteğe bağlı geliştirme kanalı

Yalnız geliştirme dalına yazabilen kişilere sunucuda root yetkisiyle kod çalıştırma konusunda güveniyorsanız açın. Kurulum dizininde `sudo git config --local katvo.developmentUpdates true` çalıştırın. Yönetici hesabıyla **Sunucu → Güncellemeler → Şimdi denetle** üzerinden `gelistirme/katvo` dalının son commit’ini inceleyin. **GitHub’dan güncelle** ile onayladığınız commit kurulur. Dal bu sırada değişirse yeniden onay gerekir. Güncel kurulumda düğme yeniden denetim başlatır. Kurulum aynı yedekleme ve geri dönüş adımlarını kullanır. Otomatik kurulum yapılmaz.

Kapatmak için aynı dizinde `sudo git config --local katvo.developmentUpdates false` çalıştırıp yeniden denetleyin. Kararlı sürüm denetimi her iki durumda da çalışır.

### Yeni sürüm yayınlama

1. Dependabot'un ve kendi değişikliklerinin PR'larını testler geçince `main` dalına birleştir. Bu, müşterileri değiştirmez.
2. GitHub'da **Actions > Sürüm yayınla > Run workflow** ile `v1.2.0` gibi bir numara gir. Testler geçerse sürüm yayınlanır.
3. Müşteri panelleri günde bir denetler ve **Yeni sürüm var** gösterir. Kurulum yalnız yöneticinin onayıyla başlar.

Yayınlanan sürüm müşteri sunucularında root yetkisiyle çalışır. Bu yüzden GitHub hesabında iki adımlı doğrulamayı açık tut ve depoya yazma yetkisini sınırlı ver.

Depo özel tutulursa yukarıdaki kurulum komutları çalışmaz. Bu durumda yeni VDS'ye GitHub erişimi tanımlayıp depoyu `/opt/studio-panel-installer` altına klonlayın, ardından orada `sudo bash install.sh` çalıştırın.

## Ön koşullar

- Desteklenen sistemler: Ubuntu 22.04/24.04/26.04 LTS, Debian 12/13, AlmaLinux 9/10, Rocky Linux 9/10 ve CentOS Stream 9/10 (x86_64, systemd, apt-get veya dnf). En az 2 vCPU, 4 GB RAM ve 25 GB boş disk gerekir; 40 GB SSD önerilir. LXC/OpenVZ gibi Docker-in-Docker veya ayrıcalıklı konteyner çalıştırmayan sanal sunucular uygun değildir.
- `Temporary failure resolving` görülürse sunucunun DNS/ağ ayarını düzeltin; dağıtım desteği bu bağlantı hatasını gidermez. `getent hosts raw.githubusercontent.com` IP döndürmelidir.
- 21, 25, 53 TCP/UDP, 80, 443, 465, 587, 993, 995 ve 30000–30100 TCP portları VDS sağlayıcısında açık olmalı. Genel IPv4 adresi VDS ağ arayüzüne atanmış olmalıdır; DNS 53 portu yalnız bu IP üzerinde açılır, böylece yerel DNS çözücüsüyle çakışmaz.
- Alan adıyla kurulumda `panel.<ana-alan-adı>` ve `mail.<ana-alan-adı>` A kayıtlarının yeni VDS IP adresine dönmesi gerekir. Kurulum DNS hazırsa Let's Encrypt sertifikalarını otomatik ister. Panel HTTPS hazır olunca `http://<sunucu-ip>` istekleri 301 ile `https://panel.<ana-alan-adı>` adresine yönlendirilir. `https://<sunucu-ip>` için alan adı sertifikası geçerli değildir. DNS hazır değilse IP üzerinden HTTP erişimi korunur.
- DNS kayıtları kurulumdan sonra hazır olursa zamanlayıcı eksik panel ve posta sertifikalarını 15 dakikada bir tekrar dener; ardından günlük yenileme çalışır. PTR/rDNS kaydı web SSL için gerekli değildir; e-posta teslimatı için ayrı yapılandırılır.
- Sağlayıcının 25. portu kapatmadığından emin olun. PTR/rDNS, SPF, DKIM ve DMARC kayıtları e-posta teslimatı için ayrıca yapılandırılmalıdır.
- Yerel BIND DNS servisi ve yeni domainler için zone üretimi kurulur. Alan adı kayıt şirketinde NS delegasyonu ve gerekiyorsa glue kaydı ayrıca girilmelidir; ikinci NS kullanılacaksa ayrı bir DNS sunucusu gerekir.
- Bu kurulum ayrı Docker-in-Docker mimarisini kullanır ve konteyneri `privileged` açar; tıpkı incelenen canlı panel gibi. Yeni VDS yalnızca bu panele ayrılmalıdır.
- Konteynere CPU veya RAM için yapay üst sınır konmaz; VDS kaynaklarını kullanır. Host işletim sistemi ve Docker'ın kendi payı her zaman gerekir.

## Kurulan bileşenler

Next.js web ve webmail (Türkçe ve İngilizce), Fastify API, PostgreSQL 16, MariaDB, Redis, çoklu PHP-FPM (8.3, 8.4, 8.5), site bazlı isteğe bağlı Apache (`.htaccess`), Adminer, Nginx iç proxy, BIND9 yetkili DNS, Postfix, Dovecot (Sieve kuralları dahil), OpenDKIM, Pure-FTPd, Certbot, `age` şifreli ayar yedeği ve cron. Katvo Teşhis, WordPress Merkezi, Taşıma Merkezi, artımlı/parça parça yedekleme, ekip üyeleri, abonelik yönetimi ve cgroup v2 kaynak sınırları kurulumla hazır gelir. Günlük yedekleme ile haftalık geri yükleme doğrulaması **Yedekler** ekranından isteğe bağlı açılır; temiz kurulumda kapalıdır. Cloudflare, HetrixTools ve Telegram bağlantıları kullanıcı tarafından daha sonra token eklenince çalışır.

Dosya yöneticisinde `.zip`, `.tar.gz` ve `.tgz` arşivleri yüklenip bulundukları klasöre çıkartılabilir. Yedekleme her domainin dosyalarını, paneldeki domain ayarlarını, posta/FTP hesap özetlerini ve tanımlı veritabanlarının dökümlerini kapsar. Yedekler aynı VDS üzerinde tutulur; başka VDS'ye kopyalama için ayrıca uzak yedek hedefi gerekir.

Cloudflare DNS aktarımı mevcut panel kaynak koduyla birlikte gelir. Yeni sunucuda `/opt/studio-panel-installer/.env` dosyasına `CLOUDFLARE_API_TOKEN` eklendikten sonra kurulum dizininde `docker compose --env-file .env up -d` çalıştırılır. Canlı sunucudaki token ve DNS kayıtları pakete alınmaz; Cloudflare hesabında ilgili zone ve uygun DNS yetkileri gereklidir.

HetrixTools izleme için aynı `.env` dosyasına kendi hesabının `HETRIX_API_KEY` anahtarı; Telegram bildirimleri için `TELEGRAM_BOT_TOKEN` ve `TELEGRAM_CHAT_ID` eklenir. Ardından `sudo docker compose --env-file .env up -d` komutu konteyneri yeni ayarlarla açar. Anahtarlar Git deposuna yazılmaz. Panel özetindeki CPU, bellek ve disk kartları doğrudan bu VDS'yi ölçer; HetrixTools sonuçları yalnız anahtar bağlandıktan sonra ayrı bir kartta görünür.

## Modül Merkezi ve Linux üzerinde ASP.NET Core

- **Modül Merkezi (`Araçlar ve ayarlar → Modül Merkezi`):** Güvenlik servisi, Fail2ban, WAF, ClamAV, Rspamd, Ülke IP verisi, Uygulamalar modülü, hesap bazlı uygulama ortamları, WordPress görsel tarayıcı ve Adminer terminal açmadan tek tıkla kurulur. Kullanılmayan hiçbir isteğe bağlı modül varsayılan olarak kurulmaz veya kaynak tüketmez.
- **ASP.NET Core (Linux):** `Uygulamalar → Yeni uygulama → ASP.NET Core (Linux)` akışı ile GitHub deposu, kaynak ZIP veya hazır `dotnet publish` paketi doğrudan yayınlanır. Varsayılan güvenli LTS `.NET 10.0` sürümüdür; SDK yalnız derleme aşamasında bulunur, çalışma aşaması yetkisiz `app` kullanıcısıyla resmî `mcr.microsoft.com/dotnet/aspnet` imajını kullanır.
- **Oturum, vekil başlıkları ve veritabanı:** Her ASP.NET Core uygulaması için yalıtılmış kalıcı Data Protection anahtar hacmi (`/home/app/.aspnet/DataProtection-Keys`), `ASPNETCORE_FORWARDEDHEADERS_ENABLED=true`, Nginx `X-Forwarded-Host` ve SignalR/WebSocket uzun zaman aşımı otomatik tanımlanır. PostgreSQL (`Npgsql`), MariaDB (`MySqlConnector`/`Pomelo`) ve uzak yetkili SQL Server (`Microsoft.Data.SqlClient`) bağlantı dizesi şifreli ortam değişkeni olarak saklanır; EF Core şema geçişleri yayın sırasında otomatik çalıştırılmaz, ayrı önizleme, yedek ve yetkili onayı gerektirir.
- **İsteğe bağlı Windows Hosting (`v3.3.0`):** Windows kullanmayan kullanıcıların Linux sunucusunda hiçbir Windows bileşeni kurulmaz ve sol menüde kullanılmayan Windows sayfası görünmez. Gerektiğinde **Modül Merkezi → Windows Hosting → Kur** sihirbazıyla yetkili bir Windows Server 2022/2025 makinesi tek kullanımlık eşleştirme kodu ve mTLS ile bağlanır. Statik IIS, ASP.NET Core Hosting Bundle, .NET Framework 4.x (`.aspx`), isteğe bağlı Classic ASP ve isteğe bağlı Microsoft SQL Server bağımsız olarak seçilir; yönetimden ayırma mevcut IIS sitelerini ve SQL verilerini silmez.
- **Self-Service Hosting ve Paket Bazlı Yetkilendirme (`v3.4.0`):** Yönetici alan adı atamadan müşteri açabilir; paketinde 14 yetki üzerinden izin verilen müşteri ve bayiler kendi ana alan adlarını (`max_domains` ve üst bayi aile kotası dahilinde) ekleyip yönetebilir ve veri özeti + alan adı onayıyla silebilir. Çift yönlü alan adı gasp koruması (`foreignParent` / `foreignChild`), isteğe bağlı zorunlu DNS TXT sahiplik doğrulaması (`_studiopanel-verify.<domain>`) ve global token'dan tamamen izole, şifreli müşteri bazlı Cloudflare API anahtarı desteği içerir.

## Güvenlik Merkezi

Aşağıdakiler isteğe bağlıdır ve hiçbiri kendiliğinden açılmaz. Güvenlik servisi, Fail2ban, WAF ve ClamAV paneldeki **Modül Merkezi** veya ilgili güvenlik ekranından tek tıkla kurulabilir; web terminali güvenlik gereği yalnızca sunucu yöneticisi tarafından açıkça etkinleştirilebilir.

| Bölüm | Ne yapar | Önce bilin |
| --- | --- | --- |
| Güvenlik duvarı | Adres engelleme, izin listesi, port kuralları, ülke kuralları | Riskli değişiklik 2 dakikada onaylanmazsa geri alınır |
| Fail2ban | SSH, posta, FTP, panel ve WordPress'te parola denemelerini engeller | Vekil adresleri engellenmez |
| WAF | ModSecurity ve OWASP kuralları, site bazında | Önce izleme kipinde açılır |
| Zararlı yazılım | ClamAV taraması ve karantina | Tarama sırasında 1,6 GB boş bellek ister; dosya silmez |
| Web terminali | Yetkisiz hesapla kısa oturum | Yalnız sunucudan açılabilir |
| Güvenlik olayları | Bütün modüllerin olayları tek listede | Telegram eşiği seçilir |

## Ücretli SSL sertifikası (CSR / CRT / CA paketi)

Panelde **Domainler → alan adı → SSL/TLS** sekmesi hem ücretsiz Let's Encrypt'i hem de ücretli CA sertifikalarını yönetir; ek kurulum gerekmez, tek komut kurulumla hazır gelir.

1. **CSR oluştur**: ortak ad, alternatif adlar, kurum bilgileri ve anahtar türü (RSA 2048/4096 veya ECDSA P-256) girilir. Özel anahtar sunucuda kalır, yalnızca CSR görünür. CSR'ı CA'nın (Sectigo, DigiCert, GlobalSign…) sipariş ekranına yapıştırın.
2. CA, doğrulamadan sonra **CRT** ve **CA paketi** (ara sertifikalar) gönderir. **Sertifikayı yükle** ile bunları yapıştırın veya dosya olarak seçin. CSR'ı panelde oluşturduysanız özel anahtar alanı boş kalır; başka yerde ürettiyseniz parolasız PEM anahtarı da yüklenir.
3. Panel kurmadan önce doğrular: sertifika süresi, alan adı kapsamı (CN/SAN), özel anahtar eşleşmesi ve zincir bütünlüğü. Eşleşmeyen veya zinciri eksik sertifika **kurulmaz**, nedeni ekranda yazılır; nginx testi başarısız olursa eski yapılandırmaya otomatik dönülür.
4. Ücretli sertifika **otomatik yenilenmez**. Bitişine 30, 14 ve 7 gün kala Telegram bildirimi gelir (Telegram bağlıysa). Yenilemek için CA'dan yeniletip yeni CSR ile aynı adımları tekrarlayın.
5. **Özel sertifikayı kaldır**: Let's Encrypt sertifikası varsa ona döner, yoksa alan adı düz HTTP'ye iner.

Sertifikalar `/etc/letsencrypt/custom/<alan-adı>/` altında (yalnızca root) tutulur ve konteyner yeniden oluşturulsa da, `update.sh` ile güncelleseniz de korunur. Güncellemede `domains.ssl_type` sütunu otomatik eklenir (veritabanı migration'ı konteyner açılışında çalışır).

## Yedek kontrolü

Yeni kurulumda otomatik yedekleme kapalıdır. Yönetici panelin **Yedekler** ekranından açtığında tüm domainler günlük 02:40 UTC'de yedeklenir, son yedekler pazar 04:20 UTC'de doğrulanır. Saat, sıklık, saklama sayısı ve artımlı yedek site başına değiştirilebilir. Neyin yedekte olup olmadığı [yedeğin kapsamı](docs/BACKUP_SCOPE.md) belgesindedir. Aynı düğmeden kapatılabilir. Ekranda her domain için **Yedek al** düğmesi de vardır; otomatik zamanlayıcıdan bağımsızdır. SSH üzerinden elle çalıştırmak için:

```bash
docker exec <konteyner-adı> su - <kullanıcı-adı> -c 'cd /var/www/vhosts/studio-panel && ops/scripts/backup-run.sh'
docker exec <konteyner-adı> su - <kullanıcı-adı> -c 'cd /var/www/vhosts/studio-panel && ops/scripts/backup-verify.sh'
```

Sonuçlar panelin Yedekler ekranında ve `data/vhosts/studio-panel/ops/backup.log` dosyasında görünür. Veritabanına ulaşılamazsa bu işler hata koduyla çıkar. Arşivleri aynı VDS dışında da saklayın; yalnızca yerel kopya VDS kaybına karşı koruma sağlamaz.

## Yönetim

```bash
docker exec -it <konteyner-adı> sh
su - <kullanıcı-adı>
cd /var/www/vhosts/studio-panel
ops/scripts/service.sh status
```

Host tarafında `cd /opt/studio-panel-installer && docker compose --env-file .env ps` servis durumunu, `docker logs --tail 100 <konteyner-adı>` ilk açılış hatalarını gösterir.

Kurulum dosyası ve veriler `/opt/studio-panel-installer` altındadır. `.env` dosyası yalnızca root tarafından okunur. Sertifikalar ve sistem servisleri `data/state`, iç Docker verisi `data/docker`, panel, site ve yerel yedekler `data/vhosts` altındadır. Bu dizinleri Git'e eklemeyin. Yedekleri sunucunun dışına da göndermek için panelde Yedekler → Dış yedek deposu bölümünü kullanın.

## Belgeler

- [Tarayıcıdan kurulum](docs/WEB_INSTALLER.md) ve [terminalden kurulum](docs/CLI_INSTALLER.md)
- [Mimari](docs/ARCHITECTURE.md)
- [Yol haritası](docs/ROADMAP.md) ve [uygulama durumu](docs/IMPLEMENTATION_STATUS.md)
- [Güvenlik](docs/SECURITY.md): [güvenlik duvarı](docs/FIREWALL.md), [Fail2ban](docs/FAIL2BAN.md), [WAF ve zararlı yazılım taraması](docs/WAF.md), [e-posta koruması](docs/MAIL_SECURITY.md), [DNSSEC ve ikincil DNS](docs/DNSSEC.md)
- [Test raporu](docs/TEST_REPORT.md)
- [v3.0.0 yükseltme rehberi](docs/UPGRADE_TO_V3_TR.md) ve [sorun giderme](docs/TROUBLESHOOTING.md)
- [v3.1.0–v3.3.0 Modül Merkezi, ASP.NET Core ve Windows Hosting kabul kaydı](docs/V3_1_TO_V3_3_ACCEPTANCE.md)
- [v3.4.0 Self-Service Hosting ve Müşteri Yönetimi kabul kaydı](docs/V3_4_ACCEPTANCE.md)
- [Güncelleme ve geri dönüş](docs/UPGRADE_AND_ROLLBACK.md), [v2.1.0'dan](docs/MIGRATION_V2_1_TO_V2_2.md) ve [v2.0.0'dan geçiş](docs/MIGRATION_V2_TO_V2_1.md), [değişiklikler](CHANGELOG.md)
- [Yedeğin kapsamı](docs/BACKUP_SCOPE.md), [Taşıma Merkezi](docs/MIGRATION_CENTER.md), [Hesaplar ve abonelikler](docs/ACCOUNTS.md), [Lisanslama](docs/LICENSING.md)
- [Disk kotası](docs/QUOTA_MANAGEMENT.md), [müşteri yalıtımı](docs/TENANT_ISOLATION.md), [uzak sunucuda yayın](docs/MULTI_SERVER_DEPLOYMENT.md)
- [Felaketten kurtarma](docs/DISASTER_RECOVERY.md) ve [API](docs/API.md)
