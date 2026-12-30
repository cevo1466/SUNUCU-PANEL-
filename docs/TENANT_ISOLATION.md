# Müşteri yalıtımı

Hangi sınırı ne uygular, nerede sınanır ve nerede biter?

## Roller

| | Yönetici | Bayi | Müşteri | Ekip üyesi |
| --- | --- | --- | --- | --- |
| Ana alan adı ekleme / silme | her zaman | paketi izin veriyorsa (kendisi ve müşterisi; aile kotası dahilinde) | paketi izin veriyorsa (`allow_domain_create` / `allow_domain_delete`, `max_domains` dahilinde) | hayır |
| Domain, posta, veritabanı, DNS, SSL, FTP, WordPress, yedek | hepsi | kendi müşterileri (paket yetkisi kesişimiyle) | kendisi (paket yetkileri dahilinde) | yalnız verilen alanlar ve alan adları |
| Uygulamalar | hepsi | kendisi ve müşterileri | kendisi | yalnız `apps` alanı verilmişse |
| Uygulama sahibi değiştirme, sunucu ekleme, paket açma | evet | hayır | hayır | hayır |
| GitHub ve Cloudflare API anahtarları | global / kendi | yalnız kendi eklediği; müşterisininkini göremez | yalnız kendi eklediği (asla global sunucu anahtarı değil) | hayır |
| Sistem konteynerleri, Docker ekranı, sunucu dosyaları | evet | hayır | hayır | hayır |

Bayi, kendi paketinde olmayan izni müşterisine veremez: geçerli yetki, müşterinin paketi ile bayinin paketinin
**ortak** kısmıdır. Bayinin toplam kaynak kotaları (`max_domains`, alt alan adı, alias, veritabanı, posta, FTP, cron, disk, uygulamalar)
bayi ve tüm müşterileri arasında aile kilidiyle paylaşılır. Alan adı ekleme ve alias oluşturmada çift yönlü `foreignParent` /
`foreignChild` gasp koruması ve isteğe bağlı zorunlu DNS TXT (`_studiopanel-verify.<domain>`) sahiplik doğrulaması uygulanır.

## Katmanlar

| Kaynak | Sınırı uygulayan | Test |
| --- | --- | --- |
| Site dosyaları, PHP | Site başına Linux kullanıcısı, PHP havuzu ve `open_basedir` | `isolation` |
| Süreç listesi, çekirdek günlüğü | `/proc` `hidepid=2`; site kullanıcısı yalnız kendi süreçlerini görür, `/dev/kmsg` kapalıdır | `isolation` |
| Yetki yükselten dosyalar | `sudo` yalnız panel kullanıcısına açıktır; diğer setuid dosyalar kaldırıldı (`postdrop`, `postqueue`, `unix_chkpwd` posta ve parola denetimi için kalır) | `isolation` |
| Panelin root işlemleri | Tek kapı `ops/scripts/root.sh`; işlem listesi sabittir, her betik girdisini kendisi doğrular | `root-gate` (yaklaşık 2.000 kötü niyetli çağrı) |
| Redis | Site başına ayrı süreç, kullanıcı, parola ve yalnız o sitenin girebildiği Unix soketi | `redis` |
| Disk | Dosya sistemi proje kotası (açıksa); yoksa yalnız ölçüm ([QUOTA_MANAGEMENT.md](QUOTA_MANAGEMENT.md)) | `quota`, `quota-kernel-test.sh` |
| Uygulama sahipliği | API'de her uçta sahiplik sorgusu; veritabanında `app_owner_guard` tetikleyicisi | `tenants` |
| Uygulama limitleri | API (sayı, günlük yayın, eş zamanlı derleme, hedef sunucu) ve agent (CPU, RAM, derleme süresi, disk, Compose) | `tenants`, `node-vm-test.sh` |
| Uygulama derlemesi | Hesap başına ayrı BuildKit konteyneri ve önbelleği; Docker soketi ve sunucu klasörü verilmez | `node-vm-test.sh` |
| Uygulama çalışması | Rootless Docker, uygulama başına ayrı ağ; özel ağlar, panel ve bulut üstveri adresi kapalı | `apps-deploy-test.sh`, `node-vm-test.sh` |

Sayım kuralları:

- Bir uygulamanın belleği, ayarındaki değer ile **çalışan sürümünkinin büyüğüdür**. Ayarı küçültmek, yeniden
  yayınlanana kadar yer açmaz; eski ve büyük bir sürüme dönmek de paketi aşamaz.
- Compose projesinde uygulamanın sınırı **bütün servislerin toplamıdır**. Dosyada kendi sınırı yazan servis onu alır,
  kalanı ötekiler eşit bölüşür. (Yöneticinin kendi projelerinde sınır eskisi gibi servis başınadır.)
- Mağaza uygulamasının yanındaki veritabanı da sayılır.
- Bayinin günlük yayın ve eş zamanlı derleme sınırı bütün müşterilerinin toplamıdır.
- Bayi, uygulaması olan müşteriyi silemez; önce uygulamalar silinir. Yönetici silerse uygulamalar kendisine geçer.

Tetikleyici son savunmadır: panel kodunda bir hata olsa bile veritabanı, bir müşterinin uygulamasını başka hesabın alan
adına veya GitHub bağlantısına bağlayan kaydı reddeder.

## Müşteriye uygulama yayınlamayı açmak

Varsayılan olarak **kapalıdır**. Yükseltme hiçbir müşteriye kendiliğinden yetki vermez; var olan uygulamalar yöneticide
kalır.

