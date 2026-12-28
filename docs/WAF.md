# WAF (ModSecurity ve OWASP CRS)

WAF, sitelere gelen isteklerde bilinen saldırı kalıplarını arar: SQL enjeksiyonu, sayfaya kod ekleme, komut çalıştırma,
sunucu dosyası okuma. Uygulamadaki açığı kapatmaz; bilinen denemeleri zorlaştırır.

Varsayılan olarak **kurulu değildir**. **Güvenlik → WAF** sayfasından kurulur. ModSecurity modülü sunucudaki Nginx sürümü
için derlenir; ilk kurulum birkaç dakika sürer ve siteler açık kalır.

## Kipler

Her site ayrı ayarlanır ve kapalı başlar.

| Kip | Ne olur? |
| --- | --- |
| Kapalı | İstekler incelenmez |
| İzleme | Kurala takılan istek kaydedilir, **geçer**. Buradan başlayın |
| Engelleme | Toplam puanı eşiği aşan istek 403 alır |

Öneri: önce birkaç gün izleme, olaylardaki yanlış alarmlar için istisna, sonra engelleme.

## Yanlış alarm

Olayın yanındaki kural numarasından istisna eklenir. İstisna yalnız o sitede geçerlidir ve isterseniz yalnız bir yolla
sınırlanır (ör. `/wp-admin/`). Site başına en çok 50 istisna. Yalnız saldırı kuralları kapatılabilir; puanı uygulayan
kurallar kapatılamaz. Her değişiklikten sonra **önceki ayara dönülebilir**.

WordPress düzenleyicisi, REST API, JSON ve dosya yükleme için CRS varsayılanları genişletilmiştir. İstek gövdesinin ilk
12 MB'ı incelenir; büyük yükleme geri çevrilmez, kalanı incelenmeden geçer.

## Siteler WAF yüzünden kapanmaz

- Her değişiklik `nginx -t` ile denenir. Olmazsa eski ayar geri konur.
- Site ayarları WAF dosyasını "varsa oku" biçiminde çağırır. Nginx yenilenir ve modül bulunmazsa siteler WAF'sız açılır,
  panel modülü yeniden ekler.
- Modül Nginx sürümüne özeldir. Nginx'i yenileyen güncellemeden sonra yeniden derlenir; o süre WAF devrede değildir.

## Gizlilik

Günlüğe yalnız kurala takılan istekler yazılır: adres, yol, kural. İstek gövdesi, çerezler ve başlıklar yazılmaz, çünkü
parola ve oturum taşırlar. Günlük en çok 20 MB'tır.

## Ölçülen maliyet

Geliştirme ortamında: istek başına yaklaşık 2 ms, tek sitede yaklaşık 10 MB, 50 sitede yaklaşık 11 MB ek bellek.

## Sınanan trafik

`tests/regression/waf.sh`: WordPress girişi ve düzenleyici isteği, Laravel ve Next.js biçimindeki form ve JSON istekleri,
dosya yükleme, API yöntemleri, saldırı örnekleri, istisnalar, bozuk ayar, geri dönüş. Gerçek eklentilerle dolu bir
WordPress sitesinin haftalarca izlenmesi yapılmadı; bu yüzden izleme kipinden başlayın.

# Zararlı yazılım taraması (ClamAV)

**Güvenlik → Zararlı yazılım** sayfasından bir site veya klasör taranır; istenirse her gün ya da her hafta kendiliğinden.

- Sürekli çalışan servis yoktur. Tarama ağa çıkamayan, dosyalara yazamayan tek kullanımlık bir konteynerde koşar ve biter.
- Resmî imzalar bellekte 1 GB'ı aşar. **1600 MB boş bellek** ve 1500 MB boş disk yoksa tarama başlamaz; siteler
  yavaşlatılmaz. Konteyner en çok 2 GB bellek kullanır, bir tarama en çok 6 saat sürer.
- Hiçbir dosya kendiliğinden silinmez veya taşınmaz. Karantinaya alma, geri yükleme ve kalıcı silme ayrı ayrı onay ister.
- Açılamayan veya sınırı aşan dosya "temiz" değil, "denetlenemedi" yazılır.

İmzaların ClamAV'dan gerçek indirilmesi geliştirme ortamında denenemedi (adres kapalıydı); tarama ve karantina test
imzalarıyla sınandı (`tests/regression/scan.sh`).
