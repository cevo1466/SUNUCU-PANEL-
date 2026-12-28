#!/usr/bin/env bash
# ops/scripts/panel-switch.sh check|apply <sürüm> | revert | status
#
# Panelin yönetim katmanını (web + API) konteyneri durdurmadan değiştirir. Nginx,
# PHP, veritabanları, DNS, posta ve FTP'ye dokunmaz; müşteri siteleri habersizdir.
# Yalnız sunucudaki update.sh çağırır (docker exec, root).
#
#   check   yeni sürümü panel veritabanının KOPYASIYLA yan portta açar ve dener
#   apply   şemayı genişletir, trafiği yeni sürüme aktarır, asıl süreçleri değiştirir
#   revert  yarıda kalan geçişi eski sürüme çevirir
#   status  "<aşama> <yeni> <eski>" yazar
#
# Trafik nasıl aktarılır: yeni sürüm önce 3100/3101'de açılır ve yalnız YENİ
# bağlantılar iptables ile oraya yönlenir. Açık istekler eski süreçte biter. Asıl
# portlar (3000/3001) yeni sürümle dönünce yönlendirme kalkar.
#
# Veritabanı geri alınmaz: şema yalnız genişler (bkz. packages/db/src/self-test.ts),
# eski sürüm de onunla çalışır. Böylece o arada yazılan hiçbir kayıt kaybolmaz.
#
# Çıkış kodu: 0 = istenen sürüm çalışıyor, 1 = eski sürüm çalışıyor, 3 = panel yanıt vermiyor.
set -Eeuo pipefail
[ "$(id -u)" = 0 ] || { echo 'root gerekli' >&2; exit 1; }
HERE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
export PANEL_ROOT=/var/www/vhosts/studio-panel
# shellcheck source=ops/scripts/root-lib.sh
source "$HERE/root-lib.sh"

RELEASES=/opt/panel-releases LINK=/opt/panel-template
STATE=/var/lib/panel-state/panel-switch
API_PORT=3101 WEB_PORT=3100
DRAIN_SEC="${DRAIN_SEC:-120}"
CHECK_DB=studio_panel_check
say() { printf '  %s\n' "$*"; }

# update.sh ölse de (Ctrl-C, kopan SSH) buradaki geçiş sürer. Ardından gelen geri
# dönüş onun bitmesini bekler ve durumu ancak ondan sonra okur.
if [ "${1:-}" != status ] && [ -z "${PANEL_SWITCH_LOCKED:-}" ]; then
  PANEL_SWITCH_LOCKED=1 exec flock -o /run/panel-switch.lock "$HERE/panel-switch.sh" "$@"
fi
phase='' new='' old=''
[ ! -f "$STATE" ] || read -r phase new old < "$STATE" || true
mark() { phase="$1"; printf '%s %s %s\n' "$phase" "$new" "$old" > "$STATE.new"; sync "$STATE.new"; mv -f "$STATE.new" "$STATE"; }

# Panel süreçleri, konteyner açılışındaki yetkiyle başlar: as_panel sudo'yu kapatır,
# panel ise Nginx ve posta ayarlarını root.sh üzerinden uygular.
run_panel() { setpriv --reuid="$(id -u "$PANEL_USER")" --regid="$(id -g "$PANEL_USER")" --init-groups -- "$@"; }
# Panelin kendi ortam dosyasıyla çalıştırır.
panel_sh() { # panel_sh <kabuk kodu> [argümanlar]
  run_panel env HOME="/home/$PANEL_USER" PANEL_PROJECT_ROOT="$PANEL_ROOT" \
    sh -c 'set -a; . "$PANEL_PROJECT_ROOT/.env.loopkit"; set +a; '"$1" sh "${@:2}"
}
pg() { panel_sh 'tool="$1"; shift; PGPASSWORD="$STUDIO_PG_PASSWORD" "$tool" -h 127.0.0.1 -p 5433 -U "$STUDIO_PG_USER" "$@"' "$@"; }

code() { curl -s -o /dev/null -m 5 -w '%{http_code}' "http://127.0.0.1:$1$2" 2>/dev/null || true; }
# Root'un istekleri yönlendirilmez; 3000/3001 burada her zaman asıl süreçlerdir.
api_ok() { [ "$(code "$1" /api/health)" = 200 ] && [ "$(code "$1" /api/branding)" = 200 ]; } # branding veritabanından okur
web_ok() { [ "$(code "$1" /login)" = 200 ]; }
within() { local end=$((SECONDS + $1)); shift; until "$@"; do [ "$SECONDS" -lt "$end" ] || return 1; sleep 0.5; done; }
wait_healthy() { within 90 api_ok "$1" && within 90 web_ok "$2"; } # wait_healthy <api portu> <web portu>

migrate() { # migrate <kaynak> [veritabanı]
  panel_sh '[ -z "$2" ] || DATABASE_URL="${DATABASE_URL%/*}/$2"; export DATABASE_URL
    cd "$1/packages/db" && exec "$1/node_modules/.bin/tsx" src/migrate.ts up' "$1" "${2:-}"
}

