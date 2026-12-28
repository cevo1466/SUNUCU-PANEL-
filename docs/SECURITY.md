# Güvenlik

## Kimlik
- Parolalar argon2id, oturumlar yalnız özetiyle saklanır. Kullanıcı kendi oturumlarını görür ve kapatır.
- İki adımlı giriş (TOTP, RFC 6238) ve tek kullanımlık kurtarma kodları. TOTP sırrı AES-256-GCM ile şifreli.
- Erişimini kaybeden yönetici için sunucuda `reset-two-factor.mjs` betiği vardır.
- Giriş sınırı istemci adresi (IPv6'da /64 bloğu) başınadır; başarılı ve başarısız girişler İşlem geçmişi'ne yazılır.
- Panel Cloudflare arkasındaysa ziyaretçi adresi için: [CLOUDFLARE.md](CLOUDFLARE.md).
- Adminer her istekte oturumu API'ye doğrulatır.

## Barındırma
- Yeni PHP siteleri izole açılır. **Mevcut PHP sitelerini güncellemeden sonra panelden tek tek geçirin.** Geçiş
  ön kontrol yapar, siteyi sınar ve sorun çıkarsa geri alır. Dosya sayısına bağlı kısa bir kesinti olur.
- Root gerektiren yeni bir işlem yalnız `ops/scripts/root.sh` listesine eklenir ve girdisini kendisi doğrular.

## Redis
Her site kendi Redis sürecini, Linux kullanıcısını ve parolasını alır. Unix soketine yalnız o sitenin kullanıcısı
girebilir, TCP portu açılmaz. Yönetim komutları kapalıdır, bellek pakete bağlıdır. Tek Redis üzerinde ACL yerine
bu yol seçildi: ACL'de bellek ve tahliye ortaktır; WordPress eklentilerinin çoğu `SCAN` ve `FLUSHDB` ister, bunlar
anahtar kalıbıyla sınırlanamaz.

## Sırlar
- Uygulamaların ortam değişkenleri, depo anahtarı ve webhook sırrı veritabanında şifrelidir; tarayıcıya gönderilmez.
- Uygulama yedekleri sunucuda şifresiz durur (yalnız `sp-apps` ve panel okur); panel arşivindeki kopya ortam
  değişkenlerini de içerir. Dış depoya şifreli gider.
- Yedek arşivleri özel anahtar ve parola özeti içerir. Domain arşivini domainin sahibi indirebilir; panel
  arşivinin indirme ucu yoktur.
- Dış depodaki dosyalar şifrelidir. Kurtarma anahtarını sunucunun dışında saklayın; yenisi üretilemez.
- Çoklu sunucu iletişiminde her uzak düğüm için ayrı ECDSA P-256 CA, SAN'lı sunucu sertifikası, istemci sertifikası
  (`rejectUnauthorized: true`) ve 256 bitlik `Bearer` belirteci üretilir; özel anahtarlar ve belirteç veritabanında
  AES-256-GCM ile şifrelenir. İstemci sertifikası olmayan veya yabancı CA'lı bağlantılar TLS el sıkışmasında reddedilir.
- GitHub App RSA özel anahtarları ve isteğe bağlı webhook sırları veritabanında AES-256-GCM ile şifrelenir;
  yalnızca kısa ömürlü kurulum belirteçleri bellekte üretilir.

## Kalan riskler
- Panel konteyneri ayrıcalıklıdır; bu yüzden uygulamalar içinde değil, ayrı ve yetkisiz bir Docker'da çalışır.
- Müşteriler uygulama yayınlayabilir, ama yalnız yönetici paketten açarsa. Bütün uygulamalar aynı yetkisiz Docker'ı ve
  çekirdeği paylaşır; güvenmediğiniz müşteriye ayrı uzak sunucu verin ([TENANT_ISOLATION.md](TENANT_ISOLATION.md)).
- Mağazadan kurulan n8n ve Uptime Kuma'da ilk açan kişi yönetici
  olur: kurulum biter bitmez hesabı oluşturun.
- Mağaza sürümleri sabittir; güvenlik güncellemesi panel güncellemesiyle listelenir ve düğmeyle uygulanır.
  WordPress ise kendi yönetim sayfasından güncellenir.
- v2.0.0'dan yükseltilen kurulumda, yönetici kapatana kadar eski ortak Redis de çalışır: parolasızdır, bir site diğerinin
  önbelleğini okuyup silebilir. Siteleri kendi Redis'lerine geçirip ortak Redis'i kapatın.
- Disk sınırını yalnız proje kotası açık dosya sistemi gerçekten uygular; diğerlerinde panel "Yalnız ölçülüyor" yazar.
- Nginx, PHP, posta ve veritabanı paketlerinin güvenlik düzeltmeleri panel güncellemesiyle **gelmez**. Ayda bir
  `sudo bash update.sh --infra` çalıştırın.
- v1.0.0'a elle dönülürse iki adımlı giriş denetlenmez.

Açık bildirimi: ayrıntıları herkese açık bir konu olarak yazmayın, proje sahibine özelden iletin.
