#!/usr/bin/env bash
# Gönderim limitleri: SMTP kabul anında, sitelerin PHP mail() gönderimi günlükten.
source "$(dirname "$0")/lib.sh"
start_panel
L=/api/mail/limits
new_domain a.test; A=$DOMAIN_ID; new_domain b.test; B=$DOMAIN_ID
for name in ali bulten; do must POST "/api/domains/$A/mail" "{\"localPart\":\"$name\",\"password\":\"$TEST_PASSWORD\"}"; done
must POST "/api/domains/$B/mail" "{\"localPart\":\"veli\",\"password\":\"$TEST_PASSWORD\"}"
send() { # send <hesap> <gönderen> <alıcı sayısı>: SMTP yanıt kodu
  local rcpt=() i; for ((i = 0; i < $3; i++)); do rcpt+=(--mail-rcpt veli@b.test); done
  printf 'From: %s\r\nTo: veli@b.test\r\nSubject: deneme\r\nMessage-ID: <%s@ci.test>\r\n\r\ngovde\r\n' "$2" "$RANDOM$RANDOM" > "$WORK/mail.eml"
  curl -sSkv -m 40 --ssl-reqd "smtp://$IP:587" --user "$1:$TEST_PASSWORD" --mail-from "$2" "${rcpt[@]}" -T "$WORK/mail.eml" 2>&1 | grep -aE '^< [245][0-9][0-9] ' | grep -v '^< 221' | tail -1 | cut -c3-11
}
code() { local out; out="$(send "$@")"; echo "${out:0:3}"; }
save() { api PUT $L "$1"; }
CFG='{"enabled":true,"own_domain":true,"account":{"hour":3,"day":100},"domain":{"hour":5,"day":100},"overrides":{}}'

echo '» Kapalıyken'
api GET $L; is 'varsayılan kapalı' 'false false' "$(json '"\(.config.enabled) \(.attached)"')"
is 'gönderim serbest' 250 "$(code ali@a.test ali@a.test 1)"

echo '» Hesap limiti'
save "$CFG"; is 'açılır' 200 "$CODE"; api GET $L; is 'Postfix denetime bağlı' true "$(json .attached)"
is 'limit içinde' 250 "$(code ali@a.test ali@a.test 2)"
is 'alıcı sayısı limiti aşar' 450 "$(code ali@a.test ali@a.test 2)"
is 'kalan hak kullanılır' 250 "$(code ali@a.test ali@a.test 1)"
api GET $L; is 'kullanım ölçülmüş' 3 "$(json '.accounts[]|select(.name=="ali@a.test").hour')"
is 'durdurulan görünür' account-hour "$(json '.refused[0].reason')"
is 'başka hesap etkilenmez' 250 "$(code veli@b.test veli@b.test 1)"
is 'başka alan adı adına gönderilemez' 553 "$(code veli@b.test ali@a.test 1)"
echo '» Alan adı limiti ve özel limit'
is 'alan adında kalan hak' 250 "$(code bulten@a.test bulten@a.test 2)"
is 'alan adı limiti hesaplardan ayrı' 450 "$(code bulten@a.test bulten@a.test 1)"
save "$(jq -c '.overrides={"a.test":{"hour":0,"day":0},"bulten@a.test":{"hour":50,"day":50}}' <<<"$CFG")"
is 'özel limit geçerli' 250 "$(code bulten@a.test bulten@a.test 5)"; is 'öteki hesapta genel limit sürer' 450 "$(code ali@a.test ali@a.test 1)"
save "$(jq -c '.overrides={"a.test; rm":{"hour":1,"day":1}}' <<<"$CFG")"; is 'geçersiz ad' 409 "$CODE"
save "$(jq -c '.account.hour=-1' <<<"$CFG")"; is 'eksi limit' 400 "$CODE"

echo '» PHP mail()'
put_file "$B" public/index.php '<?php for($i=0;$i<(int)$_GET["n"];$i++) $ok=mail("veli@b.test","php","govde","From: site@b.test"); echo $ok ? "gitti" : "reddedildi";'
use_php "$B"; api DELETE "/api/domains/$B/files?path=public/index.html"
api GET "/api/domains/$B"; save "$(jq -c '.domain={"hour":4,"day":100}' <<<"$CFG")"
px /opt/panel-template/ops/scripts/root.sh mail-limits.py sweep >/dev/null
is 'PHP gönderir' gitti "$(site b.test '/?n=5')"
sweep() { px /opt/panel-template/ops/scripts/root.sh mail-limits.py sweep | jq -c .blocked; }
stopped() { [[ "$(sweep)" == '["b.test"]' ]]; }
until_ok 20 stopped && pass 'site limiti aşınca durur' || fail 'site durdurulmadı'
is 'PHP artık gönderemez' reddedildi "$(site b.test '/?n=1')"
is 'site açık kalır' 200 "$(site_code b.test '/?n=0')"
is 'panelin kendi iletisi etkilenmez' 0 "$(px sh -c "printf 'Subject: x\n\ny\n' | sendmail veli@b.test; echo \$?")"
api GET $L; has 'PHP gönderimi ayrı görünür' 'php:b.test' "$(json '.accounts')"
save "$(jq -c '.domain={"hour":500,"day":500}' <<<"$CFG")"; sweep >/dev/null
is 'yer açılınca yeniden gönderir' gitti "$(site b.test '/?n=1')"

echo '» Dayanıklılık'
px mv /var/lib/panel-state/mail-limits/counters/counters.db /var/lib/panel-state/mail-limits/counters/yedek; px sh -c 'echo bozuk > /var/lib/panel-state/mail-limits/counters/counters.db'
is 'sayaç bozuksa posta durmaz' 250 "$(code ali@a.test ali@a.test 1)"
px mv /var/lib/panel-state/mail-limits/counters/yedek /var/lib/panel-state/mail-limits/counters/counters.db
is 'sayaç dönünce limit sürer' 450 "$(code ali@a.test ali@a.test 1)"
curl -sSk -m 20 --ssl-reqd "smtp://$IP:587" --user 'ali@a.test:yanlis' --mail-from ali@a.test --mail-rcpt veli@b.test -T "$WORK/mail.eml" >/dev/null 2>&1 || true
api GET $L; is 'tutmayan giriş görünür' true "$(json '[.auth_failures[].account]|index("ali@a.test") != null')"
save "$(jq -c '.enabled=false' <<<"$CFG")"; is 'kapatılır' 200 "$CODE"
is 'kapanınca gönderim serbest' 250 "$(code ali@a.test ali@a.test 1)"
is 'Postfix ayarında iz kalmaz' '' "$(px postconf -h smtpd_end_of_data_restrictions)"
