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

**Aşama 2 (ilk adım)**
- Kaynak izleme sayfası: 1 saat, 24 saat, 7 gün, 30 gün.
- Panelden ayarlanan alarm eşikleri ve alarm geçmişi (Telegram bağlı olmasa da).
- Düzeltme: konteynere bellek sınırı verilmeyen kurulumlarda bellek yüzdesi hesaplanmıyor, bellek alarmı hiç
  çalmıyordu.

## Sıradaki iş

1. Servis günlükleri. Posta, DNS ve FTP servisleri bugün hiçbir yere günlük yazmıyor; önce küçük, boyutu sınırlı
   bir syslog eklenecek.
2. Servisleri panelden yeniden başlatma/yenileme (veritabanları hariç).
3. Müşteri cron görevleri (site kullanıcısıyla).

## Bilinen eksikler

- Silinen domainlerin yedeklerini silmek için ekran yok.
- Dış depo bilgileri ve entegrasyon anahtarları panel yedeğine girmez; yeniden girilmeleri gerekir.
- Dış yedek ve panel yedeği ekranları tasarım incelemesinden geçmedi.
