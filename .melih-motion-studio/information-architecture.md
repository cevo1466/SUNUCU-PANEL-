# Bilgi Mimarisi ve Sitemap

> Bu dosya Melih Motion Studio proje hafızasının parçasıdır. Yalnızca bu projeye aittir.

## Sitemap ve rota anatomisi
| Rota | Sayfa amacı | Birincil eylem (CTA) | Öncelikli bölümler | Durum |
| --- | --- | --- | --- | --- |
| `/dashboard` | Uyarı, bekleyen adım, görevler, kaynaklar | Domain ekle | uyarılar, adımlar, görevler | v3 |
| `/domains` | Sitelerin tek satırlık listesi | Domain ekle | arama, durum filtresi, Yönet ve hızlı işlemler | v3 |
| `/domains/:id?tab=` | Seçili sitenin çalışma alanı | sekmenin eylemi | altı araç grubu | v3 |
| `/tools` | Sunucu işlevlerinin aranabilir dizini (yönetici) | arama | güvenlik, posta, DNS, sunucu, panel | v3 |
| `/tools/modules` | İsteğe bağlı servis ve modüllerin tek tıkla kurulumu (yönetici) | modül ana eylemi | süzgeçler, gerçek durum, 6 adımlı ilerleme, geçmiş | v3.1 |

## Gezinme (Navigation)
- Üst çubuk: arama (Ctrl K), alan adı seçici (detayda yalnızca başlıkta), uyarılar ve görevler, yardım, hesap menüsü
- Sol menü: Barındırma, Hesap, İşletim. Kaynağı `apps/web/src/lib/nav.ts`
- Dar ekran: 600-899 px 64 px ray, altında çekmece; Esc kapatır, odak çekmecede kalır ve düğmeye döner

## Sık işler
- Posta kutusu, DNS kaydı, SSL ve yedek: alan adı listesinden iki, komut aramasından ("ornek.com dns") iki tık.
