#!/usr/bin/env bash
# Spam filtresi: gerçek Rspamd, 25 numaralı porttan gelen iletiler.
source "$(dirname "$0")/lib.sh"
start_panel
S=/api/mail/spam
new_domain a.test; A=$DOMAIN_ID
must POST "/api/domains/$A/mail" "{\"localPart\":\"veli\",\"password\":\"$TEST_PASSWORD\"}"
mx() { # mx <gönderen> <konu> [eksik]: dışarıdan gelen ileti; "eksik" tarihsiz ve numarasızdır, puanı yükselir
  { printf 'From: %s\r\nTo: veli@a.test\r\nSubject: %s\r\n' "$1" "$2"
    [[ -n "${3:-}" ]] || printf 'Date: %s\r\nMessage-ID: <%s@dis.test>\r\n' "$(date -R)" "$RANDOM$RANDOM"
    printf '\r\nMerhaba, toplanti notlari ektedir.\r\n'; } > "$WORK/mx.eml"
  curl -sSv -m 60 "smtp://$IP:25" --mail-from "$1" --mail-rcpt veli@a.test -T "$WORK/mx.eml" 2>&1 | grep -aE '^< [245][0-9][0-9] ' | grep -v '^< 221' | tail -1 | cut -c3-5
}
inbox() { px sh -c "grep -rl 'Subject: $1' /var/www/vhosts/a.test/mail/veli/cur /var/www/vhosts/a.test/mail/veli/new 2>/dev/null | wc -l"; }
arrived() { [[ "$(inbox "$1")" == 1 ]]; }
held() { api GET /api/mail/queue; json '[.messages[]|select(.spam)|{id,at}]'; }
cfg() { jq -nc --argjson extra "$1" '{mark:6,hold:12,lookups:false,allow:[],deny:[]}+$extra'; }

echo '» Kurulum'
api GET $S; is 'varsayılan kurulu değil' false "$(json .installed)"
api PUT $S "$(cfg '{}')"; is 'kurulmadan kaydedilmez' 409 "$CODE"
BEFORE="$(px postconf -h smtpd_milters)"
api POST $S/install "$(cfg '{"deny":["kotu.test","tek@karma.test"]}')"; is 'kurulum başlar' 202 "$CODE"
ready() { api GET $S; [[ "$(json .job.state)" == done ]]; }
until_ok 240 ready && pass 'kurulum biter' || fail "kurulum: $(json -c .job)"
api GET $S; is 'çalışıyor ve bağlı' 'true true' "$(json '"\(.running) \(.attached)"')"
is 'yönetim ucu dışarı kapalı' 'yok' "$(px sh -c "docker port panel-rspamd | grep -q 11334 && echo var || echo yok")"

echo '» Gelen posta'
is 'temiz ileti kabul' 250 "$(mx ali@iyi.test temiz-ileti)"
until_ok 30 arrived temiz-ileti && pass 'temiz ileti teslim' || fail 'temiz ileti gelmedi'
is 'engellenen alan adı kabul edilir' 250 "$(mx x@kotu.test kotu-ileti)"
is 'karantinada bekler' '1 0' "$(held | jq length) $(inbox kotu-ileti)"
is 'engellenen adres' '250 2' "$(mx tek@karma.test tek-ileti) $(held | jq length)"
is 'aynı alan adının başka adresi geçer' 250 "$(mx iki@karma.test iki-ileti)"; until_ok 30 arrived iki-ileti && pass 'teslim' || fail 'gelmedi'
api GET $S; is 'nedeni görünür' true "$(json '[.recent[]|select(.sender=="x@kotu.test")|.reasons[].name]|index("PANEL_DENY_DOMAIN") != null')"
is 'alıcı ve puan görünür' 'veli@a.test true' "$(json '.recent[]|select(.sender=="x@kotu.test")|"\(.recipients[0]) \(.score>=12)"')"
api POST /api/mail/queue/actions "$(jq -nc --argjson i "$(api GET /api/mail/queue; json '[.messages[]|select(.sender=="x@kotu.test")|{id,at}]')" '{action:"release",items:$i}')"; is 'karantinadan bırakılır' 200 "$CODE"
until_ok 30 arrived kotu-ileti && pass 'bırakılan ileti teslim edilir' || fail 'bırakılan ileti gelmedi'

