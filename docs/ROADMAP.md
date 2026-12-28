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

Ayrıntı ve sınanmayanlar: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

## Sonraki adaylar

- Uygulama diskinin de çekirdekte sınırlanması (Docker veri klasörü için ayrı proje kotası).
- Uygulamalar için hesap başına ayrı sistem kullanıcısı.
- Altyapı güncellemesinde veritabanı ve postanın kapalı kaldığı sürenin kısaltılması.

Ödeme ve lisanslama bu planda yok; ayrı bir karar gerektirir.

## Kritik bağımlılıklar

- Aşama 4, Aşama 3'ün yalıtım testleri geçmeden başlamaz.
- Özel depo ve gerçek webhook testi için proje sahibinin bir GitHub App oluşturması gerekir.
- n8n lisansı ticari barındırmayı kısıtlar; mağazada uyarı gösterilir.
- MinIO'nun açık kaynak deposu arşivlendi; mağazaya eklenmeden önce alternatif seçilecek.
