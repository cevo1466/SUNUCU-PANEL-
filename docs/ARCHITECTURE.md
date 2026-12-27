# Mimari

## Genel yapı

```
sunucu
└─ panel konteyneri (compose.yaml, ayrıcalıklı)
   ├─ web 3000 (Next.js) ─ api 3001 (Fastify) ─ PostgreSQL 5433 (panel verisi)
   ├─ MariaDB 3306, Redis 6379, Adminer 8098 (yalnız 127.0.0.1)
   ├─ PHP-FPM: ortak havuz (9000) + izole siteler için ayrı kullanıcı ve havuz
   ├─ BIND, Postfix, Dovecot, OpenDKIM, Pure-FTPd, cronie
   └─ iç Docker → proxy-server (Nginx, 80/443; tek ters vekil)
```

Kalıcı veri üç klasördedir: `data/vhosts` (siteler, panel, yedekler), `data/state` (servis ayarları,
veritabanları, sertifikalar), `data/docker` (iç Docker).

## Sınırlar

| Sınır | Kural |
| --- | --- |
| Panel → root | Tek kapı `ops/scripts/root.sh`; izinli işlem listesi, imajdaki root'a ait kopya çalışır |
| Müşteri sitesi → panel | İzole sitede ayrı sistem kullanıcısı, ayrı PHP havuzu, `open_basedir`, kapalı domain klasörü |
| Müşteri → müşteri | Bütün domain uçları sahiplik denetler; sunucu uçları `packages/shared` içindeki yetki haritasına bakar |
| İstemci adresi | Yalnız iç Nginx'in `X-Real-IP` başlığı kabul edilir |
| Nginx ayarı | Yedekle → yaz → `nginx -t` → yenile → sına; hata olursa önceki ayar geri gelir |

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
- Dış kopya: S3 uyumlu depo; dosyalar gönderilmeden AES-256-GCM ile şifrelenir. Kurtarma anahtarı
  olmadan açılamaz. Depo bağlanmadıkça kapalıdır.

## Uygulamalar modülü için karar (yöntem denendi, modül henüz yazılmadı)

Müşteri uygulamaları panel konteynerinde çalışmayacak. Sunucuda yetkisiz `sp-apps` kullanıcısının rootless
Docker'ı ve yalnız tanımlı işlemleri kabul eden ayrı bir agent kullanılacak. Mevcut Nginx ve domain sistemi
korunacak; 80/443 üzerinde ikinci bir vekil çalışmayacak. Modül, sunucudaki bütün PHP siteleri izole edilmeden
açılmayacak.

`tests/probes/apps-path.sh` Ubuntu 22.04 ve 24.04'te şunları gösterdi:

| Konu | Karar | Gerekçe |
| --- | --- | --- |
| Nginx → uygulama | Unix soketi | ufw açılınca ağ geçidindeki port kesildi, soket çalıştı; hızları aynı ölçüldü |
| Ağ sınırı | `user@<uid>.service` içinde `IPAddressDeny` | Özel ağlar, panel ve bulut üstveri adresi kapanıyor; sunucunun güvenlik duvarı değişmiyor |
| Paket sürümü | `docker-ce-rootless-extras`, kurulu `docker-ce` ile aynı sürüm | Sürüm farkında 22.04'te rootless Docker açılmadı; ana Docker da yükselmiyor |
| Oturum klasörü | Kurulum betiği kendisi belirler | Makine genelindeki `XDG_*` ayarı uygulama kullanıcısını yanlış klasöre yönlendirebiliyor |
| Boşta bellek | 48-67 MiB | Yalnız modül açıkken |

AlmaLinux/Rocky ve Debian'da henüz denenmedi. Sunucudaki `data/` klasörü yalnız root'a açık olduğu için soketleri
`sp-apps` doğrudan `data/vhosts` altına açamaz; bunu agent konteynerine bağlanan klasör çözecek.
