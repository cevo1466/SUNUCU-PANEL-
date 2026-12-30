# Hareket sistemi

## Hareket ilkeleri
- Ana hareket fikri: hareket yalnız ilişkiyi ve durumu anlatır; klavye eylemi ve yükseklik canlandırılmaz
- Her hareketin amacı (odak, ilişki, durum, hikâye): satır içeriği ilişki, düğme durum, çekmece konum

## Animasyon süreleri
| Token | Süre | Kullanım |
| --- | --- | --- |
| motion-fast | 120 ms | Mikro etkileşim |
| motion-base | 160 ms | Bileşen geçişi |
| motion-slow | 220 ms | Sahne geçişi |

## Easing değerleri
| Token | Değer | Kullanım |
| --- | --- | --- |
| --sp-ease-out | cubic-bezier(0.23, 1, 0.32, 1) | Basma (`scale`), akordeon oku (`rotate`), kota çubuğu (`scaleX`), sol kenar tutamacı (`translateX`) |
| --sp-ease-drawer | cubic-bezier(0.32, 0.72, 0, 1) | Mobil çekmece |
| ease | CSS `ease` | Yalnız renk, arka plan ve kenarlık hover geçişleri (`@media (hover: hover) and (pointer: fine)`) |

## Teknoloji
- Kullanılan kütüphaneler ve gerekçeleri: yok; CSS transition ve @starting-style (GPU-only `transform`/`opacity`/`background-color`/`border-color`, `width`/`height` animasyonu yok)
- Kullanılmayacaklar: GSAP, Framer, View Transitions, transition: all, blur

## Mobil ve azaltılmış hareket
- Mobil düzenlemeler: yalnız çekmece kayar; hover efektleri `@media (hover: hover) and (pointer: fine)` ile kısıtlıdır
- prefers-reduced-motion davranışı: geçişler 0ms; bekleme göstergeleri (`.sp-spinner`, `.sp-boot-spinner`, `.sp-spin`) opaklık nabzı (`sp-pulse`) ile sürer
