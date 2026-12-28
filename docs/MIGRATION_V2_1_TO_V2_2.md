# v2.1.0'dan v2.2.0'a geçiş

Altyapı paketleri değişmediği için geçiş çalışan konteynerin içinde yapılır: **siteler, posta, DNS, FTP ve veritabanları
kapanmaz.** v2.0.x veya v1.0.0'dan geliyorsanız konteyner bir kez yeniden kurulur ve kısa kesinti olur; önce
[MIGRATION_V2_TO_V2_1.md](MIGRATION_V2_TO_V2_1.md) sayfasındaki hazırlığı yapın.

## Geçiş

Önce yedek alın. Sonra panelde **Sunucu sağlığı → Panel sürümü → Güncelle** ya da:

```bash
sudo bash /opt/studio-panel-installer/panel-updater.sh update
```

Yeni sürüm açılmazsa eskisi kendiliğinden kalır. Ayrıntı: [UPGRADE_AND_ROLLBACK.md](UPGRADE_AND_ROLLBACK.md).

## Kendiliğinden değişenler

- Sitelere yüklenebilen dosya sınırı 1 MB'tan 64 MB'a çıkar.
- Var olmayan adrese gelen posta bağlantı anında reddedilir. `main.cf` içinde kendi `virtual_mailbox_maps` ayarınız varsa
  ona dokunulmaz.
- Servisler, günlükler ve panel güncellemesi **Sunucu sağlığı** sayfasından ayrılıp Sunucu menüsünde kendi sayfalarını
  alır.

Yeni korumaların hiçbiri kendiliğinden açılmaz.

## Sizin açacaklarınız

Hepsi isteğe bağlıdır. Yanında yazan bellek yoksa açmayın.

| Özellik | Nasıl açılır? | Ek bellek |
| --- | --- | --- |
| Güvenlik duvarı, Fail2ban, SSH ekranı | Sunucuda `sudo bash /opt/studio-panel-installer/security-module.sh enable --fail2ban` | 11 MB, Fail2ban ile 36 MB |
| Web terminali | Yukarıdakinden sonra `security-module.sh terminal on` | oturum açıkken |
| WAF | Güvenlik → WAF → Kur, sonra site site izleme kipi | ~10 MB |
| Zararlı yazılım taraması | Güvenlik → Zararlı yazılım | yalnız tarama sırasında, 1600 MB boş olmalı |
| Spam filtresi | E-posta → Spam yönetimi | 145-357 MB |
| Gönderim limitleri | E-posta → Gönderim limitleri | yok denecek kadar |
| DNSSEC | DNS → DNSSEC, sonra DS kaydını alan adı firmanıza ekleyin | yok |
| Müşteriye ayrı uygulama ortamı | Sunucuda `apps-accounts.sh enable <hesap no>` | müşteri başına yaklaşık 100 MB, uygulamalar hariç |

<a id="geri-donus"></a>
## v2.1.0'a elle dönmek

Veritabanı geri alınmaz; v2.1.0, v2.2.0'ın genişlettiği şemayla çalışır. Eski sürümün tanımadığı ayarları önce kapatın:

1. **DNSSEC açık alan adları:** DS kaydını firmanızda silin, sonra panelden DNSSEC'i kapatın. Atlanırsa alan adı doğrulama
   yapan ağlarda açılmaz.
2. **İkincil DNS:** bağlantıyı iki sunucudan da kaldırın.
3. **Ayrı ortamdaki uygulamalar:** panelden ortak ortama taşıyın, eski kopyaları silin, ardından
   `sudo bash apps-accounts.sh disable <hesap no>`.
4. **WAF, spam filtresi ve erişim kuralları:** panelden kaldırın.
5. **Güvenlik servisi:** `sudo bash security-module.sh disable`.

```bash
sudo bash -c 'cd /opt/studio-panel-installer && git checkout v2.1.0 && bash update.sh'
```
