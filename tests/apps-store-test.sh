#!/usr/bin/env bash
# Uygulama mağazası, panel üzerinden: WordPress (klasik site), sonra istek
# üzerine kurulan Uptime Kuma ve n8n. Kurulum, güncelleme, bozuk sürüm, yedek,
# geri yükleme ve kaldırma gerçek imajlarla denenir.
#
#   sudo IMAGE=clean-panel:test tests/apps-store-test.sh
SUITE=magaza
# shellcheck source=tests/apps-panel-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-panel-lib.sh"

start_with_admin
as() { request "$WORK/m.jar" "$@"; }
my() { px mariadb -uroot -N -e "$1"; }

echo '» WordPress: klasik site, modül kapalı'
new_domain wp.test; WP=$DOMAIN_ID; publish "$WP"; certify "$WP" wp.test
new_domain dolu.test; FULL=$DOMAIN_ID; put_file "$FULL" public/index.html dolu-site; publish "$FULL"
new_domain geri.test; UNDO=$DOMAIN_ID; put_file "$UNDO" not.txt kalsin
must POST "/api/domains/$WP/customer-account" "{\"username\":\"musteri\",\"email\":\"musteri@example.com\",\"password\":\"$PW\"}"
as POST /api/auth/login "{\"email\":\"musteri@example.com\",\"password\":\"$PW\"}"
FORM='{"title":"Örnek Site","admin_user":"yonetici","admin_email":"yonetici@example.com"}'
as POST "/api/domains/$FULL/wordpress" "$FORM"; is 'müşteri başkasının alan adına kuramıyor' 404 "$CODE"
api POST "/api/domains/$FULL/wordpress" "$FORM"; is 'dolu siteye kurulmuyor' 409 "$CODE"; is 'dolu site değişmedi' dolu-site "$(site dolu.test)"
begin=$SECONDS
as POST "/api/domains/$WP/wordpress" "$FORM"; is 'müşteri kendi alan adına WordPress kurdu' 201 "$CODE"; [[ "$CODE" == 201 ]] || note "$BODY"
note "WordPress kurulum süresi: $((SECONDS - begin)) sn"
WP_PW="$(json .admin_password)"
has 'site açılıyor' 'Örnek Site' "$(https wp.test)"
wp_login() { curl -sS -m 30 -o /dev/null -w '%{redirect_url}' --cacert "$WORK/ca.crt" --resolve "wp.test:443:$IP" -b 'wordpress_test_cookie=WP%20Cookie%20check' --data-urlencode "log=yonetici" --data-urlencode "pwd=$1" -d 'testcookie=1' https://wp.test/wp-login.php; }
has 'yönetici girişi çalışıyor' /wp-admin/ "$(wp_login "$WP_PW")"; is 'yanlış parola giremiyor' '' "$(wp_login yanlis)"
is 'veritabanı panelde görünüyor' 1 "$(must GET "/api/domains/$WP/databases"; jq '[.. | objects | select(.db_name? // "" | test("_wp"))] | length' <<< "$BODY")"
is 'WordPress kendi yetkisiz kullanıcısıyla çalışıyor' "$((20000 + WP))" "$(px stat -c %u /var/www/vhosts/wp.test/public/wp-config.php)"
as POST "/api/domains/$WP/wordpress" "$FORM"; is 'ikinci kurulum reddediliyor' 409 "$CODE"

before="$(my 'SHOW DATABASES' | wc -l)"
files="$(px ls /var/www/vhosts/geri.test | sort | xargs)"
px sh -c 'echo "bozuk ayar" > /etc/nginx/conf.d/bozuk.conf'; api POST "/api/domains/$UNDO/wordpress" "$FORM"; px rm /etc/nginx/conf.d/bozuk.conf
[[ "$CODE" == 5* ]] && pass 'yarıda kalan kurulum hata veriyor' || fail "yarıda kalan kurulum: $CODE $BODY"; note "$(json .error)"
is 'yarıda kalan kurulum geri alındı' "$files" "$(px ls /var/www/vhosts/geri.test | sort | xargs)"
is 'site klasörü boş' '' "$(px ls -A /var/www/vhosts/geri.test/public)"
is 'boş veritabanı bırakmadı' "$before" "$(my 'SHOW DATABASES' | wc -l)"
api POST "/api/domains/$UNDO/wordpress" "$FORM"; is 'geri alınan alan adına yeniden kurulabiliyor' 201 "$CODE"

echo '» Mağaza kendiliğinden bir şey kurmuyor'
as GET /api/store; is 'müşteri sunucu uygulamalarını göremiyor' 403 "$CODE"
new_domain izle.test; WATCH=$DOMAIN_ID; put_file "$WATCH" public/index.html eski-site; publish "$WATCH"
new_domain akis.test; FLOW=$DOMAIN_ID; publish "$FLOW"; certify "$FLOW" akis.test
api POST /api/store/n8n/install "{\"name\":\"n8n\",\"domain_id\":$FLOW}"; is 'modül kapalıyken kurulmuyor' 409 "$CODE"
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }
must GET /api/store; is 'mağazada hiçbiri kurulu değil' 'true 0' "$(json '"\(.module_enabled) \([.apps[].installed[]]|length)"')"
is 'hiçbir uygulama indirilmedi veya açılmadı' '0 0' "$(apps_docker images -q | wc -l) $(apps_docker ps -aq | wc -l)"

