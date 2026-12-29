# v3.0.0 kabul tablosu

Yeşil: ürün yolu uçtan uca otomatik sınandı. Sarı: çalışıyor ama bir bölümü yalnız sahada doğrulanabilir ya da arayüzü sürüyor.
Kırmızı: henüz yok. Test sütunu depodaki betiği gösterir; sonuçlar GitHub Actions `results-*` çıktılarındadır.

| Kimlik | Alt özellik | v2.2.0 | Şimdi | Kod | Test | Durum |
|---|---|---|---|---|---|---|
| A1 | DNSSEC anahtarları ve güvenlik ayarlarının şifreli yedeği | Yok | age ile şifreli bölüm, kurtarma anahtarı arşiv dışında, DS denetimiyle yükleme | `ops/scripts/state-ctl.py`, `zone-ctl.py`, `lib/secure-state.ts` | `regression/secure-backup.sh`, `regression/security.sh` | Yeşil |
| A2 | IPv6 ziyaretçi adresi | Ağ geçidi görünüyordu | IPv6'lı dış ve iç ağ; yoksa adres "kesin değil" | `host-network.sh`, `deploy/container-init.sh`, `lib/client-ip.ts` | `regression/ipv6.sh` | Sarı |
| B1 | Çoklu PHP, ayar, eklenti | Tek sürüm | Site başına 8.3/8.4/8.5, ölçülen etkin değerler | `site-user.sh`, `php-ctl.py`, `lib/web-hosting.ts` | `regression/web-hosting.sh` | Yeşil |
| B2 | Ek ad, alt alan adı, yönlendirme, hata sayfası, Apache | Kısmi | Tek işlemde uygulanır, kötüleşirse geri alınır | `routes/web.ts` | `regression/web-hosting.sh`, `regression/ssl.sh` | Yeşil |
