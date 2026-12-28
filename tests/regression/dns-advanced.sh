#!/usr/bin/env bash
# DNSSEC, ikincil DNS, kayıt geçmişi, şablonlar ve bölge dosyası. İki yardımcı konteyner:
# ns1 üst bölgeyi (.test) ve çözümleyiciyi, ns2 aynı BIND ayarıyla ikinci sunucuyu oynar.
source "$(dirname "$0")/lib.sh"
P="$LAN.21" S="$LAN.22"
Z=/opt/panel-template/ops/scripts/zone-ctl.py
start_panel

helper() { docker run -d --init --name "$NAME-$1" --network "$NET" --ip "$2" --entrypoint sleep "$IMAGE" infinity >/dev/null; }
helper ns1 "$P"; helper ns2 "$S"
parent() { # parent [DS satırı...]: üst bölgeyi yeniden yayınlar
  local ds; ds="$(printf 'ornek IN DS %s\n' "$@")"; (( $# )) || ds=''
  docker exec -i "$NAME-ns1" sh -c 'cat > /etc/bind/test.zone; pkill named; while pgrep named >/dev/null; do sleep 0.2; done; exec named -c /etc/bind/named.conf' <<ZONE
\$TTL 1
@ IN SOA ns.test. h.test. ( $(date +%s) 60 60 60 1 )
@ IN NS ns.test.
ns IN A $P
ns1.sunucu IN A $IP
ns2.sunucu IN A $S
ornek IN NS ns1.sunucu.test.
ornek IN NS ns2.sunucu.test.
$ds
ZONE
  until_ok 10 dig +time=1 +tries=1 "@$P" test SOA
}
docker exec -i "$NAME-ns1" sh -c 'mkdir -p /etc/bind /var/bind /var/run/named; cat > /etc/bind/named.conf' <<'CONF'
options { directory "/var/bind"; listen-on { any; }; listen-on-v6 { none; }; recursion no; pid-file "/var/run/named/named.pid"; };
zone "test" { type master; file "/etc/bind/test.zone"; };
CONF
px cat /etc/bind/named.conf | docker exec -i "$NAME-ns2" sh -c 'mkdir -p /etc/bind /var/bind /var/run/named /var/lib/panel-state; cat > /etc/bind/named.conf; : > /etc/bind/named.conf.local
  rndc-confgen -a -c /etc/bind/rndc.key >/dev/null 2>&1; chown -R root:named /etc/bind; chmod 640 /etc/bind/rndc.key; chown named /var/bind /var/run/named; named -u named -c /etc/bind/named.conf'
parent
px sh -c "echo nameserver $P > /etc/resolv.conf"
second() { docker exec -i "$NAME-ns2" "$Z" "$@"; }

at() { dig +short +time=2 +tries=1 "@$1" "$2" "$3" "${@:4}"; } # at <sunucu> <ad> <tür>
serial() { at "$1" "$2" SOA | cut -d' ' -f3; }
new_domain ornek.test; D=$DOMAIN_ID
apply_zone() { must POST "/api/domains/$D/dns/local-apply"; [[ "$(json .applied)" == true ]] || die "bölge uygulanamadı: $BODY"; }
apply_zone
change() { # change <istek>: önizler ve görülen hali uygular
  api POST "/api/domains/$D/dns/changes/preview" "$1"; [[ "$CODE" == 200 ]] || return 0
  PREVIEW="$BODY"; api POST "/api/domains/$D/dns/changes" "$(jq -c --arg r "$(json .revision)" '. + {revision: $r}' <<<"$1")"
}
record() { api GET "/api/domains/$D/dns"; json "$1"; }

echo '» Kayıt türleri ve seri numarası'
must POST "/api/domains/$D/dns" '{"record_type":"AAAA","name":"v6","content":"2001:db8::5"}'
must POST "/api/domains/$D/dns" '{"record_type":"CAA","name":"@","content":"0 issue \"letsencrypt.org\""}'
must POST "/api/domains/$D/dns" '{"record_type":"NS","name":"alt","content":"ns9.baska.test"}'
api POST "/api/domains/$D/dns" '{"record_type":"AAAA","name":"v6","content":"203.0.113.5"}'; is 'AAAA kaydına IPv4 yazılamaz' 400 "$CODE"
api POST "/api/domains/$D/dns" '{"record_type":"CAA","name":"@","content":"letsencrypt.org"}'; is 'bozuk CAA kabul edilmez' 400 "$CODE"
before="$(serial "$IP" ornek.test)"; apply_zone
is 'AAAA yayında' 2001:db8::5 "$(at "$IP" v6.ornek.test AAAA)"
is 'CAA yayında' '0 issue "letsencrypt.org"' "$(at "$IP" ornek.test CAA)"
has 'alt bölge devri yayında' ns9.baska.test "$(dig +time=2 "@$IP" alt.ornek.test NS +noall +authority)"
after="$(serial "$IP" ornek.test)"; (( after > before )) && pass 'aynı saatteki değişiklik seri numarasını büyütür' || fail "seri büyümedi: $before, $after"
apply_zone; is 'içerik değişmeyince seri aynı kalır' "$after" "$(serial "$IP" ornek.test)"

echo '» Toplu işlem, geçmiş ve geri alma'
ids="$(record '[.records[]|select(.record_type=="A").id]|tojson')"; old="$(record '[.records[]|select(.record_type=="A").content]|unique[0]')"; many="$(jq length <<<"$ids")"
req="{\"kind\":\"content\",\"ids\":$ids,\"from\":\"$old\",\"to\":\"203.0.113.88\"}"
api POST "/api/domains/$D/dns/changes/preview" "$req"; is 'önizleme bütün A kayıtlarını gösterir' "$many" "$(json '.changes|length')"
is 'önizleme hiçbir şeyi değiştirmez' "$old" "$(record '[.records[]|select(.record_type=="A").content]|unique[0]')"
api POST "/api/domains/$D/dns/changes" "$(jq -c '.+{revision:"eski"}' <<<"$req")"; is 'görülmeyen değişiklik uygulanmaz' 409 "$CODE"
change "$req"; is 'adresler birlikte değişir' 203.0.113.88 "$(record '[.records[]|select(.record_type=="A").content]|unique|join(",")')"
api GET "/api/domains/$D/dns/history"; is 'geçmişte tek işlem' "$many" "$(json '.entries[0].changes|length')"; entry="$(json '.entries[0].id')"
change "{\"kind\":\"undo\",\"id\":$entry}"; is 'geri alınca eski adres döner' "$old" "$(record '[.records[]|select(.record_type=="A").content]|unique|join(",")')"
change "{\"kind\":\"undo\",\"id\":$entry}"; is 'ikinci kez geri alınamaz' 409 "$CODE"
mx="$(record '[.records[]|select(.record_type=="MX").id]|tojson')"; change "{\"kind\":\"delete\",\"ids\":$mx}"
has 'MX silinirken uyarı' 'MX kaydı kalkıyor' "$PREVIEW"; is 'MX silindi' 0 "$(record '[.records[]|select(.record_type=="MX")]|length')"
api GET "/api/domains/$D/dns/history"; change "{\"kind\":\"undo\",\"id\":$(json '.entries[0].id')}"; is 'silinen kayıt geri gelir' 1 "$(record '[.records[]|select(.record_type=="MX")]|length')"
change '{"kind":"ttl","ids":[999999],"ttl":300}'; is 'yabancı kayıt numarası etkisiz' 0 "$(jq '.changes|length' <<<"$PREVIEW")"

echo '» Şablon'
change '{"kind":"template","template":"google"}'
is 'eski MX yerine Google' 'smtp.google.com' "$(record '[.records[]|select(.record_type=="MX").content]|join(",")')"
is 'tek SPF kalır' 1 "$(record '[.records[]|select(.content|startswith("v=spf1"))]|length')"
change '{"kind":"template","template":"google"}'; is 'ikinci uygulama değişiklik yapmaz' 0 "$(jq '.changes|length' <<<"$PREVIEW")"
must POST /api/dns/templates '{"name":"Benim","records":[{"record_type":"A","name":"api","content":"{ip}"}]}'; api GET /api/dns/templates
change "{\"kind\":\"template\",\"template\":\"$(json '.templates[]|select(.name=="Benim").id')\"}"; is 'yer tutucu sunucu adresiyle dolar' "$IP" "$(record '.records[]|select(.name=="api").content')"
api POST "/api/domains/$D/dns/changes/preview" '{"kind":"template","template":"yok"}'; is 'olmayan şablon' 409 "$CODE"

echo '» İçe ve dışa aktarma'
api GET "/api/domains/$D/dns/export"; json .zone > "$WORK/zone"; count="$(record '.records|length')"
change "$(jq -Rsc '{kind:"import",replace:true,zone:.}' "$WORK/zone")"; is 'dışa aktarılan dosya aynı bölgedir' 0 "$(jq '.changes|length' <<<"$PREVIEW")"
change '{"kind":"import","replace":false,"zone":"yeni 300 IN A 203.0.113.9\nuzun IN TXT ( \"bir \" \"iki\" )\nssh IN SSHFP 1 1 AABBCCDDEEFF00112233445566778899AABBCCDD\n"}'
is 'kayıtlar eklenir, eskiler kalır' $((count + 2)) "$(record '.records|length')"; is 'bölünmüş TXT birleşir' 'bir iki' "$(record '.records[]|select(.name=="uzun").content')"; has 'desteklenmeyen kayıt bildirilir' SSHFP "$PREVIEW"
api POST "/api/domains/$D/dns/changes/preview" '{"kind":"import","replace":true,"zone":"$INCLUDE /etc/passwd\n"}'; is '$INCLUDE reddedilir' 409 "$CODE"; hasnt 'dosya içeriği sızmaz' root: "$BODY"
api POST "/api/domains/$D/dns/changes/preview" '{"kind":"import","replace":true,"zone":"bozuk satir burada\n"}'; is 'bozuk dosya reddedilir' 409 "$CODE"; note "$(json .error)"
apply_zone

echo '» Yetki'
new_domain baska.test; customer="$DOMAIN_ID"
must POST "/api/domains/$customer/customer-account" "{\"username\":\"musteri\",\"email\":\"musteri@example.com\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/musteri.jar" musteri@example.com "$TEST_PASSWORD"
for call in "GET /api/domains/$D/dns/history" "GET /api/domains/$D/dns/export" "POST /api/domains/$D/dns/changes/preview"; do
  api_as "$WORK/musteri.jar" $call; is "müşteri başka domainde ${call##*/}" 404 "$CODE"; done
api_as "$WORK/musteri.jar" GET "/api/domains/$customer/dns/history"; is 'müşteri kendi geçmişini görür' 200 "$CODE"
for call in 'GET /api/dns-server' 'POST /api/dns-server/pairing' 'POST /api/dns/templates' "POST /api/dns-server/zones/$customer/dnssec"; do
  api_as "$WORK/musteri.jar" $call; is "müşteriye kapalı: ${call##* }" 403 "$CODE"; done

echo '» İkincil DNS'
PW="\"password\":\"$ADMIN_PASSWORD\""
api PUT /api/dns-server/secondaries "{\"password\":\"yanlis\",\"secondaries\":[]}"; is 'parola ister' 403 "$CODE"
api POST /api/dns-server/pairing "{$PW}"; is 'ikincil yokken kod verilmez' 409 "$CODE"
api PUT /api/dns-server/secondaries "{$PW,\"secondaries\":[{\"name\":\"ns2.sunucu.test\",\"ip\":\"$S\"}]}"; is 'ikincil eklenir' 200 "$CODE"
api POST /api/dns-server/pairing "{$PW}"; jq -c '{code}' <<<"$BODY" > "$WORK/kod"
has 'bozuk kod bağlanmaz' HATA "$(second join <<<'{"code":"abcdefghijklmnopqrstuvwxyz"}' 2>&1)"
ok 'ikinci sunucu bağlanır' second join < "$WORK/kod"
same() { [[ -n "$(serial "$S" "$1")" && "$(serial "$S" "$1")" == "$(serial "$IP" "$1")" ]]; }
ok 'bölge kendiliğinden gelir' until_ok 40 same ornek.test
is 'anahtarsız aktarım kapalı' '' "$(dig +short +time=2 +tries=1 "@$IP" ornek.test AXFR | grep -v '^;')"; is 'ikincilden de aktarım kapalı' '' "$(dig +short +time=2 +tries=1 "@$S" ornek.test AXFR | grep -v '^;')"
must POST /api/dns-server/republish; has 'NS kaydına ikincil girer' ns2.sunucu.test "$(at "$IP" ornek.test NS)"
must POST "/api/domains/$D/dns" '{"record_type":"A","name":"taze","content":"203.0.113.44"}'; apply_zone
fresh() { [[ "$(at "$S" taze.ornek.test A)" == 203.0.113.44 ]]; }; ok 'değişiklik ikincile ulaşır' until_ok 30 fresh
api GET /api/dns-server; is 'durum güncel' '2 2 0' "$(json '.secondaries[0]|"\(.in_sync) \(.total) \(.unlisted)"')"
new_domain ikinci.test; I=$DOMAIN_ID; must POST "/api/domains/$I/dns/local-apply"; ok 'yeni alan adı ikincilde açılır' until_ok 40 same ikinci.test
must DELETE "/api/domains/$I" '{"confirm":"ikinci.test"}'; gone() { [[ -z "$(serial "$S" ikinci.test)" ]]; }; ok 'silinen alan adı ikincilden kalkar' until_ok 40 gone
api GET "/api/dns-server/zones/$D"; is 'sağlık: iki sunucu da uyumlu' 'true true' "$(json '[.servers[]|select(.name=="ns2.sunucu.test")|"\(.delegated) \(.published)"]|join(",")')"

echo '» DNSSEC'
# Parola soran uçlar dakikada sınırlı denemeye izin verir; sınır bu paketin konusu değil, beklenir.
dnssec() { local i; for i in 1 2 3 4 5; do api POST "/api/dns-server/zones/$D/dnssec" "{$PW,\"action\":\"$1\"}"; [[ "$CODE" == 429 ]] || return 0; sleep 20; done; }
chain() { api GET "/api/dns-server/zones/$D"; json .dnssec.chain; }
is 'başta kapalı' off "$(chain)"; dnssec enable; is 'DNSSEC açılır' 200 "$CODE"
is 'DS eklenmeden zincir tamam sayılmaz' waiting "$(chain)"; api GET "/api/dns-server/zones/$D"; DS="$(json '.dnssec.keys[0].ds')"
signed() { at "$1" ornek.test SOA +dnssec | grep -q '^SOA 13'; }; ok 'yanıt imzalı' signed "$IP"; ok 'ikincil imzalı bölgeyi yayınlar' until_ok 30 signed "$S"
apply_zone; ok 'yeniden uygulanınca imza kalır' until_ok 10 signed "$IP"
px dig +time=2 @127.0.0.1 ornek.test DNSKEY +noall +answer | grep ' 257 \|	257 ' > "$WORK/ksk"
is 'DS, BIND anahtarıyla aynı' "${DS##* }" "$(python3 - "$WORK/ksk" <<'PY'
import base64, hashlib, sys
row = open(sys.argv[1]).read().split(); i = row.index("DNSKEY")
print(hashlib.sha256(b"\5ornek\4test\0" + (257).to_bytes(2, "big") + bytes([3, 13]) + base64.b64decode("".join(row[i + 4:]))).hexdigest().upper())
PY
)"
parent "12345 13 2 $(printf 'AB%.0s' {1..32})"; is 'yanlış DS görülür' mismatch "$(chain)"
dnssec disable; is 'DS dururken kapatılamaz' 409 "$CODE"; has 'nedeni söylenir' 'DS kaydı' "$BODY"
parent "$DS"; is 'doğru DS ile zincir tamam' complete "$(chain)"
dnssec rollover; is 'erken anahtar değişimi reddedilir' 409 "$CODE"
docker pause "$NAME-ns1" >/dev/null; is 'üst bölge susunca tamam denmez' unknown "$(chain)"; dnssec disable; is 'ölçülemezken kapatılamaz' 409 "$CODE"; docker unpause "$NAME-ns1" >/dev/null
parent; dnssec disable; has 'DS yeni silindiyse beklenir' 'dakika daha' "$BODY"
px sh -c "echo '{}' > /var/lib/panel-state/dns/ds.json"; dnssec disable; is 'süre dolunca kapanır' 200 "$CODE"; ! signed "$IP" && pass 'imza kalktı' || fail 'imza duruyor'

echo '» Anahtar değişimi (süreleri kısaltılmış ilkeyle)'
px sh -c 'cd /etc/bind; sed -i "s/  max-zone-ttl P1D;/  max-zone-ttl PT1S; dnskey-ttl PT1S; publish-safety PT1S; retire-safety PT1S; zone-propagation-delay PT1S; parent-ds-ttl PT1S; parent-propagation-delay PT1S;/" panel-extra.conf
  sed -i -E "s/TTL 3600/TTL 1/; s/\t[0-9]+\tIN/\t1\tIN/; s/3600 \)( *; minimum)/1 )\1/" zones/ornek.test.zone; rndc reconfig; rndc reload ornek.test' >/dev/null
dnssec enable; chain >/dev/null; is 'eski anahtar geri gelir, DS değişmez' "$DS" "$(json '.dnssec.keys[0].ds')"; parent "$DS"
turn() { chain >/dev/null; dnssec rollover; [[ "$CODE" == 200 ]]; }; ok 'anahtar değişimi başlar' until_ok 60 turn
chain >/dev/null; NEW="$(json '.dnssec.keys[]|select(.retiring|not).ds')"; sleep 8; chain >/dev/null
is 'yeni DS eklenmeden eski anahtar kalkmaz' 2 "$(json '.dnssec.keys|length')"
parent "$DS" "$NEW"; chain >/dev/null; sleep 5; parent "$NEW"
settled() { chain >/dev/null; [[ "$(json .dnssec.chain)" == complete && "$(json '.dnssec.keys|length')" == 1 ]]; }; ok 'yeni anahtarla zincir tamamlanır, eskisi kalkar' until_ok 60 settled
