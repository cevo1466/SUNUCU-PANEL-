# Temiz sunucu paneli kurulumu

Bu depo, mevcut sunucudaki Studio Panel kaynak kodunu ve servislerini **müşteri verisi olmadan** yeni bir Linux VDS'ye kurar. Kurulum canlı sunucunun dosyalarını, veritabanlarını, posta kutularını, sertifikalarını ve anahtarlarını taşımaz.

## Tek komut

Desteklenen temiz x86_64 Linux VDS'de sudo yetkili bir hesapla (`root` iseniz `sudo` önekini çıkarın):

```bash
sudo bash -c 'set -euo pipefail; if ! command -v curl >/dev/null; then if command -v apt-get >/dev/null; then apt-get update -qq && apt-get install -y -qq curl ca-certificates; elif command -v dnf >/dev/null; then dnf install -y curl ca-certificates; else echo "curl kurulamadı: apt-get veya dnf gerekli" >&2; exit 1; fi; fi; curl -fsSL https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/bootstrap.sh | bash'
```

Komut panelin görünen adını, Docker konteyner adını, `su -` ile kullanılacak hesabı, **ana alan adını**, yetkili DNS adını, yönetici e-postasını ve yönetici parolasını sorar. Örneğin `ornek.com` girildiğinde panel adresi `panel.ornek.com`, posta sunucusu `mail.ornek.com` olur. Henüz alan adın yoksa `yok` yaz (varsayılan); DNS alan adı soruları atlanır ve panel `http://<sunucu-ip>` üzerinden açılır. Yönetici girişi için erişebildiğin gerçek bir e-posta adresi seç. Sonunda `docker exec -it <seçilen-konteyner> sh` ve içeride `su - <seçilen-kullanıcı>` çalışır.

Alan adı olmadan e-posta teslimatı ve güvenilir SSL sertifikası kullanılamaz. IP üzerinden HTTP girişinde parola ve oturum trafiği şifrelenmez; alan adı ve HTTPS hazır olana kadar güvenli erişim için kendi bilgisayarında `ssh -L 8080:127.0.0.1:80 <kullanıcı>@<sunucu-ip>` tüneli açıp `http://localhost:8080` kullan. Alan adı satın alıp `panel.` ve `mail.` A kayıtlarını sunucu IP'sine yönlendirdikten sonra mevcut kurulumu ve verileri silmeden şu komutla ekle:

```bash
sudo bash /opt/studio-panel-installer/configure-domain.sh
```

Mevcut kurulumun panel adresi yanlış seçildiyse, paneli yeniden kurmadan `panel.<ana-alan-adı>` olarak değiştirmek ve sertifikayı denemek için:

```bash
sudo bash /opt/studio-panel-installer/configure-panel-host.sh
```

Panel adresi, **Domainler** ekranındaki web sitelerinden ayrıdır. O ad için ayrı bir web sitesi Nginx'te yayındaysa adres çakışır; betik bunu bildirir ve site dosyalarını silmez.

Kurulum sorularından çıkıldıysa ve `.env` henüz oluşmadıysa aynı GitHub komutu mevcut klonu güncelleyip kurulum sorularını yeniden açar. `.env` oluştuysa mevcut kurulumun durumunu incele; dizini silme.

Mevcut kurulumu, domainleri ve veritabanını koruyarak yeni panel sürümüne geçirmek için:

1. Panelde yönetici hesabıyla **Sunucu sağlığı** ekranını aç.
2. **Panel sürümü** kutusunda yeni sürüm görünüyorsa **Güncelle**'ye bas.

Aynı işi sunucudan yapmak için: `sudo bash /opt/studio-panel-installer/panel-updater.sh update`

Güncelle butonu olmayan eski kurulumlarda bir kez şu komutu çalıştır; sonraki güncellemeler panelden yapılır:

```bash
sudo bash -c 'cd /opt/studio-panel-installer && git pull --ff-only origin main && bash update.sh'
```

