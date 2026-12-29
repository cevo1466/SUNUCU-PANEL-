# Yedeğin kapsamı

Yedekler ekranındaki üç yedek türü ve her birinin dışında kalanlar. Kapsam dışı her nesnenin nedeni ve tekrar kurma yolu yanındadır.

## Neyin içinde ne var?

| Yedek | İçinde olanlar |
|---|---|
| Site yedeği (`<tarih>.tgz`, artımlısı `.inc.tgz`) | Site dosyaları, posta kutuları, veritabanları, posta ve FTP hesapları (parola özetleriyle), posta kuralları, DNS kayıtları, DKIM anahtarı, yayın ve PHP ayarları, ek adlar, zamanlanmış görevler, Redis ayarı, SSL sertifikaları, sahibi olan hesap |
| Panel ayarları yedeği | Kullanıcılar, planlar, uyarı ayarları, uygulama kayıtları, yedek planları; ayrıca age ile şifreli bölümde DNSSEC anahtarları, imza durumu, SMTP aktarım ayarları, PHP seçimleri ve güvenlik ayarları (API anahtarları yedeğe girmez) |
| Uygulama yedeği | Uygulamanın ayarları ve kalıcı diskleri |

Artımlı yedek yalnız değişen dosyaları taşır ve bir önceki yedeğe bağlıdır. Bağlı yedeği olan bir dosya silinmez; saklama süresi de zinciri bölmez. Artımlı bir yedeği indirdiğinizde panel zinciri birleştirir, inen dosya tek başına yeterlidir.

## Kapsam dışı kalanlar

| Nesne | Neden | Tekrar nasıl kurulur? |
|---|---|---|
| Redis içindeki veri | Önbellektir, kaynağı veritabanıdır; eski önbellek yeni veriyle çelişir | Site ilk isteklerde kendisi doldurur. Bellek sınırı ve parola yedekten döner |
| Postfix kuyruğunda bekleyen iletiler | Geri yüklenen eski kuyruk aynı iletiyi ikinci kez gönderir | Gönderen sunucular teslim edilemeyen iletiyi kendileri yeniden dener |
| Ziyaret ve hata günlükleri | Büyüktür, siteyi geri getirmek için gerekmez | Yeni kayıtlar kendiliğinden oluşur. Saklamanız gerekiyorsa Günlükler ekranından indirin |
| Ölçüm geçmişi, görev geçmişi, işlem kaydı | Panelin çalışması bunlara bağlı değildir | Yeni sunucuda sıfırdan başlar |
| İki adımlı giriş ve açık oturumlar | Oturum başka sunucuya taşınmamalıdır | Kullanıcılar yeniden giriş yapar |
| Karantinadaki zararlı dosyalar | Zararlı içerik yedekle taşınmamalıdır | Temiz kopyayı önceki bir yedekten geri yükleyin |
| Güvenlik tarayıcısı ve WAF kural tanımları | Genel indirilen dosyalardır | Kurulumdan sonra zamanlanmış görev indirir |
| Docker imajları | Kayıt sunucusundan yeniden iner | Uygulama yedeği açılırken panel indirir |
| Ev sahibi sunucunun ayarı (güvenlik duvarı, Docker, çekirdek) | Sunucudan sunucuya değişir | `install.sh` yeniden kurar; güvenlik duvarı kuralları panel ayarları yedeğinden döner |
| Yedek kurtarma anahtarı | Şifreli bölümle aynı dosyada durursa şifreleme anlamsız olur | Yedekler ekranında **Kurtarma anahtarını göster**; sunucunun dışında saklayın |

## Ölçülmüş kurtarma tatbikatı

`tests/regression/backup-center.sh` boş bir sunucuya kurtarmayı her sürümde dener ve site içeriğini, veritabanı kayıtlarını, iletiyi, müşteri girişini, sertifikayı ve DNSSEC anahtarını kaynakla karşılaştırır. Küçük test verisinde dönüş süresi panel kurulduktan sonra 5 saniyedir. Gerçek süre veri boyutuna ve diske bağlıdır. Kaybolabilecek veri, son yedekten bu yana geçen süre kadardır: günlük planda en çok 24 saat, 6 saatlik planda en çok 6 saat.
