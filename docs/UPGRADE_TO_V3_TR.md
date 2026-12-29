# Studio Panel v3.0.0 Yükseltme Rehberi

Bu rehber mevcut bir Studio Panel kurulumunu **v3.0.0** sürümüne güvenle yükseltmek, beklenen bakım penceresine hazırlanmak ve yükseltme sonrası kontrolleri yapmak içindir.

> [!IMPORTANT]
> **Kısa bakım penceresi (`deploy/infra-level = 2`):** v3.0.0, çoklu PHP (8.3/8.4/8.5), süreç yalıtımı (`hidepid=2`), IPv6 iç/dış ağı ve cgroup v2 alt grup hazırlığı için panel konteynerini **bir kez** yeniden kurar. Bu sırada barındırılan siteler, DNS, posta, FTP ve veritabanları kısa süreliğine durur; müşteri verisi ve ayarları korunur. Yoğun olmayan bir bakım saatinde yükseltin.

## 1. Kurulu sürümü öğrenin

Panel arayüzünde **Araçlar ve ayarlar → Sunucu → Güncellemeler** ekranından veya sunucu terminalinden kurulu sürümü öğrenin:

```bash
cd /opt/studio-panel-installer
git describe --tags --exact-match 2>/dev/null || git rev-parse --short HEAD
cat data/state/update/status.json | jq '{current, latest, maintenance, infra}'
```

## 2. Sürüme göre yükseltme yolu

| Kurulu sürüm | Desteklenen yol | Not |
|---|---|---|
| **v2.2.0** | Doğrudan v3.0.0 | Önerilen en kısa geçiş. `infra-level` 1 → 2 artışı nedeniyle bir kez kısa kesinti olur. |
| **v2.1.0** | Doğrudan v3.0.0 | Tüm veritabanı göçleri eklemeli ve geriye uyumludur. |
| **v2.0.1** | Doğrudan v3.0.0 | Çoklu müşteri, paket, DNS, posta ve yedekler korunur. |
| **v2.0.0** | Doğrudan v3.0.0 | v2.0.0'dan geçişte yeni altyapı ve şema tek seferde uygulanır. |
| **v1.0.0** | Doğrudan v3.0.0 | Mevcut PHP siteleri ortak kullanıcıyla çalışmayı sürdürür; yükseltme sonrası panelden tek tek site yalıtımına geçirilebilir. |
| **Etiketsiz (v1.0.0 sonrası)** | Doğrudan v3.0.0 | Şema `1788300000000_ssl-custom` veya sonrasındaysa `update-check.sh` izin verir. |
| **v1.0.0 öncesi** | Önce `v1.0.0`, sonra `v3.0.0` | `update-check.sh` hiçbir değişiklik yapmadan durur. |

## 3. Yükseltme öncesi hazırlık ve yedek doğrulama

1. **Panel ve site yedeklerini alın ve kurtarma anahtarını saklayın:**
   - Panelde **Yedekler → Panel ayarları** bölümünden güncel yedek alın.
   - **Kurtarma anahtarını göster** seçeneğiyle `AGE-SECRET-KEY-1...` anahtarını sunucu dışında (şifre yöneticisi vb.) saklayın. Bu anahtar arşiv içine yazılmaz.
   - Mümkünse sunucu dışı yedeklemenin (S3/R2/B2) son gönderiminin başarılı olduğunu doğrulayın.
2. **Disk, bellek ve ön denetimi çalıştırın:**
   ```bash
   cd /opt/studio-panel-installer
   df -h /opt/studio-panel-installer
   free -m
   git fetch origin --tags
   ```
   `update-check.sh` en az **700 MB** boş bellek+takas, veri boyutunun 2 katı + **5 GB** boş disk, yeterli inode, çalışan IPv6 çekirdek desteği ve uyumlu şema arar. Engel varsa hiçbir dosya değiştirilmeden nedenini yazar ve durur.
3. **Elle değiştirilmiş dosya olmadığını doğrulayın:**
   ```bash
   cd /opt/studio-panel-installer
   git status --short --untracked-files=no
   ```
   Çıktı boş olmalıdır; elle değiştirilmiş izlenen dosya varsa güncelleyici dosyalarınızı korumak için durur.

## 4. Yükseltme adımları

### Yöntem A: Panel arayüzünden (önerilen)

