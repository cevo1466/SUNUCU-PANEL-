# Güncelleme ve geri dönüş

## İki tür güncelleme

| | Yönetim güncellemesi | Altyapı güncellemesi |
| --- | --- | --- |
| Ne değişir | Panelin web'i, API'si, betikleri ve şeması | Nginx, PHP, MariaDB, PostgreSQL, Redis, BIND, posta, FTP paketleri ve açılış betiği |
| Nasıl | Çalışan konteynerin içinde, yan yana geçişle | Panel konteyneri yeniden kurulur |
| Siteler, posta, FTP, DNS, veritabanları | Çalışmaya devam eder | Kısa süre kapanır |
| Komut | Panelde **Güncelle** veya `sudo bash update.sh` | `sudo bash update.sh --infra` |

`update.sh` hangisinin gerektiğini kendisi seçer: yeni sürümün `deploy/infra-level` değeri çalışan konteynerinkiyle
aynıysa yönetim güncellemesi yapar. Farklıysa altyapıyı da yeniler; panel bunu **Güncelle** penceresinde baştan söyler.

Ölçülen kesintiler [TEST_REPORT.md](TEST_REPORT.md) içindedir.

### Güncelleme öncesi denetim

`update.sh` hiçbir şeye dokunmadan önce `update-check.sh`'ı çalıştırır: işletim sistemi, bellek, boş disk ve dosya
sayısı, IPv6 çekirdek desteği, şemanın bu sürüme yükseltilebilir olması, MariaDB/PostgreSQL sürümü, altyapı
kesintisi gerekip gerekmediği ve son yedeğin yaşı. Engel varsa nedenini ve çözümünü yazıp durur; o ana kadar hiçbir
şey değişmemiştir. Denetimi tek başına, istediğiniz zaman çalıştırabilirsiniz:

```bash
cd /opt/studio-panel-installer && sudo bash update-check.sh
```

### Yönetim güncellemesi adım adım

1. Yeni imaj derlenir. MariaDB ve PostgreSQL'in dökümü alınır (`data/upgrade-backups/<zaman>`).
2. Yeni sürüm, konteynerde `/opt/panel-releases/<zaman>` klasörüne konur.
3. **Deneme:** panel veritabanının kopyası çıkarılır, yeni şema ona uygulanır ve yeni sürüm yan portta (3100/3101)
   açılıp sınanır. Burada sorun çıkarsa çalışan panele hiç dokunulmamış olur.
4. Şema gerçek veritabanında genişletilir. Eski panelin onunla çalıştığı doğrulanır.
5. Yeni sürüm yan portta gerçek verilerle açılır; **yeni** istekler ona yönlenir. Süren istekler eski süreçte biter
   (en çok 2 dakika).
6. Asıl süreçler yeni sürümle açılır, sağlık denetiminden geçer, yönlendirme kalkar.
7. Uygulama servisi (agent) yalnız kodu değiştiyse yenilenir; bu sırada uygulamaların kapılarını geçici bir kopya
   açık tutar. Müşterilerin ayrı uygulama ortamları da aynı yolla, sırayla yenilenir.
8. Kuruluysa güvenlik servisi yeni koda geçer; güvenlik duvarı kuralları ve engeller yerinde kalır.

5. veya 6. adımda sorun çıkarsa eski sürüm aynı yolla geri gelir.

### Altyapı güncellemesi

Konteyner durur, veritabanları ve posta düzgün kapanır, yeni imajla açılır. Önce Nginx ve PHP, sonra veritabanları ve
panel açılır. Yeni sürüm açılmazsa eski imaj ve eski panel dosyaları geri gelir.

Bekleyen altyapı paketleri panelde **Güncellemeler** kutusunda ve `data/upgrade-backups/infra-pending`
dosyasında görünür. Güvenlik düzeltmeleri de buradan gelir: **ayda en az bir kez bakım saatinde `--infra` çalıştırın.**

## Geri dönüş müşteri verisine dokunmaz

v2.0.0'da başarısız güncelleme, PostgreSQL'in tamamını güncelleme öncesi kopyasına çeviriyordu; o arada müşteri
veritabanlarına yazılan kayıtlar siliniyordu. v2.1.0'dan itibaren hiçbir geri dönüş veritabanını geri almaz. Bunun
için şema yalnız **genişler**: `npm test`, tablo/sütun silen, yeniden adlandıran veya daraltan adımı reddeder.

