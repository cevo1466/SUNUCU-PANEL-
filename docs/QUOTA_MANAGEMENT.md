# Disk kotası ve trafik yönetimi

## Kısaca

- Paketteki disk sınırını **çekirdek** uygular: FTP, PHP, cron ve gelen posta dahil. Bunun için panel verisinin durduğu dosya sisteminde proje kotası açık olmalıdır.
- Proje kotası kapalıysa panel aynı sayıları gösterir ama yanında **"Yalnız ölçülüyor"** yazar. Bu durumda sınır yalnız panelden yapılan yüklemelerde uygulanır (v2.0.0'daki davranış).
- Panel diski biçimlendirmez, bölümlemez ve yeniden bağlamaz. Kotayı açmak sunucu yöneticisinin işidir; adımlar aşağıdadır.
- Kota dolunca hiçbir dosya silinmez. Yeni yazma "disk kotası aşıldı" hatası alır.

Durum: **Sunucu sağlığı → Disk kotası** veya `GET /api/quota`.

## Neden proje kotası?

| Seçenek | Sonuç |
| --- | --- |
| **ext4 proje kotası** (seçildi) | Klasör ağacına uygulanır, dosyanın sahibine bakmaz. FTP, PHP ve posta farklı kullanıcılarla yazdığı için gereken budur. Ubuntu/Debian'ın varsayılan dosya sistemidir. |
| **XFS proje kotası** (seçildi) | Aynı davranış. AlmaLinux/Rocky'nin varsayılanıdır. |
| Kullanıcı/grup kotası | Posta tek bir sistem kullanıcısıyla (`vmail`) yazılır; müşteriler ayrılamaz. Yalnız kendi kullanıcısıyla çalışan sitelerde ikinci kat olarak kullanılır. |
| Müşteri başına disk imajı (loop) | Biçimlendirme, bağlama ve büyütme gerektirir; düşük kaynaklı sunucuda pahalıdır. |
| Btrfs/ZFS kotası | Mevcut kurulumların dosya sistemini değiştirmek gerekir. |
| Yalnız Dovecot kotası | Yalnız postayı kapsar. Posta kutusu sınırı olarak ayrıca durur. |

## Neler sayılır?

| Kaynak | Pakete sayılır | Çekirdek durdurur |
| --- | --- | --- |
| Site dosyaları (FTP ile yüklenenler dahil) | evet | evet |
| Posta kutuları | evet | evet |
| MariaDB ve PostgreSQL veritabanları | evet | **hayır**: ölçülür, kalan disk payından düşülür |
| Uygulamalar, ortak ortamda | evet | **hayır**: ölçülür, kalan disk payından düşülür |
| Uygulamalar, müşterinin ayrı ortamında | evet | evet: aşağıya bakın |
| Günlükler | gösterilir, sayılmaz | hayır (boyutları ayrıca sınırlıdır) |
| Yedekler | gösterilir, sayılmaz | hayır |

FTP dosyaları site dosyalarının içindedir; iki kez toplanmaz. Çekirdek sınırı = paketin diski − (veritabanları + uygulamalar). Veritabanını çekirdek seviyesinde durdurmak tabloyu bozabileceği için bilerek yapılmaz: veritabanı büyüdükçe dosyalara kalan yer azalır.

Root olarak çalışan işlemler (yedekten geri yükleme gibi) çekirdek kotasına takılmaz.

### Ayrı uygulama ortamının sınırı

[Ayrı ortamı](TENANT_ISOLATION.md#müşteriye-ayrı-uygulama-ortamı) olan müşteride imajlar, veri alanları, günlükler ve
derleme önbelleği tek klasördedir (`/var/lib/sp-apps-h<hesap no>`). Klasörün dosya sisteminde proje kotası açıksa sınırı
çekirdek uygular:

    ortamın sınırı = paketin diski − (dosyalar + posta + veritabanları) + 5 GB derleme payı

Pay, imaj ve önbellek paketin sayılan kullanımına girmeden derleme yapılabilsin diyedir. Sınırı sunucuda beş dakikada bir
çalışan `studio-panel-apps-limits` zamanlayıcısı koyar. Kota kapalıysa **Çalışma ortamları** sayfasında "Yalnız ölçülüyor"
yazar ve ortak ortamdaki kural geçerlidir: hesap sınırı aşınca en büyük uygulama durdurulur, veri silinmez.

## Seviyeler

| Kullanım | Ne olur? |
| --- | --- |
| %80 | Uyarı: müşteri ve yönetici ekranında |
| %90 | Kritik uyarı ve yöneticiye bildirim |
| %100 | Yeni yazma reddedilir. Site açık kalır, dosyalar durur. Gelen posta reddedilmez, kuyrukta bekler |

Paket yükselince sınır hemen büyür ve bekleyen posta teslim edilir. Paket düşünce fazla dosyalar **silinmez**; yer açılana kadar yeni yazma durur. Dosya sayısı (inode) sınırı da pakette tanımlanabilir.

Bayinin sınırı kendisinin ve müşterilerinin toplamıdır. Paketi olmayan müşteri de bayisinin sınırını aşamaz.

## Aylık trafik

Trafik, Nginx erişim günlüklerinden artımlı olarak sayılır; günlük dönse de bayt kaybolmaz veya iki kez sayılmaz. Pakette iki politika vardır:

- **Uyar** (varsayılan): site açık kalır.
- **Durdur**: hesabın siteleri 503 sayfası gösterir. Yeni ayda veya paket yükselince kendiliğinden açılır. Kullanıcının kendi durdurduğu siteye dokunulmaz.

## Proje kotasını açma

> Bu işlem kısa bir bakım gerektirir ve panel tarafından **yapılmaz**. Önce yedek alın ve sunucu sağlayıcınızın kurtarma konsoluna erişebildiğinizi doğrulayın.

Komutlardaki `/opt/studio-panel` yerine panelin kurulu olduğu klasörü yazın. Önce dosya sistemini öğrenin:

```bash
findmnt -no SOURCE,FSTYPE,OPTIONS --target /opt/studio-panel/data
```

Ubuntu'nun bulut imajlarında kota modülü ayrı pakettedir. `modprobe quota_v2` "not found" derse önce paketi kurun; yoksa
disk `prjquota` ile bağlanmaz:

```bash
apt-get install linux-modules-extra-$(uname -r)
```

### XFS

Kök dışındaki bir diskse `/etc/fstab` satırına `prjquota` ekleyin, ardından:

```bash
cd /opt/studio-panel && docker compose stop
```

```bash
umount /BAĞLAMA-NOKTASI && mount /BAĞLAMA-NOKTASI
```

```bash
docker compose start
```

Kök dosya sistemiyse `fstab` yetmez; çekirdek satırına `rootflags=prjquota` eklenip sunucu yeniden başlatılır.

### ext4

Özellik yalnız dosya sistemi **bağlı değilken** açılır. Kök dosya sistemi için sağlayıcının kurtarma kipi gerekir:

```bash
e2fsck -f /dev/DISK
```

```bash
tune2fs -O project,quota -Q prjquota /dev/DISK
```

Ardından `/etc/fstab` satırına `prjquota` ekleyip normal açın.

### Doğrulama

Panel açılınca **Sunucu sağlığı → Disk kotası** "Çekirdek uyguluyor" göstermelidir. Var olan dosyalar arka planda işaretlenir; büyük sitelerde birkaç dakika sürebilir.

### Geri alma

`fstab`'dan `prjquota` silinip yeniden bağlanır. Panel kendiliğinden "Yalnız ölçülüyor" durumuna döner; dosyalar etkilenmez.

Kesinti: panelin durup yeniden açılması ve varsa sunucunun yeniden başlatılması kadardır. Süre disk boyutuna ve sağlayıcıya bağlı olduğu için burada bir sayı verilmez.

## Testler

| Test | Ne kanıtlar? |
| --- | --- |
| `tests/regression/quota.sh` | Ölçüm, seviyeler, bayi toplamı, trafik ve politika, yetki sınırları (çekirdek kotası kapalı makinede) |
| `tests/quota-kernel-test.sh` | Proje kotası açık gerçek bir ext4 ve XFS diskte tam panel: FTP, PHP ve postanın sınırda durması, dosyaların korunması. Ayrı çekirdekli sanal makinede çalışır |
| `tests/apps-accounts-test.sh` | Ayrı uygulama ortamının kotası: sınırın üstüne yazmanın durması, paket küçülünce sınırın küçülmesi, kotasız diskte "Yalnız ölçülüyor" |

Aynı test GitHub Actions üzerinde ext4 ve XFS için ayrı ayrı koşar (`FS=ext4`, `FS=xfs`). Tek fark: XFS dolu hesapta boş dosya oluşturmayı da reddeder, ext4 izin verir.
