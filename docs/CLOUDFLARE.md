# Paneli Cloudflare arkasında kullanmak

İsteğe bağlıdır. Panel Cloudflare olmadan da çalışır. Aşağıdaki adımların hiçbirini panel kendiliğinden yapmaz;
Cloudflare hesabınızda siz yaparsınız.

## 1. Şifreleme
Önce panelin sertifikasını alın. Sonra Cloudflare'de SSL/TLS kipini **Full (strict)** seçin. Bu kip sunucudaki
sertifikanın geçerli olmasını ve adının uyuşmasını ister; "Flexible" sunucuya şifresiz bağlanır, kullanmayın.

## 2. Ziyaretçinin gerçek adresi
Bu ayar yapılmazsa panel bütün girişleri Cloudflare'in adresinden gelmiş sayar.

1. Sunucuda çalıştırın:
   `docker exec <panel konteyneri> /opt/panel-template/ops/scripts/cloudflare-edge.sh on`
2. Çıkan `X-Studio-Edge` değerini Cloudflare'de istek başlığı ekleyen bir dönüştürme kuralına (Transform Rules)
   yazın. Kuralı yalnız panelin adresiyle sınırlayın.

Değer bir paroladır, paylaşmayın. Yalnız Cloudflare'in IP aralığına güvenmek yetmez: aynı aralığı diğer
Cloudflare müşterileri de kullanır. Kapatmak için aynı betiği `off` ile çalıştırın. Ayar yalnız panel adresini
kapsar; webmail ve müşteri siteleri Cloudflare adreslerini görmeye devam eder.

## 3. Giriş koruması
- Panelde **iki adımlı girişi** açın. En etkili adım budur.
- Hız sınırı kuralı: `/api/auth/login` yolu. Ücretsiz planda 1 kural, 10 saniyelik sayım vardır.
- Panel adresinin önüne Cloudflare Access konabilir. `/.well-known/acme-challenge/` yolunu dışarıda bırakın,
  yoksa sertifika yenilenemez. Access, sunucunun IP adresine doğrudan gelen isteği durdurmaz.

## 4. API anahtarı
Panelin DNS için kullandığı anahtara yalnız yönettiğiniz alanlar için bölge okuma ve DNS düzenleme yetkisi verin,
kullanımını sunucunun IP adresiyle sınırlayın. Genel (Global) API anahtarını kullanmayın.

## Bilinmesi gerekenler
- Posta sunucusunun adresi (`mail.`) **DNS only** kalmalı. FTP için de sunucuya doğrudan giden bir ad kullanın.
- Cloudflare 125 saniye yanıt gelmeyen isteği keser (524). Uzun yedekleme ve geri yükleme sunucuda sürer, ama
  ekranda hata görünebilir; sonucu yedek listesinden kontrol edin.
- Yükleme boyutu Cloudflare planınızla sınırlıdır. Büyük dosyalar için FTP kullanın.

Kaynaklar: [ziyaretçi adresi](https://developers.cloudflare.com/support/troubleshooting/restoring-visitor-ips/restoring-original-visitor-ips/),
[Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/),
[hız sınırı](https://developers.cloudflare.com/waf/rate-limiting-rules/),
[bağlantı sınırları](https://developers.cloudflare.com/fundamentals/reference/connection-limits/).
