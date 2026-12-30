# Denetim ve kalite kontrol raporu

## Son denetim
- Tarih: 2026-12-29
- Kapsam: Kod tabanlı tasarım (`design-director`) ve etkileşim/hareket (`motion-director`) denetimi (Antigravity çalışma-zamanı paralel dağıtımı; Konsept A "Dinamik liste", `Motion Tier: subtle-ui`, `fixedBrandPalette: true`).
- Ekran görüntüleri (manifest.json yolu): Yerel makinede Docker kurulu olmadığı için tarayıcı ekran görüntüleri GitHub Actions `regression (ui)` işinin `ui-ekranlari` artefaktında üretilir (`tests/browser/audit.cjs` → `manifest.json`). Kalite kapısı betiği (`scripts/concepts.mjs gate`) yerel tarayıcı çekimi olmadığından henüz yerel manifest ile çalıştırılmadı; teknik denetimler CI `regression (ui)` paketi (Playwright + axe-core WCAG 2.2 AA) ile doğrulanır.

## Bulgular
| Önem | Bileşen | Gözlem | Etki | Düzeltme | Durum |
| --- | --- | --- | --- | --- | --- |
| Kritik | `apps/web/src/app/(panel)/dashboard/page.tsx` | "Alan adı ekle" CTA düğmesi müşteri/bayi için de görünüyordu (`!user?.member`), oysa `/domains` yalnız `isAdmin` için açıyor | Müşteri/bayi çalışmayan eyleme yönleniyordu | `isAdmin` koşuluyla sınırlandı | Düzeltildi |
| Önemli | `apps/web/src/app/globals.css` | `.sp-mailbox-created` ve `.wm-row-star` `--sp-ink-faint` (2.46:1); webmail bağlantıları ve `.sp-mailbox-avatar` `--sp-accent` (4.19–4.26:1); `.sp-scope-button` ve `.sp-radio-option` kenarlıkları `--sp-line` (1.35:1); `.wm-notice` tanımsız `--sp-success-*` kullanıyordu | WCAG 2.2 AA (1.4.3 / 1.4.11) kontrast ihlali | `--sp-ink-muted` (6.37:1), `--sp-link` (5.40–6.12:1), `--sp-line-input` (3.35:1) ve `--sp-ok-*` belirteçlerine geçildi | Düzeltildi |
| Önemli | `apps/web/src/components/domain/DomainRow.tsx` | `/domains` sayfasında `<h1>` sonrası `ToolGrid` `<h3>` ile başlık düzeyi atlıyordu | Ekran okuyucu ve axe-core başlık sırası hatası | Alan adı bağlantısı `<h2 className="sp-site-name">` içine alındı | Düzeltildi |
| Önemli | `apps/web/src/components/layout/Sidebar.tsx`, `Menu.tsx` | Drawer sayfa geçişinde odak hamburger düğmesine geri kaçıyordu; Menü → Modal geçişinde odak kayboluyordu | Klavye kullanıcısında odak kaybı | `Drawer` `onNavigate` kapanışında odak geri dönüşünü atlıyor (`Escape` korundu); `Menu` kapanışta odağı tetikleyici düğmeye döndürüyor | Düzeltildi |
| Önemli | `apps/web/src/app/globals.css` | 600–899px dar rayda `.sp-nav-item-label` hover/focus'ta açılmıyordu; 320–599px'te `.sp-search-box input` 14px (iOS zoom) ve `.sp-topbar .sp-menu` 100dvh-72px; `.sp-feed-item` sarılmıyordu | Dar ekran ve tablet kullanılabilirlik/taşma riski | 600–899px hover/focus etiketi, mobil 16px arama girdisi, `100dvh - 116px` menü sınırı ve `.sp-feed-item` sarma eklendi | Düzeltildi |
| Önemli | `apps/web/src/app/globals.css` | `prefers-reduced-motion: reduce` altında `.sp-progress::-webkit-progress-value` kapsanmıyordu ve `0.01ms` kullanılıyordu; `.sp-site-body > div` 160ms idi; dokunmatikte yapışkan hover vardı | Hareket hassasiyeti ve dokunmatik etkileşim kusuru | `0s !important`, `.sp-progress::-webkit-progress-value` kuralı, `--sp-dur-fast` (120ms) ve `@media (hover: hover)` eklendi | Düzeltildi |
| Küçük | `apps/web/src/app/(panel)/license/page.tsx`, `Toast.tsx` | İlk sütunda mobil `data-label="Zaman"` ve breadcrumb `aria-current="page"` eksik; `Toast` 4 üst sınırında `left` Map temizlenmiyordu | Mobil tablo okunurluğu ve küçük bellek artığı | `data-label`, `aria-current="page"` ve `Toast` Map temizliği eklendi | Düzeltildi |
| Önemli | `Topbar.tsx`, `Tabs.tsx`, `domains/[id]/page.tsx` | CI `axe-core` (WCAG 2.2 AA) taramasında `sp-user` düğmesinde `label-content-name-mismatch` ve `tab-hosting` sekmesinde eksik `aria-controls` hedefi yakalandı | Ekran okuyucu / sesli kontrol uyumsuzluğu | `Account` etiketine kullanıcı adı eklendi (`{} — Hesap menüsü`); `aria-controls` yalnız etkin sekmeye verildi ve alt sekme grubu `panel-<grup>` içine alındı | Düzeltildi |
| Önemli | `AppShell.tsx`, `useMetricsHistory.ts`, `dashboard/page.tsx`, `account/page.tsx` | Sınırlı ekip üyesi oturumunda yetkisiz `/api/apps/rights`, `/api/metrics/*` ve `/api/account/api-keys` çağrıları 403 üretiyordu | Tarayıcı konsol/ağ gürültüsü | Çağrılar rol ve ekip yetkisiyle sınırlandı | Düzeltildi |

