# Yol haritası

| Aşama | Kapsam | Durum |
| --- | --- | --- |
| 0 | Taban ölçümü, regresyon paketleri | Bitti |
| 1 | Güvenlik, kimlik, yedek | Bitti |
| 2 | Kaynak izleme, alarmlar, servis günlükleri ve işlemleri, müşteri cron'u | Sürüyor |
| 3 | Docker yönetimi (yalıtılmış ortam ve agent) | Bekliyor |
| 4–5 | Uygulama yayınlama; Nginx, domain ve SSL bağlantısı | Bekliyor |
| 6 | Uygulama mağazası (önce WordPress, n8n, Uptime Kuma) | Bekliyor |
| 7 | Çoklu sunucu | Bekliyor |
| 8 | Paketler, kotalar, bayi, API anahtarları, özel marka | Bekliyor |

Ödeme ve lisanslama bu planda yok; ayrı bir karar gerektirir.

## Kritik bağımlılıklar

- Aşama 4, Aşama 3'ün yalıtım testleri geçmeden başlamaz.
- Özel depo ve gerçek webhook testi için proje sahibinin bir GitHub App oluşturması gerekir.
- n8n lisansı ticari barındırmayı kısıtlar; mağazada uyarı gösterilecek.
- MinIO'nun açık kaynak deposu arşivlendi; mağazaya eklenmeden önce alternatif seçilecek.
