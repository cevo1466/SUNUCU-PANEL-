# Studio Panel Sorun Giderme Rehberi

Bu rehber panelin **Yardım** menüsünden erişilen temel sorun giderme adımlarını ve sık karşılaşılan durumların kesin çözümlerini özetler.

## 1. İlk adım: Studio Teşhis

Bir alan adı açılmıyor, 502/500 hatası veriyor, sertifika yenilenmiyor ya da posta gitmiyorsa önce panelde **Teşhis** ekranını (veya alan adı satırındaki **Teşhis et** düğmesini) çalıştırın. Studio Teşhis; DNS, Nginx, PHP-FPM, Apache, SSL, dosya izinleri, disk/kota, veritabanı ve posta günlüklerini okuyup sorunu kanıtıyla raporlar.

## 2. Güncelleme engelleri (`update-check.sh`)

Ön denetimi değişiklik yapmadan tek başına çalıştırabilirsiniz:

```bash
cd /opt/studio-panel-installer && sudo bash update-check.sh
```

| Hata / Engel | Neden | Çözüm |
|---|---|---|
| **Boşta ... MB var (en az 700 MB)** | Derleme için bellek+takas yetersiz | Geçici takas (swap) alanı ekleyin veya bellek tüketen gereksiz süreçleri kapatın. |
| **Boş disk yetersiz** | Veri boyutunun 2 katı + 5 GB boş alan yok | Eski yedekleri veya gereksiz Docker imajlarını temizleyin (`docker image prune`). |
| **Çekirdekte IPv6 kapatılmış (`ipv6.disable=1`)** | Nginx IPv6 dinleme soketini açamıyor | GRUB çekirdek parametresinden `ipv6.disable=1` kaldırın. IPv6 kullanmak istemiyorsanız yalnızca `net.ipv6.conf.all.disable_ipv6=1` yeterlidir. |
| **Kurulu panel v1.0.0'dan eski** | Ara şema eksik | Önce `v1.0.0` sürümüne, ardından `v3.0.0` sürümüne yükseltin ([UPGRADE_TO_V3_TR.md](UPGRADE_TO_V3_TR.md)). |
| **Elle değiştirilmiş dosyalar var** | `/opt/studio-panel-installer` içinde yerel değişiklik | `git status` ve `git diff` ile değişiklikleri kontrol edip geri alın (`git checkout -- .`). |
| **Güncelleme yarıda kaldı** | Sunucu kapandı veya SSH koptu | `sudo bash /opt/studio-panel-installer/update.sh --recover` çalıştırın. |

## 3. Web sitesi, PHP ve `.htaccess`

- **502 Bad Gateway / PHP yanıt vermiyor:** Alan adının **Web ve PHP** sekmesinde etkin PHP sürümünü ve havuz durumunu kontrol edin. `memory_limit` veya `max_execution_time` düşükse artırın.
- **Nginx ve Apache (`.htaccess`) kipi:**
  - Varsayılan **Nginx + PHP-FPM** kipi en yüksek hızı verir; `.htaccess` dosyalarını okumaz (yönlendirme ve hata sayfaları panelden yönetilir).
  - `.htaccess` gereken WordPress, Laravel veya klasik PHP siteleri için **Web ve PHP** ekranından motoru **Apache (`.htaccess`)** kipine alabilirsiniz. Apache her site için kendi sistem kullanıcısıyla çalışır ve doğrudan dışarıya kapalıdır (Nginx ters vekili arkasındadır).
  - **Desteklenen `.htaccess` yönergeleri:** `RewriteEngine`, `RewriteBase`, `RewriteCond`, `RewriteRule` (`mod_rewrite`), `Header` (`mod_headers`), `ExpiresActive`/`ExpiresByType` (`mod_expires`), `ErrorDocument`, `DirectoryIndex`, `Options -Indexes`, `Require`/`Files`/`FilesMatch` erişim kuralları.
  - **Kısıtlı/engelli yönergeler:** Komşu site soketine `SetHandler` / `proxy:unix:` yönlendirmesi, `.htaccess` dosyasının dışarıdan okunması (403) ve sunucu geneli `php_admin_value` geçersiz kılmaları engellidir. `/.well-known/acme-challenge/` yolu her kipte Nginx tarafından öncelikli sunulur.
- **Laravel `public` klasörü:** **Web ve PHP** ayarında belge kökünü `public/app/public` (veya projenizin `public` alt klasörü) olarak seçin.

## 4. SSL sertifikası ve DNS

- **Sertifika alınamıyor:** Alan adının A (ve kullanılıyorsa AAAA) kaydı bu sunucuyu göstermeli ve 80 portu dışarıdan açık olmalıdır. Cloudflare arkasındaysanız geçici olarak proxy (turuncu bulut) kapatılıp denenebilir.
- **Ek alan adı (`aliases_missing`) sertifikaya girmedi:** Ek adın DNS A kaydı bu sunucuyu göstermiyor veya henüz yayılmamıştır. DNS yayıldıktan sonra **SSL** sekmesinden sertifikayı yenileyin.
- **DNSSEC zinciri bozuk uyarısı:** Alan adı firmanızdaki DS kaydı sunucudaki etkin anahtarla uyuşmuyordur. **DNS → DNSSEC** ekranındaki güncel DS kaydını alan adı firmanıza girin veya eski sunucunun şifreli ayar yedeğini kurtarma anahtarıyla geri yükleyin.

## 5. E-posta teslimatı ve aktarım

- **İletiler karşı tarafa ulaşmıyor:** **Araçlar → Posta teslimatları** ve **Posta kuyruğu** ekranlarından SMTP yanıt kodunu okuyun. Bulut sağlayıcınız 25 numaralı çıkış portunu kapatmışsa **Posta sunucusu → SMTP aktarımı** bölümünden TLS doğrulamalı bir aktarım sunucusu (587 veya 2525) tanımlayın.
- **Harici posta (Microsoft 365 / Google Workspace):** Alan adının **E-posta → Posta yönü** ayarını *Harici sunucu* yapın; yerel sunucudan o alan adına giden iletiler yanlışlıkla yerel kutuya düşmez.

## 6. Kaynak sınırları (cgroup v2) ve disk kotası

- **Müşteriler ekranında "Kaynak sınırları zorlanamıyor" uyarısı:** Sunucu çekirdeğinde cgroup v2 (`cpu`, `memory`, `pids`, `io`) denetleyicilerinin açık olması gerekir. Durumu denetlemek için:
  ```bash
  stat -fc %T /sys/fs/cgroup
  cat /sys/fs/cgroup/cgroup.controllers
  ```
- **Çekirdek disk kotası etkin değil:** Bulut çekirdeklerinde `quota_v2` modülü ayrı pakette olabilir (`sudo apt install linux-modules-extra-$(uname -r)`). ext4 için `prjquota`, XFS için `pquota` bağlama seçeneği gerekir ([QUOTA_MANAGEMENT.md](QUOTA_MANAGEMENT.md)).

## 7. Günlük toplama (destek için)

Destek veya hata bildirimi paylaşmadan önce parola, token ve özel anahtarları temizlediğinizden emin olun:

```bash
NAME=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' /opt/studio-panel-installer/.env)
docker logs --tail 100 "$NAME"
docker exec "$NAME" tail -n 80 /var/www/vhosts/studio-panel/ops/api.log
journalctl -u studio-panel-update -n 80 --no-pager
```
