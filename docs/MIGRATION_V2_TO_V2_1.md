# v2.0.x'ten v2.1.0'a geçiş

**İlk geçiş siteleri ve postayı kısa süre kapatır.** v2.0.0 ve v2.0.1'in konteyneri yan yana geçişi tanımaz; bu yüzden bir kez
yeniden kurulur. Sonraki panel güncellemeleri siteleri kapatmaz. Ölçülen süre [TEST_REPORT.md](TEST_REPORT.md) içindedir;
sunucunuzun hızına göre değişir. Bakım saati olarak **10 dakika** ayırın.

## Önce

1. Yedekler → Dış yedek deposu bağlıysa "Şimdi gönder". Değilse `data/` klasörünün sunucu dışında bir kopyasını alın.
2. En az 6 GB boş disk olduğunu görün: `df -h /opt/studio-panel-installer`.
3. Uygulama derlemesi sürmediğinden emin olun.
4. Müşterilere bakım saatini bildirin. Bu sürede gelen posta kaybolmaz; gönderen sunucular yeniden dener.

## Geçiş

Panelde **Sunucu sağlığı → Panel sürümü → Güncelle** ya da:

```bash
sudo bash /opt/studio-panel-installer/panel-updater.sh update
```

Yeni imaj siteler açıkken derlenir (birkaç dakika). Kesinti ancak "Panel kısa süre durduruluyor" adımında başlar.
Yeni sürüm açılmazsa eski imaj ve dosyalar kendiliğinden geri gelir; bu sırada yazılan veriler korunur.

## Sonra kontrol edin

1. Panel açılıyor, bir statik ve bir PHP sitesi yanıt veriyor, webmail'e giriliyor.
2. Sunucu sağlığı ekranında bütün servisler yeşil.
3. İzole PHP siteleri izole kaldı.

## Elle yapılacaklar

Hiçbiri acil değildir; yapmadığınız sürece v2.0.0 davranışı sürer.

| İş | Neden | Nasıl |
| --- | --- | --- |
| **Ortak Redis'i kapatın** | Bir site diğerinin önbelleğini okuyabiliyordu | Redis kullanan her site için panelde **Redis** sekmesinden kendi Redis'ini açın, ayar dosyasına yazılan soket ve parolayı girin. Önbellek yeniden dolar, veri taşınmaz. Hepsi geçince ortak Redis'i **Sunucu sağlığı** ekranından kapatın. |
| **Uygulamaya bağlı domainlerin önceki ayarını seçin** | v2.0.0 bu bilgiyi siliyordu; panel tahmin etmez | Bağlantıyı kaldırırken panel eski yayın türünü sorar ve sonucu önizletir. |
| **Disk kotasını açın** | Kapalıyken sınır yalnız ölçülür | [QUOTA_MANAGEMENT.md](QUOTA_MANAGEMENT.md). Bakım saati gerektirir; panel diskinize kendisi dokunmaz. |
| **Uzak sunucularda kurulum betiğini yeniden çalıştırın** | Alan adı ve HTTPS artık orada sunulur | Sunucular → sunucu → Agent kurulum betiği. Uygulamalar durmaz. |
| **Müşterilere uygulama yayınlama** | Varsayılan kapalı | [TENANT_ISOLATION.md](TENANT_ISOLATION.md) |
| **Aylık altyapı bakımı** | Paket güvenlik düzeltmeleri artık panel güncellemesinden ayrı | `sudo bash update.sh --infra`, ayda bir |

<a id="geri-donus"></a>
## v2.0.0'a elle dönmek

Güncelleme başarılı bittiyse kendiliğinden geri dönüş olmaz. Elle dönmek için:

1. Uzak sunucuda yayınlanan alan adlarının DNS'ini panelden geri çevirin.
2. Kendi Redis'ini kullanan sitelerin ayarını ortak Redis'e çevirin (eski sürüm ayrı Redis'leri açmaz).
3. Müşteriye ait uygulamaları yöneticiye geri verin; eski sürüm sahiplik denetlemez.
4. Kaynağı eski sürüme alın ve kurun:

```bash
sudo bash -c 'cd /opt/studio-panel-installer && git checkout v2.0.0 && bash update.sh'
```

Bu da kısa kesintidir. Veritabanı geri alınmaz; v2.0.0, v2.1.0'ın genişlettiği şemayla çalışır (`upgrade-test.sh`
bunu her koşuda sınar). Dosya sistemi kotası açıksa çekirdek son sınırları uygulamayı sürdürür.
