# v3.0.0 devir notu

Bu notu okuyan kişi veya araç önceki çalışmayı görmemiş sayılır. İlerledikçe bu dosyayı ve [V3_PROGRESS.md](V3_PROGRESS.md) kaydını güncelleyin.

- Depo: https://github.com/cevo1466/SUNUCU-PANEL- (herkese açık)
- Dal: `claude/project-thread-mlntvw`, taban `main` = v2.2.0 (`eb4f5f6`)
- PR: [21](https://github.com/cevo1466/SUNUCU-PANEL-/pull/21)
- Durum: v3.0.0 tüm geliştirme, tasarım/hareket denetimi, tarayıcı paketi (`ui`: 733/0), A3d yükseltme/kesinti ölçümü (10/10, 0 yazma kaybı) ve belgeler tamamlandı; son 81/81 PR doğrulaması, `main`'e birleştirme ve `release.yml` yayını aşamasında.

## 1. Hedef

Tek Linux sunucuda çalışan, Plesk ve cPanel'e alternatif, Türkçe öncelikli bir hosting paneli. Ayırt edici özelliği, bir alan
adının sorununu kanıtıyla açıklayan Studio Teşhis'tir. İş, `v3.0.0` GitHub Releases'ta Latest olarak yayınlanıp doğrulanınca biter.

Şartnamenin tam metni ürün sahibindeki "Studio Panel v3.0.0 Claude Prompt" dosyasıdır; elinizdeyse o geçerlidir. Bu notun
2, 5 ve 6. bölümleri onun kalan işe ait özetidir. Alt özelliklerin listesi ve durumu: [V3_ACCEPTANCE.md](V3_ACCEPTANCE.md).

## 2. Uyulacak sınırlar

- Ürün sahibi geliştirme, test, commit, push, kendi PR'ını birleştirme ve yayın için baştan onay verdi. Rutin kararlar için durup sormayın.
- Ara Latest sürümü çıkarılmaz. Tek yayın `v3.0.0`. Etiket taşınmaz, elle etiket atılmaz, başka sürüm numarası yayınlanmaz.
- Force-push yok. Test silinmez, atlanmaz, isteğe bağlı yapılmaz; hata yutulmaz. Koruma, izin, hesap ve sır ayarları değiştirilmez.
- Hiçbir gerçek sunucuya bağlanılmaz, kurulu paneller yükseltilmez. Gerçek müşteri verisi, gerçek DNS, dışarıya e-posta, ödeme ve canlı lisans servisi yok.
- Parola, token, özel anahtar, tam `.env` veya müşteri verisi çıktıya, Git'e ya da aramalara yazılmaz. Depo herkese açıktır.
- Üründeki silme, geri yükleme, yayın ve DNS değişikliği onayları korunur.
- Resmî Plesk logosu ve görseli kullanılmaz. Tasarım aracı `cevo1466/melih-motion-studio` salt okunurdur, dosyaları ürüne girmez.
- Çalıştırılmayan test "geçti" diye, yayınlanmayan sürüm "yayınlandı" diye yazılmaz. Ölçülmeden "kesintisiz" denmez.
- Bu dala aynı anda tek kişi ya da araç yazar.

## 3. Biten işler

Sunucu tarafı (A–I grupları) yazıldı ve her birinin `tests/regression/` altında testi var. En son tamamı yeşil biten GitHub turu `38641b5`.

| Grup | Konu | Ana kod | Belge |
|---|---|---|---|
| A | Şifreli ayar yedeği, IPv6, güncelleme öncesi denetim, root kapısı | `ops/scripts/state-ctl.py`, `update-check.sh`, `ops/scripts/root.sh` | [BACKUP_SCOPE](BACKUP_SCOPE.md) |
| B | Site başına PHP, ek ad, yönlendirme, hata sayfası, Apache | `ops/scripts/php-ctl.py`, `apps/api/src/routes/web.ts` | |
| C | WordPress Merkezi | `ops/scripts/wp-ctl.py`, `routes/wordpress.ts` | |
| D | Posta kuralları, yön, aktarım, IMAP taşıma | `ops/scripts/mail-rules.py`, `imap-import.py` | |
| E | Taşıma Merkezi | `ops/scripts/migrate-read.py`, `lib/migration.ts` | [MIGRATION_CENTER](MIGRATION_CENTER.md) |
| F | Yedek zinciri ve parça geri yükleme | `lib/backup-chain.ts`, `lib/backup-items.ts` | [BACKUP_SCOPE](BACKUP_SCOPE.md) |
| G | Studio Teşhis | `ops/scripts/diagnose.py`, `lib/diagnose/` | |
| H | Ekip üyesi, abonelik, askı, sınırlar | `lib/members.ts`, `lib/subscriptions.ts`, `ops/scripts/limits-ctl.py` | [ACCOUNTS](ACCOUNTS.md) |
| I | İlk kurulum adımları, rapor, lisans arayüzü | `routes/product.ts`, `lib/entitlements.ts` | [LICENSING](LICENSING.md) |

Arayüz (`apps/web`): bütün ekranlar, webmail, giriş ve kurulum sihirbazı yeni tasarıma geçti; 1280 ve 390 pikselde elle gezildi.
Üretim derlemesi yerelde geçti. İngilizce sözlük tam (`npm test` eksikte durur).

## 4. Ortam ve komutlar

Docker çalıştırabilen Linux (tercihen Ubuntu 24.04, cgroup v2, en az 4 çekirdek ve 8 GB bellek), Node 20 veya üstü, `jq`, `sudo` gerekir.
Panel ayrıcalıklı konteynerde açılır; denemeler yalnız boş bir test makinesinde yapılır. Yerelde Docker yoksa testleri PR üzerinden GitHub Actions'ta çalıştırın.

```bash
git fetch origin --tags && git switch claude/project-thread-mlntvw && git pull --ff-only
npm ci
npm test                       # API birim testleri cgroup cpu.stat ister; yoksa sonucu Actions'tan alın
npm run lint && npm run build
docker build --build-arg PANEL_DISPLAY_NAME='Deneme Paneli' --build-arg PANEL_SHELL_USER=panelops -t clean-panel:test .
tests/regression/ssl.sh        # tek paket; hazır clean-panel:test imajını kullanır
tests/browser/open.sh          # sahte veriyle dolu paneli açık bırakır: http://172.30.9.10
node tests/browser/shot.cjs http://172.30.9.10 /tmp/ui 390,1280 admin@example.com /dashboard '/domains/1?tab=dns'
```

- Paketleri yan yana çalıştırmak için her birine ayrı `NAME`, `NET`, `SUBNET`, `IP` verin (`tests/regression/lib.sh` başı).
- Tam liste `.github/workflows/build.yml` içindeki `suite:` satırındadır. Yükseltme testleri tam Git geçmişi ve etiket ister, 80, 443 ve posta portlarını kullanır; GitHub'da çalıştırmak en güvenlisidir.
- GitHub testleri yalnız `main`, `gelistirme/**` ve PR için başlar. Bu dala her gönderim PR 21 için yaklaşık 80 işlik bir tur açar ve kuyruğu doldurur: işleri biriktirip gönderin, yenisi çıkınca eskiyen kendi turunuzu iptal edin.

## 5. Kalan işler, sırayla

1. **Testleri yeşile getirin.** `a68cf30` turunda iki iş kaldı ve ikisi de düzeltildi: `apps/api/src/self-test.ts` eski sayfa yolunu okuyordu; `tests/installer/launcher.sh` tarayıcıyı yarım saniye bekliyordu. Düzeltmelerin GitHub sonucu henüz görülmedi. Ondan önceki `aec4f54` turu `customers/page.tsx` tip hatasıyla düşmüştü; o da giderildi ve üretim derlemesi yerelde geçti.
2. **Tarayıcı paketi.** `tests/regression/ui.sh` ile `tests/browser/*.cjs` yazılıp `build.yml` listesine eklenecek; `tests/browser/seed.sh` verisi hazır.
   - Roller: yönetici, bayi, müşteri, sınırlı ekip üyesi. Genişlikler: 320, 360, 390, 768, 1024, 1280, 1440. Açık ve koyu tema, Türkçe ve İngilizce.
   - Denetimler: yatay taşma, konsol ve ağ hatası, klavye ve odak, erişilebilirlik (WCAG 2.2 AA), kontrast, uzun Türkçe metin, diyalog, dosya yükleme, görsel karşılaştırma, `prefers-reduced-motion`.
   - Müşteri aramada ve listelerde başkasının verisini görmemeli. Menüde çalışmayan düğme kalmamalı.
   - Ekran görüntüleri gizli veri içermeden CI çıktısı olarak saklanacak.
   - Beklenen iki ağ yanıtı hata değildir: güvenlik modülü kapalıyken `/security/firewall` 503, müşteri için `/reports` 403.
3. **Tasarım denetimi.** Seçilen konsept "Dinamik liste": alan adı listesi iş merkezidir, satır açılınca araç ızgarası gelir. Araç `063a6ff8bbe3d35b66fa6047bc708a8069f32c8c` sürümüne sabittir; kalite kapısı (`scripts/concepts.mjs gate`) henüz çalıştırılmadı. Aracı kullanamazsanız raporda kullanılmadığını yazın.
4. **Yükseltme ve kesinti ölçümü (A3d, tek kırmızı satır).** `tests/upgrade-test.sh` genişletilecek:
   - v2.0.1, v2.1.0 ve v2.2.0'dan dolu veriyle geçiş, temiz kurulum; v1.0.0 ve v2.0.0 denemeleri kalacak. Geçişi eski sürümün kendi güncelleyicisi başlatmalı. Etiketsiz eski kurulum da denenmeli; desteklenmeyen sürümde değişiklik yapmadan durulmalı.
   - Veri: iki müşteri, bayi, PHP, WordPress, statik, Git ve Docker uygulaması, veritabanları, posta, DNS, SSL, FTP, cron, kota, yedek, güvenlik ayarı. Öncesi ve sonrası içerik özeti, kayıt, sahiplik, kural ve erişim karşılaştırılacak.
   - Geçiş boyunca HTTP(S), DNS, SMTP/IMAP, FTP ve veritabanı ayrı ayrı yoklanacak: kesinti sayısı, en uzun ve toplam süre, veri farkı.
   - Yarıda kesilme, yetersiz disk, bozuk paket, açılmayan servis ve yeniden deneme. Geri dönüş yeni yazılmış veriyi eski dökümle ezmemeli.
5. **Eksik doğrulama ve küçük işler.**
   - B: WordPress kalıcı bağlantıları, Laravel `public`, statik içerik, ACME, WAF ve ters proxy birlikte denenecek; desteklenen `.htaccess` yönergeleri belgelenecek.
   - F: SMTP aktarım ayarı `state-ctl.py` parçalarına eklenecek (şu an yedeğe girmiyor).
   - `/api/tasks`, `GET /api/domains/:id/ssl` sahiplik denetimi ve veritabanı boyutu için regresyon testi.
   - `/customers` ekranında `GET /api/limits` durumunun (ölçülen ve zorlanan sınır) gösterimi. `DomainDialogs` silme metninin `apps/api/src/lib/domain-delete.ts` ile uyumu. `lib/entitlements.ts` durum adlarının ekranla uyumu.
   - İngilizcede bilinen kusurlar: kullanıcının yazdığı ad sözlükte varsa çevriliyor (paket adı "Başlangıç" → "Started"; böyle alanlara `translate="no"` verin), "404: Sayfa was not found", SQL yükleme penceresi, `/members` alan listesi, "yedeği · artımlı" etiketleri. `window.__spMissing()` sayfadaki eksikleri verir; kapalı diyaloglardaki "undefined" ve kullanıcı verisi eksik sayılmaz.
   - `--sp-link` renkli zeminde ve `#00a5df` metin olarak kullanılmamalı (kontrast).
6. **Belgeler.** `UPGRADE_TO_V3_TR.md` ve `TROUBLESHOOTING.md` yok ama yardım menüsü bağlantı veriyor; birincisine `update-check.sh` de yönlendiriyor. Birincisi sürümü öğrenme, sürüme göre yol, hazırlık, yedek doğrulama, beklenen bakım, panel ve terminal adımları, kurtarma ve on dakikalık son denetimi çalışan komutlarla vermeli. Ayrıca TEST_REPORT, IMPLEMENTATION_STATUS, V3_ACCEPTANCE, README, ROADMAP, CHANGELOG, UPGRADE_AND_ROLLBACK, DISASTER_RECOVERY ve `API.md` içindeki "Değişiklik uçları" tablosu (`apps/api/src/lib/audit.ts` esas alınır).
7. **Birleştirme ve yayın.** Bölüm 6.

## 6. Yayın

1. Son commit'te bütün işler yeşil, kabul tablosunda kırmızı satır yok. Yalnız sahada doğrulanabilenler ayrı listelenir.
2. PR 21 taslaktan çıkarılıp birleştirilir. `main` içeriğinin test edilen içerikle aynı olduğu doğrulanır.
3. `v3.0.0` etiketi, yayını ya da süren yayın turu var mı bakılır. Yoksa yayın **bir kez** başlatılır; akış bütün testleri yeniden çalıştırır ve sürümü kendisi yayınlar:
   `gh workflow run release.yml --repo cevo1466/SUNUCU-PANEL- --ref main -f version=v3.0.0`
4. Tur düşerse önce oluşan etiket ve yayın incelenir; körlemesine ikinci yayın başlatılmaz.
5. Türkçe sürüm notu eklenir. Panel ilk 4000 karakteri gösterir: bakım süresi, geçiş yolu, geri dönüş, bilinen sınırlar ve `UPGRADE_TO_V3_TR.md` bağlantısı oraya sığmalı.
6. Latest, etiketin commit'i, `draft=false`, `prerelease=false` ve paket GitHub API'den doğrulanır; etiketten temiz kurulum ve eski panelin güncellemeyi görmesi denenir. Canlı sunucuya dağıtım yapılmaz.

## 7. Bilinen tuzaklar

- Üç katman var: sunucu, `panel` konteyneri (Alpine), onun içindeki Docker'da `proxy-server` (Nginx). Komutun hangisinde çalışacağını ayırın.
- `deploy/infra-level` 2 oldu: bu sürüme geçişte siteler bir kez kısa süre kapanır. `Dockerfile`, `compose.yaml` veya `deploy/container-init.sh` değişirse bu dosyayı yeniden değerlendirin.
- Root işlemleri yalnız `ops/scripts/root.sh` listesinden geçer. Yeni değiştiren rota `lib/audit.ts` içine yazılmazsa API testi düşer.
- Veritabanı geçişleri yalnız ekler ve tekrar çalışabilir olmalıdır; eski sürüm yeni şemayla açılabilmelidir.
- Arayüz metni kodda Türkçedir, İngilizcesi `apps/web/src/lib/i18n/en.ts` içindedir. `apps/web/scripts/i18n.mjs --missing` eksikleri listeler.
- Next.js sayfa dosyaları yalnız varsayılan bileşeni dışa açabilir; bunu `tsc` değil `next build` yakalar.
- cgroup v2'de panel içindeki Docker `--memory` ve `--cpus` ile konteyner açamaz; sınırlar `limits-ctl.py` ile verilir.
- IPv6'sı olmayan makinede güncelleme testleri `PANEL_IF_INET6=/dev/null` ister. Kernel kota testi için `linux-modules-extra-$(uname -r)` gerekebilir.
- Ürün dışı oynaklık: Nginx 1.31.11 yeniden yüklenirken bir HTTP/2 bağlantısı nadiren kopar; composer indirmesini GitHub reddedebilir. Yalnız günlük bunu gösteriyorsa kalan işi bir kez yeniden çalıştırın.
- Çalışan bir test betiğini düzenlemeyin; Bash dosyayı okurken bozulur.

## 8. Sahada doğrulanmayanlar

Gerçek VDS, Let's Encrypt, Cloudflare, alan adı firmasında DS kaydı, internet posta teslimi, Microsoft 365 ve Google ile posta, gerçek Outlook,
gerçek cPanel/Plesk/DirectAdmin yedeği, gerçek Windows ve Linux masaüstü. Bunlar için üretim garantisi verilmez; son raporda ayrı yazılır.
