# API

Panelin ekranları da bu uçları kullanır. Kendi yazılımınız API anahtarıyla bağlanır.

## Bağlanma

1. Panelde **Hesap güvenliği → API anahtarları → Anahtar oluştur** adımını izleyin.
2. Anahtar bir kez gösterilir; parola gibi saklayın.
3. Her istekte başlığı gönderin:

```sh
curl -H "Authorization: Bearer $PANEL_ANAHTARI" https://panel.ornek.com/api/domains

curl -X POST https://panel.ornek.com/api/domains \
  -H "Authorization: Bearer $PANEL_ANAHTARI" -H "Content-Type: application/json" \
  -d '{"domain_name":"ornek.com","dns_provider":"local"}'
```

## Kurallar

- Anahtar, sahibinin yetkisiyle çalışır: müşteri anahtarı yalnız o müşterinin domainlerini görür.
- "Yalnız okuma" anahtarı yalnız GET isteği yapabilir.
- Hesap güvenliği, Güvenlik Merkezi, panel güncellemesi, dış depo, panel ayar yedeği ve Adminer anahtarla kullanılamaz.
- Bir anahtar dakikada en çok 120 istek yapabilir. Bir hesapta en çok 20 anahtar olabilir.
- Hesabın parolasını değiştirmek anahtarı silmez. Yönetici müşterinin parolasını yenilerse müşterinin bütün
  anahtarları silinir.
- Anahtarlar panel yedeğine yazılmaz; yeni sunucuda yeniden oluşturulur.
- Anahtarla yapılan değişiklikler işlem geçmişinde anahtarın adıyla görünür.

## Yanıtlar

Yanıtlar JSON'dur. Hatalar `{"error":"açıklama"}` biçimindedir.

| Kod | Anlamı |
| --- | --- |
| 400 | Gönderilen bilgi geçersiz |
| 401 | Anahtar geçersiz veya süresi dolmuş |
| 403 | Bu işleme yetki yok |
| 404 | Kayıt yok ya da başka bir hesaba ait |
| 409 | İşlem şu anki durumla çakışıyor |
| 429 | Çok fazla istek |

## Sık kullanılan okuma uçları

| Uç | İçerik |
| --- | --- |
| `/api/domains` | Domainler ve yayın durumları |
| `/api/domains/:id/mail`, `/ftp`, `/databases`, `/dns`, `/cron`, `/backups` | Domainin kayıtları |
| `/api/domains/:id/ssl/details` | Sertifika bilgisi |
| `/api/apps`, `/api/apps/:id` | Uygulamalar ve sürümleri; müşteri yalnız kendininkini görür |
| `/api/customers`, `/api/plans` | Müşteriler ve paketler (yönetici) |
| `/api/server/monitoring`, `/api/server/health` | Kaynaklar ve servisler (yönetici) |

## Değişiklik uçları

