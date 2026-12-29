# Yol haritası

| Aşama | Kapsam | Durum |
| --- | --- | --- |
| 0 | Taban ölçümü, regresyon paketleri | Bitti |
| 1 | Güvenlik, kimlik, yedek | Bitti |
| 2 | Kaynak izleme, alarmlar, servis günlükleri ve işlemleri, müşteri cron'u | Bitti |
| 3 | Docker yönetimi (yalıtılmış ortam ve agent) | Bitti (konteyner güncelleme/geri dönüş, sistem konteynerleri salt okunur, Debian/AlmaLinux paket doğrulaması) |
| 4–5 | Uygulama yayınlama; Nginx, domain ve SSL bağlantısı | Bitti (Next.js, Node.js, Nuxt, statik, Python, PHP/Laravel, Dockerfile, Compose ve GitHub App bağlantısı; gerçek özel depo testi için kullanıcı hesabında App oluşturulması gerekir) |
| 6 | Uygulama mağazası | Bitti — 10/10 (WordPress, n8n, Uptime Kuma, Gitea, Grafana, Vaultwarden, Nextcloud, Ghost, Prometheus, RustFS) |
| 7 | Çoklu sunucu | Bitti (`apps-multiserver-test.sh` 30/0 geçti) |
| 8 | Paketler, kotalar, bayi, API anahtarları, özel marka | Bitti (`plans` 54/0 geçti) |

## v2.1.0 — güvenilirlik

| İş | Durum | Kalan |
| --- | --- | --- |
| Yükseltme testi | Bitti | — |
| Alan adı yayın ayarının geri gelmesi | Bitti | — |
| Site başına Redis | Bitti | Yükseltilen kurulumda ortak Redis'i yönetici kapatır |
| Disk kotası ve trafik | Bitti | Proje kotasını dosya sisteminde yönetici açar |
| Uzak sunucuda yayın | Bitti | İki gerçek VDS'te deneme |
| Müşteri uygulamaları | Bitti, varsayılan kapalı | Güvenilmeyen kod için ayrı sunucu önerilir |
| Kesintisiz panel güncellemesi | Bitti | v2.0.0'dan ilk geçiş ve altyapı güncellemesi kısa kesintilidir |

## v3.0.0 — tam hosting paneli ve Studio Teşhis

| İş | Durum | Not |
| --- | --- | --- |
| Şifreli ayar ve DNSSEC yedeği (`age`), IPv6 istemci adresi, güncelleme ön denetimi, süreç/root yalıtımı | Bitti | `state-ctl.py`, `update-check.sh`, `root-gate.sh` |
| Çoklu PHP (8.3/8.4/8.5), site bazında ayar/eklenti, Apache/httpd (`.htaccess`), ek ad, alt alan adı, yönlendirme, hata sayfaları | Bitti | `php-ctl.py`, `web-hosting.sh` |
| WordPress Merkezi: bulma, sağlık, güvenli kopyada güncelleme, geri dönüş, tek tıkla giriş, eklenti/tema | Bitti | `wp-ctl.py`, `wordpress-center.sh` |
| Posta kuralları (Sieve), harici posta yönü (M365/Google önizlemesi), teslimat izi, Autoconfig/Autodiscover, SMTP aktarımı, IMAP taşıma | Bitti | `mail-rules.py`, `imap-import.py` |
| Taşıma Merkezi (cPanel, Plesk, DirectAdmin, Studio Panel, dosya+SQL; önizleme, son fark, kesim, geri alma) | Bitti | `migrate-read.py`, `migration-center.sh` |
| Artımlı yedek zinciri, site başına plan, parça parça geri yükleme ve fark önizleme, tam hesap yedeği | Bitti | `backup-chain.ts`, `backup-center.sh` |
| Studio Teşhis: 26 kanıtlı kural, onaylı onarım, sonuç ölçümü, geri alma ve müşteri yanıt taslağı | Bitti | `diagnose.py`, `diagnose.sh` |
| Ekip üyeleri (alan/site bazlı yetki), abonelik ve askı önizlemesi, cgroup v2 ve bağlantı sınırları, ilk kurulum adımları, hesap raporu, isteğe bağlı lisans arayüzü | Bitti | `members.ts`, `subscriptions.ts`, `limits-ctl.py`, `entitlements.ts` |
| Yeni tasarım ("Dinamik liste"), açık/koyu tema, Türkçe ve İngilizce arayüz, tarayıcı test paketi (`ui.sh`) | Bitti | `apps/web`, `tests/regression/ui.sh` |

## v2.2.0 — kurulum ve güvenlik

| İş | Durum | Kalan |
| --- | --- | --- |
| Tarayıcıdan kurulum, Linux ve Windows başlatıcıları, terminal seçenekleri | Bitti | Gerçek Windows 10/11, Linux Mint masaüstü ve gerçek VDS'te deneme |
| Güvenlik Merkezi: güvenlik duvarı, Fail2ban, WAF, zararlı yazılım, SSH, web terminali, olaylar | Bitti, hepsi isteğe bağlı | ClamAV imza indirmesinin gerçek ağda denenmesi |
| DNS: DNSSEC, ikincil sunucu, şablon, geçmiş, geri alma, sağlık | Bitti | Gerçek alan adı firmasında DS kaydı |
| E-posta: kuyruk, spam, karantina, gönderim limiti, teslimat, sağlık | Bitti | İnternet postasıyla deneme |
| IP ve ülke erişim kuralları | Bitti | Ülke verisinin gerçek ağdan indirilmesi |
| Hesap başına uygulama ortamı ve uygulama disk sınırı | Kod bitti, varsayılan kapalı | Bkz. [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) |

Ayrıntı ve sınanmayanlar: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

## Sonraki adaylar

- Altyapı güncellemesinde veritabanı ve postanın kapalı kaldığı sürenin kısaltılması.
- Gerçek ödeme/faturalama sağlayıcısı entegrasyonu (v3.0.0'da yalnızca varsayılan kapalı isteğe bağlı lisans arayüzü ve test sağlayıcısı bulunur).

## Kritik bağımlılıklar

- Aşama 4, Aşama 3'ün yalıtım testleri geçmeden başlamaz.
- Özel depo ve gerçek webhook testi için proje sahibinin bir GitHub App oluşturması gerekir.
- n8n lisansı ticari barındırmayı kısıtlar; mağazada uyarı gösterilir.
- MinIO arşivlendiği için mağazada Apache-2.0 lisanslı RustFS sunulur.
