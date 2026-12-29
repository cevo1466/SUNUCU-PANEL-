# v3.0.0 kabul tablosu

Yeşil: ürün yolu uçtan uca otomatik sınandı. Sarı: çalışıyor ama bir bölümü yalnız sahada doğrulanabilir ya da arayüzü sürüyor.
Kırmızı: henüz yok. Test sütunu depodaki betiği gösterir; sonuçlar GitHub Actions `results-*` çıktılarındadır.

| Kimlik | Alt özellik | v2.2.0 | Şimdi | Kod | Test | Durum |
|---|---|---|---|---|---|---|
| A1 | DNSSEC anahtarları ve güvenlik ayarlarının şifreli yedeği | Yok | age ile şifreli bölüm, kurtarma anahtarı arşiv dışında, DS denetimiyle yükleme | `ops/scripts/state-ctl.py`, `zone-ctl.py`, `lib/secure-state.ts` | `regression/secure-backup.sh`, `regression/security.sh` | Yeşil |
| A2 | IPv6 ziyaretçi adresi | Ağ geçidi görünüyordu | IPv6'lı dış ve iç ağ; yoksa adres "kesin değil" | `host-network.sh`, `deploy/container-init.sh`, `lib/client-ip.ts` | `regression/ipv6.sh` | Sarı |
| B1 | Çoklu PHP, ayar, eklenti | Tek sürüm | Site başına 8.3/8.4/8.5, ölçülen etkin değerler | `site-user.sh`, `php-ctl.py`, `lib/web-hosting.ts` | `regression/web-hosting.sh` | Yeşil |
| B2 | Ek ad, alt alan adı, yönlendirme, hata sayfası, Apache | Kısmi | Tek işlemde uygulanır, kötüleşirse geri alınır | `routes/web.ts` | `regression/web-hosting.sh`, `regression/ssl.sh` | Yeşil |
| D1 | Yönlendirme, yerel kopya, takma ad, tatil yanıtı (tarih aralığı), kişisel ve alan adı süzgeçleri | Yok | Dovecot Sieve; döngü ve gereksiz otomatik yanıt engellenir | `ops/scripts/mail-rules.py`, `routes/mail-rules.ts` | `regression/mail-rules.sh` | Sarı (arayüz sürüyor) |
| D2 | Yerel / harici posta yönü, M365 ve Google için DNS önizlemesi, SPF birleştirme | MX dışarıdaysa ileti yerel kutuya düşebiliyordu | Yön açık ayardır; harici MX'li alanın DNS'i izinsiz değişmez | `lib/mail-routing.ts` | `regression/mail-rules.sh` | Sarı (gerçek M365/Google ile denenmedi) |
| D3 | Teslimat izi, istemci ayarları, Autoconfig/Autodiscover | Kısmi | Kuyruk ve günlükten tek iz; iki otomatik ayar adresi | `mail-queue.py trace`, `routes/mail-rules.ts` | `regression/mail-rules.sh` | Sarı (gerçek Outlook ile denenmedi) |
| D4 | Kimlik doğrulamalı SMTP aktarımı | Yok | Sertifikası doğrulanmayan sunucuya parola gitmez | `routes/mail-server.ts` | `regression/mail-import.sh` | Sarı (arayüz sürüyor) |
| D5 | IMAP taşıma | Yok | TLS, sürdürme, son fark, yineleme yok; bayrak, tarih, ek ve Türkçe klasör korunur | `ops/scripts/imap-import.py` | `regression/mail-import.sh` | Sarı (arayüz sürüyor) |
