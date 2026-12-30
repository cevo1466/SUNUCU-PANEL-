# Katvo — Marka Kullanım Kılavuzu (`BRAND.md`)

**Katvo**, uluslararası ölçekte konumlandırılmış, Linux ve Windows hosting altyapılarını tek noktadan yöneten bağımsız sunucu ve barındırma kontrol paneli markasıdır.

---

## 1. Marka Adı ve Yazım Kuralları

- **Resmî marka adı:** `Katvo`
- **Kullanılmaması gereken ifadeler:** `Katvo Panel`, `KATVO PANEL`, `katvo-panel`, `Studio Panel` (yeni kullanıcı arayüzlerinde).
- **Teşhis modülü adı:** `Katvo Teşhis` (İngilizce: `Katvo Diagnostics`).
- **Metin içinde yazım:** İlk harfi büyük, devamı küçük yazılır (`Katvo`). Cümle başı veya başlık dışında tüm harfleri büyütmeyin.

### İsim ve Marka Çakışma Araştırması (Ön İnceleme)
- **Yazılım / Hosting / Kontrol Paneli / Bulut (Nice Sınıf 9 ve 42):** `Katvo` adında bilinen bir hosting kontrol paneli, bulut sağlayıcı, npm paketi veya PyPI kütüphanesi bulunmamaktadır.
- **Sektör dışı benzerlikler:** Ağır iş makineleri alanında faaliyet gösteren *Shandong Katvo Heavy Industry Technology Co., Ltd.* (Nice Sınıf 7 — mini ekskavatör) ile canlı yayın donanım kontrolcüleri üreten *HDKATOV / Katov* ve Avrupa Birliği kayıtlarında fonetik yakın *Katevo* kayıtları mevcuttur.
- **Öneri:** Küresel ticari lansman öncesi **Nice Sınıf 9** (yazılım) ve **Nice Sınıf 42** (SaaS / sunucu yönetimi) kapsamında resmî marka tescil sorgusu ve başvurusu yapılmalıdır.

---

## 2. Renk Paleti

| Rol | Ad | HEX | Kullanım Alanı |
| --- | --- | --- | --- |
| Ana Marka (Açık Tema) | Kobalt Mavisi | `#0B45F5` | K monogramı ana gövde, açık zeminde ana marka vurgusu |
| İkincil Vurgu (Açık Tema) | Turkuaz | `#00DDB5` | K monogramı üst diyagonal kol, canlı teknik vurgu |
| Tipografi & Koyu Zemin | Lacivert | `#081838` | Açık temada kelime işareti (`Katvo`), koyu marka yüzeyi ve uygulama simgesi zemini |
| Ana Marka (Koyu Tema) | Parlak Kobalt | `#6896FF` | Koyu zeminlerde (`#081838`, `#0F151A`, `#222E3D`) K monogramı ana gövde |
| İkincil Vurgu (Koyu Tema) | Parlak Turkuaz | `#12E4C1` | Koyu zeminlerde K monogramı üst kol |
| Koyu Tema Kelime İşareti | Beyaz | `#FFFFFF` | Koyu temada `Katvo` kelime işareti |

> **Arayüz renkleri (`DESIGN.md`):** Panel içi bileşenler (düğmeler, bağlantılar, durum rozetleri, form alanları) WCAG 2.2 AA kontrast standartlarına göre doğrulanmış mevcut `DESIGN.md` belirteçlerini korur. Katvo marka renkleri logo, simge, kurulum sihirbazı, marka önizlemesi ve tanıtım görsellerinde kullanılır.

---

## 3. Logo Ailesi ve Kullanım Kuralları

### Dosya Envanteri (`docs/brand/`)