start_side() { # start_side <kaynak> [veritabanı]: yan portlarda, zamanlanmış işler kapalı
  stop_side
  panel_sh '
    [ -z "$2" ] || DATABASE_URL="${DATABASE_URL%/*}/$2"
    export DATABASE_URL PANEL_STANDBY=1 LOG_LEVEL=warn INTERNAL_API_URL="http://127.0.0.1:$3"
    run="$PANEL_PROJECT_ROOT/ops/run"
    cd "$1/apps/api" && API_PORT="$3" setsid node dist/server.js < /dev/null > "$run/yan-api.log" 2>&1 &
    cd "$1/apps/web" && setsid node "$1/node_modules/next/dist/bin/next" start -p "$4" < /dev/null > "$run/yan-web.log" 2>&1 &
  ' "$1" "${2:-}" "$API_PORT" "$WEB_PORT"
}
listeners() { netstat -tlnp 2>/dev/null | awk -v p=":$1\$" '$4 ~ p {split($7,a,"/"); if (a[1] ~ /^[0-9]+$/) print a[1]}' | sort -u; }
signal_side() { local port pid; for port in "$API_PORT" "$WEB_PORT"; do for pid in $(listeners "$port"); do kill "-$1" "$pid" 2>/dev/null || true; done; done; }
stop_side() {
  local _
  signal_side TERM
  for _ in {1..25}; do [ -n "$(listeners "$API_PORT")$(listeners "$WEB_PORT")" ] || return 0; sleep 0.2; done
  signal_side KILL
}

nat() { iptables -w 5 -t nat "$@"; }
to_side() {
  local pair
  for pair in "3001:$API_PORT" "3000:$WEB_PORT"; do
    nat -I PREROUTING -p tcp -m addrtype --dst-type LOCAL --dport "${pair%:*}" -j REDIRECT --to-ports "${pair#*:}" || return 1
    nat -I OUTPUT -o lo -p tcp --dport "${pair%:*}" -m owner ! --uid-owner 0 -j REDIRECT --to-ports "${pair#*:}" || return 1
  done
}
to_main() { # to_main [yan port]; yarım eklenmiş kurallar da silinir
  local rule
  nat -S | grep -E -- "--to-ports (${1:-$API_PORT|$WEB_PORT})( |\$)" | sed 's/^-A //' | while read -r -a rule; do nat -D "${rule[@]}" || true; done || true
}

# Eski süreçte süren istek (yükleme, yedek) ve başlattığı iş bitene kadar bekler.
busy() { # busy <port>
  local pid
  if netstat -tn 2>/dev/null | awk -v p=":$1\$" '$4 ~ p && $6 == "ESTABLISHED" {found=1} END {exit !found}'; then return 0; fi
  for pid in $(listeners "$1"); do [ -z "$(cat "/proc/$pid/task"/*/children 2>/dev/null)" ] || return 0; done
  return 1
}
drain() { # drain <port>
  local end=$((SECONDS + DRAIN_SEC))
  while busy "$1"; do
    if [ "$SECONDS" -ge "$end" ]; then say "UYARI: $1 portunda $DRAIN_SEC saniyede bitmeyen istek kesildi"; return 0; fi
    sleep 0.5
  done
}
# Önce web boşalır ve durur: API'ye boşta açık tuttuğu bağlantılar onunla kapanır,
# geriye yalnız gerçekten süren istekler kalır.
retire_side() { local pid; drain "$WEB_PORT"; for pid in $(listeners "$WEB_PORT"); do kill "$pid" 2>/dev/null || true; done; drain "$API_PORT"; stop_side; }

