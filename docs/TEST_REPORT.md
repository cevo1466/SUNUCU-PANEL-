# Test raporu

Bütün testler GitHub Actions'ta, sahte verilerle çalışır. Regresyon paketleri gerçek konteyner, gerçek Nginx, DNS,
SMTP/IMAP, FTP ve veritabanı kullanır; mock yoktur.

## Önce ve sonra

| Paket | v1.0.0 geçen / kalan | `aba8f3e` geçen / kalan |
| --- | --- | --- |
| hosting | 25 / 25 | 53 / 0 |
| mail | 6 / 11 | 17 / 0 |
| ssl | 4 / 11 | 28 / 0 |
| backup | 17 / 6 | 55 / 0 |
| access | 18 / 4 | 22 / 0 |
| persistence | 18 / 0 | 18 / 0 |
| isolation, identity, offsite | yoktu | 64, 49, 45 / 0 |

Aşama 2 ve güvenlik sıkılaştırması sonrası (`e6261fc`): hosting 59, access 34, isolation 72, cron 35, monitoring 23;
diğerleri aynı. isolation'da bir denetim, komut kapalı olduğu hâlde beklenen hata metni farklı diye kaldı; test
düzeltildi. services 45 / 0 (`ed40717`).

Paketler geliştirme boyunca büyüdü; sayılar birebir aynı denetimler değildir. Aynı koşuda iki Ubuntu sürümünde
derleme, dört dağıtımda ön koşul kurulumu ve v1.0.0'dan yükseltme/geri dönüş testi de geçti (17 iş).

## Kaynak tüketimi (GitHub makinesi, boşta)

| Ölçüm | v1.0.0 | `aba8f3e` |
| --- | --- | --- |
| Boş panel | %0,22 CPU, 492 MiB | %0,20 CPU, 504 MiB |
| Bir siteli panel | %0,28 CPU, 408 MiB | %0,30 CPU, 420 MiB |
| İmaj | 1714 MiB | 1754 MiB |

Aşama 2 sonrası (`ed40717`): boş panel %0,36 CPU, 516 MiB; bir siteli panel %0,22 CPU, 428 MiB; imaj 1759 MiB.

## Uygulamalar modülü (`c6f7028`, Ubuntu 22.04 ve 24.04)

| Paket | Sonuç | İçerik |
| --- | --- | --- |
| `apps-module-test.sh` | 48 / 0 | Açma/kapama, yetki, sınırlar, konteyner, imaj, ağ, veri alanı |
| `apps-deploy-test.sh` | 49 / 0 | Next.js, statik ve Dockerfile derlemesi, bozuk derleme, geri dönüş, uygulamalar arası yalıtım |
| `apps-accept-test.sh` | 43 / 0 | Özel kabul senaryosu, panel üzerinden |

