#!/usr/bin/env bash
# Kota ölçümü, uyarı seviyeleri, aylık trafik ve trafik politikası.
# Çekirdeğin uyguladığı sınır ayrı sınanır: tests/quota-kernel-test.sh
source "$(dirname "$0")/lib.sh"
start_panel

pg() { px su - "$PANEL_USER" -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -qtAc \"$1\""; }
plan() { jq -nc --arg n "$1" --argjson o "${2:-{\}}" '{name:$n,max_domains:null,disk_mb:null,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null} + $o'; }
customer() { must POST /api/customers "{\"username\":\"$1\",\"email\":\"$1@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":${2:-null}${3:+,\"role\":\"$3\"}}"; json .id; }

must POST /api/plans "$(plan Kota '{"disk_mb":20,"max_inodes":100000,"traffic_gb":1}')"; PLAN="$(json .plan.id)"
is 'eski istemcinin paketi yalnız uyarır' warn "$(json .plan.traffic_policy)"
api POST /api/plans "$(plan Hatali '{"traffic_policy":"sil"}')"; is 'bilinmeyen politika reddediliyor' 400 "$CODE"
customer ali "$PLAN" >/dev/null; ALI="$(json .id)"; customer veli "$PLAN" >/dev/null; VELI="$(json .id)"
new_domain ali.test; A=$DOMAIN_ID; new_domain ali2.test; A2=$DOMAIN_ID; new_domain veli.test; V=$DOMAIN_ID
for d in $A $A2 $V; do put_file "$d" public/index.html "<p>merhaba</p>"; publish "$d"; done
must POST "/api/customers/$ALI/domains" "{\"domain_id\":$A}"; must POST "/api/customers/$ALI/domains" "{\"domain_id\":$A2}"
must POST "/api/customers/$VELI/domains" "{\"domain_id\":$V}"
AJ="$WORK/ali.jar"; login "$AJ" ali@example.com "$TEST_PASSWORD"; VJ="$WORK/veli.jar"; login "$VJ" veli@example.com "$TEST_PASSWORD"

echo '» Bölümler ayrı ölçülüyor, hiçbiri iki kez sayılmıyor'
usage() { must GET "/api/customers/$1/usage?refresh=1"; }
usage "$ALI"; WEB0="$(json .parts.web)"; INODES0="$(json .inodes.used)"
as_site() { px chown "$(px stat -c %u:%g /var/www/vhosts/ali.test/public)" "$1"; }
px sh -c 'dd if=/dev/urandom of=/var/www/vhosts/ali.test/public/dosya.bin bs=1M count=6 2>/dev/null; ln /var/www/vhosts/ali.test/public/dosya.bin /var/www/vhosts/ali.test/public/ayni.bin; ln -s /usr /var/www/vhosts/ali.test/public/disari'
as_site /var/www/vhosts/ali.test/public/dosya.bin
must POST "/api/domains/$A/mail" "{\"localPart\":\"bilgi\",\"password\":\"$TEST_PASSWORD\"}"
px sh -c 'mkdir -p /var/www/vhosts/ali.test/mail/bilgi/cur; dd if=/dev/urandom of=/var/www/vhosts/ali.test/mail/bilgi/cur/1 bs=1M count=3 2>/dev/null; chown -R 1001:1001 /var/www/vhosts/ali.test/mail'
must POST "/api/domains/$A/ftp" '{"username":"aliftp"}'; must POST "/api/domains/$A/databases" '{"engine":"mysql","dbName":"alidb","dbUser":"alidb"}'
usage "$ALI"
in_mb() { awk -v a="$2" -v b="$1" 'BEGIN { d = (a - b) / 1048576; print d }'; }
near() { awk -v v="$2" -v w="$3" 'BEGIN { exit !(v > w - 0.3 && v < w + 0.3) }' && pass "$1" || fail "$1 — beklenen ~$3 MB, gelen $2 MB"; }
near 'site alanına 6 MB eklendi (sabit bağ bir kez, dışarı giden bağ hiç)' "$(in_mb "$WEB0" "$(json .parts.web)")" 6
near 'posta kutusu ayrı ölçülüyor' "$(in_mb 0 "$(json .parts.mail)")" 3
near 'FTP klasörü site alanının içinde ayrıca gösteriliyor' "$(in_mb 0 "$(json .parts.ftp)")" 6
is 'disk, sayılan bölümlerin toplamı' true "$(json '(.disk.bytes) == (.parts.web + .parts.mail + .parts.mysql + .parts.postgres + .parts.apps + .parts.volumes)')"
is 'ölçüm eksiksiz' true "$(json .disk.complete)"
is 'günlük ve yedek ölçülüyor ama pakete sayılmıyor' 'number number' "$(json '"\(.parts.logs|type) \(.parts.backups|type)"')"
is 'dosya sayısı arttı' true "$(json ".inodes.used > $INODES0")"
is 'kota açık olmayan diskte sınırın uygulanmadığı yazıyor' 'false false' "$(json '"\(.disk.enforced) \(.inodes.enforced)"')"
is 'geçmişe bugünün satırı yazıldı' 1 "$(json '.history|length')"
api GET /api/quota; is 'yönetici nedenini görüyor' true "$(json '.status.project != "enforced" and .status.reason != null')"
note "dosya sistemi: $(json '.status|"\(.fs) \(.reason)"')"

echo '» Uyarı seviyeleri'
levels() { pg "SELECT COALESCE(quota_levels->>'disk','ok') FROM users WHERE id=$1"; }
change() { must PUT "/api/plans/$PLAN" "$(plan Kota "$1")"; sleep 4; }
change '{"disk_mb":11,"traffic_gb":1}'; is '%80 üstünde uyarı' warning "$(levels "$ALI")"
change '{"disk_mb":10,"traffic_gb":1}'; is '%90 üstünde kritik' critical "$(levels "$ALI")"
change '{"disk_mb":9,"traffic_gb":1}'; is '%100 dolu' full "$(levels "$ALI")"
api_as "$AJ" GET /api/account/usage; is 'müşteri kendi durumunu görüyor' full "$(json .disk.level)"
head -c 1M /dev/urandom > "$WORK/ek.bin"
request "$AJ" POST "/api/domains/$A/files/upload" -F path=public -F "file=@$WORK/ek.bin"; is 'dolu hesaba yükleme reddediliyor' 409 "$CODE"
is 'dolu hesabın sitesi çalışıyor' 200 "$(site_code ali.test)"; is 'dolu hesabın dosyası silinmedi' 6291456 "$(px stat -c %s /var/www/vhosts/ali.test/public/dosya.bin)"
is 'diğer müşteri etkilenmedi' ok "$(levels "$VELI")"
change '{"disk_mb":100,"traffic_gb":1}'; is 'paket yükselince seviye düşüyor' ok "$(levels "$ALI")"

echo '» Aylık trafik'
traffic() { must GET "/api/customers/$ALI/usage"; json '.traffic.bytes'; }
sleep 21; T0="$(traffic)"
for _ in 1 2 3; do site ali.test /dosya.bin > /dev/null; done
sleep 21; T1="$(traffic)"; near 'gönderilen 18 MB sayıldı' "$(in_mb "$T0" "$T1")" 18
px curl -s -o /dev/null -A StudioPanel-Kontrol -H 'Host: ali.test' http://172.19.0.2/dosya.bin
sleep 21; T2="$(traffic)"; is 'aynı satırlar ikinci kez sayılmıyor, panelin kendi denetimi sayılmıyor' "$T1" "$T2"
site ali.test /dosya.bin > /dev/null
px env SITE_LOG_MAX=1 /opt/panel-template/ops/scripts/rotate-logs.sh
site ali.test /dosya.bin > /dev/null
sleep 21; T3="$(traffic)"; near 'günlük dönerken de iki istek sayıldı' "$(in_mb "$T2" "$T3")" 12
curl -s -o /dev/null -m 30 -u 'a b [c:x' -H 'Host: ali.test' "http://$IP/dosya.bin"
sleep 21; T4="$(traffic)"; near 'kullanıcı adındaki boşluk isteği sayımdan kaçırmıyor' "$(in_mb "$T3" "$T4")" 6
# Nginx bozuk istek satırını olduğu gibi yazar; içindeki sayı trafik sayılmamalı.
line="203.0.113.7 - - [$(LC_ALL=C date -u '+%d/%b/%Y:%H:%M:%S +0000')] \"GET / a b 99999999999999999999999999 c\" 400 150 \"-\" \"-\""
docker exec -i "$NAME" docker exec -i proxy-server sh -c 'cat >> /var/log/nginx/ali.test.access.log' <<< "$line"
sleep 21; T5="$(traffic)"; is 'sahte satır trafiği şişirmiyor' 150 "$((T5 - T4))"
must GET "/api/customers/$ALI/usage"; is 'aylık liste ve istek sayısı var' "$(date +%Y-%m) true" "$(json '.months[0]|"\(.month) \(.requests >= 5)"')"

echo '» Trafik politikası'
MONTH="$(date +%Y-%m)"
pg "UPDATE domain_traffic SET bytes = 2147483648 WHERE domain_name='ali.test' AND month='$MONTH'"
change '{"disk_mb":100,"traffic_gb":1}'; is 'yalnız uyar: site açık kalıyor' 200 "$(site_code ali.test)"
change '{"disk_mb":100,"traffic_gb":1,"traffic_policy":"pause"}'
is 'durdur: hesabın bütün siteleri 503' '503 503' "$(site_code ali.test) $(site_code ali2.test)"; is 'diğer müşterinin sitesi açık' 200 "$(site_code veli.test)"
api_as "$AJ" POST "/api/domains/$A/publish/resume"; is 'müşteri sınırı aşıp siteyi açamıyor' 409 "$CODE"
api_as "$AJ" GET /api/account/usage; is 'müşteri nedenini görüyor' 'true pause' "$(json '.traffic|"\(.paused) \(.policy)"')"
change '{"disk_mb":100,"traffic_gb":10,"traffic_policy":"pause"}'; is 'paket yükselince kendiliğinden açılıyor' '200 200' "$(site_code ali.test) $(site_code ali2.test)"
api_as "$VJ" POST "/api/domains/$V/publish/pause"; pg "UPDATE domain_traffic SET bytes = 0 WHERE domain_name='ali.test'"
change '{"disk_mb":100,"traffic_gb":5,"traffic_policy":"pause"}'; is 'kullanıcının kendi durdurduğu site açılmıyor' 503 "$(site_code veli.test)"
site ali2.test / >/dev/null; sleep 21; traffic >/dev/null
must DELETE "/api/domains/$A2" '{"confirm":"ali2.test"}'
is 'silinen domainin trafiği hesabında kalıyor' 1 "$(pg "SELECT COUNT(*) FROM domain_traffic WHERE domain_name='ali2.test'")"

echo '» Bayi: sınır müşterileriyle ortak'
must POST /api/plans "$(plan Bayi '{"disk_mb":5}')"; RP="$(json .plan.id)"
customer bayi "$RP" reseller >/dev/null; R="$(json .id)"; RJ="$WORK/bayi.jar"; login "$RJ" bayi@example.com "$TEST_PASSWORD"
new_domain bayim.test; B=$DOMAIN_ID; must POST "/api/customers/$R/domains" "{\"domain_id\":$B}"
api_as "$RJ" POST /api/customers "{\"username\":\"alt\",\"email\":\"alt@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":null}"; ALT="$(json .id)"
api_as "$RJ" POST "/api/customers/$ALT/domains" "{\"domain_id\":$B}"; is 'bayi domaini müşterisine verdi' 200 "$CODE"
LJ="$WORK/alt.jar"; login "$LJ" alt@example.com "$TEST_PASSWORD"
head -c 3M /dev/urandom > "$WORK/uc.bin"
request "$LJ" POST "/api/domains/$B/files/upload" -F path=public -F "file=@$WORK/uc.bin"; is 'bayinin sınırı içinde yükleniyor' 201 "$CODE"
cp "$WORK/uc.bin" "$WORK/uc2.bin"
request "$LJ" POST "/api/domains/$B/files/upload" -F path=public -F "file=@$WORK/uc2.bin"; is 'paketsiz müşteri de bayinin sınırını aşamıyor' 409 "$CODE"
api_as "$RJ" GET '/api/account/usage?refresh=1'; api_as "$RJ" GET "/api/customers/$ALT/usage?refresh=1"; is 'bayi kendi müşterisini görüyor' 200 "$CODE"
api_as "$RJ" GET /api/account/usage; is 'bayi toplamı müşterisini içeriyor' 'true 1' "$(json '"\(.group.bytes > 3000000) \(.group.customers)"')"
api_as "$RJ" GET "/api/customers/$ALI/usage"; is 'bayi başkasının müşterisini göremiyor' 404 "$CODE"
api_as "$AJ" GET "/api/customers/$VELI/usage"; is 'müşteri başka hesabı göremiyor' 403 "$CODE"
api_as "$AJ" GET /api/quota; is 'müşteri sunucu kota durumunu göremiyor' 403 "$CODE"
