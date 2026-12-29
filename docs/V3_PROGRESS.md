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
- Sırada: arayüz, yükseltme denemeleri (kesinti ölçümü dahil).
