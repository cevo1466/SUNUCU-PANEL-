# Test raporu

## v3.0.0 (29 Aralık 2026)

Sonuçlar GitHub Actions Ubuntu 24.04 / 22.04 makinelerinde ([PR 21](https://github.com/cevo1466/SUNUCU-PANEL-/pull/21), koşu [52477952583](https://github.com/cevo1466/SUNUCU-PANEL-/actions/runs/52477952583), commit `61ec9bf`), sahte verilerle ve ayrıcalıklı konteyner / sanal makine ortamında alındı. **Gerçek VDS, gerçek alan adı, gerçek dış e-posta ve gerçek üretim yedeği bu turda denenmedi**; bunlar aşağıda ayrı listelenir.

### v3.0.0 yeni ve genişletilmiş paketler

| Paket | Geçen / kalan | Kapsam |
| --- | --- | --- |
| `ui` (`tests/regression/ui.sh`, `tests/browser/audit.cjs`) | 733 / 0 (+1 özet) | 4 rol (yönetici, bayi, müşteri, ekip üyesi) + giriş/webmail; 320, 360, 390, 768, 1024, 1280, 1440 px; açık/koyu tema; TR/EN (`__spMissing() = 0`); WCAG 2.2 AA ve kontrast (`axe-core`); `#00a5df` metin yasağı; klavye, diyalog, dosya yükleme, `prefers-reduced-motion`, müşteri veri yalıtımı, 24 temiz ekran görüntüsü (`ui-ekranlari`) |
| `web-hosting` | 90 / 0 | Çoklu PHP (8.3/8.4/8.5), ayar/eklenti, ek ad, yönlendirme, hata sayfası, WordPress `.htaccess`, Laravel `public`, ACME, ters vekil |
| `waf` | 68 / 0 | ModSecurity + OWASP CRS 4, Apache/.htaccess, ACME, ters vekil, bozuk kural koruması |
| `wordpress-center` | 48 / 0 | Bulma, sağlık, eklenti/tema/kullanıcı, tek tıkla giriş, güvenli güncelleme + deneme kopyası + geri dönüş |
| `mail-rules` | 57 / 0 | Dovecot Sieve yönlendirme, yerel kopya, takma ad, tatil yanıtı, kişisel/alan adı süzgeçleri, yerel/harici posta yönü, DNS önizleme, teslimat izi, Autoconfig/Autodiscover |
| `mail-import` | 31 / 0 | Kimlik doğrulamalı SMTP aktarımı (sertifika doğrulaması), IMAP taşıma (TLS, sürdürme, son fark, Türkçe klasör) |
| `migration-center` | 99 / 0 | 5 kaynak okuyucu, ön analiz, eşleme, çakışma, kuyruk, durdurma/sürdürme, önizleme, son fark, DNS/posta kesimi, geri alma |
| `backup-center` | 85 / 0 | Tam + artımlı yedek zinciri, plan ve saklama, parça parça geri yükleme, önizleme/fark, hesap yedeği, boş sunucu tatbikatı |
| `secure-backup` | 43 / 0 | `age` şifreli güvenlik ayarları, DNSSEC anahtarları ve SMTP aktarım ayarının yedeği/geri yüklemesi (arşivde düz metin yok) |
| `diagnose` | 49 / 0 | Studio Teşhis: 26 kural, kanıtlı neden, onaylı onarım, geri alma, müşteri yanıt taslağı (ek olarak birim testinde 44 sorunlu / 44 yetersiz örnekte 0 kaçırılan, 0 yanlış alarm) |
| `accounts` | 69 / 0 | Abonelik, özel limit, paket değişimi, yenileme, ek süre, askı etki tablosu ve yalnız askının kapattığını açma |
| `members` | 43 / 0 | Ekip üyesi alan/alan adı yetkisi, varsayılan kapalı, eşzamanlı istek ve bağlantı sınırı (429) |
| `site-limits` | 22 / 0 | cgroup v2 CPU, bellek, süreç ve G/Ç sınırlarının gerçek ölçümü ve zorlanması |
| `product` | 34 / 0 | İlk kurulum adımları, hesap raporu/CSV, isteğe bağlı lisans sağlayıcısı ve olay akışı |
| `ipv6` | 23 / 0 | IPv6 dış/iç ağ, gerçek istemci adresi ve eksikliğinde "kesin değil" işareti |
| `isolation` | 82 / 0 | `hidepid=2`, `/dev/kmsg` 0600, sudo daraltma, müşteri arası yalıtım |
| `root-gate` | 15 / 0 | `ops/scripts/root.sh` tüm alt komutlarında yol kaçışı, seçenek ve kabuk enjeksiyonu |
| `hosting` | 64 / 0 | Alan adı, dosya, MariaDB/PostgreSQL + `size_bytes`, `/api/tasks` rol kapsamı |
| `quota-kernel` (`ext4` ve `xfs`) | 2 / 0 (iş) | Ayrı çekirdekli sanal makinede tam panelle `ext4` ve `xfs` proje kotası (`usrquota,prjquota`) |
| `update-recovery-test.sh` | geçti (`build`) | Yarıda kesilme, geri dönüş, yetersiz disk, bozuk paket, etiketsiz kurulum |

### Korunan önceki regresyon ve modül paketleri (koşu `52477952583`)

- **Temel panel paketleri (tümü 0 hata):** `access` (37/0), `access-rules` (37/0), `app-domain` (55/0), `backup` (60/0), `cron` (40/0), `dns-advanced` (73/0), `identity` (68/0), `load` (12/0), `mail` (25/0), `mail-limits` (30/0), `mail-queue` (26/0), `monitoring` (23/0), `offsite` (46/0), `persistence` (18/0), `plans` (54/0), `quota` (43/0), `redis` (72/0), `scan` (42/0), `security` (69/0), `security-events` (29/0), `services` (45/0), `spam` (36/0), `tenants` (107/0).
- **`ssl`:** Mevcut 44/44 SSL denetimi (ek ad, özel sertifika, yedekten geri kurma, yenileme, kalıcılık) `52477952583` koşusunda geçti; yeni eklenen 3 sahiplik denetimi (`ssl_status` boolean hizalaması) son düzeltmeyle PR #21 birleştirme turunda 47/0 olarak doğrulanır.
- **Uygulamalar modülü ve çoklu sunucu (16/16 iş geçti, 0 hata):** `apps-module` (22.04 ve 24.04, 63/0), `apps-deploy` (22.04 ve 24.04, 51/0), `apps-accept` (22.04 ve 24.04, 60/0), `apps-store` (22.04 ve 24.04, 67/0), `apps-stacks` (19/0), `apps-compose` (44/0), `apps-catalog` (53/0), `apps-database` (33/0), `apps-multiserver` (30/0), `apps-accounts` (71/0), `apps-update` (24/0), `node-vm` (82/0).
- **Canlı güncelleme, derleme ve host paketleri:** `live-update` (3/3: `management` 45/0, `infrastructure` 26/0, `first-transition` 17/0), `build` (2/2: Ubuntu 22.04 ve 24.04, birim + kurulum + `en.ts` eksik 0 + lint 0 uyarı + `next build`), `host-packages` (4/4: Debian 12/13, AlmaLinux 9/10).

### Yükseltme ve servis bazlı kesinti ölçümü (A3d — `tests/upgrade-test.sh`)

Her geçişte eski sürüm dolu veriyle (2 müşteri, bayi, paket, PHP + canlı MariaDB/PostgreSQL yazma uçları, statik + HTTPS özel sertifika, posta, DNS, FTP, ters vekil, cron, yedek) kurulur; önce bozuk sürüm + yarıda kesilme kurtarması, ardından eski sürümün kendi `panel-updater.sh` güncelleyicisiyle gerçek yükseltme sınanır. Tüm 10 geçiş `52477952583` koşusunda geçti (**kabul edilen canlı yazmalarda kayıp: 0**; SHA256 içerik özetleri, dosya izin/ACL'leri ve müşteri yalıtımı korundu).

v3.0.0 (`HEAD`) `deploy/infra-level` değerini `1 → 2` yükselttiği için eski sürümlerden geçişte panel konteyneri bir kez yeniden kurulur; bu nedenle her serviste **tek** kısa kesinti oluşur. Aynı altyapı düzeyindeki geçişlerde (`HEAD → HEAD`, `v2.1.0 → v2.2.0`) kesinti **0,0 sn**'dir.

| Geçiş | Toplam süre | Yazma kaybı | HTTP statik | HTTPS | PHP | MariaDB | PostgreSQL | DNS | SMTP | IMAP | POP3 | FTP | Panel | Panel API |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `v2.2.0 → v3.0.0` | 142 sn | 0 | 21,8 sn | 21,8 sn | 22,3 sn | 22,5 sn | 24,0 sn | 30,0 sn | 26,2 sn | 26,1 sn | 26,1 sn | 26,0 sn | 27,6 sn | 26,8 sn |
| `v2.1.0 → v3.0.0` | 147 sn | 0 | 26,0 sn | 26,0 sn | 26,5 sn | 27,0 sn | 28,5 sn | 30,0 sn | 32,2 sn | 30,1 sn | 30,1 sn | 32,1 sn | 31,8 sn | 31,0 sn |
| `v2.0.1 → v3.0.0` | 153 sn | 0 | 20,8 sn | 20,8 sn | 21,3 sn | 23,0 sn | 24,5 sn | 25,0 sn | 27,2 sn | 25,1 sn | 25,1 sn | 27,0 sn | 27,2 sn | 26,3 sn |
| `v2.0.0 → v3.0.0` | 154 sn | 0 | 22,0 sn | 22,0 sn | 22,5 sn | 24,5 sn | 25,5 sn | 30,0 sn | 33,0 sn | 31,0 sn | 31,0 sn | 28,0 sn | 28,5 sn | 27,5 sn |
| `v1.0.0 → v3.0.0` | 97 sn | 0 | —* | —* | 16,0 sn | 18,5 sn | 19,0 sn | 20,0 sn | 21,1 sn | 18,1 sn | 18,0 sn | 21,0 sn | 19,9 sn | —* |
| `v3.0.0 → v3.0.0` (aynı düzey) | 173 sn | 0 | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn |
| `v2.1.0 → v2.2.0` (aynı düzey) | 125 sn | 0 | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn | 0,0 sn |
| `v2.0.1 → v2.1.0` | 71 sn | 0 | 8,3 sn | 8,3 sn | 8,5 sn | 10,0 sn | 11,0 sn | 15,0 sn | 11,2 sn | 11,0 sn | 11,0 sn | 11,0 sn | 12,1 sn | 11,8 sn |
| `v2.0.0 → v2.0.1` | 98 sn | 0 | 19,0 sn | 19,0 sn | 21,8 sn | 22,0 sn | 22,0 sn | 25,0 sn | 21,2 sn | 21,1 sn | 21,1 sn | 22,0 sn | 23,8 sn | 23,0 sn |
| `v1.0.0 → v2.0.0` | 105 sn | 0 | —* | —* | 34,0 sn | 34,5 sn | 34,6 sn | 35,0 sn | 34,2 sn | 33,1 sn | 33,1 sn | 34,0 sn | 35,7 sn | —* |

*\*`v1.0.0` sürümünde `/api/branding` ucu, özel SSL CSR ucu ve varsayılan statik barındırma bulunmadığından bu üç yoklama yalnızca `v2.0.0` ve sonrası kaynak sürümlerde koşturulur.*

### Bu sürümde sınanmayanlar (yalnız sahada doğrulanabilir)

- Gerçek üretim VDS üzerinde temiz kurulum veya kurulu panel yükseltmesi (gerçek sunucu donanımında süre farklı olur).
- Gerçek dış IPv6 bağlantısı ve gerçek Cloudflare ön ucu.
- Gerçek Microsoft 365 / Google Workspace MX yönlendirmesi ve gerçek Microsoft Outlook ile Autodiscover istemci kurulumu.
- Gerçek üçüncü taraf sunuculardan alınmış canlı cPanel, Plesk ve DirectAdmin yedek arşivleri.
- Gerçek Let's Encrypt üretim sertifikası, alan adı firmasında canlı DS kaydı, internete giden gerçek e-posta teslimatı ve gerçek harici SMTP aktarım / S3 / lisans sağlayıcısı hesapları.

## v2.2.0 (28 Aralık 2026)

Sonuçlar tek bir geliştirme makinesinde (4 çekirdek, 16 GB, KVM yok), sahte verilerle alındı. **Gerçek VDS ve
gerçek alan adı bu sürümde henüz denenmedi.** Yayınlanan kodun GitHub Actions sonuçları
[PR 20](https://github.com/cevo1466/SUNUCU-PANEL-/pull/20) içindedir. Ölçülen süreler makineye bağlıdır.

### Kurulum

| Test | Geçen / kalan | Kapsam |
| --- | --- | --- |
| `tests/installer/unit.py` | 40 / 0 | Doğrulama kuralları, oturum, tek kullanımlık kod, yetki ayrımı, sır temizleme |
| `tests/installer/wizard.cjs` | 41 / 0 | Gerçek tarayıcıda on adım; 1920x1080, 1440x900, 1366x768, 1024x768, 390x844; açık ve koyu tema; yenileme, hata, yeniden deneme |
| `tests/installer/terminal.py` | 6 / 0 | `--check`, `--cli`, `--unattended`, `--resume`; Ctrl+C, unutulan parola, bozuk dosya |
| `tests/installer/launcher.sh` | 24 / 0 | `kur.sh` ve `kur.ps1` (PowerShell 7.6, Linux) |

Bu testlerde kurulum adımları sunucuya dokunmaz. Adımların gerçeği ayrıca **temiz Ubuntu 24.04 sanal makinesinde**
(4 GB RAM, öykünen işlemci) denendi: başlatıcı → SSH → sihirbaz → kurulum → panel. 19 adım 15 dakika 42 saniyede bitti. Ardından
iki adımlı doğrulamayla giriş, PHP 8.4 sitesi, posta hesabı, yerel DNS bölgesi ve Güvenlik Merkezi denendi; geçici kurulum
servisi kapanmıştı. Docker paketi makinede hazırdı ve derleme önbelleği dışarıdan verildi; gerçek sunucuda süre farklı olur.

### Güvenlik, DNS ve posta

| Paket | Geçen / kalan | Kapsam |
| --- | --- | --- |
| `tests/guard/kernel.py` | 44 / 0 | Güvenlik duvarı, gerçek nftables; geri dönüş zamanlayıcısı |
| `tests/guard/fail2ban.py` | 26 / 0 | Gerçek Fail2ban |
| `security` | 66 / 0 | Panel uçları, yetki, web terminali |
| `waf` | 60 / 0 | WordPress, Laravel, Next.js, dosya yükleme ve API trafiği; bozuk kural |
| `scan` | 42 / 0 | ClamAV, karantina ve geri yükleme; imzalar testin kendi dosyasıdır |
| `access-rules` | 37 / 0 | Site, panel, FTP ve posta; ülke verisi testin kendi dosyasıdır |
| `security-events` | 29 / 0 | On bir kaynak, gruplama, bildirim eşiği |
| `dns-advanced` | 73 / 0 | DNSSEC, ikincil sunucuya gerçek aktarım, geçmiş, geri alma |
| `mail-queue`, `mail-limits`, `spam` | 26, 30, 36 / 0 | Gerçek Postfix ve Rspamd |

### Önceki özellikler

| Paket | v2.1.0 | v2.2.0 |
| --- | --- | --- |
| `tenants` | 107 / 0 | 107 / 0 |
| `isolation` | 79 / 0 | 79 / 0 |
| `persistence` | 18 / 0 | 18 / 0 |
| `plans` | 54 / 0 | 54 / 0 |
| `ssl` | 28 / 0 | 28 / 0 |
| `quota` | 43 / 0 | 43 / 0 |
| `backup` | 60 / 0 | 60 / 0 |
| `identity` | 68 / 0 | 68 / 0 |
| `access` | 37 / 0 | 37 / 0 |
| `services` | 45 / 0 | 45 / 0 |
| `redis` | 72 / 0 | 72 / 0 |
| `mail` | 22 / 0 | 25 / 0 |
| `cron` | 40 / 0 | 40 / 0 |
| `app-domain` | 55 / 0 | 55 / 0 |

`monitoring` bu makinede v2.1.0'da da 20 / 3'tür (cgroup v1); `hosting` ve `offsite` burada tamamlanamaz (wordpress.org ve imaj erişimi).
Bu üçü GitHub Actions'ta koşulur.

### Yükseltme

`upgrade-test.sh`: bozuk sürüm ve geri dönüş, dosyalar değişirken kapanma, ardından gerçek güncelleme; veriler, ayarlar, yedekler ve
mevcut PHP sitesi denetlenir.

| Geçiş | Sonuç |
| --- | --- |
| v2.1.0 → v2.2.0 | geçti |
| v2.0.1 → v2.2.0 | geçti |
| v2.0.0 → v2.2.0 | geçti |
| v1.0.0 → v2.2.0 | geçti |
| v2.2.0 → v2.2.0 (aynı sürüm) | geçti |

Bu makinede IPv6 olmadığı için kaynak kopyalarından `listen [::]` satırları çıkarıldı.

### Müşteriye ayrı uygulama ortamı

`apps-accounts-test.sh`: **71 / 0**, Ubuntu 24.04 sanal makinesinde, gerçek kullanıcılar ve gerçek rootless Docker ile; bir müşterinin
ortamı proje kotalı ext4 diskindeydi. Kapsam: açma, verili taşıma, eski kopyaya dönüş, bozuk sürümde kendiliğinden geri dönüş, iki
müşterinin dosya, Docker, ağ ve panel yalıtımı, çekirdek disk sınırı, yeniden başlatma ve servis yenileme (168 istekte hata yok).

Test iki gerçek sorun buldu: disk sınırı servisi hiç çalışmıyordu (`quota-ctl.py` modül olarak yüklenince kendi komutunu
çalıştırıyordu) ve sınır konamayınca açma komutu anlaşılır bir hata vermiyordu. İkisi de düzeltildi.

Boş bir ortam 71 MB (Docker) ve yaklaşık 30 MB (uygulama servisi) bellek kullanır. Öykünen işlemcide ortamın açılması 165-171 sn, verili
uygulamanın taşınması 239 sn sürdü; gerçek sunucuda daha kısa olması beklenir, ölçülmedi.

### Kaynak tüketimi

| Modül | Ölçüm |
| --- | --- |
| Kurulum servisi (web + yardımcı) | 22 + 22 MB; kurulum bitince kapanır |
| Güvenlik servisi | 11 MB; boşta öykünen makinede bile %1'in altında işlemci |
| Fail2ban | 25 MB |
| WAF | İstek başına yaklaşık 2 ms, 10 MB; 50 sitede 11 MB |
| Rspamd | Boşta 145 MB, en çok 357 MB |
| ClamAV | Yalnız tarama sırasında; 1.600 MB boş bellek yoksa başlamaz |
| Ülke kuralı | Nginx yenilemesi 0,9 sn (TR), 4,5 sn (US); ülke verisi 15 MB disk |

v2.1.0 ile karşılaştırma (`tests/regression/load.sh`, yeni modüller kapalı, iki tur, ters sırayla; düşen istek yok):

| Ölçüm | v2.1.0 | v2.2.0 |
| --- | --- | --- |
| İki siteli panel boşta, işlemci | %0,8-1,0 | %1,2 |
| İki siteli panel boşta, bellek | 547-802 MB | 559-560 MB |
| Statik site, istek/sn | 7.450-7.588 | 7.614-7.694 |
| PHP, istek/sn | 6.463-6.811 | 6.393-6.496 |
| PHP + MariaDB, istek/sn | 4.882-5.318 | 4.598-4.940 |
| Panel giriş sayfası, istek/sn | 227-256 | 194-230 |
| Panel API, istek/sn | 1.393-1.608 | 1.393-1.520 |

Boştaki işlemci artışı yeni dakikalık denetimlerdendir. İstek hızlarındaki fark iki tur arasındaki oynama kadardır.

### GitHub Actions'ın bulduğu hatalar

Yerel makine cgroup v1 kullandığı için görünmeyen hatalar GitHub Actions'ta (Ubuntu 24.04) ve sanal makinede ortaya çıktı, düzeltildi:

- Zararlı yazılım taraması ve spam filtresi cgroup v2 kullanan sunucuda hiç açılmıyordu; bellek sınırı artık işlem başına konuyor.
- Sitelerin PHP `mail()` gönderim limiti, Ubuntu'nun `fs.protected_regular=2` ayarında sayım yapamıyordu.
- Sunucuda başka bir Docker projesi varsa panelin dış ağı iç ağıyla aynı adres aralığını alabiliyor ve panele ulaşılamıyordu
  (v2.1.0'da da var). Web ve terminal kurulumu artık aralığı önceden ayırır.
- Sunucu genelinde (`/etc/environment`) başka bir kullanıcının `XDG_RUNTIME_DIR` değeri tanımlıysa uygulama ortamı yeniden
  başlatılınca açılmıyor, uygulamalar kapalı kalıyordu. Sanal makinede üretildi; düzeltmeden sonra aynı ayarla 6-7 saniyede açıldı.

Sanal makine ayrıca tamamen yeniden başlatıldı: ortak ortam ile hesabın ayrı ortamı ve içlerindeki uygulamalar kendiliğinden geri geldi.

### Bu sürümde sınanmayanlar

- Gerçek Windows 10/11, Linux Mint masaüstü ve gerçek VDS.
- Debian, AlmaLinux ve Rocky üzerinde web kurulumu ve güvenlik servisi (paket adları kodda var, yalnız Ubuntu 24.04 denendi).
- Gerçek Let's Encrypt sertifikası, alan adı firmasında DS kaydı, internet postası, gerçek kara liste sorgusu.
- ClamAV imzalarının ve DB-IP verisinin gerçek ağdan indirilmesi (bu makineye kapalı).
- XFS üzerinde uygulama ortamı kotası.

## v2.1.0 (28 Aralık 2026, yerel)

Aşağıdaki sonuçlar **tek bir geliştirme makinesinde** (4 çekirdek, 16 GB, Docker 29, KVM yok) ve sahte verilerle alındı.
Gerçek VDS, gerçek alan adı ve dış hesap kullanılmadı. GitHub Actions sonuçları [aşağıda](#github-actions). Kesinti
değerleri dışarıdan sürekli yoklamayla ölçüldü (statik site, PHP, vekil, API ve DNS 0,25 saniyede bir; ötekiler 0,5-1 saniyede bir).

### Paketler

| Paket | Geçen / kalan | Not |
| --- | --- | --- |
| `app-domain` | 55 / 0 | Problem 2; gerçek WordPress, SSL, yeniden başlatma, bozuk Nginx dahil |
| `redis` | 72 / 0 | Problem 3; iki müşteri birbirinin verisine ulaşamıyor |
| `quota` | 43 / 0 | Problem 4; ölçüm, uyarılar, trafik |
| `quota-kernel-test.sh` | 17 / 0 | Problem 4; ext4 proje kotası, ayrı çekirdekli sanal makine |
| `tenants` | 107 / 0 | Problem 6; bir yönetici, üç bayi, yedi müşteri |
| `plans`, `access`, `isolation` | 54, 37, 79 / 0 | |
| `backup`, `offsite` | 60, 46 / 0 | Dış depo yerel S3 sunucusu |
| `ssl`, `mail`, `cron` | 28, 22, 40 / 0 | Sertifika: gerçek certbot, yerel Pebble |
| `identity`, `services`, `persistence` | 68, 45, 18 / 0 | |
| `monitoring` | 20 / 3 | Üç hata v2.0.0'da da **aynı**: bu makinenin çekirdeği cgroup v1 kullanıyor, panel v2 okur |
| `hosting` | 45 / 0, sonra durdu | wordpress.org bu makineye kapalı; paketin kalanı koşmadı. WordPress ayrıca `app-domain` ve `live-update` içinde resmi imajla sınandı |
| `npm test`, `npm run lint`, derleme | geçti | `npm test` cgroup v2 dosyaları taklit edilerek koştu |
| `update-recovery-test.sh`, `panel-updater-test.sh`, `release-versions-test.sh`, `infra-level-test.sh` | geçti | |

### Güncelleme kesintisi

16 servis (statik, HTTPS, PHP, WordPress, iki veritabanı, ters vekil, sürekli açık WebSocket, DNS, SMTP, IMAP, POP3, FTP,
webmail, panel ve API) güncelleme boyunca dışarıdan yoklandı. Veritabanlarına kayıt, FTP'ye dosya ve postaya ileti
yazılmaya devam edildi; sonunda hepsi sayıldı ve **hiçbir senaryoda kayıp çıkmadı**.

**Panel güncellemesi (v2.1.0'dan sonraki her sürüm):** `live-update-test.sh`, 45 / 0

| Senaryo | Deneme | Hatalı |
| --- | --- | --- |
| Başarılı güncelleme | 1.353 | 0 |
| Denemede açılmayan sürüm | 4.634 | 0 |
| Geçişten sonra bozulan sürüm, otomatik geri dönüş | 5.120 | 0 |
| `update.sh` ölüyor (kopan SSH), konteynerdeki geçiş sürüyor | 1.336 | 0 |

Yoklama aralığı 0,25–1 saniyedir; bundan kısa bir takılma görülmemiş olabilir. "Sunucu geçişin ortasında kapanıyor"
senaryosunda servisler doğal olarak durur; orada yalnız tutarlı toparlanma sınandı ve geçti.

**Konteynerin yeniden kurulduğu güncellemeler:** en uzun kesinti, saniye (`live-update-test.sh` altyapı kipi, 17 / 0 ve 26 / 0)

| Servis | İlk geçiş v2.0.0 → v2.1.0 | v2.1.0'da `--infra` | `--infra`, açılmayan imaj ve geri dönüş |
| --- | --- | --- | --- |
| Statik site | 20,3 | 21,2 | 17,5 |
| HTTPS | 20,2 | 21,2 | 17,5 |
| PHP | 20,8 | 22,4 | 17,7 |
| WordPress | 23,0 | 24,0 | 18,9 |
| PHP + MariaDB | 22,8 | 23,2 | 18,7 |
| PHP + PostgreSQL | 24,3 | 24,2 | 20,3 |
| Ters vekil (uygulama) | 28,8 | 33,4 | 41,5 |
| WebSocket | 18,6 | 23,5 | 31,4 |
| DNS | 15,0 | 20,0 | 30,0 |
| SMTP | 14,0 | 26,9 | 40,1 |
| IMAP | 12,8 | 15,8 | 29,0 |
| POP3 | 12,9 | 15,7 | 29,0 |
| FTP yazma | 13,8 | 16,7 | 28,9 |
| Webmail | 25,7 | 27,5 | 40,4 |
| Panel ekranı | 25,7 | 27,5 | 40,4 |
| Panel API | 25,3 | 26,9 | 40,1 |

Ölçüm sırasında makinede başka testler de koşuyordu. `--infra` sütunu gerçek kullanıma göredir: önce yan yana güncellenmiş
panel, sonra bütün dosyaları yeni bir sürüm. Aynı ilk geçiş CI'da en kötü servis için 41 saniye sürdü; süre makineye bağlıdır.
v2.0.0'da **her** panel güncellemesi siteleri 33, başarısız olanı 84 saniye kapatıyordu
([CI ölçümü](https://github.com/cevo1466/SUNUCU-PANEL-/actions/runs/52176654053/job/161345529316), başka bir makine).

### Yükseltme çiftleri

`upgrade-test.sh`: bozuk sürüm ve geri dönüş, dosyalar değişirken kapanma, ardından gerçek güncelleme. Her çiftte PHP
sitesinin kullanıcısı, izinleri ve veritabanları denetlenir.

| Geçiş | Sonuç |
| --- | --- |
| v2.0.0 → v2.1.0 | geçti |
| v1.0.0 → v2.1.0 | geçti |
| v2.1.0 → v2.1.0 (aynı sürüm) | geçti |
| v1.0.0 → v2.0.0 | geçti |
| v2.1.0 → v2.0.0 (elle geri dönüş) | geçti (son düzeltmelerden önceki derlemeyle) |

### GitHub Actions

İlk koşu: [52245773908](https://github.com/cevo1466/SUNUCU-PANEL-/actions/runs/52245773908), `72f35a4`. 49 işin 43'ü geçti, 6'sı kaldı.

| Kalan iş | Neden | Düzeltme |
| --- | --- | --- |
| `node-vm` | **Ürün hatası.** Ana Docker'ın servisi başlamamış boş sunucuda `nf_tables` modülü yüklü değildi; kurulum betiği duruyordu | `apps-module.sh` modülü yükler ve açılışa ekler. Hata yerelde boş Ubuntu ile aynen üretildi |
| `regression (redis)` | Test dosyasının çalıştırma izni yoktu | İzin verildi |
| `apps-accept`, `apps-store` (iki Ubuntu'da da) | Üç denetim, v2.0.0'daki "müşteri uygulama ekranına hiç giremez" kuralını bekliyordu | Denetimler artık yalıtıma bakıyor: liste boş, başkasının uygulaması 404, paketsiz müşteri kuramıyor |

Aynı koşuda ilk kez denenenler: rootless uygulamalarla `apps-deploy` 51 / 0, `apps-update` 24 / 0, `apps-compose` 44 / 0,
`apps-multiserver` 30 / 0; wordpress.org'dan kurulumla `hosting` 59 / 0; cgroup v2 üzerinde `monitoring` 23 / 0;
yönetim güncellemesi 45 / 0, **16.357 yoklamada 0 hata**; bütün yükseltme çiftleri.

CI'ın gösterdiği bir eksik daha vardı: gerçek bir uygulama çalışırken `--infra` güncellemesi siteleri **51 saniye** kapattı.
Yerel ölçüm bunu kaçırmıştı, çünkü önce yan yana güncelleme görmüş konteyneri ve bütün dosyaları yeni olan bir sürümü
denemiyordu. Geri dönüş kopyaları siteler kapalıyken alınıyordu; artık siteler açıkken alınıyor, test de bu durumu kuruyor.

Birleştirilmiş kod (`main`'in Docker 29.10.1 tabanıyla) ve düzeltmeler yerelde yeniden koşuldu: bütün regresyon paketleri
yukarıdaki sonuçlarla aynı, yönetim güncellemesi 45 / 0 (14.075 yoklamada 0 hata), `--infra` 26 / 0, ilk geçiş 17 / 0,
kesilme testi 12 / 0, `node-vm` 82 / 0; v2.0.1, v2.0.0, v1.0.0 ve aynı sürümden yükseltme geçti.

İkinci koşu: [52259329325](https://github.com/cevo1466/SUNUCU-PANEL-/actions/runs/52259329325), `0a69a64`. **51 işin 51'i geçti.**
İlk denemede `stacks` kaldı: o makine `api.github.com`'a bağlanamadığı için PHP paketleri inmedi; aynı kodla ikinci denemede 19 / 0.

| CI ölçümü | Sonuç |
| --- | --- |
| Yönetim güncellemesi | 17.322 yoklamada 0 hata |
| `--infra`, uygulama çalışırken: site kapalı kalma | 19 sn (ilk koşuda 51); başarısız güncellemede 37 sn (56) |
| `--infra`, 16 servis | 19–38 sn; geri dönüşte en çok 43 sn |
| v2.0.0'dan ilk geçiş, 16 servis | 19–34 sn; başarısız olursa en çok 50 sn |

### Uzak sunucu ve müşteri yalıtımı

`node-vm-test.sh`, 82 / 0 (hiçbir şey kurulu olmayan Ubuntu). Panel bir konteynerde, uzak sunucu **kendi çekirdeği olan** Ubuntu 24.04 sanal makinesindedir;
ikisi aynı fiziksel makinededir. Bu bir VDS testi değildir: internet gecikmesi, sağlayıcı güvenlik duvarı ve herkese açık
DNS yayılması sınanmaz.

| Senaryo | Sonuç |
| --- | --- |
| 1–2 Sunucu ekleme, temiz makineye kurulum, agent | geçti; istemci sertifikasız bağlantı reddediliyor |
| 3–6 Next.js yayını, alan adı, DNS, sertifika | geçti; DNS geçişinde hatalı yanıt yok |
| 7–8 HTTPS ve WebSocket | geçti (test istemcisi aynı makinede) |
| 9–11 Otomatik yayın, bozuk derleme, çöken sürüm, geri dönüş | geçti; eski sürüm yayında kaldı |
| 12, 14 Panel kapalı, uzak sunucu yeniden başlıyor | geçti; siteler panel olmadan 72 saniyede açıldı |
| 13 Agent kapalı | geçti; site açık |
| 15 Sertifika yenileme | geçti (yerel ACME sunucusu Pebble) |
| 16 Yedek ve geri yükleme | geçti; kalıcı veri yerinde |
| Kurulum betiğinin yeniden çalıştırılması | geçti; yayın başından bu adıma kadar 715 istekte 0 hata |
| Müşteri yalıtımı: ağ, Docker, Compose izni, derleme süresi, disk sınırı | geçti |

### Kaynak tüketimi

Aynı makinede, iki siteli panel; `tests/regression/load.sh` (12 / 0, yük altında iki sürümde de düşen istek yok).

| Ölçüm | v2.0.0 | v2.1.0 |
| --- | --- | --- |
| İmaj | 2592 MiB | 2604 MiB |
| Boş veriyle ilk açılış | 17 sn | 18 sn |
| Dolu veriyle yeniden açılış | 7 sn | 10 sn |
| Boşta bellek | 553 MiB | 563 MiB |
| Boşta işlemci (5 dakikalık ortalama) | %0,47 | %0,52 |
| Statik site, 50 bağlantı | 8198/sn, p95 12,5 ms | 7970/sn, p95 12,9 ms |
| PHP, 20 bağlantı | 7089/sn, p95 6,8 ms | 6910/sn, p95 7,1 ms |
| PHP + MariaDB, 20 bağlantı | 5569/sn, p95 7,8 ms | 5385/sn, p95 8,1 ms |
| Panel giriş sayfası, 10 bağlantı | 278/sn, p95 53,9 ms | 267/sn, p95 59,4 ms |
| Panel API, 10 bağlantı | 1652/sn, p95 16,9 ms | 1605/sn, p95 18,6 ms |

İmaj hazırken panel güncellemesi 28 sn, geçişten sonra bozulan sürüm ve geri dönüş 122 sn (siteler açık), `--infra` 42–106 sn (çoğu siteler açıkken),
`--infra` geri dönüşü 49–52 sn sürdü. İmaj derlemesi ayrıca birkaç dakikadır ve siteler açıkken yapılır.

Tek koşudur; yüzde 3-4'lük farklar ölçüm gürültüsünden ayırt edilemez. Yeni site açılınca bir kez disk ölçümü yapılır ve
işlemci kısa süre yükselir. Kendi Redis'ini açan her site ek bir süreç çalıştırır (bellek sınırı paketten gelir).

### Bu sürümde sınanmayanlar

- İki gerçek VDS, gerçek Let's Encrypt, Cloudflare, GitHub App, internet postası, bulut S3.
- XFS üzerinde kota (yalnız ext4).
## v2.0.0'a kadar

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
