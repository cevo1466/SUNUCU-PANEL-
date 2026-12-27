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

## Sırlar
- Yedek arşivleri özel anahtar ve parola özeti içerir. Domain arşivini domainin sahibi indirebilir; panel
  arşivinin indirme ucu yoktur.
- Dış depodaki dosyalar şifrelidir. Kurtarma anahtarını sunucunun dışında saklayın; yenisi üretilemez.

## Kalan riskler
- Panel konteyneri ayrıcalıklıdır; bu yüzden müşteri uygulamaları içinde çalıştırılmayacak.
- Redis yalnız konteynerin içinden erişilir ve yönetim komutları kapalıdır. Ama siteler arasında ortaktır ve
  parolasızdır: bir site diğerinin önbelleğini okuyup silebilir. Redis'te sır veya oturum saklamayın.
- v1.0.0'a elle dönülürse iki adımlı giriş denetlenmez.

Açık bildirimi: ayrıntıları herkese açık bir konu olarak yazmayın, proje sahibine özelden iletin.
