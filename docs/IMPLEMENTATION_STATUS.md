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

**Aşama 2**
- Kaynak izleme sayfası: 1 saat, 24 saat, 7 gün, 30 gün.
- Panelden ayarlanan alarm eşikleri ve alarm geçmişi (Telegram bağlı olmasa da).
- Düzeltme: konteynere bellek sınırı verilmeyen kurulumlarda bellek yüzdesi hesaplanmıyor, bellek alarmı hiç
  çalmıyordu.
- Servis ve site günlükleri panelden okunur; parola ve anahtarlar gizlenir. Posta, DNS ve FTP artık boyutu sınırlı
  bir syslog'a yazar. Büyüyen günlükler 10 dakikada bir bölünür.
- Onaylı yeniden başlatma; veritabanları bilerek kapalı. DNS, posta ve FTP'yi gözetmen dakikada bir denetler.
- Zamanlanmış görevler: site kullanıcısıyla, süre/bellek/süreç sınırıyla. Yalnız izole PHP sitelerinde.

## Sıradaki iş

1. Aşama 2'nin yeni ekranları için tasarım ve hareket incelemesi.
2. Aşama 3: `apps-module.sh`, rootless Docker ve dar yetkili agent. İlk iş, uygulama trafiğinin yolunu denemek
   (`host-gateway` veya Unix socket).

## Bilinen eksikler

- Silinen domainlerin yedeklerini silmek için ekran yok.
- Dış depo bilgileri ve entegrasyon anahtarları panel yedeğine girmez; yeniden girilmeleri gerekir.
- Zamanlanmış görevlerin kaçırdığı dakikalar sonradan çalıştırılmaz; panel yeniden başlarken süren görevin sonucu
  "yarıda kaldı" görünür.
- Görev komutundaki parametreler, çalıştığı sürece sunucudaki diğer sitelerin süreç listesinde görünebilir.
- Dış yedek, panel yedeği, izleme, günlük ve görev ekranları tasarım incelemesinden geçmedi.
