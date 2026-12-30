# Studio Panel v3.5.0 — Unified Linux & Windows Hosting Kabul Matrisi

Bu belge, Studio Panel **v3.5.0** sürümünde eklenen birleşik Linux & Windows barındırma yeteneklerinin hangi test katmanında ve hangi ortamda doğrulandığını dürüstçe belgeler.

## 1. Doğrulama Katmanları

| Katman | Ortam | Kapsam |
| --- | --- | --- |
| **Yerel Statik & Birim** | Linux iş istasyonu (Node 24, Next.js build, ESLint, `tsx`) | TypeScript derlemesi, ESLint, `planSchema` v3.5.0 doğrulamaları, `accounts-self-test`, `diagnose/self-test` (tüm yeni Windows IIS kuralları), `windows-self-test`, `CHANGE_LABELS` denetim tamlığı, `bash -n` sözdizimi |
| **Linux Docker CI (GitHub Actions)** | `ubuntu-24.04` / `ubuntu-22.04` (gerçek PostgreSQL 16 + gerçek Fastify + Docker tam panel + Playwright tarayıcı) | `apps/api/src/self-test.ts` (`runUnifiedHostingSelfTest` + `runSelfServiceSelfTest` + tüm önceki testler), 45 regresyon paketi (`unified-hosting.sh` dahil), gerçek ECDSA P-256 mTLS simüle Windows ajanı ile provisioning ve atomik rollback |
| **Gerçek Windows Server CI (GitHub Actions)** | `windows-2022` (gerçek Windows Server 2022 + gerçek IIS + gerçek .NET Framework 4.x + gerçek SQL Server LocalDB/Express) | `tests/windows/real-windows-iis-mssql-test.ps1`: .NET 10 ajan derlemesi, uyumluluk taraması, seçici IIS kurulumu, 2 izole AppPool + NTFS ACL ayrımı, `.aspx` işleyici güvenliği, Web Forms `.aspx` işleme, `web.config` XML doğrulaması, dosya listesi, `DELETE ?purge=true` temiz site/havuz/dizin silme, gerçek MSSQL DB + `.bak` yedek + farklı DB'ye `WITH MOVE` geri yükleme |

## 2. 16 Zorunlu Senaryo Durumu

| # | Senaryo | Doğrulama Yöntemi |
| --- | --- | --- |
| 1 | Yalnızca Linux yetkili müşteri | `unified-hosting-self-test.ts` + `unified-hosting.sh` (Linux Docker CI) |
| 2 | Yalnızca Windows yetkili müşteri | `unified-hosting-self-test.ts` + `unified-hosting.sh` (Linux Docker CI) |
| 3 | Her iki platforma yetkili müşteri | `unified-hosting-self-test.ts` + `unified-hosting.sh` (Linux Docker CI) |
| 4 | Windows sunucusu bulunmayan altyapı | `unified-hosting-self-test.ts` + `unified-hosting.sh` (Linux Docker CI) |
| 5 | Birden fazla Windows sunucusu | `unified-hosting-self-test.ts` + `unified-hosting.sh` (Linux Docker CI) |
| 6 | Otomatik sunucu seçimi (kapasite + CPU/RAM + gecikme) | `unified-hosting-self-test.ts` + `unified-hosting.sh` (Linux Docker CI) |
| 7 | Bayi ve müşteri kota kontrolleri (`windows_max_sites`, `windows_max_mssql_dbs`) | `unified-hosting-self-test.ts` (Linux Docker CI) |
| 8 | Windows hosting oluşturma ve silme | `unified-hosting-self-test.ts` (mTLS mock) + `real-windows-iis-mssql-test.ps1` (gerçek Windows 2022 IIS) |
| 9 | IIS ve Application Pool izolasyonu (NTFS ACL + kiracı izolasyonu) | `real-windows-iis-mssql-test.ps1` (gerçek Windows 2022 `icacls`) + `unified-hosting-self-test.ts` (API kiracı izolasyonu) |
| 10 | ASP.NET Framework yayınlama | `real-windows-iis-mssql-test.ps1` (gerçek `.aspx` → `RENDERED_42`) + `unified-hosting-self-test.ts` |
| 11 | ASP.NET Core yayınlama | `unified-hosting-self-test.ts` (API & AppPool/mTLS akışı) — **Not:** GitHub `windows-2022` runner'ında ANCM V2 Hosting Bundle ön kurulu olmadığından canlı IIS içi ANCM V2 isteği harici Windows Server kurulumunda doğrulanır |
| 12 | MSSQL veritabanı oluşturma ve yedek/geri yükleme | `real-windows-iis-mssql-test.ps1` (gerçek SQL Server + `db_owner` + `.bak` + `WITH MOVE`) + `unified-hosting-self-test.ts` (API kota/yetki) |
| 13 | SSL ve DNS yönetimi | `unified-hosting-self-test.ts` + mevcut `ssl.sh` / `dns-advanced.sh` regresyon paketleri |
| 14 | Başarısız kurulum ve atomik rollback | `unified-hosting-self-test.ts` (sıfır artık DB/dizin/DNS/IIS doğrulandı) |
| 15 | Eski sürümden yükseltme (`1792200000000_unified-linux-windows-hosting.sql`) | `persistence.sh` + `self-service.sh` + `plans.sh` (geriye dönük uyumlu migration) |
| 16 | Mevcut Linux hosting hizmetlerinin korunması | Tüm 44 mevcut Linux regresyon paketi + `web-hosting.sh` + `wordpress-center.sh` + `mail.sh` |