# Asıl süreçler sırayla döner: web, API'ye bağlanmaya başlamadan API'nin yönlendirmesi
# kalkar; yoksa web, birazdan kapanacak yan API'ye bağlı kalırdı.
start_main() {
  service start api
  within 90 api_ok 3001 || return 1
  to_main "$API_PORT"
  service start web
  within 90 web_ok 3000 || return 1
  to_main "$WEB_PORT"
}
service() { run_panel env HOME="/home/$PANEL_USER" "$PANEL_ROOT/ops/scripts/service.sh" "$@"; }
KEEP=(--exclude=/.env.loopkit --exclude=/packages/db/.pgdata/ --exclude=/ops/generated/ --exclude=/ops/backups/ --exclude=/ops/run/ '--exclude=*.log')
copy_code() { rsync -a --chown="$PANEL_USER:$PANEL_USER" "${KEEP[@]}" "$1/" "$PANEL_ROOT/"; }
point_to() { ln -sfn "$1" "$LINK.new"; mv -Tf "$LINK.new" "$LINK"; }
files_of() { (cd "$1" && find . \( -type f -o -type l \) ! -name '*.log' | sort); }
# Yalnız yeni sürümle gelen dosyalar; ad "./" ile başlar ve panel klasörünün içinde kalır.
remove_added() {
  cd /var/www/vhosts/studio-panel
  comm -13 <(files_of "$RELEASES/$old") <(files_of "$RELEASES/$new") | while IFS= read -r file; do
    case "$file/" in */../*) ;; ./*) rm -f -- "./${file#./}" ;; esac
  done
  cd /
}

revert() {
  local rc=1
  say 'Eski sürüme dönülüyor'
  if [ "$phase" = switching ]; then
    # Yan sürüm sağlıklıysa bu sırada istekleri o karşılar.
    service stop api || true
    service stop web || true
    copy_code "$RELEASES/$old"
    remove_added
    point_to "$RELEASES/$old"
    start_main || true
  fi
  if wait_healthy 3001 3000; then to_main; retire_side; mark reverted; else rc=3; fi
  drop_check
  service maintenance-off >/dev/null
  return "$rc"
}

drop_check() { pg psql -d postgres -qc "DROP DATABASE IF EXISTS $CHECK_DB WITH (FORCE)" 2>/dev/null || true; }
need_release() { [[ "$1" =~ ^[0-9A-Za-z._-]+$ && -d "$RELEASES/$1/apps/api/dist" ]] || { echo "Sürüm klasörü yok: $1" >&2; exit 1; }; }
stop_with() { local file; for file in "${@:2}"; do tail -n 15 "$PANEL_ROOT/ops/$file" >&2 || true; done; echo "$1" >&2; exit 1; }

command="${1:-}"
case "$command" in
  status) echo "${phase:-yok} $new $old" ;;
  check)
    need_release "$2"
    trap 'stop_side; drop_check' EXIT
    drop_check
    pg createdb "$CHECK_DB"
    pg pg_dump --no-owner -d "$(panel_env STUDIO_PG_DATABASE)" | pg psql -q -v ON_ERROR_STOP=1 -d "$CHECK_DB" >/dev/null
    migrate "$RELEASES/$2" "$CHECK_DB" > "$PANEL_ROOT/ops/run/yan-sema.log" 2>&1 \
      || stop_with 'Yeni sürümün şeması mevcut verilere uygulanamadı.' run/yan-sema.log
    start_side "$RELEASES/$2" "$CHECK_DB"
    wait_healthy "$API_PORT" "$WEB_PORT" || stop_with 'Yeni sürüm deneme açılışında yanıt vermedi.' run/yan-api.log run/yan-web.log
    say 'Yeni sürüm, verilerin kopyasıyla sağlıklı açıldı'
    ;;
  apply)
    need_release "$2"
    new="$2" old="$(basename "$(readlink -f "$LINK")")"
    [ "$new" != "$old" ] || { echo 'Bu sürüm zaten çalışıyor.'; exit 0; }
    mark preparing
    trap 'rc=$?; trap - EXIT; if [ "$rc" != 0 ]; then rc=0; revert || rc=$?; fi; exit "$rc"' EXIT
    service maintenance-on >/dev/null
    migrate "$RELEASES/$new" > "$PANEL_ROOT/ops/run/yan-sema.log" 2>&1 || stop_with 'Şema genişletilemedi.' run/yan-sema.log
    { api_ok 3001 && web_ok 3000; } || stop_with 'Eski sürüm yeni şemayla yanıt vermedi.' api.log
    start_side "$RELEASES/$new"
    wait_healthy "$API_PORT" "$WEB_PORT" || stop_with 'Yeni sürüm yan portta yanıt vermedi.' run/yan-api.log run/yan-web.log
    to_side
    say 'İstekler yeni sürüme aktarıldı'
    drain 3000
    mark switching
    service stop web
    drain 3001
    service stop api
    copy_code "$RELEASES/$new"
    point_to "$RELEASES/$new"
    service install-watchdog >/dev/null
    start_main || stop_with 'Yeni sürüm asıl portta yanıt vermedi.' api.log web.log
    mark done
    trap - EXIT
    # Yeni sürüm artık çalışıyor; aşağısı temizliktir, geçişi başarısız saydırmaz.
    set +e
    retire_side
    service restart adminer >/dev/null
    service maintenance-off >/dev/null
    # Geri dönüş için yalnız bir önceki sürümün klasörü durur.
    find /opt/panel-releases -mindepth 1 -maxdepth 1 -type d ! -name "$new" ! -name "$old" ! -name image -exec rm -rf {} +
    say 'Yönetim katmanı yeni sürümde'
    exit 0
    ;;
  revert)
    rc=0
    case "$phase" in
      preparing|switching) revert || rc=$? ;;
      done) wait_healthy 3001 3000 || { phase=switching; revert || rc=$?; } ;;
      *) rc=1; wait_healthy 3001 3000 || rc=3 ;;
    esac
    exit "$rc"
    ;;
  *) echo "Kullanım: $0 check|apply <sürüm> | revert | status" >&2; exit 2 ;;
esac
