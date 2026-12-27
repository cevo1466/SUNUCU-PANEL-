#!/usr/bin/env bash
# Servis günlükleri, panelden yeniden başlatma, gözetmen ve günlük sınırlama.
source "$(dirname "$0")/lib.sh"
start_panel

running() { must GET /api/server/health; json ".services[]|select(.name==\"$1\")|.running"; }
log() { must GET "/api/server/logs/$1"; json '.lines|join("\n")'; }
site_log() { must GET "/api/domains/$1/logs?type=$2"; json '.lines|join("\n")'; }
log_has() { [[ "$(log "$1")" == *"$2"* ]]; }

new_domain gunluk.test; SITE=$DOMAIN_ID
put_file "$SITE" public/index.html gunluk-sitesi; publish "$SITE"
new_domain baska.test; OTHER=$DOMAIN_ID; publish "$OTHER"

echo '» Durum'
must GET /api/server/health
is 'bütün servisler çalışıyor görünüyor' '' "$(json '[.services[]|select(.running != true)|.name]|join(",")')"

echo '» Günlükler'
site gunluk.test '/sayfa?token=cok-gizli-deger' >/dev/null
seen="$(site_log "$SITE" access)"
has 'ziyaret site günlüğünde' /sayfa "$seen"
hasnt 'adresteki anahtar gizleniyor' cok-gizli-deger "$seen"
hasnt 'başka sitenin günlüğüne karışmıyor' /sayfa "$(site_log "$OTHER" access)"
printf 'EHLO deneme.test\r\nQUIT\r\n' | timeout 10 nc "$IP" 25 >/dev/null || true
ok 'posta günlüğü yazılıyor' until_ok 15 log_has mail 'postfix/smtpd'
curl -s -m 10 --user yok:yok "ftp://$IP/" >/dev/null || true
ok 'FTP günlüğü yazılıyor' until_ok 15 log_has ftp pure-ftpd
ok 'DNS günlüğü yazılıyor' log_has dns named
ok 'zamanlayıcı günlüğü yazılıyor' until_ok 90 log_has cron 'service-ctl.sh ensure'
broken=''
for source in api web adminer postgres backup watchdog ssl nginx php mariadb docker; do api GET "/api/server/logs/$source"; [[ "$CODE" == 200 ]] || broken+=" $source:$CODE"; done
is 'bütün günlükler okunabiliyor' '' "$broken"
api GET '/api/server/logs/..%2f.env.loopkit'; is 'günlük adı yol olarak kullanılamıyor' 404 "$CODE"

echo '» Yeniden başlatma'
pid_of() { px sh -c "cat $1 2>/dev/null"; }
while read -r name pidfile; do
  before="$(pid_of "$pidfile")"
  api POST "/api/server/services/$name/restart"; is "$name yeniden başlatıldı" 200 "$CODE"
  after="$(pid_of "$pidfile")"
  [[ -n "$after" && "${after// /}" != "${before// /}" ]] && pass "$name yeni süreçle çalışıyor" || fail "$name süreci değişmedi: $before → $after"
done <<'LIST'
postfix /var/spool/postfix/pid/master.pid
dovecot /var/run/dovecot/master.pid
opendkim /run/opendkim/opendkim.pid
named /var/run/named/named.pid
pure-ftpd /var/run/pure-ftpd.pid
LIST
is 'DNS yeniden başlayınca yanıt veriyor' "$IP" "$(dig +short +time=3 @"$IP" gunluk.test A)"
( while [[ ! -f "$WORK/dur" ]]; do site_code gunluk.test; echo; sleep 0.1; done > "$WORK/yoklama" ) & probe=$!
for name in nginx php-fpm; do api POST "/api/server/services/$name/restart"; is "$name yeniden yüklendi" 200 "$CODE"; done
api POST /api/server/services/api/restart; is 'panel API yeniden başlatması kabul edildi' 202 "$CODE"
sleep 4
ok 'panel API geri geldi' until_ok 60 curl -fsS "http://$IP/api/health"
api POST /api/server/services/web/restart; is 'panel arayüzü yeniden başlatması kabul edildi' 202 "$CODE"
sleep 4
ok 'panel arayüzü geri geldi' until_ok 60 curl -fsS "http://$IP/login"
touch "$WORK/dur"; wait "$probe"
is 'bu sırada site hiç kesilmedi' 0 "$(grep -vc '^200$' "$WORK/yoklama" || true)"
note "kesinti yoklaması: $(wc -l < "$WORK/yoklama") istek"
for name in postgres mariadb yok; do api POST "/api/server/services/$name/restart"; is "yeniden başlatılamıyor: $name" 409 "$CODE"; done
must GET /api/audit; has 'yeniden başlatma işlem geçmişinde' 'Servis yeniden başlatıldı' "$BODY"

echo '» Gözetmen'
px sh -c 'kill -9 "$(cat /var/run/named/named.pid)"; kill -9 "$(cat /var/run/dovecot/master.pid)"; kill -9 $(cat /var/spool/postfix/pid/master.pid); pkill -9 pure-ftpd; pkill -9 syslogd'
recovered() { must GET /api/server/health; [[ -z "$(json '[.services[]|select(.running != true)]|.[].name')" ]]; }
is 'çöken DNS panelde görünüyor' false "$(running named)"
ok 'çöken DNS, posta, FTP ve günlük toplayıcı kendiliğinden açıldı' until_ok 150 recovered
has 'müdahale günlüğe yazıldı' named "$(log watchdog)"

echo '» Günlük sınırı'
ok 'büyüyen günlük bölünüyor' px env SITE_LOG_MAX=10 /opt/panel-template/ops/scripts/rotate-logs.sh
px docker exec proxy-server test -f /var/log/nginx/gunluk.test.access.log.1 && pass 'eski günlük saklandı' || fail 'eski günlük saklandı'
site gunluk.test /bolundukten-sonra >/dev/null
seen="$(site_log "$SITE" access)"
has 'yeni ziyaret yeni dosyaya yazılıyor' /bolundukten-sonra "$seen"; has 'eski ziyaret hâlâ görünüyor' /sayfa "$seen"

echo '» Yetki'
must POST "/api/domains/$SITE/customer-account" "{\"username\":\"gunlukcu\",\"email\":\"gunlukcu@example.com\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/m.jar" gunlukcu@example.com "$TEST_PASSWORD"
api_as "$WORK/m.jar" GET "/api/domains/$SITE/logs?type=access"; is 'müşteri kendi sitesinin günlüğünü görüyor' 200 "$CODE"
api_as "$WORK/m.jar" GET "/api/domains/$OTHER/logs?type=access"; is 'müşteri başka sitenin günlüğünü göremiyor' 404 "$CODE"
api_as "$WORK/m.jar" GET /api/server/logs/mail; is 'sunucu günlüğü müşteriye kapalı' 403 "$CODE"
api_as "$WORK/m.jar" POST /api/server/services/nginx/restart; is 'yeniden başlatma müşteriye kapalı' 403 "$CODE"

echo '» Silinen domainin günlüğü'
api DELETE "/api/domains/$OTHER" '{"confirm":"baska.test"}'
api DELETE "/api/domains/$SITE" '{"confirm":"gunluk.test"}'; is 'domain silindi' completed "$(json .cleanup_status)"
new_domain gunluk.test; publish "$DOMAIN_ID"
hasnt 'aynı adla açılan domain eski ziyaretleri görmüyor' /sayfa "$(site_log "$DOMAIN_ID" access)"
