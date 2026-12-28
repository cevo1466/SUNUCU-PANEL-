# Mimari

## Genel yapı

```
sunucu
└─ panel konteyneri (compose.yaml, ayrıcalıklı)
   ├─ web 3000 (Next.js) ─ api 3001 (Fastify) ─ PostgreSQL 5433 (panel verisi)
   ├─ MariaDB 3306, Adminer 8098 (yalnız 127.0.0.1)
   ├─ Redis: site başına ayrı süreç ve soket (yükseltilen kurulumda ek olarak eski ortak Redis, kapatılana kadar)
   ├─ PHP-FPM: ortak havuz (9000) + izole siteler için ayrı kullanıcı ve havuz
   ├─ BIND, Postfix, Dovecot, OpenDKIM, Pure-FTPd, cronie
   └─ iç Docker → proxy-server (Nginx, 80/443; tek ters vekil)
```

Kalıcı veri üç klasördedir: `data/vhosts` (siteler, panel, yedekler), `data/state` (servis ayarları,
veritabanları, sertifikalar), `data/docker` (iç Docker).

## Üç katman, üç yaşam döngüsü

| Katman | İçinde ne var | Ne zaman yenilenir | Siteler kapanır mı? |
| --- | --- | --- | --- |
| Yönetim | web, API, betikler, panel şeması | Her panel güncellemesinde, çalışan konteynerin içinde | Hayır |
| Hosting | Nginx, PHP, MariaDB, PostgreSQL, Redis, BIND, posta, FTP | Yalnız `update.sh --infra` ile veya sürüm bunu gerektirince | Kısa süre |
| Uygulama | Rootless Docker, agent, müşteri uygulamaları | Agent yalnız kodu değişince; uygulamalar hiç | Hayır |

Servisler ayrı konteynerlere **bölünmedi**. Bölmek düşük kaynaklı sunucuya ek bellek ve mevcut kurulumlara riskli bir
veri taşıması getirirdi. Kesintinin nedeni tek konteyner değil, panel kodunun imajın içinde olmasıydı: kod
değişince her şey yeniden kuruluyordu. Panel kodu artık `/opt/panel-releases/<sürüm>` klasöründedir;
`/opt/panel-template` geçerli sürümü gösteren bağdır ve tek adımda değişir. Geçişi `ops/scripts/panel-switch.sh`
yapar. Şema yalnız genişler; bu yüzden eski ve yeni panel aynı veritabanıyla çalışabilir.
Ayrıntı: [UPGRADE_AND_ROLLBACK.md](UPGRADE_AND_ROLLBACK.md).

## Uygulamaya bağlanan alan adı

Domain bir uygulamaya bağlanınca önceki yayın ayarı (`previous_runtime`) aynı veritabanı işleminde saklanır. Bağlantı
kalkınca yalnız uygulamanın değiştirdiği alanlar geri gelir; o arada değişen SSL, yönlendirme ve site güvenliği
ayarlarına dokunulmaz. Nginx yenilenemezse veritabanı kaydı da geri alınır. Önceki ayarı bilinmeyen v2.0.0
kayıtlarında panel tahmin etmez; seçim ve önizleme ister.

## Sınırlar

| Sınır | Kural |
| --- | --- |
| Panel → root | Tek kapı `ops/scripts/root.sh`; izinli işlem listesi, imajdaki root'a ait kopya çalışır |
| Müşteri sitesi → panel | İzole sitede ayrı sistem kullanıcısı, ayrı PHP havuzu, `open_basedir`, kapalı domain klasörü |
| Müşteri → müşteri | Bütün domain ve uygulama uçları sahiplik denetler; ayrıntı: [TENANT_ISOLATION.md](TENANT_ISOLATION.md) |
| İstemci adresi | Yalnız iç Nginx'in `X-Real-IP` başlığı kabul edilir |
| Nginx ayarı | Yedekle → yaz → `nginx -t` → yenile → sına; hata olursa önceki ayar geri gelir |

## Kurulum sihirbazı

`installer/`, panel ve veritabanı yokken yalnız sistemin Python'uyla çalışır. Üç ayrı süreçtir:

| Süreç | Yetki | Görev |
| --- | --- | --- |
| Web | Ayrı kullanıcı, boş kök klasör, yeni yetki alamaz | `127.0.0.1`'de arayüz ve oturum |
| Yardımcı | root | Web'in soketten istediği **tanımlı** işlemler: ölçüm, DNS denetimi, başlatma, durum |
| Motor | root, ayrı systemd birimi | Kurulum adımları; durum dosyası ve kilit. Tarayıcıya ve SSH'a bağlı değildir |

