# Studio Panel v3.4.0 — Self-Service Hosting & Customer Management Kabul Kaydı

Bu belge, `v3.3.0` tabanı üzerinde geliştirilen `v3.4.0` sürümünün kapsamını, güvenlik sınırlarını, geriye dönük uyumluluk garantilerini ve doğrulama sonuçlarını kaydeder.

## 1. Özellik Envanteri

| Alan | Uygulanan Bileşenler | Durum |
| --- | --- | --- |
| Müşteri alan adı yönetimi | `routes/domains.ts` (`POST /api/domains`, `DELETE /api/domains/:id`, `GET /api/domains/:id/delete-preview`), `domains/page.tsx`, `DomainDialogs.tsx`, `dashboard/page.tsx` | Tamamlandı |
| Paket bazlı 14 yetki | `packages/db/migrations/1792100000000_self-service-hosting.sql`, `lib/hosting-rights.ts`, `lib/plans.ts`, `routes/subscriptions.ts`, `plans/[id]/page.tsx` | Tamamlandı |
| Bayi yönetimi & paylaşılan kotalar | `lib/hosting-rights.ts` (`intersectHostingRights`, `withFamilyLock`, `checkFamilyQuota`), `routes/customers.ts`, `routes/domains.ts`, `lib/plans.ts` (`planned()`) | Tamamlandı |
| Güvenlik & gasp koruması | `lib/domain-guard.ts` (`validateRootDomainName`, `foreignParent`, `foreignChild`, `assertDomainAvailable`), `lib/domain-verification.ts` (DNS TXT) | Tamamlandı |
| Müşteri bazlı Cloudflare izolasyonu | `lib/customer-cloudflare.ts` (AES-256-GCM + `allowed_zones`), `routes/account.ts`, `routes/dns.ts`, `lib/dns-changes.ts`, `lib/mail-dns.ts`, `lib/ssl-dns.ts`, `lib/node-publishing.ts`, `account/page.tsx` | Tamamlandı |
| Panel geneli yetki denetimi & UI tutarlılığı | `routes/auth.ts` (`rights`), `routes/{domains,web,dns,dns-changes,ssl,mail,mail-rules,ftp,databases,wordpress,backups,windows}.ts`, `lib/{nav,domain-tabs}.ts`, `WebSettings.tsx`, `DnsManager.tsx`, `settings/page.tsx` | Tamamlandı |
| İşlem geçmişi (Audit Log) | `lib/audit.ts` (`CHANGE_LABELS` & `AUTH_LABELS`), `plugins/audit.ts` (tüm mutasyonlar ve 403 redleri otomatik kaydedilir) | Tamamlandı |

## 2. Geriye Dönük Uyumluluk
- `deploy/infra-level`: **2** (değişmedi; çalışan siteler ve veritabanları kesilmez).
- `1792100000000_self-service-hosting.sql` eklemeli (expand-only) ve geri alınabilir (Down Migration) olarak yazıldı.
- Mevcut paketlerde ve paketsiz hesaplarda eski hizmet yetkileri (`dns`, `ssl`, `mail`, `ftp`, `databases`, `wordpress`, `backups`, `subdomains`, `aliases`, `linux_hosting`) varsayılan **açık** kalır; yeni opt-in yetkiler (`allow_domain_create`, `allow_domain_delete`, `allow_windows_hosting`) varsayılan **kapalı** kalır.

## 3. Doğrulama Ayrımı (Yerel vs CI)
- **Yerel ortamda doğrulananlar:**
  - `npm run lint` (4 workspace: `tsc --noEmit` + `eslint --max-warnings=0`)
  - `npm run build` (`@studio-panel/api` + Next.js 15 `@studio-panel/web` 62/62 sayfa)
  - `bash -n` (tüm kurulum, ops ve regresyon betikleri)
  - Birim & rota denetimleri: `accounts-self-test` (260+ rota taraması), `modules-self-test`, `windows-self-test`, 14 paket yetkisi/kesişim/domain-guard/Cloudflare şema/CHANGE_LABELS eksiksizlik doğrulaması.
- **GitHub Actions (gerçek Docker + PostgreSQL 16 + Nginx + Postfix/Dovecot/BIND9/Pure-FTPd + Windows Server 2022) üzerinde doğrulananlar:**
  - `npm test --workspace=apps/api` (yeni `self-service-self-test.ts` dahil tüm gömülü PG + Fastify uçtan uca testleri)
  - `tests/regression/self-service.sh` ve tüm mevcut 43 regresyon paketi (`plans`, `tenants`, `accounts`, `members`, `access`, `backup-center`, `web-hosting`, `ui`, `isolation`, `root-gate` vb.)
  - Gerçek Windows Server 2022 CI işi (`windows-hosting`).
- **Canlı sunucular:** Politika gereği canlı sunuculara müdahale edilmedi.