Panel güncellemesi yeni sürümü çalışan panelin yanında açar, verilerin kopyasıyla dener ve istekleri ona aktarır; siteler, posta, DNS, FTP ve veritabanları çalışmaya devam eder. Yeni sürüm denemeyi geçemezse eski panel hizmeti sürdürür. Veritabanları her güncellemeden önce yedeklenir, ama hiçbir geri dönüş müşteri verisini eski yedekle değiştirmez. **v2.0.0'dan ilk geçişte** ve Nginx, PHP, veritabanı gibi altyapı paketleri yenilenirken siteler kısa süre kapanır; panel bunu baştan söyler ([geçiş rehberi](docs/MIGRATION_V2_TO_V2_1.md), [güncelleme türleri](docs/UPGRADE_AND_ROLLBACK.md)). Altyapı güvenlik düzeltmeleri için ayda bir bakım saatinde `sudo bash update.sh --infra` çalıştırın. Panelden başlatılan güncellemenin ortasında sunucu kapanırsa açılışta kendiliğinden toparlanır: yeni sürüm sağlıklı açıldıysa güncelleme tamamlanır, değilse eski sürüme dönülür. `update.sh` elle çalıştırılırken kapandıysa aynı komutu yeniden çalıştır; önce toparlar, sonra günceller. Son üç güncellemenin yedeği `data/upgrade-backups` altında kalır. İşlem günlüğü: `journalctl -u studio-panel-update`.

### Yeni sürüm yayınlama

1. Dependabot'un ve kendi değişikliklerinin PR'larını testler geçince `main` dalına birleştir. Bu, müşterileri değiştirmez.
2. GitHub'da **Actions > Sürüm yayınla > Run workflow** ile `v1.2.0` gibi bir numara gir. Testler geçerse sürüm yayınlanır.
3. Müşteri panelleri günde bir denetler ve **Yeni sürüm var** gösterir. Kurulum yalnız yöneticinin onayıyla başlar.

Yayınlanan sürüm müşteri sunucularında root yetkisiyle çalışır. Bu yüzden GitHub hesabında iki adımlı doğrulamayı açık tut ve depoya yazma yetkisini sınırlı ver.

Depo özel tutulursa anonim `curl` komutu çalışmaz. Bu durumda önce yeni VDS'ye GitHub erişimi tanımlayıp depoyu klonlamak, ardından `sudo bash install.sh` çalıştırmak gerekir.

## Ön koşullar

- Desteklenen sistemler: Ubuntu 22.04/24.04/26.04 LTS, Debian 12/13, AlmaLinux 9/10, Rocky Linux 9/10 ve CentOS Stream 9/10 (x86_64, systemd, apt-get veya dnf). En az 2 vCPU, 4 GB RAM ve 25 GB boş disk gerekir; 40 GB SSD önerilir. LXC/OpenVZ gibi Docker-in-Docker veya ayrıcalıklı konteyner çalıştırmayan sanal sunucular uygun değildir.
- `Temporary failure resolving` görülürse sunucunun DNS/ağ ayarını düzeltin; dağıtım desteği bu bağlantı hatasını gidermez. `getent hosts raw.githubusercontent.com` IP döndürmelidir.
- 21, 25, 53 TCP/UDP, 80, 443, 465, 587, 993, 995 ve 30000–30100 TCP portları VDS sağlayıcısında açık olmalı. Genel IPv4 adresi VDS ağ arayüzüne atanmış olmalıdır; DNS 53 portu yalnız bu IP üzerinde açılır, böylece yerel DNS çözücüsüyle çakışmaz.
- Alan adıyla kurulumda `panel.<ana-alan-adı>` ve `mail.<ana-alan-adı>` A kayıtlarının yeni VDS IP adresine dönmesi gerekir. Kurulum DNS hazırsa Let's Encrypt sertifikalarını otomatik ister. Panel HTTPS hazır olunca `http://<sunucu-ip>` istekleri 301 ile `https://panel.<ana-alan-adı>` adresine yönlendirilir. `https://<sunucu-ip>` için alan adı sertifikası geçerli değildir. DNS hazır değilse IP üzerinden HTTP erişimi korunur.
- DNS kayıtları kurulumdan sonra hazır olursa zamanlayıcı eksik panel ve posta sertifikalarını 15 dakikada bir tekrar dener; ardından günlük yenileme çalışır. PTR/rDNS kaydı web SSL için gerekli değildir; e-posta teslimatı için ayrı yapılandırılır.
- Sağlayıcının 25. portu kapatmadığından emin olun. PTR/rDNS, SPF, DKIM ve DMARC kayıtları e-posta teslimatı için ayrıca yapılandırılmalıdır.
- Yerel BIND DNS servisi ve yeni domainler için zone üretimi kurulur. Alan adı kayıt şirketinde NS delegasyonu ve gerekiyorsa glue kaydı ayrıca girilmelidir; ikinci NS kullanılacaksa ayrı bir DNS sunucusu gerekir.
- Bu kurulum ayrı Docker-in-Docker mimarisini kullanır ve konteyneri `privileged` açar; tıpkı incelenen canlı panel gibi. Yeni VDS yalnızca bu panele ayrılmalıdır.
- Konteynere CPU veya RAM için yapay üst sınır konmaz; VDS kaynaklarını kullanır. Host işletim sistemi ve Docker'ın kendi payı her zaman gerekir.

