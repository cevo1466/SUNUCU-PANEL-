# Uzak sunucuda uygulama yayınlama

## Nasıl çalışır?

```
                 DNS çevrilmeden önce                    DNS çevrildikten sonra
ziyaretçi → A: merkezi Nginx ──karşılıklı TLS──► B     ziyaretçi ──────────────► B: kendi Nginx'i, kendi sertifikası
                                                          B: Nginx → Unix soketi → agent → uygulama (rootless Docker)
```

- B sunucusu kendi Nginx'ini ve sertifikalarını taşır. DNS B'ye dönünce **A tamamen kapansa bile** site, HTTPS ve sertifika
  yenilemesi sürer.
- DNS dönene kadar A, ziyaretçiyi B'ye karşılıklı TLS ile aktarır. Geçişin hiçbir anında site kapanmaz.
- Uzak Docker API'si ağa açılmaz. Panel yalnız agent'ın tanımlı işlemlerini çağırır.

| Port (B) | Kim erişir | Koruma |
| --- | --- | --- |
| 80, 443 | herkes | web; tanınmayan alan adı reddedilir |
| agent portu (varsayılan 9443) | yalnız A | karşılıklı TLS + belirteç |
| agent portu + 1 | yalnız A'nın Nginx'i | karşılıklı TLS |

Agent portlarını sağlayıcının güvenlik duvarında yalnız A'nın adresine açmanız önerilir.

Değerlendirilen seçenekler: *yalnız merkezi vekil* A kapanınca B'yi de kapatırdı; *özel ağ/VPN* ek bir bağımlılık ve
bakım getirirdi. Bağımsız Nginx + geçiş süresince karşılıklı TLS ikisini de gerektirmez.

## Adımlar

1. **Sunucular → Sunucu ekle.** Adres, port ve genel IPv4 girin. Verilen betiği B'de root olarak çalıştırın.
   Gereksinim: Ubuntu 22.04+, Debian 12+ veya AlmaLinux 9+; 80/443 boş olmalı; ayrı bir sunucu önerilir.
2. Durum "bağlı" olunca **Uygulamalar → Yeni** ekranında hedef sunucuyu seçip yayınlayın.
3. Uygulamaya alan adı bağlayın. A'da geçerli sertifika varsa B'ye kopyalanır; site hemen A üzerinden açılır.
4. Uygulama sayfasındaki **DNS** kutusunda önizlemeye bakın ve **DNS'i çevir**'e basın. Yerel BIND ve Cloudflare
   bölgelerinde yalnız sitenin kendi A kayıtları değişir; posta kayıtları A'da kalır. DNS başka yerdeyse gösterilen
   adresi elle girin.
5. DNS B'ye dönünce sertifikayı B kendisi alır ve yeniler.

**Geri almak:** aynı kutudan DNS'i geri çevirin. Uygulamanın alan adını ayırırsanız
önceki yayın ayarı ve DNS birlikte geri gelir; B, DNS önbellekleri dolana kadar siteyi 10 dakika daha sunar. Uygulamayı
**silerseniz** B hemen kapatır: ziyaretçi kaybetmemek için önce ayırın, sonra silin.

v2.0.0'da eklenmiş uzak sunucularda alan adı yayını için kurulum betiğini **bir kez yeniden çalıştırın**. Çalışan
uygulamalar durmaz.

## Bağlantı koparsa

| Olay | Yayın | Yönetim |
| --- | --- | --- |
| Panel kapalı | sürer (DNS B'de ise) | yok |
| Agent kapalı | sürer | panel "erişilemiyor" gösterir; systemd yeniden açar |
| B yeniden başladı | açılışta kendiliğinden gelir | kendiliğinden bağlanır |

Panel 5 dakikada bir B'deki yayını kendi kayıtlarıyla karşılaştırır ve farkı giderir.

## Neyle sınandı?

`tests/node-vm-test.sh` B'yi **kendi çekirdeği ve systemd'si olan bir sanal makinede** (QEMU, Ubuntu 24.04) sıfırdan kurar;
A ise ayrı bir konteynerdir. DNS, panelin gerçek BIND'i; sertifika, gerçek certbot ve yerel ACME sunucusudur (Pebble).

Bu test **iki gerçek VDS üzerinde yapılmış bir test değildir**. Sınamadıkları: gerçek internet gecikmesi ve paket
kaybı, sağlayıcı güvenlik duvarı ve NAT, gerçek Let's Encrypt, herkese açık DNS yayılması. Canlıya almadan önce iki
VDS'te bir deneme alan adıyla 1-5. adımları uygulayın.
