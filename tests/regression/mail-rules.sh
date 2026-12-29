#!/usr/bin/env bash
# Yönlendirme, takma ad, tatil yanıtı, filtre, dış posta ve istemci ayarları: gerçek teslimatla.
source "$(dirname "$0")/lib.sh"
start_panel

new_domain ali.test; A=$DOMAIN_ID
new_domain veli.test; B=$DOMAIN_ID
box() { must POST "/api/domains/$1/mail" "{\"localPart\":\"$2\",\"password\":\"$TEST_PASSWORD\"}"; ACCOUNT="$(json .account.id)"; }
box "$A" ali; ALI=$ACCOUNT; box "$A" ayse; AYSE=$ACCOUNT; box "$A" sessiz; SESSIZ=$ACCOUNT; box "$B" veli; VELI=$ACCOUNT

send() { # send <gönderen> <alıcı> <konu> [ek başlık]: dışarıdan gelen ileti
  printf 'From: %s\r\nTo: %s\r\nSubject: %s\r\nMessage-ID: <%s@ci.test>\r\n%s\r\ngovde-%s\r\n' "$1" "$2" "$3" "$RANDOM$RANDOM" "${4:+$4$'\r\n'}" "$3" > "$WORK/mail.eml"
  curl -sSk -m 40 --mail-from "$1" --mail-rcpt "$2" -T "$WORK/mail.eml" "smtp://$IP:25" 2>&1
}
search() { curl -sSk -m 20 "imaps://$IP/${3:-INBOX}" --user "$1:$TEST_PASSWORD" -X "SEARCH SUBJECT $2" 2>/dev/null | tr -d '\r'; }
there() { search "$@" | grep -qE 'SEARCH [0-9]'; }
count() { search "$@" | sed -n 's/^\* SEARCH//p' | wc -w; }
rules() { must PUT "/api/domains/$1/mail/$2/rules" "$3"; is "${4:-kural uygulandı}" true "$(json .reload.applied)"; }
settle() { until_ok 30 idle || true; }
idle() { [[ "$(px postqueue -p)" == *empty* ]]; }

echo '» Yönlendirme ve yerel kopya'
rules "$A" "$ALI" '{"forward":["veli@veli.test"],"keep_copy":true}' 'yönlendirme uygulandı'
send biri@dis.test ali@ali.test kopyali >/dev/null
ok 'yönlendirilen ileti hedefe ulaştı' until_ok 30 there veli@veli.test kopyali
ok 'kopyası kutuda kaldı' until_ok 10 there ali@ali.test kopyali
rules "$A" "$ALI" '{"forward":["veli@veli.test"],"keep_copy":false}'
send biri@dis.test ali@ali.test kopyasiz >/dev/null
ok 'kopyasız yönlendirme hedefe ulaştı' until_ok 30 there veli@veli.test kopyasiz
is 'kopya istenmeyince kutuda kalmıyor' 0 "$(count ali@ali.test kopyasiz)"
curl -sSk "imaps://$IP/INBOX" --user "veli@veli.test:$TEST_PASSWORD" -X 'FETCH 1:* (BODY.PEEK[HEADER.FIELDS (RETURN-PATH SUBJECT)])' > "$WORK/baslik" 2>&1 || true
curl -sSk "imaps://$IP/INBOX;MAILINDEX=1;SECTION=HEADER.FIELDS%20(RETURN-PATH)" --user "veli@veli.test:$TEST_PASSWORD" > "$WORK/donus" 2>&1 || true
has 'iade yönlendiren adrese gider, ilk göndericiye değil' 'ali@ali.test' "$(cat "$WORK/donus")"

echo '» Döngü'
api PUT "/api/domains/$B/mail/$VELI/rules" '{"forward":["ali@ali.test"]}'
is 'karşılıklı yönlendirme reddediliyor' 409 "$CODE"; has 'döngünün yolu yazıyor' 'veli@veli.test' "$BODY"
must GET "/api/domains/$B/mail/rules"; is 'reddedilen kural kaydedilmedi' 0 "$(json '.accounts[0].rules.forward|length')"
rules "$A" "$ALI" '{}' 'kural kaldırıldı'

