# Uygulama durumu

Son güncelleme: 29 Aralık 2026. v3.0.0, `main`'in v2.2.0 (`eb4f5f6`) hâlinden geliştirildi.

## v3.0.0

| Bölüm | Kod | CI'da doğrulandı | Yalnız sahada doğrulanabilir |
| --- | --- | --- | --- |
| Şifreli güvenlik/DNSSEC/SMTP aktarım yedeği (A1), ön denetim (A3a), süreç yalıtımı (A3b), root kapısı (A3c) | Bitti | `secure-backup` (43/0), `isolation` (82/0), `root-gate` (15/0), `update-recovery-test.sh` | Gerçek VDS'te kurtarma tatbikatı |
| IPv6 ziyaretçi adresi (A2) | Bitti | `ipv6` (23/0) | Gerçek dış IPv6 trafiği ve Cloudflare |
| Servis bazlı yükseltme kesinti ölçümü (A3d) | Bitti | `upgrade` (10/10 geçiş, 0 yazma kaybı; `v2.2.0 → v3.0.0` 21,8–30,0 sn; aynı düzey 0,0 sn) | Gerçek üretim VDS'te bakım süresi |
| Çoklu PHP (8.3/8.4/8.5), ek ad, Apache `.htaccess`, WAF + ACME + ters vekil (B1–B2) | Bitti | `web-hosting` (90/0), `waf` (68/0), `ssl` | Gerçek Let's Encrypt üretim sertifikası |
| WordPress Merkezi + güvenli güncelleme/geri dönüş (C1–C2) | Bitti | `wordpress-center` (48/0), `ui` (733/0) | Gerçek eklenti/tema ekosistemi |
| Posta kuralları (Sieve), yön, teslimat izi, Autoconfig/Autodiscover, SMTP aktarımı, IMAP taşıma (D1–D5) | Bitti | `mail-rules` (57/0), `mail-import` (31/0), `ui` | Gerçek M365/Google MX, gerçek Outlook Autodiscover, dış SMTP aktarım sunucusu |
| Taşıma Merkezi: 5 kaynak, ön analiz, kuyruk, önizleme, kesim, geri alma (E1–E4) | Bitti | `migration-center` (99/0), `ui` | Gerçek cPanel/Plesk/DirectAdmin sunucu yedeği |
| Artımlı yedek, parça geri yükleme, hesap yedeği, boş sunucu tatbikatı (F1–F5) | Bitti | `backup-center` (85/0), `secure-backup` (43/0), `ui` | Gerçek uzak S3/R2/B2 deposu |
| Studio Teşhis: 26 kural, kanıtlı neden, onaylı onarım, geri alma (G1–G2) | Bitti | `diagnose` (49/0), birim testi (0 kaçırılan / 0 yanlış alarm), `ui` | Gerçek internet DNS/SSL arızaları |
| Ekip üyesi, abonelik, askı, cgroup v2 ve site sınırları, ext4 + XFS çekirdek kotası (H1–H7) | Bitti | `accounts` (69/0), `members` (43/0), `site-limits` (22/0), `quota-kernel` (`ext4` + `xfs`), `ui` | Uzun süreli çok müşterili üretim yükü |
| İlk kurulum adımları, hesap raporu/CSV, isteğe bağlı lisans altyapısı (I1–I4) | Bitti | `product` (34/0), `ui` | Gerçek harici lisans sağlayıcısı |
| Dinamik liste arayüzü, TR + EN sözlük, WCAG 2.2 AA ve tasarım/hareket denetimi (J) | Bitti | `ui` (733/0: 4 rol, 7 genişlik, açık/koyu, TR/EN, axe-core), `en.ts` (0 eksik), `next build` | Farklı gerçek masaüstü/mobil cihazlar |

Ayrıntılı sonuçlar ve ölçümler: [TEST_REPORT.md](TEST_REPORT.md) ve [V3_ACCEPTANCE.md](V3_ACCEPTANCE.md).

## v2.2.0