Terminal seçenekleri (`--cli`, `--unattended`, `--resume`) aynı kuralları (`rules.py`) ve aynı motoru çağırır.
Ayrıntı: [WEB_INSTALLER.md](WEB_INSTALLER.md).

## Güvenlik servisi

Konteyner sunucunun güvenlik duvarını ve SSH'ını göremez. Bunları sunucudaki `studio-panel-guard` servisi yönetir
(`security-module.sh` kurar, kod `guard/`). Panel ona `data/state/guard/guard.sock` üzerinden tanımlı işlemler yollar;
servis bağlanan sürecin kullanıcı numarasını denetler, komut metni veya dosya yolu kabul etmez. Servis kapalıyken kurallar
yürürlükte kalır, panel "açık değil" gösterir.

Konteynerin içindeki korumalar (WAF, spam, gönderim limiti, tarama, DNSSEC, erişim kuralları) root kapısındaki dar
betiklerdir (`ops/scripts/*-ctl.py`). Her biri ayarını denetler, eskisini saklar ve hata olursa geri koyar.

## İzleme

Örnekleyici 5 saniyede bir okur (`apps/api/src/lib/metrics-history.ts`), son bir saati bellekte tutar,
dakikalık ortalamayı `metrics_minutes` tablosuna yazar (30 gün).

- **Sunucu:** `/proc` ve dosya sistemi. İşlemci, bellek, takas, yük, disk hızı, inode.
- **Barındırma:** panel konteynerinin cgroup değerleri ve ağ trafiği. Sunucunun toplam ağ trafiği
  konteynerden görülemez; panel bunu toplam gibi göstermez.
- Okunamayan değer `null` kalır ve ekranda "ölçülemedi" yazar.

## Yedekler

- Domain arşivi: dosyalar, veritabanları, posta/FTP hesapları, DNS, DKIM, yayın ayarı, sertifikalar.
- Panel arşivi (`_panel`): kullanıcılar, domain sahipliği, işlem geçmişi, yedekleme ayarı.
- Uygulama arşivi (`_app-<ad>`): ayarlar, ortam değişkenleri ve kalıcı veri. Veri kopyalanırken uygulama durur.
- Dış kopya: S3 uyumlu depo; dosyalar gönderilmeden AES-256-GCM ile şifrelenir. Kurtarma anahtarı
  olmadan açılamaz. Depo bağlanmadıkça kapalıdır.

## Uygulamalar modülü

Varsayılan olarak kapalıdır; sunucuda `sudo bash apps-module.sh enable|disable|status` ile yönetilir. Kapalıyken
hiçbir servisi çalışmaz ve klasik hosting ondan bağımsızdır. Ortak PHP havuzunda site varken açılmaz.

- **Compose:** Dosya Docker'a verilmez; agent yalnız tanıdığı ayarları kendi sınırlı konteyner tanımına çevirir,
  tanımadığı ayarı reddeder. Ayrıcalık, sunucu ağı, sunucu klasörü ve Docker soketi istenemez. Web servisi
  sağlık kontrolünden sonra devralır. Yan servis yalnız tanımı değişince yenilenir: verisi kopyalanır, yayın
  bozulursa eskisi kendi verisiyle geri açılır. Bu yenileme sırasında o servis kısa süre kapalıdır. Geri dönüş
  yalnız web servisini değiştirir, veritabanına dokunmaz.
- **Yanında veritabanı isteyen mağaza uygulaması:** Veritabanı yalnız o uygulamanın ağındadır, sunucuda port açmaz.
  Parolasını agent üretir ve yedeğin künyesinde saklar; panel ekranına ve günlüğe düşmez. Güncellemede dosyalar
  ve veritabanı birlikte kopyalanır, bozulursa birlikte eski hâline döner.
- **Yalıtım:** Uygulamalar panel konteynerinde değil, sunucudaki yetkisiz `sp-apps` kullanıcısının rootless
  Docker'ında çalışır. Panel sistem konteynerleri başka bir Docker'dadır; bu modülden görülmez ve silinemez.
- **Müşteriye ayrı ortam** (`apps-accounts.sh`): aynı kurulum, hesap başına ayrı kullanıcı, Docker, agent ve port aralığıyla
  tekrarlanır. Panel hedefi `apps.agent_target` sütunundan seçer: boş ortak ortam, artı sayı uzak sunucu, eksi sayı
  hesabın ortamı. Taşıma `lib/app-move.ts` içindedir. Ayrıntı: [TENANT_ISOLATION.md](TENANT_ISOLATION.md).
