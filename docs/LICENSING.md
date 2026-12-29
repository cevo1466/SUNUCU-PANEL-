# Lisans sağlayıcısı arayüzü ve üçüncü taraf lisansları

## Sağlayıcı arayüzü (isteğe bağlı, varsayılan kapalı)

Bu sürümde panel **etkinleştirme istemez, ödeme almaz ve dışarıya hiçbir bilgi göndermez**. Arayüz ileride bir abonelik sistemine
bağlanabilmek için hazırlandı.

| Seçenek | Davranış |
|---|---|
| Kapalı (varsayılan) | Hiçbir hak denetlenmez, olay yazılmaz |
| Yerel haklar | Yönetici en çok hesap, en çok alan adı ve bitiş tarihini elle girer |
| Test sağlayıcısı | Bu sunucunun içinde çalışır, ağ isteği yapmaz. Hakları, ödeme olaylarını ve kesintiyi denemek içindir |

Değişmeyen kurallar:

- Haklar yalnız **yeni** müşteri hesabı ve alan adı açılırken sorulur. Var olan site, posta, veritabanı, yedek ve panel girişi hak
  dolunca, süresi geçince veya sağlayıcıya ulaşılamayınca **durmaz**.
- Sağlayıcıya ulaşılamıyorsa son bilinen haklar süresiz geçerli kalır; gönderilemeyen olay kuyrukta bekler ve yeniden denenir.
- Aynı kimlikli olay ikinci kez işlenmez. "Fatura ödendi" aboneliği uzatır, "ödeme alınamadı" yalnız bildirim yazar.
- Taşıma ve yedekten dönüş haklara bakmaz; müşteri verisi lisans yüzünden rehin kalmaz.

Gerçek bir sağlayıcı eklemek için `apps/api/src/lib/entitlements.ts` içindeki `EntitlementProvider` sözleşmesi uygulanır. Fiyat, vergi,
kart bilgisi ve iade panelin kapsamında değildir.

## Üçüncü taraf bileşenler

Panel imajı aşağıdaki yazılımları ayrı süreç olarak çalıştırır, kodlarını kendi koduna katmaz. Lisanslar Alpine 3.24 paket kayıtlarından ve bileşenlerin
kendi duyurularından alındı; ticari dağıtımdan önce bir hukukçuya danışın.

| Bileşen | Lisans | Dikkat edilecek |
|---|---|---|
| Nginx | BSD-2-Clause | — |
| Apache HTTP Server | Apache-2.0 | — |
| PHP | PHP-3.01 | Ürün adında "PHP" kullanımı izne bağlı |
| MariaDB | GPL-2.0 | İmajı dağıtan, kaynağa erişimi de sağlamalı |
| PostgreSQL | PostgreSQL | — |
| Redis 8.8 | AGPL-3.0 veya SSPL-1.0 | Değiştirilmeden kullanılır. Değiştirip ağ üzerinden sunarsanız AGPL kaynak paylaşımı gerektirir |
| BIND 9 | MPL-2.0 | — |
| Postfix | IPL-1.0 veya EPL-2.0 | — |
| Dovecot | MIT ve LGPL-2.1 | — |
| age | BSD-3-Clause | — |
| OpenDKIM | Sendmail açık kaynak lisansı ve BSD | — |
| Pure-FTPd | ISC | — |
| Rspamd | Apache-2.0 | — |
| ClamAV | GPL-2.0 | — |
| ModSecurity ve OWASP CRS | Apache-2.0 | — |
| Docker Engine (moby) | Apache-2.0 | Docker Desktop kullanılmaz |
| Adminer | Apache-2.0 veya GPL-2.0 | — |
| certbot | Apache-2.0 | Let's Encrypt kullanım koşulları ayrıdır |
| WP-CLI, WordPress | MIT, GPL-2.0 veya sonrası | Eklenti ve temaların lisansı ayrıdır |
| Next.js, React, Fastify ve npm bağımlılıkları | Çoğu MIT | `npm ls --all` |

DB-IP Lite ülke verisi CC BY 4.0 lisanslıdır; panelde kaynak gösterilir. Plesk, cPanel ve DirectAdmin adları yalnız uyumluluğu
anlatmak için geçer; Studio Panel bu ürünlerle ilişkili değildir.