| Bölüm | Kod | Yerelde doğrulandı | Doğrulanmayan |
| --- | --- | --- | --- |
| Web kurulumu, motor, oturum güvenliği | Bitti | Tarayıcı testleri; temiz Ubuntu 24.04 sanal makinesinde baştan sona kurulum | Gerçek VDS; Ubuntu 24.04 dışındaki sistemler |
| Başlatıcılar (`kur.sh`, `kur.ps1`) | Bitti | Linux'ta gerçek SSH ile; PowerShell 7.6 ile | Linux Mint masaüstü, Windows 10/11 |
| Terminal kurulumu | Bitti | Dört seçenek uçtan uca, adımlar taklit | Sunucuda gerçek adımlarla |
| Güvenlik duvarı, Fail2ban | Bitti | Gerçek nftables ve Fail2ban, ayrı ağ alanında | firewalld çalışan AlmaLinux/Rocky |
| WAF | Bitti | Gerçek ModSecurity ve OWASP CRS 4 | — |
| Zararlı yazılım taraması | Bitti | Gerçek ClamAV, testin kendi imzası | Resmî imzaların indirilmesi |
| SSH ekranı, web terminali | Bitti | Terminalin yetkileri sanal makinede | — |
| DNSSEC, ikincil DNS, geçmiş, şablon | Bitti | İki BIND sunucusu ve yerel üst bölge | Alan adı firmasında DS |
| Kuyruk, limit, spam, karantina, sağlık | Bitti | Gerçek Postfix, Dovecot, Rspamd | İnternet postası, gerçek kara liste sorgusu |
| IP ve ülke erişimi | Bitti | Gerçek Nginx ve nftables, testin kendi ülke verisi | DB-IP indirmesi |
| Güvenlik olayları | Bitti | On bir kaynak | Gerçek Telegram hesabı |
| Hesap başına uygulama ortamı, uygulama kotası | Bitti, varsayılan kapalı | 71 / 0, sanal makine | Gerçek VDS'te taşıma |
| Menüler (Güvenlik Merkezi, E-posta, DNS, Sunucu) | Bitti | Panelde açık, koyu ve telefon görünümü | — |

Sonuçlar ve ölçümler: [TEST_REPORT.md](TEST_REPORT.md). **v2.2.0 üretime hazır ilan edilmedi.**

### Yayından önce

1. Dal GitHub'a gönderilip bütün CI işleri yeşil olmalı (`hosting`, `offsite`, `monitoring` ve uygulama testleri yalnız orada tam koşar).
2. Boş bir VDS'te başlatıcıyla kurulum; gerçek alan adı, Let's Encrypt ve internet postası.
3. v2.1.0 kurulu bir deneme sunucusunda [MIGRATION_V2_1_TO_V2_2.md](MIGRATION_V2_1_TO_V2_2.md) adımları.

### Bilinen sınırlar

- Bağımsız kapatılamayan servisler (Nginx, PHP, veritabanları, DNS, posta, FTP) sihirbazda seçenek olarak gösterilmez.
- Güvenlik ayarları ve DNSSEC anahtarları panel yedeğine girmez ([DISASTER_RECOVERY.md](DISASTER_RECOVERY.md)).
- Ülke kuralı IPv6 ziyaretçide çalışmaz: IPv6 bağlantı panele Docker'ın iç adresiyle ulaşır.
- Uygulama ortamı kotası proje kotası olan ext4 veya XFS ister; Ubuntu bulut çekirdeğinde ek paket gerekir
  ([QUOTA_MANAGEMENT.md](QUOTA_MANAGEMENT.md)). Kota yoksa panel "Yalnız ölçülüyor" yazar.

## v2.1.0

| Problem | Kod | Nerede doğrulandı | Doğrulanmayan |
| --- | --- | --- | --- |
| 1 Yükseltme testi | Bitti | Yerel ve CI: bütün sürüm çiftleri | — |
| 2 Alan adı ayarı | Bitti | Yerel ve CI: `app-domain`; CI: `apps-accept` | — |
| 3 Redis | Bitti | Yerel: `redis` | — |
| 4 Kota | Bitti | Yerel: `quota`, ayrı çekirdekli sanal makinede `quota-kernel-test.sh` | XFS (yalnız ext4 denendi) |
| 5 Uzak yayın | Bitti | Yerel: kendi çekirdeği olan sanal makine (`node-vm-test.sh`) | İki gerçek VDS |
| 6 Müşteri uygulamaları | Bitti, varsayılan kapalı | Yerel: `tenants`, `node-vm-test.sh` | Gerçek GitHub App |
| 7 Kesintisiz güncelleme | Bitti | Yerel ve CI: `live-update-test.sh`, `update-recovery-test.sh`; CI: `apps-update` | Gerçek sunucuda süre |

Sonuçlar ve ölçümler: [TEST_REPORT.md](TEST_REPORT.md). **v2.1.0 üretime hazır ilan edilmedi**; önce aşağıdaki liste.

CI'ın tamamı yeşil (`0a69a64`, 51 / 51). Sıradaki somut iş: aşağıdaki 2. ve 3. madde.

### v2.1.0 yayından önce