Kabul senaryosunda iki başarılı yayın, bir bilerek bozuk sürüm, bir geri dönüş ve yeni bir PHP sitesi açılırken
sürekli yoklama yapıldı (Ubuntu 24.04; 22.04'te de hata yok):

| Yoklanan | İstek | Hatalı |
| --- | --- | --- |
| Statik site (HTTPS) | 901 | 0 |
| PHP + veritabanı | 911 | 0 |
| DNS | 888 | 0 |
| SMTP / IMAP girişi | 282 / 271 | 0 |
| Uygulamanın kendisi | 687 | 0 |

İstekler 0,3-1 saniye arayladır; daha kısa bir kesinti görülmeyebilir. GitHub bildirimi testte doğru imzayla
üretildi; GitHub'ın kendisinden gelen gerçek bir bildirim denenmedi.

Bazı koşularda panel "443 dolu" diye açılamıyordu. Neden panel değil: GitHub makinelerinin bir kısmında GitHub'ın
kendi vekili 127.0.0.2:443 adresini tutuyor. Uygulama ve yükseltme testleri artık 443'ü yalnız 127.0.0.1'de açar.

### Sonraki koşular (`34e5d05`)

| Paket | Sonuç | İçerik |
| --- | --- | --- |
| Klasik hosting (12 paket) | 501 / 0 | Modül kapalıyken bütün regresyon testleri |
| `apps-store-test.sh` | 66 / 0 | WordPress, n8n, Uptime Kuma; güncelleme, yedek, şifreli dış kopyadan yeniden açma |
| `apps-stacks-test.sh` | 19 / 0 | Django, FastAPI, PHP, Laravel ve Nuxt'ın gerçek derlemesi |
| `apps-update-test.sh` | 17 / 0 | Uygulama çalışırken panel güncellemesi ve bozuk sürümden dönüş |

Panel güncellemesinde uygulama yeniden başlamadı, ama Nginx panelin içinde olduğu için siteler ve uygulama
**başarılı güncellemede 19 sn, açılmayan sürümden geri dönüşte 53 sn erişilemedi** (Ubuntu 24.04, GitHub makinesi).

İlk yayın süreleri: Django 25, FastAPI 15, PHP 126 (eklenti derlemesi), Laravel 29 (PHP katmanları hazırken),
Nuxt 46 sn. Boşta bellek: n8n 395 MiB, Uptime Kuma 115 MiB, Django 85, Laravel 47, FastAPI 38, Nuxt 25, PHP 22 MiB.

### Sonraki koşular (`7079457` → `5e4a183`)

| Paket | Sonuç | İçerik |
| --- | --- | --- |
| `plans` (`7079457`) | 43 / 0 | Hosting paketleri, müşteri kotaları, panel adı ve logosu |
| `identity` (`7079457`) | 68 / 0 | 2FA, kurtarma kodları, oturumlar, API anahtarları |
| `backup` (`7079457`) | 60 / 0 | Domain ve panel yedekleme, doğrulama, geri yükleme |
| `apps-catalog-test.sh` (`7079457`) | 30 / 0 | Gitea, Grafana, Vaultwarden |
| `mail` (`3827246`, `5e4a183`) | 22 / 0 | Dovecot yeniden yüklenmeden hesap değişikliği, aynı saniyede art arda parola değişimi |
| `apps-compose-test.sh` (`8f28531`) | 44 / 0 | Çok servisli Compose, geri dönüş sonrası aktif sürüm commit+ortam yedeği ve geri yükleme |
| `apps-database-test.sh` (`5e4a183`) | 33 / 0 | Nextcloud (MariaDB) + Ghost (MySQL 8, AppArmor altında içten temiz kapatma, güncelleme, arşivden taşıma) |
| `apps-module-test.sh` (`b6c7765`) | 63 / 0 | Rootless Docker, konteyner güncelleme/geri dönüş, salt okunur `proxy-server` sistem konteyneri + agent izolasyonu (Ubuntu 22.04 ve 24.04) |
| `apps-catalog-test.sh` (`b6c7765`) | 42 / 0 | Gitea, Grafana, Vaultwarden ve Nginx HTTP Basic Auth korumalı Prometheus |
| `host-packages` (`b6c7765`) | 4 / 0 | Debian 12/13 ve AlmaLinux 9/10 konteynerlerinde `apps-module.sh` rootless paket kurulumu ve `docker-ce` sürüm kilidi |
| `apps-multiserver-test.sh` (`14370e3`) | 30 / 0 | Uzak sunucu mTLS PKI, gerçek uzak agent bağlantısı, metrik/servis/günlük, sunucu bazlı RBAC (`viewer`/`operator`), uzak Docker ve kesinti dayanıklılığı |
| `plans` (`c96fc1f`) | 54 / 0 | Hosting paketleri, bayi rolü ve izolasyonu, yeni uygulama/CPU/RAM/müşteri kotaları, aylık trafik ölçümü, panel adı/logo ve yedekten geri yükleme |

`tests/probes/db-stop.sh` (`52164124417`, Ubuntu 22.04 ve 24.04) Ubuntu 24.04'te sunucunun `/etc/apparmor.d/usr.sbin.mysqld`
profilinin `peer="rootlesskit"` kaynağından gelen `SIGTERM`/`SIGKILL` sinyallerini engellediğini kanıtladı; MySQL 8
veritabanı konteynerleri artık `RestartPolicy: no` + Docker Exec (`mysqladmin shutdown`) ile içten temiz kapatılır.

## Zorunlu regresyon soruları

| # | Soru | Nerede sınanıyor |
| --- | --- | --- |
| 1–5, 13 | Statik, PHP, yeni site, WordPress, alt domain, dosya yöneticisi | hosting |
| 6, 11, 12 | DNS, FTP, veritabanları | hosting |
| 7, 8 | Sertifikalar ve yenileme | ssl (gerçek certbot, yerel ACME sunucusu Pebble) |
| 9, 10 | Posta gönderme/alma, webmail | mail (iki yerel domain arası) |
| 14 | Yedek ve geri yükleme | backup, offsite (gerçek S3 sunucusu: versitygw) |
| 15, 16 | Yetkiler, müşteri ayrımı | access, isolation, identity |
| 17 | Kalıcılık | persistence |
| 18, 19 | Yükseltme, geri dönüş | upgrade |
| 20 | Yeni modüller kapalıyken klasik hosting | Bütün paketler; modül hepsinde kapalıdır |

## Sınanmayanlar

- İnternetten gerçek posta alışverişi ve gerçek Let's Encrypt sertifikası.
- Gerçek Cloudflare (ziyaretçi adresi ayarı başlıklar taklit edilerek sınandı), Telegram ve HetrixTools hesapları.
- Özel GitHub deposu, GitHub'dan gelen gerçek bildirim ve Debian/AlmaLinux üzerinde Uygulamalar modülü.
