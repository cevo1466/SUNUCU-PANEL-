#!/usr/bin/env bash
# Regresyon testlerinin ortak parçası: boş bir panel konteyneri açar ve panele
# bir kullanıcı gibi DIŞARIDAN (Nginx, DNS, FTP, SMTP/IMAP) bağlanır.
#
# Yalnız sahte veri kullanır; boş bir test makinesi ister. Alan adları RFC 6761
# ile ayrılmış .test altındadır, hiçbir gerçek DNS kaydına dokunulmaz.
set -Euo pipefail

IMAGE="${IMAGE:-clean-panel:test}"
NAME="${NAME:-panel-regression}"
NET="${NET:-sp-regression}"
SUBNET="${SUBNET:-172.30.0.0/24}"
IP="${IP:-172.30.0.10}"
# Testin yardımcı konteynerleri aynı ağdadır; paketler ayrı ağlarda aynı anda çalışabilir.
LAN="${IP%.*}"
PANEL=/var/www/vhosts/studio-panel
PANEL_USER=panelops
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD='Ci-only-Admin-2026'
TEST_PASSWORD='Ci-only-Pass-2026'
SUITE="$(basename "${0%.sh}")"
WORK="$(mktemp -d)"
RESULTS="${RESULTS:-$WORK/results.tsv}"
DATA="$WORK/panel"
JAR="$WORK/admin.jar"
PASS=0 FAIL=0
: >> "$RESULTS"

finish() {
  local status=$?
  if (( FAIL > 0 || status != 0 )); then
    echo '--- panel günlüğü'
    docker logs --tail 60 "$NAME" 2>&1 || true
    docker exec "$NAME" sh -c "tail -n 40 $PANEL/ops/api.log" 2>&1 || true
    echo '--- posta günlüğü'
    docker exec -u 0 "$NAME" sh -c 'f="$(find /var/log /var/lib/panel-state -name system.log 2>/dev/null | head -1)"; grep -aE "fatal|panic|warning|error|reload|terminat" "$f" | grep -aE "postfix|dovecot|opendkim" | tail -n 60' 2>&1 || true
  fi
  docker rm -f "$NAME" "$NAME-pebble" "$NAME-s3" "$NAME-ns1" "$NAME-ns2" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  sudo rm -rf "$WORK"
  printf '\n%s: %d geçti, %d kaldı\n' "$SUITE" "$PASS" "$FAIL"
  if (( status != 0 )); then exit "$status"; fi
  (( FAIL == 0 )) || exit 1
}
trap finish EXIT