echo '» İşaretleme ve ayar'
api PUT $S "$(cfg '{"mark":1,"hold":99,"deny":[]}')"; is 'kaydedilir' 200 "$CODE"
api GET $S; is 'kayıt geçmişi silmez' true "$(json '[.recent[]|select(.sender=="x@kotu.test")]|length>0')"
mx a@isaret.test isaretli-ileti eksik >/dev/null; api GET $S; SCORE="$(json '[.recent[]|select(.sender=="a@isaret.test")][0].score')"
if jq -en --argjson s "${SCORE:-null}" '$s>=1' >/dev/null; then
  marked() { px sh -c "grep -rlF '[SPAM] isaretli-ileti' /var/www/vhosts/a.test/mail/veli/.Junk/cur /var/www/vhosts/a.test/mail/veli/.Junk/new | grep -q ."; }
  until_ok 30 marked && pass 'konu işaretlenir ve ileti istenmeyen klasörüne düşer' || fail "konu işaretlenmedi (puan $SCORE)"
else fail "deneme iletisi 1 puana ulaşmadı: $SCORE"; fi
api GET /api/mail/deliveries; is 'teslimat günlüğünde görünür' 'in sent' "$(json '[.deliveries[]|select(.sender=="ali@iyi.test")][0]|"\(.direction) \(.state)"')"
curl -sS -m 40 "smtp://$IP:25" --mail-from ali@iyi.test --mail-rcpt yok@a.test -T "$WORK/mx.eml" >/dev/null 2>&1 || true
api GET /api/mail/deliveries; is 'kabul edilmeyen görünür' yok@a.test "$(json '[.deliveries[]|select(.state=="rejected")][0].recipient')"
api PUT $S "$(cfg '{"mark":12,"hold":6}')"; is 'ters puanlar' 409 "$CODE"
api PUT $S "$(cfg '{"deny":["a.test\"; x"]}')"; is 'geçersiz satır' 409 "$CODE"

echo '» Giden posta ve dayanıklılık'
api GET $S; N="$(json .stats.scanned)"
printf 'From: veli@a.test\r\nTo: veli@a.test\r\nSubject: giden-ileti\r\n\r\nx\r\n' > "$WORK/out.eml"
curl -sSk -m 40 --ssl-reqd "smtp://$IP:587" --user "veli@a.test:$TEST_PASSWORD" --mail-from veli@a.test --mail-rcpt veli@a.test -T "$WORK/out.eml" >/dev/null 2>&1 && pass 'giden kabul' || fail 'giden kabul edilmedi'
until_ok 30 arrived giden-ileti; api GET $S; is 'giden posta taranmaz' "$N" "$(json .stats.scanned)"
is 'giden posta imzalanmaya devam eder' 1 "$(px sh -c "grep -rl 'Subject: giden-ileti' /var/www/vhosts/a.test/mail/veli/cur /var/www/vhosts/a.test/mail/veli/new | xargs grep -l '^DKIM-Signature' | wc -l")"
px docker stop panel-rspamd >/dev/null
is 'filtre kapalıyken posta kabul edilir' 250 "$(mx x@kotu.test filtresiz-ileti)"; until_ok 30 arrived filtresiz-ileti && pass 've teslim edilir' || fail 'teslim edilmedi'
api GET $S; is 'kapalı olduğu görünür' false "$(json .running)"
api PUT $S "$(cfg '{}')"; api GET $S; is 'kaydetmek yeniden başlatır' true "$(json .running)"

echo '» Kaldırma'
api POST $S/remove '{}'; is 'parola ister' 403 "$CODE"
api POST $S/remove "{\"password\":\"$ADMIN_PASSWORD\"}"; is 'kaldırılır' 200 "$CODE"
is 'Postfix ayarı eski halinde' "$BEFORE" "$(px postconf -h smtpd_milters)"
is 'giden servislerde iz kalmaz' '' "$(px sh -c 'postconf -P | grep smtpd_milters' || true)"
is 'karantinadaki ileti kalır' 1 "$(held | jq length)"
