#!/usr/bin/env bash
# ops/scripts/redis-ctl.sh <komut> [domain] [...]
#
# Her siteye kendi Redis'i: ayrı süreç, ayrı sistem kullanıcısı, yalnız o sitenin
# girebildiği bir klasörde Unix soketi ve parola. Aynı Redis'i ACL ile bölmek
# yetmezdi: SCAN, DBSIZE ve RANDOMKEY başka sitenin anahtar adlarını gösterir,
# FLUSHDB hepsini siler, bellek ve tahliye de ortaktır.
#
#   create   <domain> <MB>   parolanın SHA-256 özeti stdin'den gelir
#   password <domain>        yeni özet stdin'den; önbellek silinmez
#   memory   <domain> <MB>   çalışırken değişir
#   remove   <domain>        süreci ve kaydını kaldırır
#   stats    [domain...]     anahtar=değer satırları
#   ensure                   kayıtlı Redis'leri ayakta tutar (açılışta ve dakikada bir)
#   healthy                  kayıtlı her Redis yanıt veriyorsa 0 döner
#   shared   status|on|off   v2.0.0'dan kalan parolasız ortak Redis (127.0.0.1:6379)
#
# Redis burada önbellektir: diske yazmaz, panel konteyneri yenilenince boş açılır.
set -euo pipefail
umask 077

STATE=/var/lib/panel-state/redis
SOCKETS=/var/www/vhosts/.sp-redis
SITES=/var/lib/panel-state/site-users
SHARED_OFF="$STATE/.shared-off"
SHARED_CONF=/etc/redis-panel.conf
# Site kullanıcıları 20000+domain, Redis kullanıcıları 1000000+domain.
UID_SHIFT=980000

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."
install -d -m 0755 "$STATE"

# shellcheck source=ops/scripts/limits-lib.sh
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/limits-lib.sh"
CMD="${1:-}" DOMAIN="${2:-}" DIR="" SOCKET="" SITE_UID="" REDIS_UID=""

