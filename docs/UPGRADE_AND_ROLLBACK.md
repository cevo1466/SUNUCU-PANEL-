# Güncelleme ve geri dönüş

## Güncelleme
Panelden (Sunucu sağlığı → Panel sürümü) veya sunucuda `update.sh` ile yapılır. Önce veri ve imaj yedeği alınır;
yeni sürüm açılmazsa eski imaj ve veriler kendiliğinden geri gelir. Yarıda kesilen güncelleme sonraki açılışta
toparlanır.

**Güncelleme sırasında siteler, DNS ve posta kısa süre durur.** Nginx panel konteynerinin içinde olduğu için kesintisiz
güncelleme bugünkü yapıda mümkün değildir.

Migration'lar yalnız ekleme yapar; tablo veya veri silinmez.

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
Uygulama yayınlamak paneli, siteleri, DNS'i veya postayı durdurmaz; panel güncellemesi ise uygulamalara erişimi de
kısa süre keser. Uygulama sürümüne dönmek veritabanını geri almaz. Mağaza uygulamasında her sürümün kendi verisi
vardır: eski sürüme dönünce sonradan eklenen kayıtlar görünmez.

## Sunucu tamamen kaybolursa
1. Boş sunucuya paneli kurun.
2. Yedekler → Dış yedek deposu: aynı depoyu **kurtarma anahtarıyla** bağlayın.
3. "Dış depodaki yedekler" penceresinden arşivleri sunucuya alın.
4. Domainleri yedekten açın.
5. En son panel hesaplarını geri yükleyin; domain sahipliği ancak domainler varken bağlanır.
6. `.env` içindeki Cloudflare, Telegram ve HetrixTools anahtarlarını yeniden girin.
7. Uygulama varsa modülü açın (`apps-module.sh enable`), sonra Yedekler → Uygulama yedekleri → Yeniden aç.
