# E-posta güvenliği

Bu sayfadaki hiçbir koruma güncellemeyle kendiliğinden açılmaz; hepsi **E-posta** menüsünden ayrı ayrı açılır.

## Mail kuyruğu

Postfix kuyruğundaki iletiler: numara, gönderen, alıcı, boyut, giriş zamanı, son hata ve hatanın Türkçe açıklaması. İletinin
içeriği hiçbir ekranda okunmaz ve gösterilmez.

Yeniden deneme, bekletme, bırakma ve silme tek tek ya da topluca yapılır. Toplu işlemde önce hangi iletilerin etkileneceği
gösterilir; silme parola ister. İki işlem arasında numarası başka bir iletiye geçmiş kayıt atlanır.

## Gönderim limitleri

Parolası çalınan bir hesap veya ele geçirilen bir site sunucuyu kara listeye düşürebilir. Limitler kapalı gelir; açılınca
önerilen değerler hesap başına saatte 100, günde 500; alan adı başına saatte 300, günde 1500 alıcıdır. Hesap veya alan
adına özel değer yazılabilir.

| Gönderim yolu | Nasıl sayılır? |
| --- | --- |
| SMTP ve webmail | Kabul anında. Aşan ileti geçici hatayla geri çevrilir, istemci sonra yeniden dener |
| Sitelerin PHP `mail()` gönderimi | Posta günlüğünden, dakikada bir. Aşan sitenin gönderimi süre dolana kadar kapanır |

PHP `mail()` bir dakikalık gecikmeyle sayıldığı için limit bir süre aşılabilir. **Yalıtılmamış eski siteler** ortak
kullanıcıyla gönderir; kimin gönderdiği ayrılamadığı için sayılmaz. Bu siteleri önce yalıtıma geçirin.

"Hesap yalnız kendi alan adından gönderebilsin" seçeneği ayrıdır ve kapalı gelir.

## Spam filtresi (Rspamd)

**E-posta → Spam yönetimi** sayfasından kurulur; 700 MB boş bellek ister.

- Yalnız dışarıdan gelen (25 numaralı port) iletilere bakar. Sizin gönderdikleriniz geçmez.
- **Hiçbir ileti silinmez veya reddedilmez.** 6 puandan sonra konuya `[SPAM]` yazılır, 12 puandan sonra karantinaya alınır.
  Puanlar değiştirilebilir. Karantinadan siz bırakır veya silersiniz.
- Rspamd kapanırsa posta denetimsiz kabul edilir, durmaz.
- İzin listesine yalnız alan adı yazılır ve yalnız SPF veya DKIM de tutuyorsa işler; gönderen adresi kolay taklit edilir.
- Dış kara liste sorgusu kapalı gelir. Açarsanız gönderen sunucunun IP adresi o kuruluşlara iletilir ve bazı listeler
  ticari kullanımda ücretlidir (ör. [Spamhaus koşulları](https://www.spamhaus.org/organization/dnsblusage/)).

Ölçülen bellek: boşta 145 MB, yükte en çok yaklaşık 357 MB. Rspamd'nin her işlemi 512 MB ile sınırlıdır; sunucuda bellek biterse siteler ve
veritabanı yerine önce o kapanır.

## E-posta sağlığı

Her satır o an yapılan bir ölçümdür; ölçülemeyen "Kontrol edilemedi" yazar.

- SPF, DKIM, DMARC, MX: yayındaki DNS yanıtı ile bu sunucunun anahtarı karşılaştırılır
- PTR: ad hem var olmalı hem aynı adrese geri çözülmeli. Sunucu sağlayıcınızın panelinden yazılır
- Posta istemcilerine sunulan TLS sertifikası ve bitiş tarihi
- 25 numaralı porttan dışarı çıkış. Birçok sağlayıcı kapalı tutar
- SpamCop ve PSBL kara listeleri. Spamhaus sorgulanmaz: ücretsiz sorguya ticari kullanımda izin vermez; sayfada elle
  bakabileceğiniz bağlantı vardır

## Bu sürümde düzelen

Var olmayan adrese gelen posta artık bağlantı anında reddedilir. Önceden kabul edilip gönderene iade ediliyordu; gönderen
sahteyse iadeler üçüncü kişilere gidiyordu.

Testler: `tests/regression/mail.sh`, `mail-queue.sh`, `mail-limits.sh`, `spam.sh`. İnternetten gerçek posta alışverişi ve
gerçek kara liste kaydı denenmedi.
