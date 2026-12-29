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
- 2026-12-29: `e8b45d0` CI turu incelendi (78+ iş geçti, `regression (ssl)` ek ad doğrulaması incelemeye alındı; `ssl-issue.sh` ve `ssl.sh` teşhis/zaman aşımı iyileştirildi).
- 2026-12-29: Devir notu §5.5 kusurları giderildi: SMTP aktarım ayarı şifreli panel yedeğine (`state-ctl.py`, `mail-rules.py relay-restore`) ve `secure-backup.sh` testine eklendi; `GET /api/limits` `/customers` ekranına bağlandı; `domain-delete.ts` dönüş notu ve `license/page.tsx` `queued` durumu hizalandı; İngilizce çeviri kusurları (404, ekip alan listesi, artımlı yedek, `PlanUsage` `translate="no"`, SQL yükleme penceresi) düzeltilip birim testiyle güvence altına alındı; `web-hosting.sh`, `waf.sh`, `ssl.sh`, `hosting.sh` ve `root-gate.py` regresyon kapsamı genişletildi.
- 2026-12-29: Otomatik tarayıcı test paketi (`tests/regression/ui.sh`, `tests/browser/audit.cjs`) yazıldı ve `.github/workflows/build.yml` içine bağlandı (4 rol, 7 genişlik, açık/koyu tema, TR/EN, WCAG 2.2 AA / axe-core, klavye, diyalog, dosya yükleme, `prefers-reduced-motion`, veri yalıtımı, ekran görüntüsü artefaktı).
- 2026-12-29: Tasarım ve hareket denetimi (`design-director` + `motion-director`) tamamlandı ve bulgular düzeltildi (`--sp-ink-faint` / `--sp-accent` / `--sp-line` WCAG AA kontrastları, `DomainRow` `h2` başlık sırası, `dashboard` yönetici CTA yetkisi, 600–899px ray etiketi, mobil 16px arama ve menü yüksekliği, `Drawer`/`Menu` odak geri dönüşü, `prefers-reduced-motion` ve `Toast` temizliği; `.melih-motion-studio/audit-report.md`).
- 2026-12-29: A3d yükseltme ve servis bazlı kesinti ölçümü (`tests/fixtures/service-probe.py`, `tests/upgrade-test.sh`, `tests/update-recovery-test.sh`, `build.yml`) genişletildi; eksik `docs/UPGRADE_TO_V3_TR.md` ve `docs/TROUBLESHOOTING.md` yazıldı.
- 2026-12-29: `61ec9bf` CI koşusu (`52477952583`) 80/81 geçti: `regression (ui)` (733/0, WCAG 2.2 AA tam yeşil), 10/10 `upgrade` geçişi (0 yazma kaybı; `v2.2.0 → HEAD` 21,8–30,0 sn tek kesinti; `HEAD → HEAD` 0,0 sn), `quota-kernel` (`ext4` + `xfs`), `site-limits` (22/0), `secure-backup` (43/0), `web-hosting` (90/0), `waf` (68/0), `hosting` (64/0), `live-update` (3/3) ve tüm `apps-*` paketleri yeşil. Tek kalan `ssl.sh` içindeki 3 yeni sahiplik satırındaki boolean tip (`active` → `true`) düzeltildi ve gerçek ölçümlerle `TEST_REPORT.md`, `V3_ACCEPTANCE.md` (0 kırmızı satır), `IMPLEMENTATION_STATUS.md`, `UPGRADE_TO_V3_TR.md` ve `V3_HANDOFF.md` güncellendi.

- 2026-12-29: `3f53d7b` CI koşusu (`52481691345`) 80/81 geçti (`ssl.sh` sahiplik denetimleri 5/5 yeşil). Aralıklı `www2.guvenli.test` ek ad sertifika hatasının kök nedeni yakalandı: `ops/scripts/ssl-issue.sh`, `webmail-ssl.sh` ve `panel-ssl.sh` içindeki `resolves_host`, `dig +short` zaman aşımı çıktısını (`;; communications error...`) dolu yanıt sanıp var olmayan `www.<ek-ad>` için sertifika istiyordu; IPv4 süzgeciyle düzeltildi.

- 2026-12-29: `317eca0` CI koşusu (`52485115362`) 80/81 geçti: **`regression (ssl)` 47/0** ve **`regression (ui)` 734/0** dahil 80 iş yeşil. Tek kalan `regression (wordpress-center)` içinde API açılışında `recoverJobs` çalışırken `test-close` ile `UPDATE wordpress_jobs` arasındaki 200 ms zamanlama yarışı (`gone()`) giderildi.

## Kalan adımlar

Ayrıntısı ve sırası [V3_HANDOFF.md](V3_HANDOFF.md) içindedir.

1. Son commit'in PR 21 GitHub Actions turunun 81/81 yeşil bitmesini doğrulamak.
2. PR 21'i taslaktan çıkarıp `main`'e birleştirmek, `release.yml` ile `v3.0.0`'ı bir kez yayınlamak, Türkçe sürüm notu eklemek ve yayını doğrulamak.