Dökümlerden geri yükleme elle yapılır ve yalnız paneli kapsamalıdır:

```bash
gzip -dc data/upgrade-backups/<zaman>/postgres-all.sql.gz > /root/pg.sql
```

Dosyada `\connect studio_panel` ile başlayan bölüm panelin kendi verisidir; diğer bölümler müşteri veritabanlarıdır.
Müşteri bölümlerini geri yüklemek, güncellemeden sonra yazılan kayıtları siler.

## Yarıda kesilme

Panelden başlatılan güncelleme sırasında sunucu kapanırsa açılışta kendiliğinden toparlanır. Elle çalıştırılmışsa:

```bash
sudo bash /opt/studio-panel-installer/update.sh --recover
```

Çıkış kodu: `0` yeni sürüm çalışıyor, `1` eski sürüm çalışıyor, `3` panel yanıt vermiyor (elle bakım gerekir).

SSH bağlantısı koparsa konteynerin içinde başlamış geçiş sürer; aynı komut onun bitmesini bekler, sonra hangi sürümün
kaldığını söyler.

Altyapı güncellemesinden (`--infra`) hemen önce çalışan konteynerin bir kopyası `<konteyner>:infra-previous` olarak
saklanır. Önceki imaj açılmazsa bu kopyaya dönülür; güncelleme başarıyla bitince silinir.
Kopya ve dosya yedeği siteler açıkken alınır; kesinti yalnız dosyalar kopyalanıp konteyner yeniden açılırken sürer.

## v3.0.0'a geçiş

Adım adım hazırlık, sürüme göre yükseltme yolları (`v1.0.0`, `v2.0.0`, `v2.0.1`, `v2.1.0`, `v2.2.0` ve etiketsiz
kurulum), beklenen kısa bakım penceresi (`deploy/infra-level = 2`), kurtarma ve yükseltme sonrası kontroller için
[UPGRADE_TO_V3_TR.md](UPGRADE_TO_V3_TR.md) rehberine bakın.

## v2.2.0'dan v2.1.0'a elle dönmek

Önce DNSSEC, ikincil DNS, ayrı uygulama ortamları ve güvenlik servisi kapatılır:
[MIGRATION_V2_1_TO_V2_2.md](MIGRATION_V2_1_TO_V2_2.md#geri-donus).

## v2.1.0'dan v2.0.0'a elle dönmek

Bkz. [MIGRATION_V2_TO_V2_1.md](MIGRATION_V2_TO_V2_1.md#geri-donus).

## v1.0.0'dan geçince
1. Mevcut siteler olduğu gibi çalışmaya devam eder.
2. PHP siteleri için panelde güvenlik uyarısı çıkar; siteleri uygun bir saatte tek tek geçirin.
3. Yeni özellikler (dış yedek, iki adımlı giriş) siz açmadıkça kapalıdır.

## v1.0.0'a elle dönmek
1. Önce izole siteleri panelden **geri alın**; eski sürüm ayrı kullanıcıları tanımaz.
2. Eski imaj ve kaynakla açın. Yeni tablolar kalır, eski sürüm onları kullanmaz.
3. Eski sürümde iki adımlı giriş denetlenmez.

Uygulamalar modülü açıksa önce uygulamaların alan adlarını ayırın, sonra `sudo bash apps-module.sh disable`
çalıştırın; eski sürüm uygulamaya bağlı alan adını tanımaz. Uygulamaların verisi silinmez.

## Uygulamalar
Uygulama yayınlamak paneli, siteleri, DNS'i veya postayı durdurmaz. Uygulama sürümüne dönmek veritabanını geri almaz.
Mağaza uygulamasında her sürümün kendi verisi vardır: eski sürüme dönünce sonradan eklenen kayıtlar görünmez.

Sunucu tamamen kaybolursa: [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md).

## Yeni sürüm hazırlayanlar için

- Şemadan bir şey silinecekse, onu kullanan son sürümden **bir sonraki** sürümde silinir ve gerekçesi
  `packages/db/src/self-test.ts` içindeki listeye yazılır.
- `Dockerfile`, `compose.yaml`, `deploy/container-init.sh` veya `deploy/proxy/Dockerfile` değişince
  `tests/infra-level-test.sh` durur. Yeni panel bu değişikliğe muhtaçsa `deploy/infra-level` artırılır; bu, bütün
  kurulumlarda kısa kesinti demektir. Muhtaç değilse yalnız özet yenilenir.