1. Yönetici hesabıyla panele girin.
2. **Araçlar ve ayarlar → Sunucu → Güncellemeler** sayfasına gidin ve **Şimdi denetle** düğmesine basın.
3. **v3.0.0** sürümünün ve *"kısa bakım penceresi"* uyarısının göründüğünü doğrulayın.
4. **Güncelle** düğmesine tıklayıp onaylayın. Güncelleme arka planda `studio-panel-update.service` tarafından yürütülür; panel yeniden açılırken sayfa bunu otomatik izler.

### Yöntem B: Sunucu terminalinden

```bash
cd /opt/studio-panel-installer
sudo git fetch origin --tags
sudo git checkout --detach v3.0.0
sudo bash update-check.sh
sudo bash update.sh
```

`update.sh`, `deploy/infra-level` artışını kendisi algılar; ayrıca `--infra` vermeniz gerekmez.

## 5. Beklenen bakım ve kesinti

- Yönetim güncellemelerinde (aynı `infra-level`) müşteri servislerinde kesinti yaşanmaz (`0,0 sn`).
- **v2.x → v3.0.0** geçişinde (`infra-level` 1 → 2) konteyner yeniden kurulur; siteler, DNS, posta, FTP ve veritabanları konteyner kapanıp yeniden açılana dek tek bir kısa kesinti yaşar. GitHub Actions yükseltme testlerindeki ölçümler:
  - `v2.2.0 → v3.0.0` (toplam 142 sn): HTTP/HTTPS 21,8 sn · PHP 22,3 sn · MariaDB 22,5 sn · PostgreSQL 24,0 sn · FTP 26,0 sn · IMAP/POP3 26,1 sn · SMTP 26,2 sn · Panel 26,8–27,6 sn · DNS 30,0 sn (**0 yazma kaybı**).
  - `v2.0.1 / v2.1.0 → v3.0.0` (toplam 147–153 sn): servis bazında 20,8–32,2 sn tek kesinti (**0 yazma kaybı**).
  - Gerçek VDS'te süre donanım ve veri boyutuna göre değişir; ayrıntılı tablo [TEST_REPORT.md](TEST_REPORT.md) içindedir.
- Güncelleme sırasında kabul edilen yazmalar kaybolmaz; MariaDB ve PostgreSQL dökümleri kesinti öncesinde `data/upgrade-backups/<zaman>/` altına alınır.

## 6. Kurtarma ve geri dönüş

- **Yarıda kesilme (elektrik / SSH kopması / yeniden başlatma):**
  ```bash
  sudo bash /opt/studio-panel-installer/update.sh --recover
  ```
  Çıkış kodları: `0` yeni sürüm ayakta, `1` eski sürüme güvenle dönüldü, `3` elle inceleme gerekli (`journalctl -u studio-panel-update -n 100`).
- **Veri güvenliği:** v2.1.0 sonrası sürümlerde geri dönüş veritabanını eski dökümle **ezmez**; güncelleme sırasında müşteri veritabanlarına gelen yeni kayıtlar korunur. Veritabanı göçleri eklemelidir, eski panel yeni şema ile açılabilir.
- Ayrıntılı geri dönüş ve sunucu kaybı adımları için [UPGRADE_AND_ROLLBACK.md](UPGRADE_AND_ROLLBACK.md) ve [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md) belgelerine bakın.

## 7. On dakikalık yükseltme sonrası son denetim

Yükseltme tamamlandıktan sonra sırayla şu kontrolleri yapın:

1. **Panel ve servis sağlığı:**
   ```bash
   NAME=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' /opt/studio-panel-installer/.env)
   docker exec "$NAME" curl -fsS http://127.0.0.1:3001/api/health
   docker exec "$NAME" sh -c 'doveconf -n >/dev/null && named-checkconf && postfix check'
   ```
2. **Siteler ve SSL:** Her önemli alan adını tarayıcıda HTTPS ile açın; PHP sürümü ve yönlendirmelerin beklenen yanıtı verdiğini doğrulayın.
3. **Studio Teşhis:** Panelde **Teşhis** sayfasından en kritik siteniz için tek tıkla tam teşhis çalıştırın.
4. **E-posta ve DNS:** Bir test iletisi gönderip alın; **Araçlar → Posta kuyruğu** ekranında takılı ileti olmadığını doğrulayın.
5. **Yedek ve kurtarma anahtarı:** **Yedekler** ekranında şifreli ayar yedeği anahtarının *saklandı* durumunda olduğunu kontrol edin ve ilk v3.0.0 yedeğini alın.
6. **Güncelleme günlüğü:** `cat /opt/studio-panel-installer/data/state/update/status.json | jq '{current, last_update}'` çıktısında `status: "success"` ve `version: "v3.0.0"` görünmelidir.
