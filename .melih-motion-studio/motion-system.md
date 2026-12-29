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

## Teknoloji
- Kullanılan kütüphaneler ve gerekçeleri: yok; CSS transition ve @starting-style
- Kullanılmayacaklar: GSAP, Framer, View Transitions, transition: all, blur

## Mobil ve azaltılmış hareket
- Mobil düzenlemeler: yalnız çekmece kayar
- prefers-reduced-motion davranışı: geçişler anında; bekleme göstergesi opaklık nabzı ile sürer