- **Agent** (`apps/api/src/agent/`): ayrı, ayrıcalıksız konteyner. Panel onunla Unix soketinden, yalnız tanımlı
  işlemlerle konuşur; ham Docker API'si geçirilmez.
- **Trafik:** Nginx → `/var/www/vhosts/_apps/<ad>.sock` → agent → `127.0.0.1:28000-28999` (ayrı ortamlarda 20000-27999). 80/443 üzerinde ikinci
  bir vekil yoktur; alan adı ve SSL mevcut sistemle yönetilir (`runtime_type = 'app'`).
- **Yayınlama:** kaynak → derleme → yeni konteyner → sağlık kontrolü → trafik geçişi. Sağlık kontrolü geçene kadar eski
  sürüm yayındadır. Aynı anda tek derleme çalışır; belleği, işlemcisi ve süresi sınırlıdır.
- **Mağaza** (`lib/store.ts`): n8n ve Uptime Kuma yalnız "Kur" denince, özetiyle sabitlenmiş imajdan indirilir. Her
  sürüm verinin kendi kopyasıyla açılır; bu yüzden güncelleme sırasında uygulama kısa süre kapanır, ama bozuk
  güncellemede eski sürüm kendi verisiyle geri gelir. WordPress modülü kullanmaz: klasik, izole PHP sitesidir.

Kararların ölçümleri (`tests/probes/apps-path.sh`, Ubuntu 22.04 ve 24.04):

| Konu | Karar | Gerekçe |
| --- | --- | --- |
| Nginx → uygulama | Unix soketi | ufw açılınca ağ geçidindeki port kesildi, soket çalıştı; hızları aynı ölçüldü |
| Ağ sınırı | `user@<uid>.service` içinde `IPAddressDeny` | Özel ağlar, panel ve bulut üstveri adresi kapanıyor; sunucunun güvenlik duvarı değişmiyor |
| Paket sürümü | `docker-ce-rootless-extras`, kurulu `docker-ce` ile aynı sürüm | Sürüm farkında 22.04'te rootless Docker açılmadı; ana Docker da yükselmiyor |
| Oturum klasörü | Kurulum betiği kendisi belirler | Makine genelindeki `XDG_*` ayarı uygulama kullanıcısını yanlış klasöre yönlendirebiliyor |
| Boşta bellek | 48-67 MiB | Yalnız modül açıkken |

AlmaLinux 9/10 ve Debian 12/13 paket doğrulaması CI'da (`host-packages`) 4/4 geçti.

## Çoklu sunucu yönetimi

- Tek sunuculu mevcut kurulumlarda `managed_servers` tablosu boştur; arka plan izleyicisi ağ isteği yapmaz ve
  klasik barındırma ile yerel Docker ekranları değişmez.
- Uzak düğümlerde aynı `apps/api/src/agent/` ikilisi HTTPS + karşılıklı TLS (`mTLS`, ECDSA P-256 CA + sunucu SAN +
  istemci sertifikası, `rejectUnauthorized: true`) ve AES-256-GCM ile saklanan `Bearer` belirteciyle çalışır.
- Uzak düğüm kendi Nginx'ini ve sertifikalarını taşır (`studio-panel-node-web`, `ops/scripts/node-agent-install.sh`). DNS'i
  düğüme dönmüş alan adları merkezi panel veya agent kapalıyken de açık kalır. DNS dönmeden önce merkezi Nginx trafiği
  karşılıklı TLS ile aktarır. Ayrıntı: [MULTI_SERVER_DEPLOYMENT.md](MULTI_SERVER_DEPLOYMENT.md).
- `server_permissions` tablosu sunucu bazlı `viewer` / `operator` / `deployer` yetkilerini uygular; `apps.server_id`
  uygulamaların hedef sunucusunu seçer (`NULL` = yerel sunucu).

## GitHub App bağlantıları

- İsteğe bağlıdır; `github_apps` tablosunda App ID, Installation ID ve AES-256-GCM şifreli RSA özel anahtar tutulur.
- Yayınlama, dal listeleme ve teknoloji algılama sırasında RS256 JWT ile kısa ömürlü (1 saat) salt okunur kurulum
  belirteci üretilir; özel anahtar tarayıcıya geri gönderilmez ve günlüğe yazılmaz.