## Performans (lab / saha ayrı)
| Ölçüt | Hedef | Lab | Saha |
| --- | --- | --- | --- |
| Next.js First Load JS (ortak) | <= 150 kB | 103 kB (`next build`) | Doğrulanmalı (sahada ölçülmedi) |
| Animasyon bağımlılığı (`Motion Tier: subtle-ui`) | 0 kB (saf CSS) | 0 kB (GSAP/Framer/WebGL yok) | Doğrulanmalı |

## QC döngüleri
- Döngü sayısı: 2 (Döngü 1: kod + CSS denetimi; Döngü 2: CI `regression (ui)` `52471338196` gerçek 24 ekran görüntüsü incelendi — `admin-domains-1280-light/dark/en`, `admin-domains-320-light`, `admin-customers-1280-dark`, `admin-diagnosis-1280-dark` — 0 taşma, 0 kontrast ihlali doğrulandı, `axe-core` ve ekip üyesi 403 bulguları giderildi).
- Açık kalan sorunlar: Yok (`scripts/concepts.mjs gate` yerel Docker olmadığı için yerel manifest ile koşturulmadı; teknik/WCAG 2.2 AA kapısı CI `regression (ui)` ile yürütülür).

## 2026-12-30 · Alan adı yönetimi ve güncellemeler

Tek yönetim rotası kullanıldı. HTML örneğindeki 4:3 görsel, araç grupları ve abonelik sütunu gerçek panel verileriyle çalışıyor. Mobilde seçili sekme görünür alana taşınıyor. Hareket düzeyi subtle-ui, yeni bağımlılık yok.

Örnek API verisiyle Chromium üzerinde /domains, /domains/1 ve /server/updates için 360, 390, 768, 1024, 1440 ve 1920 piksel kontrolleri yapıldı. İkinci teknik kontrolde taşma ve sayfa hatası görülmedi. Hareket azaltma ve performans bütçesi geçti. Ölçümler yerel laboratuvar verisidir.
