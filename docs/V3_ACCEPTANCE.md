# v3.0.0 kabul tablosu

Yeşil: ürün yolu uçtan uca otomatik sınandı. Sarı: çalışıyor ama bir bölümü yalnız sahada doğrulanabilir ya da arayüzü sürüyor.
Kırmızı: henüz yok. Test sütunu depodaki betiği gösterir; sonuçlar GitHub Actions `results-*` çıktılarındadır.

| Kimlik | Alt özellik | v2.2.0 | Şimdi | Kod | Test | Durum |
|---|---|---|---|---|---|---|
| A1 | DNSSEC anahtarları ve güvenlik ayarlarının şifreli yedeği | Yok | age ile şifreli bölüm, kurtarma anahtarı arşiv dışında, DS denetimiyle yükleme | `ops/scripts/state-ctl.py`, `zone-ctl.py`, `lib/secure-state.ts` | `regression/secure-backup.sh`, `regression/security.sh` | Yeşil |
| A2 | IPv6 ziyaretçi adresi | Ağ geçidi görünüyordu | IPv6'lı dış ve iç ağ; yoksa adres "kesin değil" | `host-network.sh`, `deploy/container-init.sh`, `lib/client-ip.ts` | `regression/ipv6.sh` | Sarı |
| A3a | Güncelleme öncesi denetim | Yalnız disk alanı denetleniyordu | OS, RAM, disk, inode, IPv6, şema, DB sürümü, altyapı düzeyi ve yedek yaşı; engelde değişiklik yapmadan durur | `update-check.sh`, `update.sh` | `tests/update-recovery-test.sh` (13 senaryo) | Yeşil |
| A3b | Süreç ve çekirdek günlüğü yalıtımı, setuid daraltma | Siteler bütün süreçlerin komut satırını görüyordu | `hidepid=2`, `/dev/kmsg` 0600, sudo yalnız panel kullanıcısında | `deploy/container-init.sh`, `Dockerfile` | `regression/isolation.sh` | Yeşil |
| A3c | Root kapısının sınanması | Her betiğin kendi testi vardı | Bütün işlemler yol kaçışı, seçenek enjeksiyonu ve kabuk karakterleriyle denenir; iz bırakmadığı ölçülür | `ops/scripts/root.sh` | `regression/root-gate.sh` | Yeşil |
| A3d | Servis kesintilerinin ayrı ölçümü | Yalnız HTTP ölçülüyordu | Yükseltme denemesinde HTTP(S), DNS, SMTP/IMAP, FTP ve veritabanı ayrı ayrı | `tests/upgrade-test.sh` | `upgrade` | Kırmızı |
| B1 | Çoklu PHP, ayar, eklenti | Tek sürüm | Site başına 8.3/8.4/8.5, ölçülen etkin değerler | `site-user.sh`, `php-ctl.py`, `lib/web-hosting.ts` | `regression/web-hosting.sh` | Yeşil |
| B2 | Ek ad, alt alan adı, yönlendirme, hata sayfası, Apache | Kısmi | Tek işlemde uygulanır, kötüleşirse geri alınır | `routes/web.ts` | `regression/web-hosting.sh`, `regression/ssl.sh` | Yeşil |
| C1 | WordPress merkezi: bulma, sağlık, güncelleme, eklenti ve tema, kullanıcı, tek tıkla giriş | Yalnız kurulum | Site kullanıcısıyla çalışan WP-CLI; sorunlu eklenti siteyi kilitlemeden kapatılır | `ops/scripts/wp-ctl.py`, `routes/wordpress.ts`, `lib/wp-center.ts` | `regression/wordpress-center.sh` | Sarı (arayüz sürüyor) |
| C2 | Güvenli güncelleme, deneme kopyası, geri dönüş, sayfa karşılaştırması | Yok | Güncelleme önce kopyada denenir, sayfalar ölçülür, bozulursa eski hâline döner | `lib/wp-pages.ts` | `regression/wordpress-center.sh` | Sarı (arayüz sürüyor) |
| D1 | Yönlendirme, yerel kopya, takma ad, tatil yanıtı (tarih aralığı), kişisel ve alan adı süzgeçleri | Yok | Dovecot Sieve; döngü ve gereksiz otomatik yanıt engellenir | `ops/scripts/mail-rules.py`, `routes/mail-rules.ts` | `regression/mail-rules.sh` | Sarı (arayüz sürüyor) |
| D2 | Yerel / harici posta yönü, M365 ve Google için DNS önizlemesi, SPF birleştirme | MX dışarıdaysa ileti yerel kutuya düşebiliyordu | Yön açık ayardır; harici MX'li alanın DNS'i izinsiz değişmez | `lib/mail-routing.ts` | `regression/mail-rules.sh` | Sarı (gerçek M365/Google ile denenmedi) |
| D3 | Teslimat izi, istemci ayarları, Autoconfig/Autodiscover | Kısmi | Kuyruk ve günlükten tek iz; iki otomatik ayar adresi | `mail-queue.py trace`, `routes/mail-rules.ts` | `regression/mail-rules.sh` | Sarı (gerçek Outlook ile denenmedi) |
| D4 | Kimlik doğrulamalı SMTP aktarımı | Yok | Sertifikası doğrulanmayan sunucuya parola gitmez | `routes/mail-server.ts` | `regression/mail-import.sh` | Sarı (arayüz sürüyor) |
| D5 | IMAP taşıma | Yok | TLS, sürdürme, son fark, yineleme yok; bayrak, tarih, ek ve Türkçe klasör korunur | `ops/scripts/imap-import.py` | `regression/mail-import.sh` | Sarı (arayüz sürüyor) |
| E1 | cPanel, Plesk, DirectAdmin, Studio Panel ve elle geçiş okuyucuları | Yok | Yedek dosyasından okunur; taşınamayanlar önceden yazılır | `ops/scripts/migrate-read.py` | `regression/migration-center.sh` | Sarı (gerçek panel yedeğiyle denenmedi, arayüz sürüyor) |
| E2 | Ön analiz, eşleme, çakışma, sağlama, güvenli açma | Yok | Panelde bir şey açmadan denetler; var olan siteye yazmaz | `lib/migration-plan.ts` | `regression/migration-center.sh` | Sarı (arayüz sürüyor) |
| E3 | Kuyruk, durdurma, sürdürme, son fark, önizleme, geri alma | Yok | Tek iş çalışır; yalnız işin kendi açtıkları geri alınır | `lib/migration.ts`, `lib/site-preview.ts` | `regression/migration-center.sh` | Sarı (arayüz sürüyor) |
| E4 | DNS ve posta kesimi | Yok | Ayrı, parola isteyen işlem; kesilmiş sitenin verisi ezilmez | `lib/migration.ts` | `regression/migration-center.sh` | Sarı (arayüz sürüyor) |
| F1 | Tam ve artımlı yedek, site başına plan ve saklama | Yalnız tam, tek saat | Zincir korunur; bağlı yedek silinmez, taban bozuksa yeniden tam yedek alınır | `lib/backup-chain.ts`, `lib/backup-policy.ts` | `regression/backup-center.sh` | Sarı (arayüz sürüyor) |
| F2 | Parça parça geri yükleme, önizleme, fark, çakışma, başka konuma açma | Yalnız tüm site | Dosya, veritabanı, posta kutusu, DNS, SSL ve ayar ayrı seçilir; değişen dosya silinmez, kenara alınır | `lib/backup-items.ts`, `ops/scripts/site-files.py` | `regression/backup-center.sh` | Sarı (arayüz sürüyor) |
| F3 | Tam hesap yedeği ve geri dönüşü, işi durdurma | Yok | Her site ayrı adım; önce güvenlik yedeği alınır | `lib/backup-jobs.ts` | `regression/backup-center.sh` | Sarı (arayüz sürüyor) |
| F4 | Boş sunucuya kurtarma tatbikatı, süre ölçümü | Kısmi | İçerik, veritabanı, ileti, giriş, sertifika ve DNSSEC anahtarı karşılaştırılır | `lib/backup-restore.ts` | `regression/backup-center.sh` | Yeşil |
| F5 | Kapsam dışı nesnelerin gerekçesi | Yok | [BACKUP_SCOPE.md](BACKUP_SCOPE.md) | belge | belge | Yeşil |
| G1 | Studio Teşhis: belirti seçimi, kanıtlı neden, güven derecesi | Yok | 26 kural; 44 sorunlu ve 44 yetersiz örnekte kaçırılan 0, yanlış alarm 0 | `ops/scripts/diagnose.py`, `lib/diagnose/` | `lib/diagnose/self-test.ts`, `regression/diagnose.sh` | Sarı (arayüz sürüyor) |
| G2 | Onaylı onarım, sonucu ölçme, geri alma, müşteri yanıtı taslağı | Yok | Onarım sonrası yeniden ölçülür; yanıt kendiliğinden gönderilmez | `routes/diagnose.ts` | `regression/diagnose.sh` | Sarı (arayüz sürüyor) |
| H1 | Yönetici, bayi, müşteri ve ekip üyesi yetkisi | Ekip üyesi yok | Alan ve alan adı bazında, varsayılan kapalı; bütün rotalar taranır | `lib/members.ts`, `plugins/auth.ts` | `lib/accounts-self-test.ts`, `regression/members.sh` | Sarı (arayüz sürüyor) |
| H2 | Abonelik, özel limit, paket değişimi, yenileme, ek süre, bildirim, geçmiş | Yalnız paket | Eski hesaplara kayıt açılmaz; paket düşünce veri silinmez | `lib/subscriptions.ts`, `routes/subscriptions.ts` | `regression/accounts.sh` | Sarı (arayüz sürüyor) |
| H3 | Askı: etki tablosu, önizleme, yalnız askının kapattığını açma | Yok | Önceden kapalı site, kutu, FTP ve görev kapalı kalır; gelen posta kaybolmaz | `lib/subscriptions.ts`, `ops/scripts/mail-suspend.py` | `regression/accounts.sh` | Sarı (arayüz sürüyor) |
| H4 | CPU, bellek, süreç ve disk G/Ç sınırı | Yalnız uygulamalarda | cgroup v2; desteklenmeyen sunucuda neden yazılır | `ops/scripts/limits-ctl.py` | `regression/site-limits.sh` | Sarı (GitHub'da ölçülecek, arayüz sürüyor) |
| H5 | Eşzamanlı istek, bağlantı, FPM işçisi ve veritabanı bağlantısı | Yalnız FPM | Aşan istek 429, komşu site etkilenmez | `lib/site-limits.ts` | `regression/members.sh` | Sarı (arayüz sürüyor) |
| H6 | Disk ve dosya sayısı kotası, ext4 ve XFS | Tam panelle yalnız ext4 | İki dosya sisteminde tam panelle sınanır | `ops/scripts/quota-ctl.py` | `tests/quota-kernel-test.sh` | Sarı (XFS sonucu bekleniyor) |
| H7 | İki müşteri arasında dosya, posta, süreç, veritabanı, Redis, uygulama, günlük ve yedek sınırı | Kısmi | Karşılıklı erişim denemeleri reddedilir | — | `regression/isolation.sh`, `redis.sh`, `tenants.sh`, `members.sh` | Sarı |
| I1 | İlk kurulum adımları: panel alan adı, iki adımlı giriş, yedek, paket, site, müşteri | Yok | Adımın bittiği gerçek durumdan okunur | `routes/product.ts` | `regression/product.sh` | Sarı (arayüz sürüyor) |
| I2 | Hesap raporu: kullanım, paket, abonelik, CSV | Yok | Bayi yalnız kendi müşterilerini görür | `routes/product.ts`, `lib/quota.ts` | `regression/product.sh` | Sarı (arayüz sürüyor) |
| I3 | İsteğe bağlı lisans sağlayıcısı, yerel hak, test sağlayıcısı, olay akışı | Yok | Varsayılan kapalı; kesintide ve süre dolunca siteler çalışır | `lib/entitlements.ts` | `regression/product.sh` | Sarı (arayüz sürüyor) |
| I4 | Üçüncü taraf lisansları | Yok | [LICENSING.md](LICENSING.md) | belge | belge | Yeşil |