1. Yayınlanacak commit'te CI'ın tamamı yeşil olmalı. systemd ve rootless Docker isteyen `apps-*` testleri yalnız orada koşar. CI
   yalnız `main`, `gelistirme/**` ve PR'larda çalışır.
2. İki gerçek VDS'te bir deneme alan adıyla [MULTI_SERVER_DEPLOYMENT.md](MULTI_SERVER_DEPLOYMENT.md) adımları.
3. v2.0.0 kurulu bir deneme sunucusunda [MIGRATION_V2_TO_V2_1.md](MIGRATION_V2_TO_V2_1.md) adımları.

### Gerçek entegrasyonların durumu

Hiçbiri gerçek hesapla denenmedi; hepsi proje sahibinin hesabını ve onayını ister.

| Entegrasyon | Şu an neyle sınanıyor |
| --- | --- |
| GitHub App, özel depo | Üretilmiş anahtar ve taklit yanıt; açık depo gerçek |
| GitHub bildirimi, otomatik yayın | Testin doğru imzayla ürettiği bildirim |
| Let's Encrypt staging | Gerçek certbot, yerel ACME sunucusu (Pebble) |
| Cloudflare | Taklit başlıklar; API çağrısı yok |
| Dış posta | İki yerel alan adı arasında gerçek SMTP/IMAP |
| Dış S3 deposu | Yerel S3 sunucusu (versitygw), gerçek şifreleme ve geri yükleme |
| İki bağımsız sunucu | Aynı makinede konteyner + sanal makine |

### Bilinen riskler

- Nginx yenilenirken, o anda açılmış ama henüz istek göndermemiş bir HTTP/2 bağlantısı kapanabilir (CI'da 875 istekte bir,
  `curl (16)`). Tarayıcılar yeniden dener. v2.0.0'da da vardır; Nginx'in kendi davranışıdır.