1. Uygulamalar modülünü açın (`sudo bash apps-module.sh enable`).
2. **Müşteriler ve paketler → Hosting paketleri**: "Uygulama yayınlama"yı açın; uygulama sayısı, CPU, RAM, disk, derleme süresi, eş zamanlı
   derleme ve günlük yayın sınırlarını girin.
3. GitHub, otomatik yayın, mağaza ve Compose izinlerini ayrı ayrı seçin.
4. İzin verilen sunucuları seçin. Hiçbiri seçilmezse müşteri uygulama kuramaz.
5. İsterseniz var olan bir uygulamayı uygulama sayfasındaki **Sahibi** alanından müşteriye verin.

Paketten izin kaldırılınca çalışan uygulama silinmez; müşteri yeni yayın yapamaz ve otomatik yayın durur.

## Müşteriye ayrı uygulama ortamı

Bütün uygulamalar varsayılan olarak ortak ortamda, tek bir yetkisiz kullanıcının Docker'ında çalışır. Ayrı ortamı olan
müşterinin uygulamaları ise kendi Linux kullanıcısında ve kendi Docker'ındadır.

| | Ortak ortam | Ayrı ortam |
| --- | --- | --- |
| Linux kullanıcısı | `sp-apps` | `sp-apps-h<hesap no>`, kendi numara aralığıyla |
| Docker, imajlar, derleme önbelleği, ağlar | ortak | yalnız bu müşterinin |
| Kaynak kodu, ortam değişkenleri, günlükler, veri alanları | aynı kullanıcıda | başka müşterinin kullanıcısı okuyamaz |
| Uygulama servisi | `<panel>-apps` | `<panel>-apps-h<hesap no>` |
| Disk sınırı | ölçülür, aşan uygulama durdurulur | proje kotası açıksa çekirdek uygular |

### Açmak

Ortam yeni bir Linux kullanıcısı kurduğu için panelden değil, sunucuda root ile açılır. Hesap numarası panelde
**Uygulamalar → Çalışma ortamları** sayfasındadır.

```bash
sudo bash /opt/studio-panel-installer/apps-accounts.sh enable <hesap no>
```

Komut paneli, siteleri ve ortak uygulamaları durdurmaz. Müşterinin **yeni** uygulamaları bundan sonra kendi ortamında
kurulur. Var olan hiçbir uygulama kendiliğinden taşınmaz.

### Var olan uygulamayı taşımak

Uygulama sayfası → **Ayarlar → Çalışma ortamı → Ayrı ortama taşı**. Yalnız yönetici yapabilir.

1. Kalıcı verisi olan uygulama kapanır ve verisi yeni ortama kopyalanır. Verisi olmayan uygulama açık kalır.
2. Uygulama yeni ortamda yeniden yayınlanır. Sağlık kontrolünü geçince ziyaretçiler ona çevrilir.
3. Geçemezse eski kopya kendiliğinden geri açılır, yarım kopya silinir.
4. Eski kopya silinmez; kapalı bekler ve diskte yer tutar. **Eski kopyaya dön** ile geri dönülür, **Eski kopyayı sil**
   ile kalıcı olarak kaldırılır. Taşımadan sonra yazılan veri eski kopyada yoktur.

### Kapatmak

`apps-accounts.sh disable <hesap no>` yalnız içinde uygulama kalmamış ortamı kapatır ve dosyalarını silmez. v2.1.0'a
dönmeden önce uygulamaları ortak ortama taşıyın: eski sürüm ayrı ortamları tanımaz.

## Bilinen sınırlar

Bunlar kabul edilmiş risklerdir; güvenmediğiniz müşteriye yetki vermeden önce okuyun.

- **Ortak ortam.** Ortak ortamdaki uygulamalar aynı yetkisiz kullanıcının Docker'ında çalışır. Konteynerden kaçan bir
  saldırgan root olmaz ve panelin verisine ulaşamaz, ama aynı Docker'daki diğer uygulamaları görebilir. Ayrı ortam bunu
  engeller; çekirdek yine ortaktır. En güçlü ayrım için müşteriye **ayrı bir uzak sunucu** verin ve pakette yalnız onu
  seçin.
- **Ortak ortamda uygulama diski ölçülür, çekirdek durdurmaz.** Hesap sınırı aşınca o hesabın en büyük uygulaması durdurulur; veri silinmez.
  Ölçüm aralıklı olduğu için kısa süreli aşım mümkündür.
- **Tek derleme sırası.** Her ortamda aynı anda bir derleme çalışır; bir müşterinin uzun derlemesi diğerini bekletir. Süre
  sınırı bunu en çok pakette yazan dakikayla sınırlar.
- **Dışa açık servisler.** Uygulamalar internete çıkabildiği için sunucunun genel adresinden herkese açık servislere
  (web, posta) dışarıdan bir ziyaretçi gibi ulaşabilir.
- **Ortak Redis.** v2.0.0'dan yükseltilen kurulumda, siz kapatana kadar parolasız ortak Redis de çalışır. Taşıma adımları:
  [MIGRATION_V2_TO_V2_1.md](MIGRATION_V2_TO_V2_1.md).
- **Yalıtılmamış eski PHP siteleri** ortak kullanıcıyla çalışır; panelden tek tek geçirin.
- Depodan yayınlanan uygulamayı arşivden başka sunucuda yeniden açmak yalnız yöneticinindir.