echo '» Takma ad ve bütün adresleri yakalama'
must POST "/api/domains/$A/mail/aliases" '{"local_part":"satis","targets":["ali@ali.test","veli@veli.test"]}'; ALIAS="$(json .alias.id)"
send biri@dis.test satis@ali.test takma >/dev/null
ok 'takma ad ilk hedefe ulaştı' until_ok 30 there ali@ali.test takma
ok 'takma ad ikinci hedefe ulaştı' until_ok 30 there veli@veli.test takma
api POST "/api/domains/$A/mail/aliases" '{"local_part":"ali","targets":["veli@veli.test"]}'; is 'kutusu olan ada takma ad açılamıyor' 409 "$CODE"
api POST "/api/domains/$A/mail/aliases" '{"local_part":"kotu","targets":["|/bin/sh"]}'; is 'komut hedef olamaz' 400 "$CODE"
api POST "/api/domains/$A/mail/aliases" '{"local_part":"don","targets":["don@ali.test"]}'; is 'kendine yönlendirme reddediliyor' 409 "$CODE"
if send biri@dis.test hicyok@ali.test yok >/dev/null; then fail 'tanımsız adres reddediliyor'; else pass 'tanımsız adres reddediliyor'; fi
must POST "/api/domains/$A/mail/aliases" '{"local_part":"*","targets":["ayse@ali.test"]}'; STAR="$(json .alias.id)"
send biri@dis.test hicyok@ali.test yakala >/dev/null
ok 'tanımsız adres yakalayan kutuya düştü' until_ok 30 there ayse@ali.test yakala
send biri@dis.test ali@ali.test kendisi >/dev/null
ok 'var olan kutu kendi iletisini almaya devam ediyor' until_ok 30 there ali@ali.test kendisi
is 'yakalayan kutu onu almıyor' 0 "$(count ayse@ali.test kendisi)"
must DELETE "/api/domains/$A/mail/aliases/$STAR"; must DELETE "/api/domains/$A/mail/aliases/$ALIAS"
if send biri@dis.test satis@ali.test silinmis >/dev/null; then fail 'silinen takma ad reddediliyor'; else pass 'silinen takma ad reddediliyor'; fi
if curl -sk -m 15 --mail-from biri@dis.test --mail-rcpt baskasi@example.com -T "$WORK/mail.eml" "smtp://$IP:25" >/dev/null 2>&1; then fail 'sunucu açık röle değil'; else pass 'sunucu açık röle değil'; fi

echo '» Tatil yanıtı'
today="$(px date +%F)"
vacation() { printf '{"vacation":{"enabled":true,"subject":"Tatildeyim","message":"Pazartesi döneceğim. \\"Acil\\" ise arayın.\\n.\\nİyi Çalışmalar","from":%s,"until":%s,"interval_days":1}}' "$1" "$2"; }
rules "$A" "$AYSE" "$(vacation '"2020-01-01"' '"2020-01-05"')"
send veli@veli.test ayse@ali.test gecmis >/dev/null; until_ok 30 there ayse@ali.test gecmis; settle
is 'tarih aralığı dışında yanıt yok' 0 "$(count veli@veli.test Tatildeyim)"
rules "$A" "$AYSE" "$(vacation "\"$today\"" "\"$today\"")"
send veli@veli.test ayse@ali.test tatil1 >/dev/null
ok 'aralık içinde yanıt geldi' until_ok 30 there veli@veli.test Tatildeyim
send veli@veli.test ayse@ali.test tatil2 >/dev/null; until_ok 30 there ayse@ali.test tatil2; settle
is 'aynı kişiye ikinci yanıt gitmiyor' 1 "$(count veli@veli.test Tatildeyim)"
send sessiz@ali.test ayse@ali.test liste 'List-Id: <liste.dis.test>' >/dev/null
send sessiz@ali.test ayse@ali.test toplu 'Precedence: bulk' >/dev/null
send sessiz@ali.test ayse@ali.test otomatik 'Auto-Submitted: auto-replied' >/dev/null
until_ok 30 there ayse@ali.test otomatik; settle
is 'liste, toplu ve otomatik iletiye yanıt gitmiyor' 0 "$(count sessiz@ali.test Tatildeyim)"
api PUT "/api/domains/$A/mail/$AYSE/rules" "$(vacation '"2026-05-02"' '"2026-05-01"')"; is 'ters tarih aralığı reddediliyor' 400 "$CODE"
rules "$A" "$AYSE" '{}'

