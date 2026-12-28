# Tarayıcıdan kurulum

Kurulum ayarları terminalde değil, sunucuda geçici olarak açılan bir sihirbazda yapılır. Terminalde yalnız SSH girişi
ve ilk komut vardır.

| Yol | Komut nerede çalışır | Tarayıcı |
| --- | --- | --- |
| Başlatıcı (`kur.sh`, `kur.ps1`) | Kendi bilgisayarınızda | Kendiliğinden açılır |
| Doğrudan sunucuda (`bootstrap.sh`) | SSH ile bağlandığınız sunucuda | Ekrandaki tünel komutundan sonra siz açarsınız |
| Terminal | Sunucuda | Gerekmez: [CLI_INSTALLER.md](CLI_INSTALLER.md) |

## Başlatıcı

Linux Mint, Ubuntu (macOS'ta da aynı betik):

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/kur.sh)
```

Windows 10/11, PowerShell:

```powershell
irm https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/kur.ps1 | iex
```

Başlatıcı sunucu IP'sini, SSH kullanıcısını ve portu sorar. Sonrası:

1. Sistemin kendi `ssh` istemcisiyle bağlanır. Sunucu anahtarını ve parolanızı **ssh** sorar; başlatıcı parolayı görmez.
   Kayıtlı anahtarlarınız ve `~/.ssh/config` geçerlidir.
2. Kullanıcı `root` değilse sunucu sudo parolasını aynı pencerede sorar.
3. Geçici kurulum servisini açar, iki tünel kurar (sihirbaz ve panel) ve tarayıcıyı açar.
4. Bağlantı koparsa yeniden bağlanır. Kurulum sunucuda sürer.

Seçenekler: `kur.sh kullanici@sunucu -p 2222 -i ~/.ssh/anahtar --port 8490`. Python veya Node.js gerekmez.
Windows'ta yalnız yerleşik **OpenSSH İstemcisi** gerekir; yoksa başlatıcı nasıl açılacağını yazar.

## Doğrudan sunucuda

```bash
curl -fsSL https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/bootstrap.sh | sudo bash
```

Ekranda sürüm, kopyalanabilir SSH tüneli komutu, yerel adres (`http://127.0.0.1:8484`) ve 15 dakika geçerli tek
kullanımlık kod görünür. Kod eskirse aynı komutu yeniden çalıştırın; süren kurulum etkilenmez.

## Adımlar

Hoş geldiniz → Sistem gereksinimleri → Sunucu → Alan adı ve DNS → Yönetici hesabı → Profil ve servisler → Güvenlik →
Özet → Kurulum → Tamamlandı. **Kurulumu başlat**'a basılana kadar sunucuda hiçbir şey değişmez.

- **Gereksinimler** sunucudan ölçülür. Ölçülemeyen satır "Kontrol edilemedi" yazar. Dolu port varsa hangi programın
  kullandığı görünür; sihirbaz o programı durdurmaz.
- **DNS** kayıtları yalnız okunur. Eksikler kopyalanabilir tabloda gösterilir, sihirbaz DNS sağlayıcınıza yazmaz.
- **Servisler:** Nginx, PHP, veritabanları, DNS, posta ve FTP panelin parçasıdır, kapatılamaz. Seçilebilen bölümler Docker
  uygulamaları ve otomatik yedektir.
- **Kurulum** adımları gerçek işlerdir. Yüzde ve kalan süre tahmini gösterilmez; biten adım sayısı ve geçen süre görünür.

## Yarım kalan kurulum

Kurulum tarayıcıdan ve SSH'tan bağımsız bir systemd biriminde (`studio-panel-install-run`) çalışır.

| Durum | Ne olur |
| --- | --- |
| Tarayıcı kapanır, yenilenir | Aynı oturumla kaldığı yerden izlenir |
| SSH kopar | Kurulum sürer. Başlatıcı yeniden bağlanır; elle kurduysanız tüneli yeniden açın |
| Bir adım başarısız | Neden ve teknik satır görünür. **Bu adımı yeniden dene** biten adımları tekrarlamaz |
| Sunucu yeniden başlar | Aynı komut veya `install.sh --resume`. Yönetici parolası diske yazılmadığı için yeniden sorulur |
| İkinci bir kurulum başlatılır | Reddedilir; süren kurulum gösterilir |
| Sunucuda panel zaten var | Yeniden kurulmaz: paneli açma, güncelleme ve kurtarma seçenekleri gösterilir |

Durum ve günlük: `/var/lib/studio-panel-install/` (`state.json`, `install.log`; yalnız root okur, sır içermez).

## Güvenlik

- Servis yalnız `127.0.0.1`'de dinler; internetten ulaşılamaz.
- Arayüzü yetkisiz bir süreç sunar: ayrı kullanıcı, boş kök klasör, yeni yetki alamaz. Root yardımcısıyla yalnız
  tanımlı işlemlerle konuşur; tarayıcıdan komut metni kabul edilmez.
- Kod 12 karakter, 15 dakika ve tek kullanımlıktır; 5 yanlış denemede iptal olur. Başlatıcı kodu adresin `#` kısmında
  taşır; bu kısım sunucuya gönderilmez ve açılınca adresten silinir.
- Oturum hem çerez hem ayrı başlık ister (`HttpOnly`, `SameSite=Strict`). `Host` ve `Origin` denetlenir, yabancı siteden
  istek ve DNS rebinding reddedilir. 30 dakika hareketsizlikte veya 12 saatte kapanır.
- Yönetici parolası yalnız sunucu belleğinde (tmpfs) bekler, hesap açılınca silinir. Günlüğe, adrese, tarayıcı
  deposuna ve süreç listesine yazılmaz.
- Sayfa dışarıdan hiçbir dosya yüklemez. Kurulum bitip **Panele git**'e basılınca servis, oturumlar ve kod kapanır.

HTTPS hazır değilse panel açık HTTP üzerinden değil, aynı tünelden (`http://127.0.0.1:8485`) açılır. Tünel için kurulum
penceresini açık tutun.

## Sınama

Sonuçlar: [TEST_REPORT.md](TEST_REPORT.md). `kur.ps1`, PowerShell 7.6 ile Linux'ta sınandı; **gerçek Windows 10/11 ve
Linux Mint masaüstünde henüz denenmedi**.
