# Yol haritası

| Aşama | Kapsam | Durum |
| --- | --- | --- |
| 0 | Taban ölçümü, regresyon paketleri | Bitti |
| 1 | Güvenlik, kimlik, yedek | Bitti |
| 2 | Kaynak izleme, alarmlar, servis günlükleri ve işlemleri, müşteri cron'u | Bitti |
| 3 | Docker yönetimi (yalıtılmış ortam ve agent) | Bitti (konteyner güncelleme/geri dönüş, sistem konteynerleri salt okunur, Debian/AlmaLinux paket doğrulaması) |
| 4–5 | Uygulama yayınlama; Nginx, domain ve SSL bağlantısı | Bitti (Next.js, Node.js, Nuxt, statik, Python, PHP/Laravel, Dockerfile, Compose ve GitHub App bağlantısı; gerçek özel depo testi için kullanıcı hesabında App oluşturulması gerekir) |
| 6 | Uygulama mağazası | 9/10 bitti (WordPress, n8n, Uptime Kuma, Gitea, Grafana, Vaultwarden, Nextcloud, Ghost, Prometheus); yalnız nesne deposu alternatifi seçimi kaldı |
| 7 | Çoklu sunucu | Bitti (`apps-multiserver-test.sh` 30/0 geçti) |
| 8 | Paketler, kotalar, bayi, API anahtarları, özel marka | Bitti (bayi giriş + disk kota 409 düzeltmesi CI doğrulamasında) |

Ödeme ve lisanslama bu planda yok; ayrı bir karar gerektirir.

## Kritik bağımlılıklar

- Aşama 4, Aşama 3'ün yalıtım testleri geçmeden başlamaz.
- Özel depo ve gerçek webhook testi için proje sahibinin bir GitHub App oluşturması gerekir.
- n8n lisansı ticari barındırmayı kısıtlar; mağazada uyarı gösterilir.
- MinIO'nun açık kaynak deposu arşivlendi; mağazaya eklenmeden önce alternatif seçilecek.