echo '» Uptime Kuma'
api POST /api/store/uptime-kuma/install "{\"name\":\"izleme\",\"domain_id\":$WATCH}"; is 'SSL olmadan kurulmuyor' 409 "$CODE"
certify "$WATCH" izle.test
must POST /api/store/uptime-kuma/install "{\"name\":\"izleme\",\"domain_id\":$WATCH}"; KUMA="$(json .id)"
begin=$SECONDS; expect 'Uptime Kuma yayında' live "$KUMA"; note "Uptime Kuma kurulum süresi: $((SECONDS - begin)) sn"
kuma() { curl -sSL -m 20 --cacert "$WORK/ca.crt" --resolve "izle.test:443:$IP" "https://izle.test${1:-/}" 2>&1; }
kuma_ready() { [[ "$(kuma)" == *"Uptime Kuma"* ]]; }
running() { apps_docker ps --filter "name=sp-$1-" --format '{{.Names}}'; }
memory() { apps_docker stats --no-stream --format '{{.MemUsage}}' "$(running "$1")"; }
has 'arayüz alan adında açılıyor' 'Uptime Kuma' "$(kuma)"; note "ilk ekran: $(kuma /api/entry-page)"
has 'canlı bağlantı (socket.io) çalışıyor' '"sid"' "$(kuma '/socket.io/?EIO=4&transport=polling')"
sleep 20; note "Uptime Kuma boşta bellek: $(memory izleme)"
mark() { apps_docker exec "$(running izleme)" sh -c "echo $1 > /app/data/isaret"; }
marked() { apps_docker exec "$(running izleme)" cat /app/data/isaret 2>&1; }
mark ilk
must POST "/api/apps/$KUMA/backups"; BACKUP="$(json .id)"; note "yedek boyutu: $(json .size_bytes) bayt"
until_ok 60 kuma_ready && pass 'yedekten sonra uygulama yeniden açık' || fail 'yedekten sonra uygulama yeniden açık'
mark ikinci
must POST "/api/apps/$KUMA/deploy"; expect 'güncelleme tamamlandı' live "$KUMA"; UPDATED="$RELEASE"; is 'güncelleme veriyi taşıdı' ikinci "$(marked)"
must PUT "/api/apps/$KUMA" '{"memory_mb":64,"cpus":1}'; must POST "/api/apps/$KUMA/deploy"
expect 'açılamayan sürüm yayına alınmadı' failed "$KUMA"; note "gerekçe: $ERROR"
is 'önceki sürüm kendi verisiyle açık' ikinci "$(marked)"; has 'önceki sürüm yanıt veriyor' 'Uptime Kuma' "$(until_ok 60 kuma_ready; kuma)"
must PUT "/api/apps/$KUMA" '{"memory_mb":384,"cpus":1}'
must POST "/api/apps/$KUMA/backups/$BACKUP/restore"; expect 'yedekten geri yükleme tamamlandı' live "$KUMA"; is 'yedekteki veri geldi' ilk "$(marked)"
must POST "/api/apps/$KUMA/rollback" "{\"release_id\":$UPDATED}"; expect 'geri yüklemeden vazgeçilebiliyor' live "$KUMA"; is 'geri yükleme öncesi veri duruyor' ikinci "$(marked)"
file="$(find /var/lib/sp-apps/agent/backups/izleme -name "$BACKUP.tar.gz")"; printf bozuk >> "$file"
must POST "/api/apps/$KUMA/backups/$BACKUP/restore"; expect 'bozulmuş yedek reddediliyor' failed "$KUMA"; has 'nedeni yazıyor' bozulmuş "$ERROR"
is 'uygulama çalışmaya devam ediyor' ikinci "$(marked)"
api POST "/api/apps/$KUMA/webhook"; is 'mağaza uygulamasında GitHub bildirimi yok' 409 "$CODE"

echo '» n8n'
must POST /api/store/n8n/install "{\"name\":\"n8n\",\"domain_id\":$FLOW}"; N8N="$(json .id)"
begin=$SECONDS; expect 'n8n yayında' live "$N8N"; note "n8n kurulum süresi: $((SECONDS - begin)) sn"
has 'n8n arayüzü açılıyor' n8n "$(https akis.test)"; has 'n8n kendi adresini biliyor' https://akis.test/ "$(https akis.test /rest/settings)"
sleep 20; note "n8n boşta bellek: $(memory n8n)"
key() { apps_docker exec "$(running n8n)" sh -c 'cat /home/node/.n8n/config' | jq -r .encryptionKey; }
KEY="$(key)"; [[ ${#KEY} -ge 20 ]] && pass 'şifreleme anahtarı veri klasöründe' || fail "şifreleme anahtarı: '$KEY'"
api DELETE "/api/apps/$N8N" '{"confirm":"n8n"}'; is 'n8n kaldırıldı' 200 "$CODE"
is 'kaldırılan uygulama kaynak kullanmıyor' '' "$(running n8n)"
must POST /api/store/n8n/install "{\"name\":\"n8n\",\"domain_id\":$FLOW}"; N8N="$(json .id)"; expect 'n8n yeniden kuruldu' live "$N8N"
must GET "/api/apps/$N8N/backups"; LAST="$(json '.backups[0].id')"
must POST "/api/apps/$N8N/backups/$LAST/restore"; expect 'silinen n8n son yedeğinden döndü' live "$N8N"; is 'şifreleme anahtarı da geri geldi' "$KEY" "$(key)"

echo '» Verisiyle birlikte kaldırma'
api DELETE "/api/apps/$KUMA" '{"confirm":"izleme","delete_data":true}'; is 'Uptime Kuma verisiyle silindi' 200 "$CODE"
is 'veri alanı ve yedek kalmadı' '0 0' "$(apps_docker volume ls -q | grep -c izleme) $(find /var/lib/sp-apps/agent/backups -path '*izleme*' | wc -l)"
is 'alan adı kendi dosyalarına döndü' eski-site "$(https izle.test)"
module disable >/dev/null 2>&1; has 'modül kapanınca WordPress çalışıyor' 'Örnek Site' "$(https wp.test)"
