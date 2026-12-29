# Tasarım sistemi

## Renk paleti
| Token | Değer | Kullanım | Kontrast (zemin üzerinde) |
| --- | --- | --- | --- |

## Tipografi
| Rol | Font | Boyut (mobil / masaüstü) | Satır aralığı | Ağırlık |
| --- | --- | --- | --- | --- |

## Grid sistemi
- Sütun sayısı (mobil / tablet / masaüstü): araç ızgarası 1 / 2-3 / 4
- Maksimum içerik genişliği: yok, akışkan
- Kenar boşluğu (gutter): 12 / 16 / 24 px

## Spacing sistemi
- Temel birim: 4 px
- Ölçek: 4, 8, 12, 16, 20, 24, 32, 40, 48

## Border radius kuralları
- Küçük / orta / büyük: 3 / 4 / 6 px
- Nerede hangisi: düğme, alan, rozet 3; kart 4; iletişim kutusu 6

## Component standartları
| Bileşen | Varyantlar | Durumlar (hover, focus, disabled, error) | Notlar |
| --- | --- | --- | --- |

Değerlerin kaynağı tektir: `apps/web/src/app/globals.css` başındaki `--sp-*` belirteçleri. Kontrast kuralları aynı dosyada yazılıdır.