| Metot | Uç | İşlem |
| --- | --- | --- |
| POST | `/api/domains` | Domain eklendi |
| DELETE | `/api/domains/:id` | Domain silindi |
| POST | `/api/domains/:id/nginx-config` | Site yayınlandı |
| POST | `/api/domains/:id/publish/pause` | Yayın durduruldu |
| POST | `/api/domains/:id/publish/resume` | Yayın sürdürüldü |
| PUT | `/api/domains/:id/runtime` | Yayın türü değiştirildi |
| PUT | `/api/domains/:id/web` | Site ayarları değiştirildi |
| POST | `/api/domains/:id/aliases` | Ek alan adı eklendi |
| DELETE | `/api/domains/:id/aliases/:aliasId` | Ek alan adı kaldırıldı |
| POST | `/api/domains/:id/subdomains` | Alt alan adı eklendi |
| POST | `/api/domains/:id/diagnosis/incidents/:incident/repair` | Teşhis onarımı uygulandı |
| POST | `/api/wordpress/sites/:id/update` | WordPress güncellemesi başlatıldı |
| PUT | `/api/wordpress/sites/:id/auto-update` | WordPress otomatik güncelleme ayarı değiştirildi |
| POST | `/api/wordpress/sites/:id/login` | WordPress'e panelden giriş yapıldı |
| POST | `/api/wordpress/sites/:id/maintenance` | WordPress bakım kipi değiştirildi |
| POST | `/api/wordpress/sites/:id/plugins` | WordPress eklentisi değiştirildi |
| POST | `/api/wordpress/sites/:id/themes` | WordPress teması değiştirildi |
| POST | `/api/wordpress/sites/:id/clone` | WordPress kopyası oluşturuldu |
| POST | `/api/wordpress/sites/:id/push` | Staging kopyası canlıya aktarıldı |
| POST | `/api/wordpress/jobs/:id/revert` | WordPress güncellemesi geri alındı |
| POST | `/api/wordpress/bulk` | WordPress toplu işlemi yapıldı |
| POST | `/api/wordpress/browser` | Görsel karşılaştırma tarayıcısı kuruldu |
| DELETE | `/api/wordpress/browser` | Görsel karşılaştırma tarayıcısı kaldırıldı |
| PUT | `/api/php/:version` | PHP sürümünün durumu değiştirildi |
| PUT | `/api/php/:version/extensions/:name` | PHP eklentisi değiştirildi |
| POST | `/api/domains/:id/isolation` | Site güvenliği değiştirildi |
| POST | `/api/domains/:id/isolation/repair` | Site izinleri düzeltildi |
| POST | `/api/domains/:id/redis` | Siteye Redis açıldı |
| PUT | `/api/domains/:id/redis` | Redis bellek sınırı değiştirildi |
| POST | `/api/domains/:id/redis/password` | Redis parolası yenilendi |
| DELETE | `/api/domains/:id/redis` | Sitenin Redis'i kapatıldı |
| PUT | `/api/redis/shared` | Ortak Redis ayarı değiştirildi |
| POST | `/api/domains/:id/customer-account` | Müşteri hesabı kaydedildi |
| DELETE | `/api/domains/:id/customer-account` | Müşteri hesabı silindi |
| POST | `/api/domains/:id/customer-account/reset-two-factor` | Müşterinin iki adımlı girişi sıfırlandı |
| POST | `/api/customers` | Müşteri hesabı açıldı |
| PUT | `/api/customers/:id/plan` | Müşterinin paketi değiştirildi |
| PUT | `/api/customers/:id/subscription` | Abonelik ayarları değiştirildi |
| POST | `/api/customers/:id/subscription/renew` | Abonelik yenilendi |
| POST | `/api/customers/:id/suspension` | Abonelik askıya alındı |
| DELETE | `/api/customers/:id/suspension` | Abonelik askıdan çıkarıldı |
| PUT | `/api/entitlements` | Lisans sağlayıcısı ayarı değiştirildi |
| PUT | `/api/entitlements/test` | Test sağlayıcısı ayarı değiştirildi |
| POST | `/api/entitlements/test/events` | Test sağlayıcısı olayı işlendi |
| POST | `/api/entitlements/events/:id/retry` | Sağlayıcı olayı yeniden denendi |
| POST | `/api/customers/:id/domains` | Domain müşteriye verildi |
| DELETE | `/api/customers/:id/domains/:domainId` | Domain müşteriden geri alındı |
| DELETE | `/api/customers/:id` | Müşteri hesabı silindi |
| POST | `/api/plans` | Hosting paketi oluşturuldu |
| PUT | `/api/plans/:id` | Hosting paketi değiştirildi |
| DELETE | `/api/plans/:id` | Hosting paketi silindi |
| POST | `/api/domains/:id/dns` | DNS kaydı eklendi |
| PUT | `/api/domains/:id/dns/:recordId` | DNS kaydı değiştirildi |
| DELETE | `/api/domains/:id/dns/:recordId` | DNS kaydı silindi |
| DELETE | `/api/domains/:id/dns` | Bütün DNS kayıtları silindi |
| POST | `/api/domains/:id/dns/pull` | DNS kayıtları Cloudflare'den alındı |
| POST | `/api/domains/:id/dns/push-to-cloudflare` | DNS kayıtları Cloudflare'e gönderildi |
| POST | `/api/domains/:id/dns/local-apply` | DNS bölgesi yayınlandı |
| POST | `/api/domains/:id/ssl/request` | SSL sertifikası istendi |
| POST | `/api/domains/:id/ssl/csr` | CSR oluşturuldu |
| POST | `/api/domains/:id/ssl/custom` | Özel sertifika yüklendi |
| DELETE | `/api/domains/:id/ssl/custom` | Özel sertifika kaldırıldı |
| POST | `/api/domains/:id/ssl/mark-issued` | Sertifika bilgisi güncellendi |
| POST | `/api/domains/:id/mail` | E-posta hesabı açıldı |
| PATCH | `/api/domains/:id/mail/:accountId` | E-posta hesabı değiştirildi |
| DELETE | `/api/domains/:id/mail/:accountId` | E-posta hesabı silindi |
| POST | `/api/domains/:id/mail/dns` | E-posta DNS kayıtları eklendi |
| PATCH | `/api/domains/:id/mail/:accountId/quota` | Posta kotası değiştirildi |
| PUT | `/api/domains/:id/mail/:accountId/rules` | Posta kutusunun yönlendirme ve filtreleri değiştirildi |
| PUT | `/api/domains/:id/mail/filters` | Alan adının posta filtreleri değiştirildi |
| POST | `/api/domains/:id/mail/aliases` | Posta yönlendirmesi eklendi |
| PUT | `/api/domains/:id/mail/aliases/:aliasId` | Posta yönlendirmesi değiştirildi |
| DELETE | `/api/domains/:id/mail/aliases/:aliasId` | Posta yönlendirmesi silindi |
| PUT | `/api/domains/:id/mail/routing` | Gelen postanın yeri değiştirildi |
| POST | `/api/domains/:id/mail/imports` | Posta taşıma başlatıldı |
| POST | `/api/domains/:id/mail/imports/:importId/resume` | Posta taşıma sürdürüldü |
| POST | `/api/domains/:id/mail/imports/:importId/stop` | Posta taşıma durduruldu |
| DELETE | `/api/domains/:id/mail/imports/:importId` | Posta taşıma kaydı silindi |
| PUT | `/api/mail/relay` | Dış SMTP aktarımı ayarlandı |
| DELETE | `/api/mail/relay` | Dış SMTP aktarımı kapatıldı |
| PUT | `/api/domains/:id/mail/quota-default` | Varsayılan posta kotası değiştirildi |
| POST | `/api/domains/:id/ftp` | FTP hesabı açıldı |
| PATCH | `/api/domains/:id/ftp/:accountId` | FTP hesabı değiştirildi |
| DELETE | `/api/domains/:id/ftp/:accountId` | FTP hesabı silindi |
| POST | `/api/domains/:id/cron` | Zamanlanmış görev eklendi |
| PUT | `/api/domains/:id/cron/:jobId` | Zamanlanmış görev değiştirildi |
| DELETE | `/api/domains/:id/cron/:jobId` | Zamanlanmış görev silindi |
| POST | `/api/domains/:id/cron/:jobId/run` | Zamanlanmış görev elle çalıştırıldı |
| POST | `/api/domains/:id/databases` | Veritabanı oluşturuldu |
| POST | `/api/domains/:id/databases/:dbId/password` | Veritabanı parolası değiştirildi |
| POST | `/api/domains/:id/databases/:dbId/import` | Veritabanına veri yüklendi |
| DELETE | `/api/domains/:id/databases/:dbId` | Veritabanı silindi |
| POST | `/api/domains/:id/files` | Dosya veya klasör oluşturuldu |
| PUT | `/api/domains/:id/files` | Dosya düzenlendi |
| DELETE | `/api/domains/:id/files` | Dosya silindi |
| POST | `/api/domains/:id/files/bulk-delete` | Dosyalar silindi |
| POST | `/api/domains/:id/files/rename` | Dosya taşındı |
| POST | `/api/domains/:id/files/upload` | Dosya yüklendi |
| POST | `/api/domains/:id/files/extract` | Arşiv açıldı |
| POST | `/api/domains/:id/backups` | Yedek alındı |
| DELETE | `/api/domains/:id/backups` | Yedek silindi |
| POST | `/api/domains/:id/backups/verify` | Yedek doğrulandı |
| POST | `/api/domains/:id/backups/restore` | Yedek geri yüklendi |
| POST | `/api/domains/:id/backups/restore-items` | Yedekten seçilen parçalar geri yüklendi |
| POST | `/api/domains/:id/backups/jobs/:job/cancel` | Geri yükleme durduruldu |
| PUT | `/api/domains/:id/backups/policy` | Sitenin yedek planı değiştirildi |
| POST | `/api/backups/accounts/:user/backup` | Hesabın bütün siteleri yedeklendi |
| POST | `/api/backups/accounts/:user/restore` | Hesabın bütün siteleri yedekten geri yüklendi |
| DELETE | `/api/migrations/files/:name` | Yüklenen taşıma dosyası silindi |
| POST | `/api/migrations` | Taşıma yedeği okutuldu |
| POST | `/api/migrations/:id/start` | Taşıma başlatıldı |
| POST | `/api/migrations/:id/stop` | Taşıma durduruldu |
| POST | `/api/migrations/:id/delta` | Taşımada son fark alındı |
| POST | `/api/migrations/:id/revert` | Taşıma geri alındı |
| POST | `/api/migrations/:id/close` | Taşımanın çalışma dosyaları silindi |
| POST | `/api/migrations/:id/cutover` | Taşınan sitenin DNS ve posta yönü çevrildi |
| POST | `/api/backups/recover` | Domain yedekten yeniden açıldı |
| POST | `/api/backups/apps/:id` | Uygulama yedeklendi |
| POST | `/api/backups/apps/recover` | Uygulama yedekten yeniden açıldı |
| POST | `/api/backups/panel` | Panel ayarları yedeklendi |
| POST | `/api/backups/panel/restore` | Panel ayarları yedekten yüklendi |
| POST | `/api/backups/panel/inspect` | Şifreli ayar yedeği önizlendi |
| POST | `/api/backups/panel/restore-security` | DNSSEC anahtarları ve güvenlik ayarları yedekten yüklendi |
| POST | `/api/backups/recovery-key` | Yedek kurtarma anahtarı görüntülendi |
| POST | `/api/backups/recovery-key/saved` | Yedek kurtarma anahtarı saklandı olarak işaretlendi |
| PUT | `/api/backups/offsite` | Dış yedek deposu bağlandı |
| DELETE | `/api/backups/offsite` | Dış yedek deposu ayrıldı |
| POST | `/api/backups/offsite/recovery-key` | Yedek kurtarma anahtarı görüntülendi |
| POST | `/api/backups/offsite/sync` | Yedekler dış depoya gönderildi |
| POST | `/api/backups/offsite/fetch` | Yedek dış depodan alındı |
| PUT | `/api/backups/schedule` | Yedek zamanlaması değiştirildi |
| POST | `/api/server/update` | Panel güncellemesi başlatıldı |
| PUT | `/api/branding` | Panel adı veya logosu değiştirildi |
| PUT | `/api/server/alerts` | Alarm eşikleri değiştirildi |
| POST | `/api/server/services/:name/restart` | Servis yeniden başlatıldı |
| POST | `/api/adminer/php-version` | Adminer PHP sürümü değiştirildi |
| POST | `/api/docker/containers` | Konteyner oluşturuldu |
| POST | `/api/docker/containers/:id/start` | Konteyner başlatıldı |
| POST | `/api/docker/containers/:id/stop` | Konteyner durduruldu |
| POST | `/api/docker/containers/:id/restart` | Konteyner yeniden başlatıldı |
| POST | `/api/docker/containers/:id/update` | Konteyner güncellendi |
| POST | `/api/docker/containers/:id/rollback` | Konteyner önceki sürüme döndürüldü |
| PUT | `/api/docker/containers/:id/limits` | Konteyner sınırları değiştirildi |
| DELETE | `/api/docker/containers/:id` | Konteyner silindi |
| POST | `/api/docker/images/pull` | İmaj indirme başlatıldı |
| DELETE | `/api/docker/images/:id` | İmaj silindi |
| POST | `/api/docker/volumes` | Veri alanı oluşturuldu |
| DELETE | `/api/docker/volumes/:id` | Veri alanı silindi |
| POST | `/api/docker/networks` | Docker ağı oluşturuldu |
| DELETE | `/api/docker/networks/:id` | Docker ağı silindi |
| POST | `/api/apps` | Uygulama oluşturuldu |
| PUT | `/api/apps/:id` | Uygulama ayarları değiştirildi |
| DELETE | `/api/apps/:id` | Uygulama silindi |
| POST | `/api/apps/:id/deploy` | Uygulama yayınlama başlatıldı |
| POST | `/api/apps/:id/rollback` | Uygulama önceki sürüme döndürüldü |
| PUT | `/api/apps/:id/domain` | Uygulamanın alan adı değiştirildi |
| PUT | `/api/apps/:id/owner` | Uygulamanın sahibi değiştirildi |
| POST | `/api/apps/:id/move` | Uygulama başka çalışma ortamına taşınıyor |
| POST | `/api/apps/:id/move/undo` | Uygulamanın eski kopyasına dönüldü |
| DELETE | `/api/apps/:id/move/old` | Uygulamanın eski kopyası silindi |
| POST | `/api/apps/:id/start` | Durdurulan uygulama yeniden başlatıldı |
| POST | `/api/apps/:id/archives` | Uygulama arşivi alındı |
| POST | `/api/domains/:id/node-dns` | Alan adının DNS yönü değiştirildi (uzak sunucu) |
| POST | `/api/domains/:id/node-certificate` | Uzak sunucuda sertifika istendi |
| POST | `/api/apps/:id/webhook` | Otomatik yayınlama açıldı |
| DELETE | `/api/apps/:id/webhook` | Otomatik yayınlama kapatıldı |
| POST | `/api/store/:store/install` | Mağazadan uygulama kuruldu |
| POST | `/api/apps/:id/backups` | Uygulama yedeği alındı |
| DELETE | `/api/apps/:id/backups/:backupId` | Uygulama yedeği silindi |
| POST | `/api/apps/:id/backups/:backupId/restore` | Uygulama yedekten geri yüklendi |
| POST | `/api/domains/:id/wordpress` | WordPress kuruldu |
| POST | `/api/servers` | Uzak sunucu eklendi |
| PUT | `/api/servers/:id` | Uzak sunucu ayarları değiştirildi |
| DELETE | `/api/servers/:id` | Uzak sunucu silindi |
| POST | `/api/servers/:id/rotate-token` | Uzak sunucu erişim belirteci yenilendi |
| POST | `/api/servers/:id/services/:name/restart` | Uzak sunucu servisi yeniden başlatıldı |
| PUT | `/api/servers/:id/permissions` | Sunucu yetkisi tanımlandı |
| DELETE | `/api/servers/:id/permissions/:userId` | Sunucu yetkisi kaldırıldı |
| POST | `/api/security/firewall/apply` | Güvenlik duvarı değiştirildi |
| POST | `/api/security/firewall/confirm` | Güvenlik duvarı değişikliği onaylandı |
| POST | `/api/security/firewall/rollback` | Güvenlik duvarı değişikliği geri alındı |
| POST | `/api/security/fail2ban/install` | Fail2ban kurulumu başlatıldı |
| PUT | `/api/security/fail2ban/jails/:name` | Fail2ban ayarı değiştirildi |
| POST | `/api/security/fail2ban/ban` | Adres elle engellendi |
| POST | `/api/security/fail2ban/unban` | Adresin engeli kaldırıldı |
| POST | `/api/security/waf/install` | WAF kurulumu başlatıldı |
| POST | `/api/security/waf/remove` | WAF kaldırıldı |
| PUT | `/api/security/waf/sites/:domain` | Sitenin WAF ayarı değiştirildi |
| POST | `/api/security/waf/sites/:domain/undo` | Sitenin önceki WAF ayarına dönüldü |
| POST | `/api/domains/:id/dns/changes` | DNS kayıtları toplu değiştirildi |
| POST | `/api/dns/templates` | DNS şablonu kaydedildi |
| DELETE | `/api/dns/templates/:id` | DNS şablonu silindi |
| POST | `/api/dns-server/zones/:id/dnssec` | DNSSEC ayarı değiştirildi |
| PUT | `/api/dns-server/secondaries` | İkincil DNS sunucuları değiştirildi |
| POST | `/api/dns-server/pairing` | İkincil DNS eşleştirme kodu görüntülendi |
| POST | `/api/dns-server/join` | Sunucu ikincil DNS olarak bağlandı |
| POST | `/api/dns-server/leave` | İkincil DNS bağlantısı kaldırıldı |
| POST | `/api/dns-server/republish` | Yayındaki DNS bölgeleri yeniden yazıldı |
| POST | `/api/mail/queue/actions` | Mail kuyruğunda işlem yapıldı |
| PUT | `/api/mail/limits` | Gönderim limitleri değiştirildi |
| POST | `/api/mail/spam/install` | Spam filtresi kuruldu |
| PUT | `/api/mail/spam` | Spam filtresi ayarı değiştirildi |
| POST | `/api/mail/spam/remove` | Spam filtresi kaldırıldı |
| POST | `/api/security/scan/start` | Zararlı yazılım taraması başlatıldı |
| POST | `/api/security/scan/cancel` | Zararlı yazılım taraması durduruldu |
| POST | `/api/security/scan/signatures` | Zararlı yazılım imzaları güncellendi |
| PUT | `/api/security/scan/schedule` | Zararlı yazılım taraması zamanlandı |
| POST | `/api/security/scan/remove` | Zararlı yazılım tarayıcısı kaldırıldı |
| POST | `/api/security/scan/quarantine` | Dosya karantinaya alındı |
| POST | `/api/security/scan/restore` | Dosya karantinadan geri yüklendi |
| POST | `/api/security/scan/purge` | Karantinadaki dosya kalıcı silindi |
| POST | `/api/security/events/change` | Güvenlik olayı işaretlendi |
| PUT | `/api/security/events/settings` | Güvenlik bildirim seviyesi değiştirildi |
| POST | `/api/security/access/site` | Sitenin erişim kuralı değiştirildi |
| POST | `/api/security/access/panel` | Panel giriş kuralı değiştirildi |
| POST | `/api/security/access/update` | Ülke verisi yenilendi |
| POST | `/api/security/terminal/start` | Web terminali açıldı |
| POST | `/api/security/terminal/stop` | Web terminali kapatıldı |
| POST | `/api/security/ssh/keys` | SSH anahtarı eklendi |
| POST | `/api/security/ssh/keys/remove` | SSH anahtarı silindi |
| POST | `/api/security/ssh/sessions/close` | SSH oturumu kapatıldı |
| POST | `/api/github-apps` | GitHub App bağlantısı eklendi |
| DELETE | `/api/github-apps/:id` | GitHub App bağlantısı silindi |