echo '» Filtreler'
rules "$A" "$ALI" '{"filters":[{"name":"fatura","conditions":[{"field":"subject","op":"contains","value":"fatura"}],"action":{"type":"move","folder":"Müşteri/Faturalar"}},
  {"conditions":[{"field":"from","op":"ends","value":"@istenmeyen.test"}],"action":{"type":"discard"}},
  {"conditions":[{"field":"subject","op":"is","value":"x\"; discard; #"}],"action":{"type":"flag"}}]}' 'filtreler uygulandı'
send biri@dis.test ali@ali.test fatura-ekim >/dev/null; send biri@istenmeyen.test ali@ali.test atilacak >/dev/null; send biri@dis.test ali@ali.test siradan >/dev/null
ok 'eşleşmeyen ileti gelen kutusunda' until_ok 30 there ali@ali.test siradan
ok 'eşleşen ileti Türkçe adlı klasöre taşındı' until_ok 30 px sh -c 'doveadm search -u ali@ali.test mailbox Müşteri/Faturalar subject fatura-ekim | grep -q .'
folder="$(px doveadm mailbox list -u ali@ali.test | tr '\n' ' ')"; has 'klasör kendiliğinden açıldı' 'Müşteri/Faturalar' "$folder"
hasnt 'sunucunun iç kaydı klasör gibi görünmüyor' lda-dupes "$folder"
is 'atılacak ileti kutuya düşmedi' 0 "$(count ali@ali.test atilacak)"
must PUT "/api/domains/$A/mail/filters" '{"spam":"junk","filters":[{"conditions":[{"field":"subject","op":"starts","value":"DUYURU"}],"action":{"type":"copy","folder":"Duyurular"},"stop":false}]}'
send biri@dis.test sessiz@ali.test 'DUYURU-bir' >/dev/null
ok 'alan adı filtresi bütün kutularda işliyor' until_ok 30 there sessiz@ali.test DUYURU Duyurular
ok 'kopyalama iletiyi gelen kutusunda bırakıyor' there sessiz@ali.test DUYURU
send biri@dis.test sessiz@ali.test '[SPAM] ucuz' >/dev/null
ok 'spam işaretli ileti Junk klasöründe' until_ok 30 there sessiz@ali.test ucuz Junk

echo '» Yetki'
api_as /dev/null GET "/api/domains/$A/mail/rules"; is 'oturumsuz kapalı' 401 "$CODE"
api PUT "/api/domains/$B/mail/$ALI/rules" '{}'; is 'başka alan adının kutusu değiştirilemiyor' 404 "$CODE"

