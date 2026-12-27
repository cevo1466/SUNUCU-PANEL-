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