## v3.0.0 ile gelenler

- **Web ve PHP:** `GET/PUT /api/domains/:id/web`, `GET /api/domains/:id/php/actual`, `POST/DELETE /api/domains/:id/aliases`, `POST /api/domains/:id/subdomains`, `GET/PUT /api/php`.
- **WordPress Merkezi:** `GET /api/wordpress/sites`, `POST /api/wordpress/discover`, `POST /api/wordpress/sites/:id/update`, `clone`, `push`, `login`, `maintenance`, `plugins`, `themes`, `POST /api/wordpress/jobs/:id/revert`.
- **Posta kuralları, yön, aktarım ve IMAP taşıma:** `PUT /api/domains/:id/mail/:accountId/rules`, `PUT /api/domains/:id/mail/filters`, `/mail/aliases`, `PUT /api/domains/:id/mail/routing`, `/mail/imports`, `GET/PUT/DELETE /api/mail/relay`, `GET /api/mail/autoconfig`, `/api/mail/autodiscover`.
- **Taşıma Merkezi:** `PUT/DELETE /api/migrations/files/:name`, `GET/POST /api/migrations`, `start`, `stop`, `delta`, `cutover`, `revert`, `close`.
- **Yedek zinciri ve parça geri yükleme:** `PUT /api/domains/:id/backups/policy`, `POST /api/domains/:id/backups/preview`, `restore-items`, `POST /api/backups/accounts/:user/backup|plan|restore`, `POST /api/backups/panel/inspect|restore-security`, `GET/POST /api/backups/recovery-key`.
- **Studio Teşhis:** `POST /api/domains/:id/diagnosis`, `POST /api/domains/:id/diagnosis/incidents/:incident/repair`.
- **Abonelik, ekip, sınırlar ve lisans:** `GET/PUT /api/customers/:id/subscription`, `renew`, `suspension`, `GET /api/limits`, `GET/POST/PUT/DELETE /api/account/members`, `GET /api/tasks`, `GET /api/reports/accounts`, `GET/PUT /api/entitlements`.