echo '» Dış posta sunucusu'
api PUT "/api/domains/$B/mail/routing" '{"routing":"external"}'; is 'MX yokken onaysız geçilmiyor' 409 "$CODE"
must PUT "/api/domains/$B/mail/routing" '{"routing":"external","confirm":true}'; is 'dış posta uygulandı' true "$(json .reload.applied)"
if send biri@dis.test veli@veli.test disarida >/dev/null; then fail 'gelen posta artık burada kabul edilmiyor'; else pass 'gelen posta artık burada kabul edilmiyor'; fi
# Sitenin formundan çıkan ileti yerel kutuya düşmemeli, dışarı yönelmeli.
printf 'From: form@ali.test\nTo: veli@veli.test\nSubject: siteformu\n\nx\n' | docker exec -i "$NAME" sendmail -f ali@ali.test veli@veli.test
sleep 3
has 'site formunun iletisi dış MX yolunda' 'veli@veli.test' "$(px postqueue -p; px sh -c 'tail -60 /var/lib/panel-state/log/system.log' | grep 'relay=' | grep -v dovecot-lmtp || true)"
must PUT "/api/domains/$B/mail/routing" '{"routing":"local"}'
is 'dışarıdayken yerel kutuya düşen olmadı' 0 "$(count veli@veli.test siteformu)"
ok 'geri alınınca kutu ve eski iletiler yerinde' there veli@veli.test kopyali
must GET "/api/domains/$B/mail/routing"; is 'DNS önizlemesi dört kaydı gösteriyor' 'mx spf dkim dmarc' "$(json '[.records[].key]|join(" ")')"

echo '» Teslimat izi'
must GET "/api/domains/$B/mail/trace?address=veli@veli.test"
has 'teslim edilen ileti izde' '"state":"sent"' "$BODY"; hasnt 'başka müşterinin iletisi görünmüyor' 'sessiz@ali.test\",\"size' "$BODY"

echo '» Webmail ve istemci ayarları'
wm() { local args=(-H "Cookie: ${COOKIE:-}"); (( $# < 3 )) || args+=(-H 'Content-Type: application/json' --data-binary "$3"); request /dev/null "$1" "$2" "${args[@]}" -H 'Host: webmail.veli.test'; }
COOKIE="$(curl -sS -D - -o /dev/null -H 'Host: webmail.veli.test' -H 'Content-Type: application/json' -d "{\"address\":\"veli@veli.test\",\"password\":\"$TEST_PASSWORD\"}" "http://$IP/api/webmail/login" | tr -d '\r' | sed -nE 's/^[Ss]et-[Cc]ookie: ([^;]+).*/\1/p' | head -1)"
wm PUT /api/webmail/settings '{"filters":[{"conditions":[{"field":"subject","op":"contains","value":"webkural"}],"action":{"type":"move","folder":"Web"}}]}'; is 'kutu sahibi kendi kuralını webmailden kaydediyor' 200 "$CODE"
send biri@dis.test veli@veli.test webkural >/dev/null; ok 'webmailden girilen kural işliyor' until_ok 30 there veli@veli.test webkural Web
COOKIE='' wm GET /api/webmail/settings; is 'webmail ayarı oturumsuz kapalı' 401 "$CODE"
auto="$(curl -sS "http://$IP/mail/config-v1.1.xml?emailaddress=veli@veli.test" -H 'Host: autoconfig.veli.test')"
has 'Thunderbird ayarı' '<port>993</port>' "$auto"
has 'Outlook ayarı' '<LoginName>veli@veli.test</LoginName>' "$(curl -sS "http://$IP/autodiscover/autodiscover.xml" -H 'Host: autodiscover.veli.test' -H 'Content-Type: text/xml' -d '<Autodiscover><Request><EMailAddress>veli@veli.test</EMailAddress></Request></Autodiscover>')"
hasnt 'burada olmayan alan adı için ayar yok' '<port>' "$(curl -sS "http://$IP/mail/config-v1.1.xml?emailaddress=x@baska.test")"

echo '» Yedek'
must GET "/api/domains/$A/mail/rules"; before="$(json '{filters,aliases,accounts}' | jq -cS .)"
recreate_panel; login "$JAR" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
send biri@dis.test ali@ali.test fatura-sonra >/dev/null
ok 'konteyner yeniden oluşunca filtre işliyor' until_ok 40 px sh -c 'doveadm search -u ali@ali.test mailbox Müşteri/Faturalar subject fatura-sonra | grep -q .'
