# Hesaplar, abonelik, ekip ve işlem sınırları

## Roller

| Rol | Neyi yönetir |
|---|---|
| Yönetici | Sunucu, bütün hesaplar, paketler |
| Bayi | Yalnız kendi açtığı müşteriler ve kendi alan adları. Özel limit veremez, yöneticinin askısını kaldıramaz |
| Müşteri | Yalnız kendi alan adları, uygulamaları, yedekleri ve ekibi |
| Ekip üyesi | Bir hesabın içinde, yalnız verilen alanlar ve alan adları; "görüntüle" veya "değiştir" |

Ekip üyesinin ayrı e-postası, parolası ve iki adımlı girişi vardır. Yetki **varsayılan olarak kapalıdır**: `lib/members.ts`
listesinde olmayan uç üyeye açılmaz, sonradan eklenen bir özellik kendiliğinden yetki sızdırmaz. Yetki her istekte yeniden okunur;
değişiklik açık oturumda hemen geçerli olur. Üye alan adı açamaz, silemez, API anahtarı üretemez, ekibi yönetemez. Bayinin ekip üyesi
bayinin müşterilerini göremez.

Yedekler alanında "değiştir" yetkisi geri yüklemeyi, "görüntüle" yetkisi yedeği indirmeyi içerir; yedekte sitenin bütün verisi
bulunduğu için bu yetkiyi yalnız tam güvendiğiniz kişiye verin.

## Abonelik

Aboneliği olmayan hesap süresizdir. Güncelleme var olan hiçbir hesaba tarih, limit veya kısıtlama koymaz.

- **Özel limit** paketteki sayısal sınırın yerine geçer; paketin yetkileri (uygulama, GitHub, mağaza) özel limitle değişmez.
- **Paket değişimi** hiçbir şeyi silmez. Yeni sınırın üstünde kalanlar çalışmaya devam eder, yenisi açılamaz; ekran bunu önceden listeler.
- **Yenileme** eski yenileme tarihinden uzatır. 31 Ocak + 1 ay = 28 Şubat.
- **Süre dolunca** varsayılan yalnız bildirimdir. "Askıya al" seçilirse ek süre de bitince hesap askıya alınır; yenileme bu askıyı kaldırır.

## Site durdurma ve askı ayrı işlemlerdir

Site durdurma tek alan adının yayınını kapatır. Askı hesabın tamamına uygulanır, ne olacağını seçersiniz:

| Hizmet | Varsayılan | Seçenekler |
|---|---|---|
| Web | Kapalı (503) | Açık, kapalı |
| E-posta | Alır ve okur, gönderemez | Açık, gönderim kapalı, giriş de kapalı (gelen posta kutuda birikir) |
| FTP | Kapalı | Açık, kapalı |
| Zamanlanmış görev | Yeni görev başlamaz | Açık, kapalı |
| Uygulama | Durur | Açık, kapalı |
| Panel | Salt okunur; yedek alıp indirebilir | Salt okunur, kapalı |
| DNS, veritabanı verisi, yedekler | Değişmez | Askı bunlara dokunamaz |
| SSH | Müşteriye hiç verilmez | Yok |
| Bayinin müşterileri | Etkilenmez | Yok |

**Askı kalkınca yalnız askının kapattıkları açılır.** Askı, hizmetlerin kendi açık/kapalı kaydını değiştirmez; site ve uygulamada
kendi yaptığı durdurmayı ayrıca işaretler. Müşterinin önceden kapattığı site, kutu, FTP hesabı ve görev kapalı kalır. Yarıda kalan
askı veya açma, birkaç dakikada bir çalışan tur tarafından tamamlanır.

## İşlem sınırları

| Sınır | Nasıl uygulanır | Kapsam |
|---|---|---|
| CPU, bellek, süreç, disk G/Ç | cgroup v2 (`cpu.max`, `memory.max`, `pids.max`, `io.max`) | Hesabın PHP, Apache, Redis ve görevlerinin toplamı |
| Eşzamanlı dinamik istek ve bağlantı | Nginx `limit_conn`, aşan istek 429 | Alan adı başına |
| PHP işçisi, bellek, süre | PHP-FPM havuzu | Alan adı başına |
| Veritabanı bağlantısı | PostgreSQL `CONNECTION LIMIT`, MariaDB `MAX_USER_CONNECTIONS` | Veritabanı kullanıcısı başına |
| Disk ve dosya sayısı | ext4 veya XFS proje kotası, bkz. [QUOTA_MANAGEMENT.md](QUOTA_MANAGEMENT.md) | Hesap |
| Uygulama belleği ve CPU'su | Uygulama hesabının systemd dilimi | Hesap |

Panel **ölçüleni** ve **zorlananı** ayrı gösterir (`GET /api/limits`). `enforced: false` ise sınır yalnız kayıttır, `reason` nedeni ve
çözümü yazar. Gerekenler:

- cgroup v2: `stat -fc %T /sys/fs/cgroup` çıktısı `cgroup2fs` olmalı. Ubuntu 22.04, 24.04 ve Debian 12 böyledir.
- Disk G/Ç sınırı için site dosyaları tek bir diske karşılık gelen bir dosya sisteminde olmalı.
- v3 altyapısı. Eski sürümden geçişte konteyner bir kez yeniden oluşturulur.

Sınır konan hesabın siteleri ortak PHP ana sürecinden ayrılıp kendi ana süreciyle çalışır (site başına yaklaşık 15–25 MB ek bellek).
Geçiş sırasında o sitenin PHP'si bir saniyeden kısa süre bekler. Sınırsız hesaplarda hiçbir şey değişmez.
Posta, FTP ve MariaDB/PostgreSQL sunucu süreçleri bütün hesaplarca ortaktır; bunların işlemci kullanımı hesap başına sınırlanmaz.

## Sorun çıkarsa

- Site 503: `Müşteriler` ekranında askı işareti var mı? Yoksa alan adının yayını ayrıca durdurulmuştur.
- Bütün sınırları geri almak: paketteki sınırları boşaltın. Bir dakika içinde gruplar ve Nginx kuralı silinir.
- Sınır "zorlanmıyor": `docker exec PANEL sudo -n /opt/panel-template/ops/scripts/root.sh limits-ctl.py status`

## Denenenler

`tests/regression/accounts.sh`, `members.sh`, `site-limits.sh`, `isolation.sh`, `tenants.sh`, `tests/quota-kernel-test.sh` (ext4 ve XFS),
`apps/api/src/lib/accounts-self-test.ts` (bütün rotalar taranır).