## Kurulan bileşenler

Next.js web ve webmail, Fastify API, PostgreSQL 16, MariaDB, Redis, PHP-FPM 8.4, Adminer, Nginx iç proxy, BIND9 yetkili DNS, Postfix, Dovecot, OpenDKIM, Pure-FTPd, Certbot ve cron. Günlük yedekleme ile haftalık geri yükleme doğrulaması **Yedekler** ekranından isteğe bağlı açılır; temiz kurulumda kapalıdır. Cloudflare, HetrixTools ve Telegram bağlantıları kullanıcı tarafından daha sonra token eklenince çalışır.

Dosya yöneticisinde `.zip`, `.tar.gz` ve `.tgz` arşivleri yüklenip bulundukları klasöre çıkartılabilir. Yedekleme her domainin dosyalarını, paneldeki domain ayarlarını, posta/FTP hesap özetlerini ve tanımlı veritabanlarının dökümlerini kapsar. Yedekler aynı VDS üzerinde tutulur; başka VDS'ye kopyalama için ayrıca uzak yedek hedefi gerekir.

Cloudflare DNS aktarımı mevcut panel kaynak koduyla birlikte gelir. Yeni sunucuda `/opt/studio-panel-installer/.env` dosyasına `CLOUDFLARE_API_TOKEN` eklendikten sonra kurulum dizininde `docker compose --env-file .env up -d` çalıştırılır. Canlı sunucudaki token ve DNS kayıtları pakete alınmaz; Cloudflare hesabında ilgili zone ve uygun DNS yetkileri gereklidir.

HetrixTools izleme için aynı `.env` dosyasına kendi hesabının `HETRIX_API_KEY` anahtarı; Telegram bildirimleri için `TELEGRAM_BOT_TOKEN` ve `TELEGRAM_CHAT_ID` eklenir. Ardından `sudo docker compose --env-file .env up -d` komutu konteyneri yeni ayarlarla açar. Anahtarlar Git deposuna yazılmaz. Panel özetindeki CPU, bellek ve disk kartları doğrudan bu VDS'yi ölçer; HetrixTools sonuçları yalnız anahtar bağlandıktan sonra ayrı bir kartta görünür.

## Ücretli SSL sertifikası (CSR / CRT / CA paketi)

Panelde **Domainler → alan adı → SSL/TLS** sekmesi hem ücretsiz Let's Encrypt'i hem de ücretli CA sertifikalarını yönetir; ek kurulum gerekmez, tek komut kurulumla hazır gelir.