## v2.2.0 ile gelenler

- Güvenlik Merkezi uçları (`/api/security/...`) API anahtarına kapalıdır; yalnız panel oturumuyla çalışır.
- `POST /api/domains/:id/dns/changes/preview`: toplu DNS değişikliğinin önizlemesi, hiçbir şey yazmaz. `POST .../changes`
  uygular; `GET .../dns/history` geçmişi, `GET .../dns/export` bölge dosyasını verir.
- `GET /api/dns-server`, `GET /api/mail/queue`, `/api/mail/deliveries`, `/api/mail/health`, `/api/mail/limits` ve
  `/api/mail/spam` yalnız yöneticiye açıktır.
- `GET /api/apps/runtimes` (yönetici): hesapların ayrı uygulama ortamları, durumları ve disk sınırları.
- `POST /api/apps/:id/move` gövdesi `{"to":"account"}` veya `{"to":"shared"}`. `POST .../move/undo` eski kopyaya döner,
  `DELETE .../move/old` gövdesindeki `{"confirm":"<uygulama adı>"}` ile eski kopyayı siler.

## v2.1.0 ile gelenler

- `GET /api/account/usage`, `GET /api/customers/:id/usage`: kaynak bazında disk, dosya sayısı ve aylık trafik.
  `disk.enforced: false` ise sınır yalnız ölçülüyordur. `?refresh=1` yeniden ölçer.
- `GET /api/quota` (yönetici): sunucunun dosya sistemi sınırı gerçekten uygulayabiliyor mu?
- `PUT /api/apps/:id/domain` gövdesindeki isteğe bağlı `restore`, bağlantı kalkınca domainin hangi yayın türüne
  döneceğini seçer. Önceki ayar bilinmiyorsa seçim zorunludur (409).
- `GET /api/domains/:id/node-dns`: uzak sunucudaki uygulama için değişecek DNS kayıtlarının önizlemesi. `POST` ile
  `{"action":"switch"}` veya `{"action":"restore"}` uygular.
- Uzak sunucudaki uygulamaya bağlı alan adının yayın türü `PUT /api/domains/:id/runtime` ile değişmez (409); önce
  uygulamadan ayırın.
- Bayi, uygulaması olan müşterisini silemez (409); önce uygulamalar silinir veya yönetici devralır.
- `/api/apps` müşteri ve bayi anahtarlarıyla da çalışır; yalnız kendi uygulamaları döner ve paketin izinleri geçerlidir.