use_domain() {
  [ "${#1}" -le 253 ] && [[ "$1" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] \
    || fail "Geçersiz domain adı: $1"
  DOMAIN="$1" DIR="$STATE/$1" SITE_UID=""
  if [ -f "$SITES/$1" ]; then read -r SITE_UID < "$SITES/$1" || true; fi
  [[ "$SITE_UID" =~ ^2[0-9]{4,8}$|^[3-9][0-9]{4,8}$ ]] || SITE_UID=""
  if [ -n "$SITE_UID" ]; then REDIS_UID=$((SITE_UID + UID_SHIFT)); fi
  # Yol yedekten dönünce de aynı kalsın diye adı taşır; Unix soket yolu 107 baytı aşamaz.
  if [ "${#1}" -le 70 ]; then SOCKET="$SOCKETS/$1/redis.sock"; else SOCKET="$SOCKETS/$(printf %s "$1" | sha256sum | cut -c1-32)/redis.sock"; fi
}
need_memory() { [[ "${1:-}" =~ ^[0-9]{1,5}$ ]] && [ "$1" -ge 16 ] && [ "$1" -le 16384 ] || fail "Geçersiz bellek sınırı."; }
read_hash() { read -r HASH; [[ "$HASH" =~ ^[0-9a-f]{64}$ ]] || fail "Geçersiz parola özeti."; }
lock() { exec 9> /run/studio-redis.lock; flock -w 60 9 || fail "Başka bir Redis işlemi sürüyor."; }
registered() { [ -f "$DIR/redis.conf" ] || fail "$DOMAIN için Redis açık değil."; }

# Panelin kendi yönetim kullanıcısı; parolası yalnız root'un okuduğu dosyadadır.
cli() { REDISCLI_AUTH="$(cat "$DIR/panel.key")" timeout 5 redis-cli -s "$SOCKET" --user panel --no-auth-warning "$@"; }
alive() { [ -S "$SOCKET" ] && [ "$(cli ping 2>/dev/null || true)" = PONG ]; }

write_users() { # <site parolasının özeti>
  # Sitenin kullanıcısı "default": yalnız parola bilen istemciler de bağlanır.
  # Yönetim ve tehlikeli komutlar kapalı; site kendi önbelleğini boşaltabilir.
  cat > "$DIR/users.acl.new" <<ACL
user default on #$1 ~* &* +@all -@admin -@dangerous +flushdb +flushall +keys +info +sort +sort_ro
user panel on #$(tr -d '\n' < "$DIR/panel.key" | sha256sum | cut -d' ' -f1) ~* &* +@all
ACL
  chown "root:$REDIS_UID" "$DIR/users.acl.new"; chmod 0640 "$DIR/users.acl.new"
  mv -f "$DIR/users.acl.new" "$DIR/users.acl"
}
write_conf() { # <MB>
  cat > "$DIR/redis.conf.new" <<CONF
# $DOMAIN — ops/scripts/redis-ctl.sh üretir, elle değiştirmeyin.
port 0
unixsocket $SOCKET
unixsocketperm 777
daemonize yes
aclfile $DIR/users.acl
dir $(dirname "$SOCKET")
maxmemory ${1}mb
maxmemory-policy allkeys-lru
maxclients 128
save ""
appendonly no
CONF
  chown "root:$REDIS_UID" "$DIR/redis.conf.new"; chmod 0640 "$DIR/redis.conf.new"
  mv -f "$DIR/redis.conf.new" "$DIR/redis.conf"
}

# Bir kullanıcının bütün süreçleri; busybox pgrep kullanıcıya göre süzemez.
pids_of() { awk -v uid="$1" 'FNR==1{p=FILENAME} /^Uid:/ && $2==uid {split(p,a,"/"); print a[3]}' /proc/[0-9]*/status 2>/dev/null || true; }

start_site() {
  local i dir; dir="$(dirname "$SOCKET")"
  install -d -m 0711 "$SOCKETS"; chmod 0711 "$SOCKETS"
  # Klasöre yalnız sitenin grubu girer; soketin kendi izni bu yüzden geniştir.
  install -d "$dir"; chown "$REDIS_UID:$SITE_UID" "$dir"; chmod 0710 "$dir"
  chown "root:$REDIS_UID" "$DIR"; chmod 0750 "$DIR"
  rm -f "$SOCKET"
  (enter_limits "$SITE_UID"; cd / && ulimit -n 1024 -c 0 && exec setpriv --reuid="$REDIS_UID" --regid="$REDIS_UID" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all \
    nice -n 5 redis-server "$DIR/redis.conf") >/dev/null 2>&1 9>&- || return 1
  for i in $(seq 1 50); do if alive; then return 0; fi; sleep 0.1; done
  return 1
}
stop_site() {
  local i pid
  if alive; then cli shutdown nosave >/dev/null 2>&1 || true; fi
  for i in $(seq 1 30); do
    # Yanıt vermeyen süreç de kalmasın: bu kullanıcı yalnız bu Redis'indir.
pid="$(pids_of "$REDIS_UID")"
    [ -n "$pid" ] || return 0
    # shellcheck disable=SC2086
    if [ "$i" -gt 10 ]; then kill -KILL $pid 2>/dev/null || true; fi
    sleep 0.2
  done
  return 1
}
forget_site() { rm -rf "${STATE:?}/${DOMAIN:?}"; rm -rf "$(dirname "${SOCKET:?}")"; }

shared_alive() { timeout 3 redis-cli -h 127.0.0.1 -p 6379 ping 2>/dev/null | grep -q PONG; }
start_shared() {
  # Bütün siteler parolasız bağlanır: kendi kullanıcısıyla çalışır ve sunucuyu
  # yöneten komutlar (CONFIG, REPLICAOF, MODULE, DEBUG...) kapalıdır.
  cat > "$SHARED_CONF" <<'CONF'
daemonize yes
bind 127.0.0.1
maxmemory 128mb
maxmemory-policy allkeys-lru
dir /var/lib/redis
user default on nopass ~* &* +@all -@admin -migrate -restore -restore-asking -swapdb
CONF
  chmod 0644 "$SHARED_CONF"
  install -d -o redis -g redis -m 0700 /var/lib/redis
  setpriv --reuid=redis --regid=redis --clear-groups redis-server "$SHARED_CONF" >/dev/null 9>&-
}

case "$CMD" in
  create)
    use_domain "$DOMAIN"; need_memory "${3:-}"; read_hash; lock
    [ -n "$SITE_UID" ] || fail "$DOMAIN kendi kullanıcısıyla çalışmıyor; önce site ayrılmalı."
    [ ! -f "$DIR/redis.conf" ] || fail "$DOMAIN için Redis zaten açık."
    trap 'status=$?; if [ "$status" -ne 0 ]; then stop_site || true; forget_site; fi' EXIT
    mkdir -p "$DIR"
    head -c 32 /dev/urandom | sha256sum | cut -d' ' -f1 > "$DIR/panel.key"
    write_users "$HASH"; write_conf "$3"
    start_site || fail "Redis açılamadı."
    echo "✓ $DOMAIN Redis'i açıldı."
    ;;
  password)
    use_domain "$DOMAIN"; read_hash; lock; registered
    cp -p "$DIR/users.acl" "$DIR/users.acl.old"
    write_users "$HASH"
    # Eski parolayla açılmış bağlantılar da kapanır; önbellek durur.
    if ! alive || [ "$(cli acl load 2>&1)" != OK ]; then mv -f "$DIR/users.acl.old" "$DIR/users.acl"; fail "Parola değiştirilemedi."; fi
    rm -f "$DIR/users.acl.old"
    echo "✓ $DOMAIN Redis parolası değişti."
    ;;
  memory)
    use_domain "$DOMAIN"; need_memory "${3:-}"; lock; registered
    [ "$(cli config set maxmemory "${3}mb" 2>&1)" = OK ] || fail "Bellek sınırı değiştirilemedi."
    write_conf "$3"
    echo "✓ $DOMAIN Redis bellek sınırı: $3 MB."
    ;;
  remove)
    use_domain "$DOMAIN"; lock
    [ -d "$DIR" ] || exit 0
    # Site kaydı silinmişse kullanıcı numarası ayar dosyasının grubundan okunur.
    [ -n "$REDIS_UID" ] || REDIS_UID="$(stat -c %g "$DIR")"
    [ "$REDIS_UID" -gt "$UID_SHIFT" ] || fail "Redis kullanıcısı bulunamadı."
    stop_site || fail "Redis durdurulamadı."
    forget_site
    echo "✓ $DOMAIN Redis'i kaldırıldı."
    ;;
  stats)
    shift
    for name in "$@"; do
      use_domain "$name"
      echo "domain=$name"
      echo "socket=$SOCKET"
      if [ ! -f "$DIR/redis.conf" ]; then echo registered=0; continue; fi
      echo registered=1
      if ! alive; then echo running=0; continue; fi
      echo running=1
      cli info 2>/dev/null | tr -d '\r' | awk -F: '/^(used_memory|used_memory_rss|maxmemory|connected_clients|keyspace_hits|keyspace_misses|evicted_keys|uptime_in_seconds|total_commands_processed):/ {print $1"="$2}'
      echo "keys=$(cli info keyspace 2>/dev/null | tr -d '\r' | sed -nE 's/^db[0-9]+:keys=([0-9]+),.*/\1/p' | awk '{s+=$1} END {print s+0}')"
    done
    ;;
  ensure)
    lock; code=0
    if [ ! -e "$SHARED_OFF" ] && ! shared_alive; then
      echo "ortak Redis çalışmıyor, başlatılıyor"
      start_shared || { echo "ortak Redis açılamadı"; code=1; }
    fi
    for conf in "$STATE"/*/redis.conf; do
      [ -f "$conf" ] || continue
      use_domain "$(basename "$(dirname "$conf")")"
      if [ -z "$SITE_UID" ]; then echo "  ! $DOMAIN: site kaydı yok, Redis atlandı"; continue; fi
      alive && continue
      echo "$DOMAIN Redis'i çalışmıyor, başlatılıyor"
      stop_site && start_site || { echo "$DOMAIN Redis'i açılamadı"; code=1; }
    done
    exit "$code"
    ;;
  healthy)
    [ -e "$SHARED_OFF" ] || shared_alive || exit 1
    for conf in "$STATE"/*/redis.conf; do
      [ -f "$conf" ] || continue
      use_domain "$(basename "$(dirname "$conf")")"
      alive || exit 1
    done
    ;;
  shared)
    case "${2:-}" in
      status)
        [ -e "$SHARED_OFF" ] && echo enabled=0 || echo enabled=1
        if shared_alive; then
          echo running=1
          redis-cli -h 127.0.0.1 info 2>/dev/null | tr -d '\r' | awk -F: '/^(used_memory|connected_clients|uptime_in_seconds):/ {print $1"="$2}'
          echo "keys=$(redis-cli -h 127.0.0.1 info keyspace | tr -d '\r' | sed -nE 's/^db[0-9]+:keys=([0-9]+),.*/\1/p' | awk '{s+=$1} END {print s+0}')"
        else echo running=0; fi
        ;;
      on) lock; rm -f "$SHARED_OFF"; shared_alive || start_shared || fail "Ortak Redis açılamadı."; echo "✓ Ortak Redis açık." ;;
      off)
        # Yalnız yöneticinin onayıyla. İçindeki önbellek kaybolur, siteler durmaz.
        lock; : > "$SHARED_OFF"
        for _ in $(seq 1 20); do
          pid="$(pids_of "$(id -u redis)")"
          [ -n "$pid" ] || break
          # shellcheck disable=SC2086
          kill $pid 2>/dev/null || true
          sleep 0.3
        done
        ! shared_alive || fail "Ortak Redis durdurulamadı."
        echo "✓ Ortak Redis kapatıldı."
        ;;
      *) fail "Kullanım: shared status|on|off" ;;
    esac
    ;;
  *) echo "Kullanım: $0 {create|password|memory|remove|stats|ensure|shared} [domain]" >&2; exit 2 ;;
esac