- Yalıtımın sınırları: [TENANT_ISOLATION.md](TENANT_ISOLATION.md#bilinen-sınırlar).

## v2.0.0'a kadar biten

**Aşama 0:** `tests/regression/` paketleri; her biri boş bir panel konteyneri açıp dışarıdan bağlanır.

**Aşama 1**
- PHP siteleri için ayrı kullanıcı ve havuz; mevcut siteler panelden tek tek geçirilir ve geri alınabilir.
- Dar root kapısı, doğru istemci adresi, sunucu uçlarında yönetici yetkisi.
- İki adımlı giriş, kurtarma kodları, oturum/cihaz listesi, işlem ve giriş geçmişi.
- Domainin tamamını geri yükleme, silinen domaini yedekten açma, panel hesaplarının yedeği.
- Şifreli S3 uyumlu dış yedek, haftalık doğrulama, kayıp sunucudan kurtarma.
- Silinen domainin DNS bölgesi ve webmail ayarı artık kaldırılıyor.
- Bilinen açığı olan bağımlılıklar yükseltildi; Redis'in yönetim komutları kapatıldı; Adminer oturumu API'ye
  doğrulatıyor; giriş sınırı IPv6'da bloğa göre sayılıyor.
- İsteğe bağlı: panel Cloudflare arkasındayken gerçek ziyaretçi adresi (`cloudflare-edge.sh`, docs/CLOUDFLARE.md).

**Aşama 2**
- Kaynak izleme sayfası: 1 saat, 24 saat, 7 gün, 30 gün.
- Panelden ayarlanan alarm eşikleri ve alarm geçmişi (Telegram bağlı olmasa da).
- Düzeltme: konteynere bellek sınırı verilmeyen kurulumlarda bellek yüzdesi hesaplanmıyor, bellek alarmı hiç
  çalmıyordu.
- Servis ve site günlükleri panelden okunur; parola ve anahtarlar gizlenir. Posta, DNS ve FTP artık boyutu sınırlı
  bir syslog'a yazar. Büyüyen günlükler 10 dakikada bir bölünür.
- Onaylı yeniden başlatma; veritabanları bilerek kapalı. DNS, posta ve FTP'yi gözetmen dakikada bir denetler.
- Zamanlanmış görevler: site kullanıcısıyla, süre/bellek/süreç sınırıyla. Yalnız izole PHP sitelerinde.
- Yeni ekranlar tasarım ve etkileşim incelemesinden geçti; bulgular uygulandı.

**Aşama 3–5**
- Uygulamalar modülü: ayrı rootless Docker, dar yetkili agent, konteyner/imaj/veri alanı/ağ ekranları, konteyner
  güncelleme ve önceki sürüme dönme, panel sistem konteynerlerini salt okunur ve korumalı gösterme (`apps: 63/0`).
- Debian 12/13 ve AlmaLinux 9/10 üzerinde `apps-module.sh` rootless paket kurulumu ve sürüm kilidi doğrulandı (4/4).
- GitHub deposundan yayınlama, canlı günlük, sağlık kontrolü, geri dönüş, imzalı bildirimle otomatik yayın.
- En az yetkili GitHub App bağlantısı (`/apps/github`), AES-256-GCM şifreli RSA özel anahtar, RS256 JWT ile kısa
  ömürlü kurulum belirteci ve depo seçici eklendi (`github-app-self-test` geçti).
- Python, PHP, Laravel ve Nuxt tanınır. Compose projesi yazıldı; 44/44 denetim geçti (`8f28531`).
- Alan adı ve SSL mevcut sistemle bağlanır. Özel kabul senaryosu geçti (docs/TEST_REPORT.md).

**Aşama 6**
- Mağaza (10/10): WordPress (klasik site), n8n, Uptime Kuma, Gitea, Grafana, Vaultwarden, Nextcloud, Ghost,
  Prometheus ve arşivlenen MinIO yerine Apache-2.0 lisanslı S3 uyumlu nesne deposu **RustFS** (`rustfs/rustfs:1.1.0`).
  Hiçbiri kendiliğinden kurulmaz. Grafana, Vaultwarden, Prometheus ve RustFS'in giriş bilgisini panel üretir ve bir
  kez gösterir; Prometheus önünde Nginx HTTP temel kimlik doğrulama ile açılır (`katalog: 42/0`, `b6c7765`). MySQL 8
  veritabanı konteyneri Ubuntu 24.04 AppArmor altında `mysqladmin shutdown` ile içten temiz kapatılır;
  `apps-database-test.sh` (Nextcloud + Ghost) 33/0 geçti (`5e4a183`).
- Uygulama yedeği, geri yükleme, güncelleme, verisi saklanarak kaldırma.
- Uygulamalar panel arşivine ve şifreli dış depoya da yedeklenir; başka sunucuda yedekten açılır. Verisi geri
  yüklenen uygulama ilk başarılı yayına kadar yedeğini unutmaz.

**Aşama 7**
- Çoklu sunucu yönetimi: uzak sunucu ekleme/düzenleme/silme, otomatik ECDSA P-256 mTLS PKI + `Bearer` belirteci,
  kurulum betiği (`ops/scripts/node-agent-install.sh`), sunucu bazlı gerçek kaynak izleme, servisler, günlükler,
  sunucu bazlı RBAC (`viewer`/`operator`/`deployer`), uzak Docker yönetimi, uygulama hedef sunucu seçimi ve kesinti
  dayanıklılığı. `apps-multiserver-test.sh` **30/0** geçti (`14370e3`, CI işi `161339988332`).

**Aşama 8**
- Hosting paketleri, müşteri ve bayi yönetimi (kapsamlı bayi izolasyonu), disk + aylık Nginx trafik ölçümü,
  uygulama/bellek/işlemci/müşteri kotaları, API anahtarları (docs/API.md), panel adı ve logosu tamamlandı;
  `regression (plans)` **54/0** geçti (`c96fc1f`, CI işi `161343100779`).
- Posta: hesap değişikliği artık Dovecot'u yeniden yüklemez; aynı saniyede art arda parola değişikliği dahil `mail` paketi 22/0 geçti (`3827246`).

## Bilinen eksikler

- Silinen domainlerin yedeklerini silmek için ekran yok.
- Dış depo bilgileri ve entegrasyon anahtarları panel yedeğine girmez; yeniden girilmeleri gerekir.
- Zamanlanmış görevlerin kaçırdığı dakikalar sonradan çalıştırılmaz; panel yeniden başlarken süren görevin sonucu
  "yarıda kaldı" görünür.
- Görev komutundaki parametreler, çalıştığı sürece sunucudaki diğer sitelerin süreç listesinde görünebilir.
- Cloudflare gerçek adres ayarı yalnız panel adresini kapsar; webmail ve siteler kapsam dışı. Gerçek bir
  Cloudflare hesabıyla denenmedi, yalnız başlıklar taklit edilerek sınandı.
- Verisi olan uygulama, gece yedeği alınırken kısa süre durur. Modül kapalıysa uygulama yedeği atlanır.
- Var olan bir uygulama, panel arşivindeki eski bir sürümüne doğrudan döndürülemez; önce uygulama silinir.
- Django ve Laravel'de veritabanı taşıma kendiliğinden çalışmaz; başlatma komutuna elle eklenir.
- Django'nun statik dosyaları için projede WhiteNoise gibi bir paket gerekir.
