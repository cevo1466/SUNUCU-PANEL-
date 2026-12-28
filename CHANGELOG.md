# Değişiklikler

## v2.1.0 (hazırlanıyor, yayınlanmadı)

Geçiş adımları: [docs/MIGRATION_V2_TO_V2_1.md](docs/MIGRATION_V2_TO_V2_1.md)

### Düzeltilenler
- Uygulamaya bağlanan alan adının PHP sürümü, proxy portu ve yayın türü artık kaybolmuyor; bağlantı kalkınca geri geliyor.
- Başarısız güncellemeden dönüş, müşterilerin PostgreSQL veritabanlarını eski yedekle değiştirmiyor.
- Uzak sunucudaki uygulama kendi alan adında ve HTTPS ile açılıyor. v2.0.0'da merkezi Nginx yerel sunucuya bakıyordu.
- Uzak sunucu kurulum betiği temiz bir sunucuda çalışıyor; uygulamaların ihtiyaç duyduğu çekirdek modülünü kendisi yükleyip
  açılışa ekliyor.
- Altyapı güncellemesi, geri dönüş için gereken kopyaları siteler açıkken alıyor; siteler daha kısa kapanıyor.
- Yeni açılan MySQL uygulaması hemen kaldırılabiliyor.
- Uzak uygulamaların dal listesi, algılaması ve yedekleri o sunucudan okunuyor; yedek kalıcı veriyi de içeriyor.
- DNS, posta veya FTP'den birinin açılamaması konteyneri yeniden başlatma döngüsüne sokmuyor.
- Konteyner dururken veritabanları ve posta düzgün kapanıyor.
- Compose uygulaması başka bir uygulamanın yerel imajını kullanamıyor.
- Sunucunun trafik ölçümü ziyaretçinin yazdığı istek satırına güvenmiyor.
- Yükseltme testi, yeni yayınlanan sürümü kendi üzerine yükseltmiyor.

### Yenilikler
- Panel güncellemesi siteleri, postayı, DNS'i, FTP'yi ve veritabanlarını kapatmıyor (v2.0.0'dan ilk geçiş hariç).
- Her siteye kendi parolalı Redis'i; ortak Redis kapatılabiliyor.
- Dosya sistemi destekliyorsa disk ve dosya sayısı sınırını çekirdek uyguluyor. Kaynak bazında kullanım, geçmiş, %80/%90
  uyarısı, aylık trafik ve aşım politikası.
- Uzak sunucu kendi Nginx'ini ve sertifikalarını taşıyor; merkezi panel kapalıyken yayın sürüyor.
- Müşteriler ve bayiler kendi uygulamalarını ve GitHub bağlantılarını yönetebiliyor. Varsayılan kapalı, paketten açılıyor.

### Yöneticinin bilmesi gerekenler
- Altyapı paketlerinin güvenlik düzeltmeleri artık ayrı kuruluyor: ayda bir `sudo bash update.sh --infra`.
- Konteynerin tabanı Docker 29.10.1'e, bağımlılıklar güncel sürümlerine alındı.
- Eski ortak Redis, siz kapatana kadar çalışmaya devam ediyor.
- Disk kotasını çekirdekte uygulatmak için dosya sisteminde proje kotasını sizin açmanız gerekiyor.

## v2.0.0

Uygulamalar modülü, mağaza, çoklu sunucu, hosting paketleri ve bayiler. Ayrıntı: [docs/ROADMAP.md](docs/ROADMAP.md).

## v1.0.0

İlk sürüm: klasik hosting paneli.
