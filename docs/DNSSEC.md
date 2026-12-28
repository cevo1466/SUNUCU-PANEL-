# DNS: DNSSEC, ikincil sunucu ve kayıt geçmişi

Bu sayfa panelin kendi yetkili DNS'i (BIND9) içindir. Alan adı Cloudflare'de veya başka bir sağlayıcıdaysa DNSSEC ve
ikincil sunucu orada yönetilir.

## DNSSEC

DNSSEC yanıtların yolda değiştirilmediğini kanıtlar. İki parçadan oluşur ve **ikinci parça sizin elinizdedir**:

1. Panel bölgeyi imzalar. **DNS → DNSSEC → Aç**. Anahtarları BIND üretir ve yeniler (ECDSA P-256).
2. Panelin gösterdiği DS kaydını **alan adını aldığınız firmanın** DNSSEC sayfasına eklersiniz.

DS kaydı üst bölgede (ör. `.com`) görülmeden koruma başlamaz ve panel "güven zinciri tamam" yazmaz. Panel üst bölgenin
bütün sunucularını saatte bir sorgular:

| Durum | Anlamı |
| --- | --- |
| Zincir tamam değil | Bölge imzalı, DS eklenmemiş. Site çalışır, koruma yoktur |
| Yayılıyor | Üst bölgenin bazı sunucuları DS'yi henüz vermiyor |
| Eşleşmiyor | Firmadaki DS bu anahtara ait değil. **Doğrulama yapan ağlarda alan adı açılmaz**; kaydı hemen düzeltin |
| DS var, bölge imzasız | Aynı sonuç: firmadaki DS'yi silin |
| Kontrol edilemedi | Üst bölge sorgulanamadı |

### Kapatma

Önce firmanızda DS kaydını silin, sonra panelden kapatın. Panel üst bölgeye bakar: kayıt duruyorsa, eski kopyası hâlâ
çözümleyicilerde olabilecekse veya üst bölge sorgulanamıyorsa kapatmaz.

### Anahtar değişimi

ZSK 90 günde bir kendiliğinden değişir. KSK'yı siz değiştirirsiniz: yeni DS'yi firmaya ekleyin, üst bölgede görülünce
eskisini silin. Eski anahtar o zamana kadar geçerlidir.

### Sunucu taşırken

Anahtarlar `/etc/bind/keys` içindedir ve yeni sunucuda yeniden **üretilmez**. En güvenli sıra: DS'yi firmadan silin,
panelden DNSSEC'i kapatın, sunucuyu taşıyın, yeniden açın. DS dururken anahtarsız taşınan alan adı açılmaz hâle gelir.
v2.1.0'a dönmeden önce de aynı şekilde kapatın: eski sürüm imzalı bölgeyi tanımaz.

## İkincil DNS

İkinci bir Studio Panel sunucusu bölgelerin kopyasını yayınlar; birincil kapansa da alan adları çözülür.

1. Birincilde **DNS → İkincil DNS**: ikincinin adını (`ns2.ornek.com`) ve IP adresini yazın, eşleştirme kodunu alın.
2. İkincide aynı sayfaya kodu yapıştırın.
3. `ns2` adını alan adı firmanızda DNS sunucusu olarak tanımlayın.

Yeni alan adları ikinciye kendiliğinden gider (katalog bölgesi, RFC 9432). Aktarım TSIG anahtarıyla korunur; anahtarı
olmayan bölge kopyası alamaz. Kod bu anahtarı içerir, e-posta veya sohbetle göndermeyin. İki sunucu arasında 53/TCP açık
olmalıdır. En çok 5 ikincil eklenebilir; bir sunucu aynı anda hem birincil hem ikincil olamaz.

Birincil kapanırsa ikincil elindeki kopyayı bir hafta yayınlar.

## Kayıtlar

- **Toplu düzenleme, şablon, içe aktarma:** önce hangi kaydın ekleneceği, değişeceği ve silineceği gösterilir.
- **DNS geçmişi:** her değişiklik saklanır ve geri alınabilir. Geri alma da önizlenir.
- **Seri numarası** her yayında artar. Bölge `named-checkzone` ile denetlenir; geçmezse yayındaki bölge değişmez.
- **DNS sağlığı:** alan adının bütün yetkili sunucularına ayrı ayrı sorar; seri numarası veya yanıt farklıysa yazar.

Testler: `tests/regression/dns-advanced.sh` (gerçek BIND, sahte üst bölge, ikinci panel konteyneri, süreleri kısaltılmış
anahtar değişimi). Gerçek bir alan adı firmasıyla DS ekleme denenmedi.
