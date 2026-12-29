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

## Kalan adımlar

Ayrıntısı ve sırası [V3_HANDOFF.md](V3_HANDOFF.md) içindedir.

1. Biriktirilen düzeltmeler, `ui` tarayıcı paketi ve A3d yükseltme/kesinti ölçümleri için GitHub Actions turunu çalıştırmak ve tam yeşile getirmek.
2. CI çıktılarındaki gerçek ölçümlerle `TEST_REPORT.md`, `V3_ACCEPTANCE.md`, `IMPLEMENTATION_STATUS.md`, `API.md`, `README.md`, `ROADMAP.md`, `CHANGELOG.md` ve `DISASTER_RECOVERY.md` belgelerini güncellemek.
3. Son tam test turu yeşil olunca PR 21'i birleştirip `release.yml` ile v3.0.0'ı bir kez yayınlamak, Türkçe sürüm notu eklemek ve yayını doğrulamak.
