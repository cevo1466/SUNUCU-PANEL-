# Uygulama durumu

Son güncelleme: 27 Aralık 2026. Dal: `gelistirme/platform`. `main` dalına dokunulmadı.

## Biten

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

**Aşama 6 (ilk bölüm)**
- Mağaza: WordPress (klasik site), n8n, Uptime Kuma, Gitea, Grafana, Vaultwarden, Nextcloud, Ghost ve Prometheus.
  Hiçbiri kendiliğinden kurulmaz. Grafana, Vaultwarden ve Prometheus'un giriş bilgisini panel üretir ve bir kez
  gösterir; Prometheus önünde Nginx HTTP temel kimlik doğrulama ile açılır (`katalog: 42/0`, `b6c7765`). MySQL 8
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
  uygulama/bellek/işlemci/müşteri kotaları, API anahtarları (docs/API.md), panel adı ve logosu yazıldı.
- Posta: hesap değişikliği artık Dovecot'u yeniden yüklemez; aynı saniyede art arda parola değişikliği dahil `mail` paketi 22/0 geçti (`3827246`).

## Sıradaki iş

1. Aşama 8 bayi giriş + disk kota 409 düzeltmesinin (`regression (plans)`) ve Aşama 4 GitHub App'in tam CI yeşilini doğrula.
2. Aşama 6 kalanı: MinIO açık kaynak deposu arşivlendiği için nesne deposu alternatifi seçimi (RustFS / Garage / VersityGW) sonrası 10. mağaza uygulamasını ekle.
3. Proje sahibi kendi GitHub hesabında App oluşturduğunda gerçek özel depo + canlı webhook testi.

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
