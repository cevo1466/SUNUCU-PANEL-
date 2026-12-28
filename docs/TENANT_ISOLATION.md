# Müşteri yalıtımı

Hangi sınırı ne uygular, nerede sınanır ve nerede biter?

## Roller

| | Yönetici | Bayi | Müşteri |
| --- | --- | --- | --- |
| Domain, posta, veritabanı | hepsi | kendi müşterileri | kendisi |
| Uygulamalar | hepsi | kendisi ve müşterileri | kendisi |
| Uygulama sahibi değiştirme, sunucu ekleme, paket açma | evet | hayır | hayır |
| GitHub bağlantısı | hepsi | yalnız kendi eklediği; müşterisininkini göremez, onunla yeni depo okuyamaz | yalnız kendi eklediği |
| Sistem konteynerleri, Docker ekranı, sunucu dosyaları | evet | hayır | hayır |

Bayi, kendi paketinde olmayan izni müşterisine veremez: geçerli yetki, müşterinin paketi ile bayinin paketinin
**ortak** kısmıdır.

## Katmanlar

| Kaynak | Sınırı uygulayan | Test |
| --- | --- | --- |
| Site dosyaları, PHP | Site başına Linux kullanıcısı, PHP havuzu ve `open_basedir` | `isolation` |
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

## Bilinen sınırlar

Bunlar kabul edilmiş risklerdir; güvenmediğiniz müşteriye yetki vermeden önce okuyun.

- **Ortak çekirdek.** Bütün uygulamalar aynı sunucuda aynı yetkisiz kullanıcının Docker'ında çalışır. Konteynerden kaçan bir
  saldırgan root olmaz ve panelin verisine ulaşamaz, ama aynı Docker'daki diğer uygulamaları görebilir. En güçlü
  ayrım için müşteriye **ayrı bir uzak sunucu** verin ve pakette yalnız onu seçin.
- **Uygulama diski ölçülür, çekirdek durdurmaz.** Hesap sınırı aşınca o hesabın en büyük uygulaması durdurulur; veri silinmez.
  Ölçüm aralıklı olduğu için kısa süreli aşım mümkündür.
- **Tek derleme sırası.** Sunucuda aynı anda bir derleme çalışır; bir müşterinin uzun derlemesi diğerini bekletir. Süre
  sınırı bunu en çok pakette yazan dakikayla sınırlar.
- **Dışa açık servisler.** Uygulamalar internete çıkabildiği için sunucunun genel adresinden herkese açık servislere
  (web, posta) dışarıdan bir ziyaretçi gibi ulaşabilir.
- **Ortak Redis.** v2.0.0'dan yükseltilen kurulumda, siz kapatana kadar parolasız ortak Redis de çalışır. Taşıma adımları:
  [MIGRATION_V2_TO_V2_1.md](MIGRATION_V2_TO_V2_1.md).
- **Yalıtılmamış eski PHP siteleri** ortak kullanıcıyla çalışır; panelden tek tek geçirin.
- Depodan yayınlanan uygulamayı arşivden başka sunucuda yeniden açmak yalnız yöneticinindir.
