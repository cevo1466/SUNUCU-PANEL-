# Taşıma Merkezi

Başka bir panelin yedeğini bu sunucuya taşır. Yalnız yönetici kullanır. Kaynak sunucuya bağlanmaz, kaynağı değiştirmez ve silmez.

## Desteklenen kaynaklar

| Kaynak | Dosya | Alınan parçalar |
|---|---|---|
| cPanel | Tam hesap yedeği: `cpmove-KULLANICI.tar.gz`, `backup-TARİH_KULLANICI.tar.gz` | Siteler (ek ve alt alan adları), PHP sürümü, MySQL ve PostgreSQL, posta kutuları, yönlendirme, tatil yanıtı, FTP, cron, DNS, sertifika |
| Plesk | Panel yedeği (`backup_info_*.xml` içeren `.tar`), Obsidian 18 | Siteler, PHP sürümü, veritabanları, posta kutuları, takma ad, yönlendirme, tatil yanıtı, FTP, DNS, sertifika |
| DirectAdmin | Kullanıcı yedeği: `user.*.tar.gz`, `user.*.tar.zst` | Siteler, alt alan adları, ek adlar, MySQL, posta kutuları, yönlendirme, FTP, cron, DNS, sertifika |
| Studio Panel | Site yedeği (tam ya da indirilen birleşik dosya) | Yedekteki bütün ayarlar |
| Elle | Site dosyaları (`.zip`, `.tar.gz`) ve `.sql` ya da `.sql.gz` dökümü | Dosyalar ve veritabanı; iletiler E-posta ekranındaki IMAP taşıma ile gelir |

### Neye göre okunuyor?

Klasör düzeni üreticinin belgelerinden alındı: [cPanel yedek içeriği](https://docs.cpanel.net/knowledge-base/backup/backup-tarball-contents), [Plesk yedek yapısı](https://support.plesk.com/hc/en-us/articles/12377966554135--Info-Backup-structure-in-Plesk), [DirectAdmin yedekleme](https://docs.directadmin.com/directadmin/backup-restore-migration/).

Üretici belgelerinde her alanın adı yazmaz. Plesk XML öğelerinin adları, DirectAdmin `.conf` satırlarının biçimi ve cPanel `userdata` ayrıntıları bilinen kullanıma göre yazıldı. Okuyucu tanımadığı alanı atlar ve ön analizde söyler.

**Denenmeyen:** Lisanslı bir cPanel, Plesk veya DirectAdmin sunucusundan alınmış gerçek yedek. Otomatik test, belgelenmiş düzene göre üretilmiş uydurma içerikli örnekler kullanır (`tests/fixtures/migration/make-samples.py`). İlk gerçek taşımayı küçük bir hesapla yapın.

## Nasıl çalışır?

1. **Yükleme.** Dosya parça parça gider; bağlantı kopunca kaldığı yerden sürer. Büyük dosyayı doğrudan `ops/backups/.tasima/gelen` klasörüne de koyabilirsiniz. Kaynağın SHA-256 özetini yazarsanız dosya önce karşılaştırılır.
2. **Ön analiz.** Arşiv ayrı bir klasöre açılır. Klasör dışına çıkan yollar açılmaz, bağlar oluşturulmaz, boş alanı aşan arşiv durdurulur. Panelde hiçbir şey açılmaz.
3. **Eşleme.** Hangi site, hangi hesaba, hangi adla ve hangi PHP sürümüyle gelecek? Var olan bir ad seçilirse iş başlamaz. Çakışan veritabanı adına yenisi önerilir.
4. **Taşıma.** Aynı anda tek iş çalışır. Durdurulan ya da yarıda kalan iş, biten adımları yinelemeden sürer. Yazılan dosyaların özeti kaynakla karşılaştırılır.
5. **Önizleme.** DNS dönmeden siteye bakılır. Bağlantı bir saat geçerlidir. Sayfa panelin oturumunu göremeyen ayrı bir alanda çalışır; bu yüzden siteye giriş ve ödeme gibi çerez isteyen adımlar önizlemede denenemez.
6. **Son fark.** Kaynaktan alınan yeni yedekle yalnız değişen dosyalar ve yeni iletiler gelir, veritabanı yeniden yüklenir.
7. **Kesim.** Ayrı bir işlemdir ve parola ister. DNS yayınlanır, posta bu sunucuya yönelir, taşınan zamanlanmış görevler açılır. Kesimden sonra gelen farkta dosya ve veritabanına dokunulmaz, çünkü site artık burada veri alıyordur.

## Taşınamayanlar

| Nesne | Neden | Ne yapmalı? |
|---|---|---|
| `$6$` dışındaki posta ve FTP parola özetleri, Plesk'in şifreli parolaları | Bu sunucudaki servisler doğrulayamaz | Ön analiz kutuların adını yazar; taşımadan sonra yeni parola verin |
| DKIM özel anahtarı | Yeni sunucu kendi anahtarıyla imzalar | DNS taslağındaki yeni `default._domainkey` kaydı kesimde yayınlanır |
| Programa yönlenen takma adlar, Exim süzgeçleri | Kaynak sunucunun programını çalıştırır | E-posta kuralları ekranında yeniden tanımlayın |
| Microsoft SQL Server veritabanı | Bu panelde yok | Uygulamayı desteklenen bir veritabanına geçirin |
| Yayın klasörünün dışındaki dosyalar | İnternete açılmamalı | `ev-dosyalari` klasöründe, yayına kapalı durur |
| Dışarıyı gösteren bağlar | Başka hesabın dosyasını açabilir | Sonuç raporunda yazar; gerekiyorsa dosyanın kendisini kopyalayın |

## Geri dönüş

- **Geri al**, yalnız bu işin açtığı siteleri ve veritabanlarını siler. Önceden var olan siteye dokunmaz. Kesim yapılmışsa çalışmaz, çünkü yeni gelen veriyi silerdi.
- Kesimden sonra eski sunucuya dönmek için alan adı firmasında eski ad sunucularını ya da A ve MX kayıtlarını geri yazın. Eski sunucu bu yüzden en az 48 saat açık kalmalıdır.
- **Bitir**, parola özetleri ve sertifika içeren çalışma dosyalarını siler. Bitirmediğiniz işin dosyaları 14 gün sonra kendiliğinden silinir.