| Varyant | Vektör (SVG) | Şeffaf PNG / Raster | Kullanım |
| --- | --- | --- | --- |
| **Yatay Logo (Açık Tema)** | `katvo.svg`, `katvo-horizontal.svg` | `png/katvo-horizontal-light.png` | Açık zeminler (`#FFFFFF`, `#F5F6F7`), giriş ekranı (açık), dokümantasyon |
| **Yatay Logo (Koyu Tema)** | `katvo-dark.svg` | `png/katvo-horizontal-dark.png` | Koyu sol menü (`#222E3D`), koyu tema, sunumlar |
| **Sadece Simge (Açık / Koyu)** | `katvo-icon.svg`, `katvo-icon-dark.svg` | `png/katvo-icon-16.png` … `512.png` | Favicon, tarayıcı sekmesi, daraltılmış menü, avatar |
| **Tek Renk (Koyu / Açık)** | `katvo-mono-dark.svg`, `katvo-mono-light.svg`, `katvo-icon-mono-dark.svg`, `katvo-icon-mono-light.svg` | `png/katvo-mono-dark.png`, `png/katvo-mono-light.png` | Tek renk baskı, fatura, filigran, düşük renkli zeminler |
| **Favicon ICO** | — | `favicon.ico` (16 / 32 / 48 px) | Tarayıcı sekmesi ve yer imleri |
| **Mobil Uygulama Simgesi** | `katvo-app-icon.svg` | `app-icon/katvo-app-icon-512.png`, `1024.png` | iOS App Store, Google Play, PWA başlatıcı |
| **GitHub Sosyal Görsel** | `katvo-social-preview.svg` | `katvo-social-preview.png` (1280×640) | GitHub Social Preview, Open Graph paylaşımları |
| **Tam Marka Paketi (ZIP)** | — | `katvo-brand-kit.zip` | Tüm vektör, PNG, ICO, uygulama simgesi ve `BRAND.md` |

### Boşluk (Clearspace) ve En Küçük Boyutlar
- **Koruma alanı:** Logonun dört kenarında en az K monogramının dikey gövde kalınlığı kadar (`1x`) boş alan bırakılır.
- **En küçük simge boyutu:** Dijitalde `16×16 px` (favicon), arayüz rozetlerinde `24×24 px`.
- **En küçük yatay logo boyutu:** Dijitalde `96 px` genişlik, baskıda `24 mm` genişlik.

### Yapılmaması Gerekenler
- K monogramının açılarını, oranlarını veya kol ayrımını bozmayın / esnetmeyin.
- Açık tema logosunu koyu zeminde, koyu tema logosunu açık zeminde kullanmayın.
- Logoya ekstra dış ışıma (glow), ağır gölge veya eğik açı (skew) eklemeyin.
- Kelime işaretinin yanına `"Panel"` eklemeyin.

---

## 4. White-Label ve Yükseltme Politikası

Katvo, hosting sağlayıcıları ve bayiler için tam **white-label** desteği sunar:

1. **Yeni kurulumlar:** Varsayılan marka `Katvo` ve Katvo logosu/faviconu ile başlar.
2. **Eski `Studio Panel` kurulumları:** Özel marka tanımlanmamışsa yükseltme sonrası otomatik olarak `Katvo` olarak görünür.
3. **Özel markalı kurulumlar (ör. `Eko Panel`):** Yöneticinin belirlediği panel adı ve yüklediği özel logolar yükseltmede **asla üzerine yazılmaz**.
4. **Yönetici özelleştirme alanları (`Araçlar ve ayarlar → Panel ayarları`):**
   - Panel adı
   - Açık tema logosu (PNG / JPEG / WebP, en çok 256 KB)
   - Koyu tema logosu (PNG / JPEG / WebP, en çok 256 KB)
   - Favicon (PNG / WebP / ICO, en çok 128 KB)
   - Giriş ekranı logosu (PNG / JPEG / WebP, en çok 256 KB)
   - Kaydetmeden önce canlı açık/koyu/menü/sekme önizlemesi
   - **Varsayılan markaya dön** eylemi
5. **Teknik uyumluluk:** Container adları, systemd servisleri, veritabanı tabloları, paket adları, API yolları, ortam değişkenleri, oturum çerezleri, yedek biçimleri, Windows servis kimliği ve DNS doğrulama önekleri geriye dönük uyumluluk için korunur.
