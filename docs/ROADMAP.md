# Yol haritası

| Aşama | Kapsam | Durum |
| --- | --- | --- |
| 0 | Taban ölçümü, regresyon paketleri | Bitti |
| 1 | Güvenlik, kimlik, yedek | Bitti |
| 2 | Kaynak izleme, alarmlar, servis günlükleri ve işlemleri, müşteri cron'u | Bitti |
| 3 | Docker yönetimi (yalıtılmış ortam ve agent) | Çalışıyor; Compose projeleri ve Debian/AlmaLinux denemesi eksik |
| 4–5 | Uygulama yayınlama; Nginx, domain ve SSL bağlantısı | Next.js, Node.js, statik ve Dockerfile çalışıyor; Python, PHP/Laravel ve Nuxt yazıldı, testi sürüyor; Compose ve GitHub App eksik |
| 6 | Uygulama mağazası | WordPress, n8n, Uptime Kuma, Gitea, Grafana, Vaultwarden ve uygulama yedekleri yazıldı, son testi sürüyor; Nextcloud, Ghost, Prometheus ve nesne deposu eksik |
| 7 | Çoklu sunucu | Bekliyor |
| 8 | Paketler, kotalar, bayi, API anahtarları, özel marka | Bekliyor |

Ödeme ve lisanslama bu planda yok; ayrı bir karar gerektirir.

## Kritik bağımlılıklar

- Aşama 4, Aşama 3'ün yalıtım testleri geçmeden başlamaz.
- Özel depo ve gerçek webhook testi için proje sahibinin bir GitHub App oluşturması gerekir.
- n8n lisansı ticari barındırmayı kısıtlar; mağazada uyarı gösterilir.
- MinIO'nun açık kaynak deposu arşivlendi; mağazaya eklenmeden önce alternatif seçilecek.