die() { printf '✗ DURDU: %s\n' "$*" >&2; exit 2; }
pass() { PASS=$((PASS + 1)); printf '✓ %s\n' "$*"; printf '%s\tgecti\t%s\n' "$SUITE" "$*" >> "$RESULTS"; }
fail() { FAIL=$((FAIL + 1)); printf '✗ %s\n' "$*" >&2; printf '%s\tkaldi\t%s\n' "$SUITE" "$*" >> "$RESULTS"; }
note() { printf '  %s\n' "$*"; printf '%s\tolcum\t%s\n' "$SUITE" "$*" >> "$RESULTS"; }
# ok <açıklama> <komut...>: komut başarılı olmalı
ok() { local what="$1" out; shift; if out="$("$@" 2>&1)"; then pass "$what"; else fail "$what${out:+ — $(tail -c 500 <<<"$out" | tr '\n' ' ')}"; fi; }
# is <açıklama> <beklenen> <gelen>
is() { if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1 — beklenen '$2', gelen '${3:0:300}'"; fi; }
# has <açıklama> <aranan> <metin>
has() { if [[ "$3" == *"$2"* ]]; then pass "$1"; else fail "$1 — '$2' yok: '${3:0:300}'"; fi; }
hasnt() { if [[ "$3" != *"$2"* ]]; then pass "$1"; else fail "$1 — '$2' bulunmamalıydı"; fi; }
# until_ok <saniye> <komut...>
until_ok() { local end=$((SECONDS + $1)); shift; until "$@" >/dev/null 2>&1; do (( SECONDS < end )) || return 1; sleep 1; done; }

px() { docker exec "$NAME" "$@"; }

panel_ready() { px test -f "$PANEL/ops/run/.installer-ready" && px curl -fsS http://127.0.0.1:3001/api/health && px curl -fsS http://127.0.0.1:3000/login; }

run_container() {
  docker run -d --name "$NAME" --privileged --init --cpus=2 --memory=4g \
    --network "$NET" --ip "$IP" --env-file "$WORK/panel.env" "${PANEL_RUN_ARGS[@]}" \
    -v "$DATA/docker:/var/lib/docker" \
    -v "$DATA/vhosts:/var/www/vhosts" \
    -v "$DATA/state:/var/lib/panel-state" \
    "$IMAGE" >/dev/null || die 'konteyner başlatılamadı'
  until_ok 360 panel_ready || die 'panel açılmadı'
}

PANEL_RUN_ARGS=()
start_panel() {
  cat > "$WORK/panel.env" <<ENV
PANEL_DISPLAY_NAME=Deneme Paneli
PANEL_CONTAINER_NAME=$NAME
PANEL_SHELL_USER=panelops
PANEL_HOSTNAME=panel.invalid
MAIL_HOSTNAME=mail.panel.invalid
PANEL_DOMAIN_PENDING=1
DNS_PRIMARY_NS=ns1.panel.invalid
DNS_SECONDARY_NS=
DNS_HOSTMASTER_EMAIL=hostmaster@example.com
SERVER_PUBLIC_IP=$IP
PANEL_OWNER_EMAIL=$ADMIN_EMAIL
STUDIO_PG_USER=studio
STUDIO_PG_PASSWORD=ci-only-pg-password
STUDIO_PG_DATABASE=studio_panel
MYSQL_ADMIN_USER=panel_admin
MYSQL_ADMIN_PASSWORD=ci-only-mysql-password
DATABASE_URL=postgres://studio:ci-only-pg-password@127.0.0.1:5433/studio_panel
SESSION_SECRET=ci-only-session-secret-long-enough-123456
ENV
  docker network create --subnet "$SUBNET" "$NET" >/dev/null || die 'test ağı kurulamadı'
  first_boot
}

# Boş verilerle ilk açılış: yöneticiyi oluşturur ve giriş yapar.
first_boot() {
  # install.sh gibi root açar: OpenDKIM, başka kullanıcının yazabildiği bir
  # yoldaki anahtarı güvensiz sayıp iletiyi geri çevirir.
  sudo install -d -o root -g root "$DATA" "$DATA"/{docker,vhosts,state}
  run_container
  printf '%s\n' "$ADMIN_PASSWORD" | docker exec -i -w "$PANEL" "$NAME" \
    node ops/scripts/seed-admin.mjs "$ADMIN_EMAIL" ci-admin >/dev/null || die 'yönetici açılamadı'
  login "$JAR" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
  [[ "$CODE" == 200 ]] || die "yönetici girişi: $CODE $BODY"
}

# Sunucu bütün verisiyle kaybolur, yerine boş bir panel kurulur.
replace_server() {
  docker stop -t 60 "$NAME" >/dev/null
  docker rm "$NAME" >/dev/null
  sudo rm -rf "$DATA"
  first_boot
}

# Başka bir sunucuya taşınma: eski panelden yalnız yedek klasörü gelir.
move_to_new_server() {
  local backups="$DATA/vhosts/studio-panel/ops/backups"
  sudo rm -rf "$WORK/tasinan"
  sudo cp -a "$backups" "$WORK/tasinan"
  replace_server
  sudo cp -a "$WORK/tasinan/." "$backups/"
}

# Konteyneri silip aynı verilerle yeniden kurar (güncellemede olan da budur).
recreate_panel() {
  docker stop -t 60 "$NAME" >/dev/null
  docker rm "$NAME" >/dev/null
  px_ready_marker="$DATA/vhosts/studio-panel/ops/run/.installer-ready"
  sudo rm -f "$px_ready_marker"
  run_container
}

CODE='' BODY=''
# request <çerez dosyası> <METOT> <yol> [curl argümanları]: CODE ve BODY'yi doldurur
request() {
  local jar="$1" method="$2" path="$3" out
  shift 3
  out="$(curl -sS -m 180 -X "$method" -b "$jar" -c "$jar" -w $'\n%{http_code}' "$@" "http://$IP$path" 2>&1)"
  CODE="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
}
# api <METOT> <yol> [json]: yönetici olarak; api_as <çerez> ... başka hesapla
api_as() {
  local jar="$1" method="$2" path="$3"
  if (( $# > 3 )); then request "$jar" "$method" "$path" -H 'Content-Type: application/json' --data-binary "$4"
  else request "$jar" "$method" "$path"; fi
}
api() { api_as "$JAR" "$@"; }
must() { api "$@"; [[ "$CODE" == 2* ]] || die "$1 $2: $CODE $BODY"; }
json() { jq -r "$1" <<<"$BODY"; }
login() { api_as "$1" POST /api/auth/login "$(jq -nc --arg e "$2" --arg p "$3" '{email:$e,password:$p}')"; }

# Kodu panelin kendi koduyla değil, bağımsız bir uygulamayla (openssl) üretir.
totp() { # totp <base32 anahtar> [dilim farkı]
  local key hash offset
  key="$(base32 -d <<<"$1" | od -An -tx1 | tr -d ' \n')"
  hash="$(printf '%016x' $(($(date +%s) / 30 + ${2:-0})) | xxd -r -p | openssl dgst -sha1 -mac HMAC -macopt "hexkey:$key" | awk '{print $NF}')"
  offset=$((16#${hash:39:1} * 2))
  printf '%06d' $(((16#${hash:offset:8} & 0x7fffffff) % 1000000))
}
next_step() { sleep $((31 - $(date +%s) % 30)); }

# new_domain <alan adı>: yerel DNS ile açar, id'yi DOMAIN_ID'ye yazar
new_domain() {
  must POST /api/domains "$(jq -nc --arg d "$1" '{domain_name:$d,dns_provider:"local"}')"
  DOMAIN_ID="$(json .domain.id)"
}
publish() { must POST "/api/domains/$1/nginx-config"; [[ "$(json .applied)" == true ]] || die "Nginx ayarı uygulanmadı: $BODY"; }
use_php() { must PUT "/api/domains/$1/runtime" '{"runtime_type":"php","php_version":"8.4"}'; publish "$1"; }
put_file() { # put_file <id> <yol> <içerik>
  must POST "/api/domains/$1/files" "$(jq -nc --arg p "$2" --arg c "$3" '{path:$p,content:$c}')"
}
upload() { # upload <id> <hedef klasör> <yerel dosya>
  request "$JAR" POST "/api/domains/$1/files/upload" -F "path=$2" -F "file=@$3"
}
site() { local host="$1" path="${2:-/}"; shift 2 || shift $#; curl -sS -m 60 -H "Host: $host" "$@" "http://$IP$path" 2>&1; }
site_code() { curl -s -m 60 -o /dev/null -w '%{http_code}' -H "Host: $1" "http://$IP${2:-/}"; }
# install_wordpress <id> <alan adı>: resmi Docker imajındaki dosyalarla gerçek WordPress kurar.
# İmaj indirilemezse 1 döner.
install_wordpress() {
  local id="$1" host="$2" password
  docker image inspect wordpress:fpm-alpine >/dev/null 2>&1 || docker pull -q wordpress:fpm-alpine >/dev/null 2>&1 || return 1
  [[ -s "$WORK/wp.tar.gz" ]] || docker run --rm --entrypoint tar wordpress:fpm-alpine -C /usr/src/wordpress -czf - . > "$WORK/wp.tar.gz"
  must POST "/api/domains/$id/databases" '{"engine":"mysql","dbName":"wp","dbUser":"wp"}'; password="$(json .password)"
  upload "$id" public "$WORK/wp.tar.gz"; must POST "/api/domains/$id/files/extract" '{"path":"public/wp.tar.gz"}'; use_php "$id"
  api DELETE "/api/domains/$id/files?path=public/index.html"
  put_file "$id" public/wp-config.php "<?php define('DB_NAME','wp'); define('DB_USER','wp'); define('DB_PASSWORD','$password'); define('DB_HOST','127.0.0.1');
define('DB_CHARSET','utf8mb4'); define('DB_COLLATE',''); define('WP_HTTP_BLOCK_EXTERNAL', true); define('DISABLE_WP_CRON', true);
\$table_prefix='wp_'; if (!defined('ABSPATH')) define('ABSPATH', __DIR__.'/'); require_once ABSPATH.'wp-settings.php';"
  site "$host" '/wp-admin/install.php?step=2' --data-urlencode weblog_title=ci-wordpress --data-urlencode user_name=ciadmin \
    --data-urlencode "admin_password=$TEST_PASSWORD" --data-urlencode "admin_password2=$TEST_PASSWORD" --data-urlencode admin_email=ci@example.com >/dev/null
}
