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

Geri gelmeyenler: API anahtarları, dış depo bilgileri, GitHub App bağlantıları, DNS şablonları, iki adımlı giriş
oturumları ve müşterilerin ayrı uygulama ortamları.

**Şifreli panel ayarları ve DNSSEC anahtarları (v3.0.0):** DNSSEC imza anahtarları, ikincil DNS ayarı, güvenlik duvarı
ve Fail2ban kuralları, WAF ayarları, IP/ülke erişim kuralları, posta gönderim limitleri, SMTP aktarım ayarları, spam
filtresi, zararlı yazılım tarama zamanlaması ve PHP sürüm/eklenti seçimleri panel ayarları yedeğindeki `age` ile
şifreli bölümde (`_studio-panel/secure-state.age`) taşınır. Kurtarma anahtarı (`AGE-SECRET-KEY-1...`) arşiv içine
yazılmaz; **Yedekler → Kurtarma anahtarını göster** adımından sunucu dışında saklayın. Yeni sunucuda **Yedekler →
Şifreli ayar yedeğini geri yükle** adımında önizleme yapılır, üst bölgedeki DS kaydıyla çelişmeyen DNSSEC anahtarları
ve güvenlik ayarları tek adımda geri gelir. Kurtarma anahtarınız yoksa DNSSEC açık alan adlarında yeni sunucuyu açmadan
önce alan adı firmasındaki DS kaydını silip TTL süresi kadar bekleyin.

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
