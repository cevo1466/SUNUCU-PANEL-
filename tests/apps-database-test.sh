#!/usr/bin/env bash
# Yanında veritabanı isteyen mağaza uygulamaları gerçek imajlarla: kurulum,
# veritabanının kapalılığı, güncelleme, geri yükleme ve başka sunucuya taşıma.
#
#   sudo IMAGE=clean-panel:test tests/apps-database-test.sh
SUITE=veritabanli
# shellcheck source=tests/apps-panel-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-panel-lib.sh"

start_with_admin
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }
web() { # web <alan adı> <yol> [curl argümanları]
  local host="$1" path="$2"; shift 2
  curl -sS -m 60 --cacert "$WORK/ca.crt" --resolve "$host:443:$IP" "$@" "https://$host$path" 2>&1
}
status() { web "$@" -o /dev/null -w '%{http_code}'; }
install() {
  local begin=$SECONDS
  new_domain "$1.test"; publish "$DOMAIN_ID"; certify "$DOMAIN_ID" "$1.test"
  must POST "/api/store/$1/install" "{\"name\":\"$1\",\"domain_id\":$DOMAIN_ID}"; APP="$(json .id)" SECRET="$(json '.secret.value // ""')"
  expect "$1 yayında" live "$APP"; note "$1 kurulum süresi: $((SECONDS - begin)) sn"
}
opens() { [[ "$(status "$1" "$2")" == 200 ]]; }
db() { apps_docker ps -q --filter "label=studio-panel.app=$1" --filter 'label=studio-panel.service=db'; }
db_password() { apps_docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$(db "$1")" | sed -n "s/^$2=//p"; }
sealed() { # sealed <ad> <parola>: parola panele, günlüğe ve yedek listesine düşmez
  local text; api GET "/api/apps/$APP"; text="$BODY"; api GET "/api/apps/$APP/releases/$RELEASE/logs"; text+="$BODY"
  must POST "/api/apps/$APP/backups"; BACKUP="$(json .id)"; text+="$BODY"; api GET "/api/apps/$APP/backups"; text+="$BODY"
  [[ ${#2} -ge 20 && "$text" != *"$2"* ]] && pass "$1 veritabanı parolası panele gelmiyor" || fail "$1 veritabanı parolası sızıyor"
  is "$1 veritabanı sunucuda port açmıyor" '' "$(apps_docker port "$(db "$1")")"
}

echo '» Nextcloud'
install nextcloud; NC="$APP" AUTH="admin:$SECRET"
me() { status nextcloud.test '/ocs/v2.php/cloud/user?format=json' -u "$1" -H 'OCS-APIRequest: true'; }
dav() { local file="$1"; shift; web nextcloud.test "/remote.php/dav/files/admin/$file" -u "$AUTH" "$@"; }
is 'üretilen parolayla giriliyor' 200 "$(me "$AUTH")"; is 'yanlış parola giremiyor' 401 "$(me admin:yanlis)"
is 'veritabanı MariaDB' '"mysql"' "$(apps_docker exec -u www-data "$(apps_docker ps -q --filter name=^sp-nextcloud-)" php occ config:system:get dbtype --output=json 2>&1 | tail -1)"
is 'dosya yüklendi' 201 "$(printf bir | dav not.txt -T - -o /dev/null -w '%{http_code}')"
sealed nextcloud "$(db_password nextcloud MARIADB_PASSWORD)"
is 'yedekten sonra açık' 200 "$(until_ok 90 opens nextcloud.test /status.php; me "$AUTH")"
printf iki | dav not.txt -T - >/dev/null; printf uc | dav sonra.txt -T - >/dev/null
must POST "/api/apps/$NC/deploy"; expect 'nextcloud güncellendi' live "$NC"
is 'güncellemeden sonra dosya duruyor' iki "$(dav not.txt)"; is 'tek veritabanı çalışıyor' 1 "$(db nextcloud | wc -l)"
is 'önceki sürüm geri dönüş için duruyor' 4 "$(apps_docker ps -aq --filter label=studio-panel.app=nextcloud | wc -l)"
must POST "/api/apps/$NC/backups/$BACKUP/restore"; expect 'nextcloud yedeği yüklendi' live "$NC"
is 'dosya yedekteki hâline döndü' bir "$(dav not.txt)"; is 'yedekten sonraki dosya yok' 404 "$(dav sonra.txt -o /dev/null -w '%{http_code}')"
is 'veritabanı da yedekteki hâlinde' 200 "$(me "$AUTH")"
note "boşta bellek: $(apps_docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | sed 's/ \/.*//' | paste -sd,)"
api DELETE "/api/apps/$NC" '{"confirm":"nextcloud","delete_data":true}'; is 'nextcloud verisiyle kaldırıldı' 200 "$CODE"
is 'nextcloud verisi kalmadı' '' "$(apps_docker volume ls -q | grep nextcloud; apps_docker ps -aq --filter label=studio-panel.app=nextcloud)"

echo '» Ghost'
install ghost; GHOST="$APP"
ghost() { web ghost.test "$@" -H 'Origin: https://ghost.test' -H 'Content-Type: application/json' -b "$WORK/ghost.jar" -c "$WORK/ghost.jar"; }
is 'yönetici hesabı oluşturuldu' 201 "$(ghost /ghost/api/admin/authentication/setup/ -o /dev/null -w '%{http_code}' -d "{\"setup\":[{\"name\":\"Deneme\",\"email\":\"yonetici@example.com\",\"password\":\"$PW\",\"blogTitle\":\"Deneme Yayini\"}]}")"
session() { ghost /ghost/api/admin/session/ -o /dev/null -w '%{http_code}' -d "{\"username\":\"yonetici@example.com\",\"password\":\"$1\"}"; }
is 'yönetici girişi' 201 "$(session "$PW")"; is 'yanlış parola giremiyor' 422 "$(session yanlis-parola)"
has 'yayın adı ana sayfada' 'Deneme Yayini' "$(web ghost.test /)"
sealed ghost "$(db_password ghost MYSQL_PASSWORD)"; until_ok 90 opens ghost.test /
must POST "/api/apps/$GHOST/deploy"; expect 'ghost güncellendi' live "$GHOST"; has 'güncellemeden sonra yayın duruyor' 'Deneme Yayini' "$(web ghost.test /)"

echo '» Başka sunucuda açma'
api POST "/api/backups/apps/$GHOST"; is 'panel arşivine alındı' 201 "$CODE"; ARCHIVE="$(json .name)"
OLD="$(db_password ghost MYSQL_PASSWORD)"
# Başka sunucuya taşıma: arşiv dışarı alınır, delete_data:true yerel arşivi ve tüm veriyi siler, sonra arşiv geri konur.
px cp -a /var/www/vhosts/studio-panel/ops/backups/_app-ghost /tmp/_app-ghost
api DELETE "/api/apps/$GHOST" '{"confirm":"ghost","delete_data":true}'; is 'ghost kaldırıldı' 200 "$CODE"
px cp -a /tmp/_app-ghost/. /var/www/vhosts/studio-panel/ops/backups/_app-ghost/
must POST /api/backups/apps/recover "{\"app\":\"ghost\",\"name\":\"$ARCHIVE\"}"; GHOST="$(json .id)"; expect 'ghost arşivden açıldı' live "$GHOST"
has 'yayın arşivden geldi' 'Deneme Yayini' "$(web ghost.test /)"; is 'yönetici eski parolasıyla giriyor' 201 "$(session "$PW")"
is 'veritabanı kendi parolasıyla açıldı' "$OLD" "$(db_password ghost MYSQL_PASSWORD)"
