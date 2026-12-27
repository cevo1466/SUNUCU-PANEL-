# Uygulama durumu

Son güncelleme: 27 Aralık 2026. Dal: `gelistirme/platform`. `main` dalına dokunulmadı.

## Biten

**Aşama 0:** `tests/regression/` paketleri; her biri boş bir panel konteyneri açıp dışarıdan bağlanır.

**Aşama 1**
- PHP siteleri için ayrı kullanıcı ve havuz; mevcut siteler panelden tek tek geçirilir ve geri alınabilir.
- Dar root kapısı, doğru istemci adresi, sunucu uçlarında yönetici yetkisi.
- İki adımlı giriş, kurtarma kodları, oturum/cihaz listesi, işlem ve giriş geçmişi.
- Domainin tamamını geri yükleme, silinen domaini yedekten açma, panel hesaplarının yedeği.
- Şifreli S3 uyumlu dış yedek, haftalık doğrulama, kayıp sunucudan kurtarma.
- Silinen domainin DNS bölgesi ve webmail ayarı artık kaldırılıyor.
- Bilinen açığı olan bağımlılıklar yükseltildi; Redis'in yönetim komutları kapatıldı; Adminer oturumu API'ye
  doğrulatıyor; giriş sınırı IPv6'da bloğa göre sayılıyor.
- İsteğe bağlı: panel Cloudflare arkasındayken gerçek ziyaretçi adresi (`cloudflare-edge.sh`, docs/CLOUDFLARE.md).

**Aşama 2**
- Kaynak izleme sayfası: 1 saat, 24 saat, 7 gün, 30 gün.
- Panelden ayarlanan alarm eşikleri ve alarm geçmişi (Telegram bağlı olmasa da).
- Düzeltme: konteynere bellek sınırı verilmeyen kurulumlarda bellek yüzdesi hesaplanmıyor, bellek alarmı hiç
  çalmıyordu.
- Servis ve site günlükleri panelden okunur; parola ve anahtarlar gizlenir. Posta, DNS ve FTP artık boyutu sınırlı
  bir syslog'a yazar. Büyüyen günlükler 10 dakikada bir bölünür.
- Onaylı yeniden başlatma; veritabanları bilerek kapalı. DNS, posta ve FTP'yi gözetmen dakikada bir denetler.
- Zamanlanmış görevler: site kullanıcısıyla, süre/bellek/süreç sınırıyla. Yalnız izole PHP sitelerinde.
- Yeni ekranlar tasarım ve etkileşim incelemesinden geçti; bulgular uygulandı.

**Aşama 3–5 (ilk bölüm)**
- Uygulamalar modülü: ayrı rootless Docker, dar yetkili agent, konteyner/imaj/veri alanı/ağ ekranları.
- GitHub deposundan yayınlama, canlı günlük, sağlık kontrolü, geri dönüş, imzalı bildirimle otomatik yayın.
- Python, PHP, Laravel ve Nuxt tanınır. Compose projesi yazıldı; 44 denetimin 43'ü geçti.
- Alan adı ve SSL mevcut sistemle bağlanır. Özel kabul senaryosu geçti (docs/TEST_REPORT.md).

**Aşama 6 (ilk bölüm)**
- Mağaza: WordPress (klasik site), n8n, Uptime Kuma, Gitea, Grafana, Vaultwarden, Nextcloud ve Ghost. Hiçbiri
  kendiliğinden kurulmaz. Grafana ve Vaultwarden'ın giriş bilgisini panel üretir ve bir kez gösterir.
- Uygulama yedeği, geri yükleme, güncelleme, verisi saklanarak kaldırma.
- Uygulamalar panel arşivine ve şifreli dış depoya da yedeklenir; başka sunucuda yedekten açılır. Verisi geri
  yüklenen uygulama ilk başarılı yayına kadar yedeğini unutmaz.

**Aşama 8 (ilk bölüm)**
- Hosting paketleri, müşteri yönetimi, API anahtarları (docs/API.md), panel adı ve logosu yazıldı. Yerel
  denetimler, örnek verili tarayıcı denemesi ve gerçek kurulum testleri geçti (7079457).
- Posta: hesap değişikliği artık Dovecot'u yeniden yüklemez; bir denetimi kaldı (aşağıda).

## Sıradaki iş

1. 7079457 koşusu: identity 68/0, plans 43/0, backup 60/0, catalog 30/0 (geçti/kaldı); TEST_REPORT.md'ye işle.
   mail 21/1: art arda iki kez değişen parolanın sonuncusu hemen geçerli olmadı. `ops/scripts/mail-ctl.sh` artık
   Dovecot'u yeniden yüklemiyor; dosya değişikliğinin neden geç görüldüğünü bul, düzelt.
2. Ghost: MySQL konteyneri test makinesinde durdurulamadı ("permission denied"), yedek alınamadı. Olası neden
   sunucudaki MySQL'in AppArmor profili; `tests/probes/db-stop.sh` bunu sınayacaktı ama iki
   Ubuntu'da da rootless Docker'ı açamadı; önce betik düzeltilecek (kurulumu apps-module.sh'ten al).
   Compose (8b3f252): 43 geçti, 1 kaldı. Eski sürüme dönülmüşken alınan yedek yeniden açılınca veri doğru geldi
   ama kod daldaki son sürümden yayınlandı. Yedekteki commit'in yayınlanması gerekip gerekmediğine bak.
3. Docker sayfasında konteyner güncelleme ve önceki sürüme dönme (başlanmadı).
4. Prometheus'un kendi girişi yok, önüne kimlik doğrulama gerekir.
5. Aşama 3'ün kalanı: Debian/AlmaLinux denemesi, panel konteynerlerini salt okunur gösterme.
6. Aşama 4'ün kalanı: GitHub App (proje sahibi oluşturacak).
7. Aşama 8'in kalanı: bayi, trafik/işlemci/bellek kotası, uygulama sınırı. Aşama 7: çoklu sunucu.

## Bilinen eksikler

- Silinen domainlerin yedeklerini silmek için ekran yok.
- Dış depo bilgileri ve entegrasyon anahtarları panel yedeğine girmez; yeniden girilmeleri gerekir.
- Zamanlanmış görevlerin kaçırdığı dakikalar sonradan çalıştırılmaz; panel yeniden başlarken süren görevin sonucu
  "yarıda kaldı" görünür.
- Görev komutundaki parametreler, çalıştığı sürece sunucudaki diğer sitelerin süreç listesinde görünebilir.
- Cloudflare gerçek adres ayarı yalnız panel adresini kapsar; webmail ve siteler kapsam dışı. Gerçek bir
  Cloudflare hesabıyla denenmedi, yalnız başlıklar taklit edilerek sınandı.
- Verisi olan uygulama, gece yedeği alınırken kısa süre durur. Modül kapalıysa uygulama yedeği atlanır.
- Var olan bir uygulama, panel arşivindeki eski bir sürümüne doğrudan döndürülemez; önce uygulama silinir.
- Django ve Laravel'de veritabanı taşıma kendiliğinden çalışmaz; başlatma komutuna elle eklenir.
- Django'nun statik dosyaları için projede WhiteNoise gibi bir paket gerekir.
