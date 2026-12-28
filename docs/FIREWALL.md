# Güvenlik duvarı ve erişim kuralları

## Kısaca

- Panel kendi nftables tablosunu (`inet studio_panel`) kullanır. UFW, firewalld ve Docker'ın kurallarını okur, **değiştirmez**.
- Tablo Docker'ın yayınladığı portlardan önce çalışır. UFW ile kapatılan bir Docker portu açık kalır; buradaki kural ise
  siteye, postaya ve FTP'ye de uygulanır.
- Kurulum hiçbir portu kapatmaz. Güvenlik duvarını siz açana kadar kural yüklenmez.
- Erişiminizi kesebilecek değişiklik deneme olarak uygulanır. Süre içinde onaylamazsanız sunucu eski kurallara kendisi döner.

## Kurulum

v2.2.0 sihirbazında seçildiyse kuruludur. Eski kurulumda, sunucuda bir kez:

```bash
sudo bash /opt/studio-panel-installer/security-module.sh enable --fail2ban
```

`disable` kuralları ve servisi kaldırır, ayarlarınız `/var/lib/studio-panel-guard` altında kalır. systemd gerekir.

## Neler yapılır?

**Güvenlik → Güvenlik duvarı** ve **Güvenlik → IP yönetimi** (yalnız yönetici):

| İşlem | Sınır |
| --- | --- |
| Adres veya aralık engelleme (IPv4, IPv6) | En çok 5000; kalıcı veya 1 dakika – 1 yıl. En geniş aralık /8 (IPv6'da /19) |
| Güvenilir adresler | En çok 500. Engellerden önce gelir |
| Port kuralı | Açık, kapalı veya yalnız belirli adreslere/ülkelere açık |
| Katı kip | Hosting portları, SSH ve sizin açtıklarınız dışındaki her port kapanır |
| Kuralları indir, dosyadan yükle | İçe aktarılan her satır elle eklenmiş gibi yeniden denetlenir |
| Geçmiş | Son 200 değişiklik; saklanan son 30 sürümden birine dönülebilir |

Uygulamadan önce **önizleme**, değişecek kuralları ve uyarıları gösterir.

## Kendinizi dışarıda bırakmamanız için

Panel şunları reddeder: SSH portunu veya 80/443'ü tamamen kapatmak, sınırlandırırken kendi adresinizi ya da o an SSH ile
bağlı bir adresi listede unutmak, sunucunun kendi adresini, iç ağlarını veya Cloudflare'i engellemek.

Güvenlik duvarını açmak, katı kip, geniş engel (/24'ten geniş), port sınırlama, içe aktarma ve eski sürüme dönüş **onay
bekler** (varsayılan 120 saniye). Geri dönüşü ayrı bir systemd zamanlayıcısı yapar; tarayıcınız kapansa veya güvenlik
servisi çökse de çalışır. Zamanlayıcı kurulamazsa değişiklik hiç uygulanmaz.

Yine de dışarıda kaldıysanız sağlayıcınızın konsolundan:

```bash
sudo bash /opt/studio-panel-installer/security-module.sh disable
```

## Erişim kuralları

**Güvenlik → Erişim kuralları** siteye veya panel girişine IP ve ülke kuralı koyar. Kural Nginx'te uygulanır, reddedilen
ziyaretçi 403 görür. FTP ve posta kutusu portları (IMAP, POP3, SMTP gönderim) ülkeye göre güvenlik duvarından
sınırlandırılır; SSH, 25, 80 ve 443 ülkeye göre sınırlandırılamaz.

- Yazdığınız adres ülkeden önce gelir. İki listede birden kapsanan adreste dar olan aralık geçerlidir.
- Ülke verisi [DB-IP](https://db-ip.com) IP to Country Lite'tır (CC BY 4.0) ve ayda bir yenilenir. **Konum yaklaşıktır:**
  VPN, mobil ağ ve şirket çıkışları başka ülkede görünebilir.
- IPv6 ile gelen ziyaretçi ve SSH tünelinden gelen yönetici, Docker'ın iç adresiyle görünür ve ülkesi bilinmez. "Yalnız bu
  ülkeler" kuralı onları da geri çevirir; tüneli kullanıyorsanız o iç adresi izin listesine ekleyin.
- Panel kuralı yüzünden giremiyorsanız sunucuda kapatın:

```bash
sudo docker exec core-panel /opt/panel-template/ops/scripts/access-ctl.py panel-off
```

### Ölçülen maliyet

Geliştirme ortamında, tek ülkeye izin veren kuralla:

| Ülke | Nginx yeniden yükleme | Bellek (ana süreç / her işçi) |
| --- | --- | --- |
| TR | 0,9 sn | 49 MB / 39 MB |
| US | 4,5 sn | 105 MB / 95 MB |

Verinin diskteki boyutu 15 MB, yüklenmesi 4,8 saniyedir.

## Bilinen sınırlar

- Ülke verisinin DB-IP'den gerçek indirilmesi geliştirme ortamında denenemedi (adres kapalıydı); yükleme aynı biçimdeki
  açık bir kopyayla sınandı.
- Uygulamaların (Docker) giden bağlantıları burada sınırlanmaz; o sınır `apps-module.sh` içindedir.

Testler: `tests/guard/` (gerçek çekirdek kuralları), `tests/regression/security.sh`, `tests/regression/access-rules.sh`.