1. **CSR oluştur**: ortak ad, alternatif adlar, kurum bilgileri ve anahtar türü (RSA 2048/4096 veya ECDSA P-256) girilir. Özel anahtar sunucuda kalır, yalnızca CSR görünür. CSR'ı CA'nın (Sectigo, DigiCert, GlobalSign…) sipariş ekranına yapıştırın.
2. CA, doğrulamadan sonra **CRT** ve **CA paketi** (ara sertifikalar) gönderir. **Sertifikayı yükle** ile bunları yapıştırın veya dosya olarak seçin. CSR'ı panelde oluşturduysanız özel anahtar alanı boş kalır; başka yerde ürettiyseniz parolasız PEM anahtarı da yüklenir.
3. Panel kurmadan önce doğrular: sertifika süresi, alan adı kapsamı (CN/SAN), özel anahtar eşleşmesi ve zincir bütünlüğü. Eşleşmeyen veya zinciri eksik sertifika **kurulmaz**, nedeni ekranda yazılır; nginx testi başarısız olursa eski yapılandırmaya otomatik dönülür.
4. Ücretli sertifika **otomatik yenilenmez**. Bitişine 30, 14 ve 7 gün kala Telegram bildirimi gelir (Telegram bağlıysa). Yenilemek için CA'dan yeniletip yeni CSR ile aynı adımları tekrarlayın.
5. **Özel sertifikayı kaldır**: Let's Encrypt sertifikası varsa ona döner, yoksa alan adı düz HTTP'ye iner.

Sertifikalar `/etc/letsencrypt/custom/<alan-adı>/` altında (yalnızca root) tutulur ve konteyner yeniden oluşturulsa da, `update.sh` ile güncelleseniz de korunur. Güncellemede `domains.ssl_type` sütunu otomatik eklenir (veritabanı migration'ı konteyner açılışında çalışır).

## Yedek kontrolü

Yeni kurulumda otomatik yedekleme kapalıdır. Yönetici panelin **Yedekler** ekranından açtığında tüm domainler günlük 02:40 UTC'de yedeklenir, son yedekler pazar 04:20 UTC'de doğrulanır. Aynı düğmeden kapatılabilir. Ekranda her domain için **Yedek al** düğmesi de vardır; otomatik zamanlayıcıdan bağımsızdır. SSH üzerinden elle çalıştırmak için:

```bash
docker exec <konteyner-adı> su - <kullanıcı-adı> -c 'cd /var/www/vhosts/studio-panel && ops/scripts/backup-run.sh'
docker exec <konteyner-adı> su - <kullanıcı-adı> -c 'cd /var/www/vhosts/studio-panel && ops/scripts/backup-verify.sh'
```

Sonuçlar panelin Yedekler ekranında ve `data/vhosts/studio-panel/ops/backup.log` dosyasında görünür. Veritabanına ulaşılamazsa bu işler hata koduyla çıkar. Arşivleri aynı VDS dışında da saklayın; yalnızca yerel kopya VDS kaybına karşı koruma sağlamaz.

## Yönetim

```bash
docker exec -it <konteyner-adı> sh
su - <kullanıcı-adı>
cd /var/www/vhosts/studio-panel
ops/scripts/service.sh status
```

Host tarafında `cd /opt/studio-panel-installer && docker compose --env-file .env ps` servis durumunu, `docker logs --tail 100 <konteyner-adı>` ilk açılış hatalarını gösterir.

Kurulum dosyası ve veriler `/opt/studio-panel-installer` altındadır. `.env` dosyası yalnızca root tarafından okunur. Sertifikalar ve sistem servisleri `data/state`, iç Docker verisi `data/docker`, panel, site ve yerel yedekler `data/vhosts` altındadır. Bu dizinleri Git'e eklemeyin. Yedekleri sunucunun dışına da göndermek için panelde Yedekler → Dış yedek deposu bölümünü kullanın.

## Belgeler

- [Mimari](docs/ARCHITECTURE.md)
- [Yol haritası](docs/ROADMAP.md) ve [uygulama durumu](docs/IMPLEMENTATION_STATUS.md)
- [Güvenlik](docs/SECURITY.md)
- [Test raporu](docs/TEST_REPORT.md)
- [Güncelleme ve geri dönüş](docs/UPGRADE_AND_ROLLBACK.md), [v2.0.0'dan geçiş](docs/MIGRATION_V2_TO_V2_1.md) ve [değişiklikler](CHANGELOG.md)
- [Disk kotası](docs/QUOTA_MANAGEMENT.md), [müşteri yalıtımı](docs/TENANT_ISOLATION.md), [uzak sunucuda yayın](docs/MULTI_SERVER_DEPLOYMENT.md)
- [Felaketten kurtarma](docs/DISASTER_RECOVERY.md) ve [API](docs/API.md)
