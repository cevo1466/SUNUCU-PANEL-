# v3.0.0 ilerleme kaydı

Yeni bir oturum buradan devam eder. Dal: `claude/project-thread-mlntvw`, taban v2.2.0 (`eb4f5f6`).

- 2026-12-29: B grubu arka ucu bitti.
- 2026-12-29: A grubu: şifreli ayar yedeği ve IPv6. `deploy/infra-level` 2 oldu; bu sürüme geçiş siteleri bir kez kısa süre kapatır.
- 2026-12-29: D grubu arka ucu bitti (posta kuralları, yön, aktarım, IMAP taşıma). IPv6 ile sunucu adresine gelen isteğin ilk siteye düşmesi düzeltildi.
- 2026-12-29: C (WordPress merkezi), F (yedekler) ve G (Studio Teşhis) arka uçları bitti. Ek adı olan sitede ilk sertifikanın kurulamaması düzeltildi (v2.2.0'da ek ad yoktu).
- 2026-12-29: E (Taşıma Merkezi) arka ucu bitti: beş kaynak, önizleme, son fark, kesim, geri alma.
- 2026-12-29: A3: güncelleme öncesi denetim, süreç yalıtımı, setuid daraltma, root kapısı testi (`root-gate`). Açılış betiği cgroup v2 alt gruplarını hazırlar.
- 2026-12-29: H arka ucu bitti: ekip üyesi, abonelik, askı, işlem sınırları ([ACCOUNTS.md](ACCOUNTS.md)). Geri alınmış bir sürümün veritabanında bıraktığı kaydın yeni güncellemeyi engellemesi düzeltildi.
- 2026-12-29: I arka ucu bitti: ilk kurulum adımları, hesap raporu, isteğe bağlı lisans arayüzü ([LICENSING.md](LICENSING.md)).
- 2026-12-29: `569fe8a` için GitHub testleri: 78 iş geçti, 2 iş kaldı (`regression (ssl)`, `regression (site-limits)`). İkisinin nedeni bulundu ve `38641b5` ile düzeltildi: meşgul certbot ek adı düşürüyordu; panel açılır açılmaz kaldırılan hesap sınırı sunucuda kalıyordu.
- 2026-12-29: J (arayüz) ekranları yazıldı ve tarayıcıda 1280 ve 390 pikselde denendi: renk ve ölçü sistemi, sol menü, üst çubuk, görev listesi, panel özeti, alan adları, barındırma ve PHP, e-posta, Teşhis Merkezi, WordPress Merkezi, müşteri, paket, abonelik, ekip, rapor, araçlar, lisans.
- 2026-12-29: Yedek ekranları: parça seçerek geri yükleme ve önizleme, artımlı yedek, plan ve saat dilimi, hesap yedeği, şifreli güvenlik bölümü ve kurtarma anahtarı.
- 2026-12-29: Taşıma Merkezi ekranları: kaldığı yerden süren yükleme, eşleme ve çakışma denetimi, adımlar, önizleme, trafiği çevirme, son fark, geri alma. Uydurma Plesk yedeğiyle baştan sona denendi.
- 2026-12-29: DNS tablosu, ortak site seçici, webmail, giriş ve kurulum sihirbazının yeni görünümü bitti; sihirbazın 41 tarayıcı denetimi geçti.
- 2026-12-29: İngilizce: 3.925 ekran metni ve sunucu iletileri çevrildi. `npm test` eksik çeviride durur.
- 2026-12-29: Üretim derlemesi (`next build`) yerelde geçti. `a68cf30` turunda kalan iki işin nedeni giderildi (API self-test yolu, `launcher.sh` zamanlaması); düzeltmenin GitHub sonucu henüz yok.
- 2026-12-29: İş Antigravity'ye devredildi. Devir notu: [V3_HANDOFF.md](V3_HANDOFF.md).

## Kalan adımlar

Ayrıntısı ve sırası [V3_HANDOFF.md](V3_HANDOFF.md) içindedir.

1. Son commit için GitHub testlerini yeşile getirmek.
2. Tarayıcı test paketi (`tests/regression/ui.sh`) ve tasarım denetimi.
3. Yükseltme denemeleri: v2.0.1, v2.1.0, v2.2.0 ve temiz kurulum; hizmet başına kesinti ölçümü.
4. Eksik doğrulamalar ve küçük düzeltmeler.
5. Belgeler: `UPGRADE_TO_V3_TR.md`, `TROUBLESHOOTING.md`, test raporu, kabul tablosu, sürüm notu.
6. Son tam test turu, PR 21'in birleştirilmesi, v3.0.0 yayını ve yayın sonrası doğrulama.
