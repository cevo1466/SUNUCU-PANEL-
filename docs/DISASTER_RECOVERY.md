# Felaketten kurtarma

## Önceden hazır olması gerekenler

- Yedekler → **Dış yedek deposu** bağlı ve son yedek yeşil.
- **Kurtarma anahtarı** sunucunun dışında saklı. Anahtar olmadan dış yedek açılamaz, yenisi üretilemez.
- `.env` içindeki Cloudflare, Telegram ve HetrixTools anahtarlarının kopyası. Bunlar yedeğe girmez.
- Uzak sunucu varsa hangi uygulamanın hangi sunucuda olduğu bilgisi.

## Sunucu tamamen kaybolursa

1. Boş sunucuya paneli kurun.
2. Yedekler → Dış yedek deposu: aynı depoyu **kurtarma anahtarıyla** bağlayın.
3. "Dış depodaki yedekler" penceresinden arşivleri sunucuya alın.
4. Domainleri yedekten açın. Uygulamaya bağlı domainin uygulamadan önceki yayın ayarı da arşivdedir.
5. Panel hesaplarını en son geri yükleyin; domain sahipliği ancak domainler varken bağlanır.
6. `.env` içindeki anahtarları yeniden girin.
7. Uygulama varsa modülü açın (`apps-module.sh enable`), sonra Yedekler → Uygulama yedekleri → Yeniden aç.
8. Disk kotası kullanıyorsanız yeni diskte yeniden açın ([QUOTA_MANAGEMENT.md](QUOTA_MANAGEMENT.md)).

Geri gelmeyenler: API anahtarları, dış depo bilgileri, GitHub App bağlantıları, güvenlik ve posta koruma ayarları
(güvenlik duvarı kuralları, Fail2ban, WAF, erişim kuralları, spam ve gönderim limitleri), DNS şablonları ve müşterilerin
ayrı uygulama ortamları. Bunları yeni sunucuda yeniden açın; güvenlik duvarı kurallarını **Güvenlik Merkezi → Güvenlik duvarı →
Kuralları indir** ile önceden saklayabilirsiniz.

**DNSSEC açık alan adları:** imza anahtarları yedekte yoktur. Yeni sunucuyu açmadan önce alan adı firmasındaki DS kaydını
silin ve TTL süresi kadar bekleyin; yoksa alan adı doğrulama yapan çözücülerde açılmaz.

Redis önbelleği de yedeğe girmez; siteler onu yeniden doldurur, parolaları panelden yeniden alınır.

## Merkezi panel kaybolur, uzak sunucu ayaktaysa

Uzak sunucudaki uygulamalar, siteler ve sertifika yenilemesi panelden bağımsızdır; DNS'i o sunucuya dönmüş alan adları
açık kalır. DNS'i hâlâ merkeze bakan alan adları kapanır: DNS'i uzak sunucuya elle çevirin.

Yeni panele uzak sunucuyu yeniden ekleyip kurulum betiğini o sunucuda çalıştırın. Betik çalışan uygulamaları
durdurmaz, agent'ın sertifikalarını yeniler. Yeni panel eski uygulamaları kendiliğinden tanımaz: uygulamanın kaydı kendi
yedek arşivindedir (`_app-<ad>`), Yedekler → Uygulama yedekleri → Yeniden aç ile açılır.

## Uzak sunucu kaybolursa

Uygulama yedekleri panelde durur. Yeni sunucu ekleyin, uygulamayı yedekten o sunucuya açın, sonra alan adını bağlayın.

## Panel açılmıyor

1. `docker logs --tail 100 <konteyner>` ve `data/vhosts/studio-panel/ops/api.log`.
2. `sudo bash update.sh --recover`.
3. Çıkış kodu 3 ise eski imaj hâlâ yerindedir: `docker tag <konteyner>:previous <konteyner>:local` ve
   `docker compose --env-file .env up -d --no-build`.
4. O da açılmazsa ve `docker image ls` çıktısında `<konteyner>:infra-previous` varsa aynı komutları bu etiketle deneyin:
   altyapı güncellemesinden hemen önce çalışan konteynerin kopyasıdır.

Panel kapalıyken siteler, posta, DNS ve FTP çalışmaya devam eder; konteyneri aceleyle silmeyin.

## Düzenli deneme

Üç ayda bir boş bir sunucuda 1-5. adımları deneyin. Haftalık otomatik doğrulama arşivin açılabildiğini gösterir,
sitenin çalıştığını göstermez.
