#!/usr/bin/env bash
# ops/scripts/site-user.sh <komut> [domain] [uid]
#
# Her PHP sitesini kendi yetkisiz kullanıcısıyla ve kendi PHP-FPM havuzuyla
# çalıştırır. Kim izole? Kaydı veritabanı değil, bu script'in root'a ait
# $REGISTRY/<domain> dosyası tutar (içinde uid yazar); panel de onu okur.
#
#   isolate <domain> <uid>   siteyi kendi kullanıcısına geçirir
#   release <domain>         panel kullanıcısına geri alır
#   refresh                  ortak havuzun yetkisini güncel Nginx ayarına göre kurar
#   adopt   <domain>         değiştirilen dizini (yedekten dönüş) siteye verir
#   remove  <domain> <dizin> silinen domainin havuzunu kaldırır, dosyalarını devreder
#   gate    <domain>         domain dizinini diğer sitelere kapatır
#   check   <domain>         geçiş öncesi ön kontrol (anahtar=değer)
#   repair  <domain>         Nginx'in okuyamadığı site dosyalarının iznini açar
#   usage   <domain>         diskte kapladığı KiB
#   redis-usage <domain>     eski ortak Redis'e bağlanan ayar dosyaları
#   exec    <domain>         dosya işini sitenin kullanıcısıyla yapar (stdin/stdout)
#   cron    <domain> <no>    stdin'deki komutu sitenin kullanıcısıyla, sınırlı çalıştırır
#   export  <domain>         site dosyalarını (posta hariç) tar olarak yazar
#   sync                     açılışta kullanıcıları ve havuzları yeniden kurar
#
# DİZİN DÜZENİ: domain kökü panel kullanıcısında kalır ve "diğerlerine" kapalıdır;
# yalnız sitenin kullanıcısı ile Nginx ACL ile girer. İçerik sitenindir.
# `mail/` panelde kalır: PHP posta kutularını okuyamaz. Kökteki yapışkan bit,
# sitenin `mail/` dizinini yeniden adlandırıp yerine bağ koymasını engeller.
set -euo pipefail
umask 022

PANEL_USER=devuser
VHOSTS=/var/www/vhosts
STATE=/var/lib/panel-state
REGISTRY="$STATE/site-users"
SITE_TMP="$STATE/site-tmp"
SOCKETS="$VHOSTS/.sp-php"
POOLS=/etc/php84/php-fpm.d
FPM=/usr/sbin/php-fpm84
FPM_CONF=/etc/php84/php-fpm.conf
CONF_DIR=/etc/nginx/conf.d
# proxy-server imajındaki (nginx:alpine) nginx kullanıcısı.
NGINX_UID=101
MIN_UID=20000

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."

CMD="${1:-}" DOMAIN="${2:-}" ROOT="" SITE_UID=""
PANEL_UID="$(id -u "$PANEL_USER")"

need_domain() {
  [ "${#DOMAIN}" -le 253 ] && [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] \
    || fail "Geçersiz domain adı: $DOMAIN"
  ROOT="$VHOSTS/$DOMAIN"
}
need_root_dir() { [ -d "$ROOT" ] && [ ! -L "$ROOT" ] || fail "Domain dizini yok: $ROOT"; }
site_uid() { # kayıtlı uid; yoksa boş
  local uid=""
  if [ -f "$REGISTRY/$1" ]; then read -r uid < "$REGISTRY/$1" || true; fi
  if [[ "$uid" =~ ^[0-9]{5,9}$ ]] && [ "$uid" -gt "$MIN_UID" ]; then printf '%s' "$uid"; fi
}
need_isolated() { SITE_UID="$(site_uid "$DOMAIN")"; [ -n "$SITE_UID" ] || fail "$DOMAIN izole değil."; }

# Kullanıcı konteynerin katmanında durur, her açılışta yeniden yazılır.
# busybox adduser 60000 üstü uid kabul etmediği için satır doğrudan eklenir.
ensure_user() {
  local uid="$1"
  grep -q "^sp$uid:" /etc/group || echo "sp$uid:x:$uid:" >> /etc/group
  grep -q "^sp$uid:" /etc/passwd || echo "sp$uid:x:$uid:$uid:Studio Panel sitesi:/nonexistent:/sbin/nologin" >> /etc/passwd
  mkdir -p "$SITE_TMP/$uid"
  chmod 0711 "$SITE_TMP"
  chown "$uid:$uid" "$SITE_TMP/$uid"; chmod 0700 "$SITE_TMP/$uid"
}

forget_site() { # <uid>: kayıt, soket ve geçici dizin
  rm -f "${REGISTRY:?}/${DOMAIN:?}" "${SOCKETS:?}/${1:?}.sock"
  rm -rf "${SITE_TMP:?}/${1:?}"
}

close_gate() { setfacl -b "$ROOT"; chown "$PANEL_USER:$PANEL_USER" "$ROOT"; chmod 1700 "$ROOT"; }
open_gate() { setfacl -m "u:$NGINX_UID:r-x${1:+,u:$1:rwx},m::rwx" "$ROOT"; } # [site uid]
# İzole olmayan sitede Nginx'in erişimi OLDUĞUNDAN FAZLA açılmaz. v1.0.0 kökleri
# 0700 bırakıyordu; eski PHP ayarı ana sayfayı tam da bu yüzden index.php'ye
# düşürerek açıyor, yalnız kök açılsaydı 403 verirdi (bkz. repair).
gate() {
  local uid was_open; uid="$(site_uid "$DOMAIN")"
  was_open="$(find "$ROOT" -maxdepth 0 -perm -005)"
  chmod o-rwx,+t "$ROOT"
  if [ -n "$uid" ] || [ -n "$was_open" ]; then open_gate "$uid"; fi
}
# busybox `test -x` ACL'i görmez, yalnız klasik bitlere bakar; dizine gerçekten girilir.
nginx_enters() { setpriv --reuid="$NGINX_UID" --regid="$NGINX_UID" --clear-groups stat "$1/." >/dev/null 2>&1; }

# Komşu siteler ve panelin kendi verisi izole kullanıcılara kapatılır.
gate_all() {
  local dir
  chmod o-rwx "$VHOSTS/studio-panel/ops"
  for dir in "$VHOSTS"/*.*; do
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    ROOT="$dir" DOMAIN="${dir##*/}"
    gate || echo "  ! $DOMAIN dizini kapatılamadı" >&2
  done
}

# Sahibi değişecek dosyalar yalnız "şu anki sahibi" süzgeciyle seçilir. Kapı bu
# sırada kapalıdır: site süreçleri ağaca giremez, yol değiştirerek root'u
# kandıramaz.
hand_over() { # <eski uid> <yeni uid> <dizin>
  find "$3" -xdev -mindepth 1 -path "$3/mail" -prune -o -user "$1" -exec chown -h "$2:$2" {} +
}
keep_mail_private() {
  mkdir -p "$ROOT/mail"
  chown "$PANEL_USER:$PANEL_USER" "$ROOT/mail"; chmod 0700 "$ROOT/mail"
}

# /proc/<pid> sahibine bakılmaz: PHP-FPM işçilerinde orada root görünür.
site_pids() { awk -v uid="$1" 'FNR==1{p=FILENAME} /^Uid:/ && $2==uid {split(p,a,"/"); print a[3]}' /proc/[0-9]*/status 2>/dev/null || true; }
kill_site() {
  local i pids
  for i in $(seq 1 25); do
    pids="$(site_pids "$1")"
    [ -n "$pids" ] || return 0
    # shellcheck disable=SC2086
    kill -KILL $pids 2>/dev/null || true
    sleep 0.2
  done
  fail "Site süreçleri durdurulamadı (uid $1)."
}

write_pool() { # <domain> <uid>
  local uid="$2" tmp="$SITE_TMP/$2"
  mkdir -p "$SOCKETS"; chown root:root "$SOCKETS"; chmod 0711 "$SOCKETS"
  cat > "$POOLS/site-$uid.conf" <<POOL
; $1 — ops/scripts/site-user.sh üretir, elle değiştirmeyin.
[sp$uid]
user = sp$uid
group = sp$uid
listen = $SOCKETS/$uid.sock
listen.owner = $NGINX_UID
listen.group = $NGINX_UID
listen.mode = 0600
pm = ondemand
pm.max_children = 4
pm.process_idle_timeout = 30s
pm.max_requests = 500
php_admin_value[open_basedir] = $VHOSTS/$1/:$tmp/
php_admin_value[sys_temp_dir] = $tmp
php_admin_value[upload_tmp_dir] = $tmp
php_admin_value[session.save_path] = $tmp
php_value[upload_max_filesize] = 64M
php_value[post_max_size] = 64M
POOL
}

# Panel kullanıcısıyla çalışan ortak havuz yalnız henüz geçirilmemiş PHP sitesi
# varken gerekir. Yoksa aynı kapıda yetkisiz, boş bir havuz durur: sağlık
# kontrolü ve watchdog 9000'i yoklar. 127.0.0.1 kabul EDİLMEZ; edilseydi izole
# bir site bu havuza bağlanıp panel kullanıcısına geçebilirdi.
write_shared_pool() { # [kullanıcı]
  local user="${1:-}"
  if [ -z "$user" ]; then
    user=nobody
    # Durdurulmuş site yoksa cat hata döner; pipefail bunu "eski site yok" sayardı.
    if { cat "$CONF_DIR"/*.conf "$CONF_DIR"/*.conf.paused 2>/dev/null || true; } \
      | grep -cE '^[^#]*fastcgi_pass[[:space:]]+[0-9.]+:9000;' >/dev/null; then user="$PANEL_USER"; fi
  fi
  rm -f /etc/php84/php-fpm.d/www.conf
  cat > "$POOLS/studio-panel.conf" <<POOL
[global]
process_control_timeout = 10s

[studio-panel]
user = $user
group = $user
listen = 172.19.0.1:9000
listen.allowed_clients = 172.19.0.2
pm = dynamic
pm.max_children = 4
pm.start_servers = 1
pm.min_spare_servers = 1
pm.max_spare_servers = 2
pm.max_requests = 500
php_value[upload_max_filesize] = 64M
php_value[post_max_size] = 64M
POOL
}

fpm_master() { pgrep -o -f 'php-fpm: master' || true; }
reload_fpm() { # [beklenecek soket]
  local master i
  "$FPM" -t --fpm-config "$FPM_CONF" >&2 || return 1
  master="$(fpm_master)"
  if [ -n "$master" ]; then kill -USR2 "$master"
  else "$FPM" --fpm-config "$FPM_CONF" >/dev/null 2>&1 9>&- || return 1; fi
  for i in $(seq 1 100); do
    if [ -n "$(fpm_master)" ] && { [ -z "${1:-}" ] || [ -S "$1" ]; }; then return 0; fi
    sleep 0.2
  done
  return 1
}

lock() {
  mkdir -p "$REGISTRY"; chmod 0755 "$REGISTRY"
  exec 9> /run/studio-site-users.lock
  flock -w 60 9 || fail "Başka bir site işlemi sürüyor; biraz sonra tekrar deneyin."
}

do_release() {
  rm -f "/etc/php84/php-fpm.d/site-${SITE_UID:?}.conf"
  # Bu site birazdan yeniden ortak havuzu kullanacak.
  write_shared_pool "$PANEL_USER"
  reload_fpm || echo "  ! PHP-FPM yeniden yüklenemedi" >&2
  close_gate
  kill_site "$SITE_UID"
  hand_over "$SITE_UID" "$PANEL_UID" "$ROOT"
  forget_site "$SITE_UID"
  open_gate
  open_reading
}

# Komutu sitenin (izole değilse panelin) kullanıcısıyla çalıştırır: root, sitenin
# yazabildiği bir ağaçta yol izlemez.
as_owner() {
  local uid; uid="$(site_uid "$DOMAIN")"; uid="${uid:-$PANEL_UID}"
  setpriv --reuid="$uid" --regid="$uid" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all "$@"
}
# Nginx'in okuyamadığı içerik. Gizli kalması gerekebilecek dosyalar sayılmaz ve
# açılmaz: nokta ile başlayanlar, PHP kaynağı, anahtarlar, dökümler, yedekler.
# index.php istisnadır: izole sitede bağ denetimi (disable_symlinks) yüzünden
# Nginx klasörün ana sayfasını ararken onu açar, açamazsa 403 verir.
unreadable() { # <find eylemi...>
  local public="$ROOT/public"
  [ -d "$public" ] || return 0
  as_owner find "$public" -xdev -name '.*' -prune -o -type d ! -perm -005 "$@" 2>/dev/null || true
  as_owner find "$public" -xdev -name '.*' -prune -o -type f ! -perm -004 \
    \( -name index.php -o ! -name '*.php' \) ! -name '*.inc' ! -name '*.key' ! -name '*.pem' ! -name '*.sql*' ! -name '*.bak' ! -name '*.log' \
    ! -name '*.ini' ! -name '*.conf' ! -name '*.y*ml' ! -name '*.zip' ! -name '*.gz' "$@" 2>/dev/null || true
}

# v1.0.0 `public` dizinini 0700 bırakıyordu. Nginx köke girip oraya giremezse
# ana sayfa 403 verir; bu yüzden kapı açıldıktan SONRA çağrılmalı (sahibi de
# kapalı kapıdan geçemez). Diğer siteler zaten domain kökünde durdurulur.
open_reading() { unreadable -exec chmod go+rX {} +; }

case "$CMD" in
  isolate)
    need_domain; need_root_dir; lock
    SITE_UID="${3:-}"
    [[ "$SITE_UID" =~ ^[0-9]{5,9}$ ]] && [ "$SITE_UID" -gt "$MIN_UID" ] || fail "Geçersiz kullanıcı numarası."
    if [ -n "$(site_uid "$DOMAIN")" ]; then echo "✓ $DOMAIN zaten izole."; exit 0; fi
    if grep -rqsx "$SITE_UID" "$REGISTRY"; then fail "Kullanıcı numarası başka bir sitede: $SITE_UID"; fi
    setfacl -m "u:$NGINX_UID:r-x" "$ROOT" 2>/dev/null || fail "Dosya sistemi ACL desteklemiyor; site izole edilemez."
    undo() {
      trap - EXIT
      echo "» İzolasyon tamamlanamadı, geri alınıyor" >&2
      do_release >&2 || true
      exit 1
    }
    ensure_user "$SITE_UID"
    printf '%s\n' "$SITE_UID" > "$REGISTRY/$DOMAIN"
    trap undo EXIT
    close_gate
    keep_mail_private
    hand_over "$PANEL_UID" "$SITE_UID" "$ROOT"
    write_pool "$DOMAIN" "$SITE_UID"
    open_gate "$SITE_UID"
    open_reading
    reload_fpm "$SOCKETS/$SITE_UID.sock"
    trap - EXIT
    echo "✓ $DOMAIN izole edildi (uid $SITE_UID)."
    gate_all
    ;;
  release)
    need_domain; need_root_dir; lock; need_isolated
    do_release
    echo "✓ $DOMAIN panel kullanıcısına geri alındı."
    ;;
  refresh)
    lock
    before="$(cat "$POOLS/studio-panel.conf" 2>/dev/null || true)"
    write_shared_pool
    if [ "$before" != "$(cat "$POOLS/studio-panel.conf")" ]; then reload_fpm || fail "PHP-FPM yeniden yüklenemedi."; fi
    ;;
  reload)
    lock
    reload_fpm || fail "PHP-FPM yeniden yüklenemedi."
    ;;
  adopt)
    need_domain; need_root_dir; lock; need_isolated
    close_gate
    keep_mail_private
    hand_over "$PANEL_UID" "$SITE_UID" "$ROOT"
    open_gate "$SITE_UID"
    echo "✓ $DOMAIN dosyaları siteye verildi."
    ;;
  remove)
    need_domain; lock; need_isolated
    ROOT="${3:-}"
    # Yalnız panelin karantina dizinindeki, bu domaine ait klasör.
    [[ "$ROOT" =~ ^/var/www/vhosts/\.studio-panel-trash/([A-Za-z0-9.-]+)-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]] \
      && [ "${BASH_REMATCH[1]}" = "$DOMAIN" ] || fail "Geçersiz karantina dizini."
    rm -f "/etc/php84/php-fpm.d/site-${SITE_UID:?}.conf"
    reload_fpm || echo "  ! PHP-FPM yeniden yüklenemedi" >&2
    kill_site "$SITE_UID"
    if [ -d "$ROOT" ] && [ ! -L "$ROOT" ]; then
      close_gate
      hand_over "$SITE_UID" "$PANEL_UID" "$ROOT"
    fi
    forget_site "$SITE_UID"
    echo "✓ $DOMAIN havuzu kaldırıldı."
    ;;
  gate)
    need_domain; need_root_dir; lock
    # İzole site yoksa korunacak kimse de yok; mevcut kurulumun izinleri değişmez.
    if [ -n "$(ls -A "$REGISTRY")" ]; then gate; fi
    ;;
  check)
    need_domain; need_root_dir
    # Deneme domain dizininde değil, aynı dosya sistemindeki geçici bir dizinde.
    probe="$(mktemp -d "$VHOSTS/.sp-acl-XXXXXX")"
    if setfacl -m "u:$NGINX_UID:r-x" "$probe" 2>/dev/null; then echo acl=1; else echo acl=0; fi
    rmdir "$probe"
    echo "files=$(find "$ROOT" -xdev -type f | wc -l)"
    echo "foreign=$(find "$ROOT" -xdev -mindepth 1 -path "$ROOT/mail" -prune -o ! -user "$PANEL_UID" -print | wc -l)"
    outside=0
    while IFS= read -r -d '' link; do
      case "$(readlink -f "$link" || true)" in "$ROOT"/*|"") ;; *) outside=$((outside + 1)) ;; esac
    done < <(find "$ROOT" -xdev -path "$ROOT/mail" -prune -o -type l -print0)
    echo "outside_links=$outside"
    closed="$(unreadable -print | wc -l)"
    nginx_enters "$ROOT" || closed=$((closed + 1))
    echo "unreadable=$closed"
    # PHP dosyasında geçen başka bir domainin yolu: geçişten sonra okunamaz.
    echo "other_paths=$({ find "$ROOT" -xdev -type f -name '*.php' -exec grep -hoE '/var/www/vhosts/[A-Za-z0-9._-]+' {} + 2>/dev/null || true; } | sort -u | { grep -cvxF "$ROOT" || true; })"
    echo "shell_calls=$({ find "$ROOT" -xdev -type f -name '*.php' -exec grep -lE '(^|[^A-Za-z0-9_>:$])(exec|shell_exec|system|passthru|proc_open|popen)[[:space:]]*\(' {} + 2>/dev/null || true; } | wc -l)"
    ;;
  repair)
    need_domain; need_root_dir; lock
    open_reading
    # Domain kökü eski kurulumlarda 0700 kalmış olabilir.
    [ -n "$(site_uid "$DOMAIN")" ] || nginx_enters "$ROOT" || chmod go+rx "$ROOT"
    if [ -n "$(ls -A "$REGISTRY")" ]; then gate; fi
    ;;
  redis-usage)
    # Eski ortak Redis'in adresini içeren ayar dosyaları; geçişte hangi sitenin
    # taşınması gerektiğini gösterir.
    need_domain; need_root_dir
    { as_owner find "$ROOT" -xdev -maxdepth 5 -path "$ROOT/mail" -prune -o -type f -size -256k \
      \( -name 'wp-config.php' -o -name '.env' -o -name '.env.*' -o -name '*config*.php' -o -name 'settings*.php' -o -name 'env.php' \) \
      -exec grep -lE '6379|REDIS_HOST' {} + 2>/dev/null || true; } | head -20 | sed "s|^$ROOT/||"
    ;;
  usage)
    need_domain; need_root_dir
    du -sk "$ROOT" | cut -f1
    ;;
  cron)
    need_domain; need_root_dir; need_isolated
    [[ "${3:-}" =~ ^[0-9]{1,10}$ ]] || fail "Geçersiz görev numarası."
    command="$(head -c 4096)"
    [ -n "$command" ] || fail "Komut boş."
    # Panel yeniden başlasa da aynı görev iki kez çalışmaz.
    exec 8> "/run/studio-cron-$3.lock"
    flock -n 8 || fail "Önceki çalışma hâlâ sürüyor."
    cd "$ROOT"
    # Süreç sınırı sitenin bütün süreçlerini sayar. Bellek sınırı süreç başınadır.
    ( ulimit -c 0 -u 64 -v 1048576
      exec setpriv --reuid="$SITE_UID" --regid="$SITE_UID" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all \
        env -i PATH=/usr/bin:/bin HOME="$SITE_TMP/$SITE_UID" LANG=C.UTF-8 TMPDIR="$SITE_TMP/$SITE_UID" \
        nice -n 10 setsid sh -c "$command" ) </dev/null 8>&- &
    job=$!
    limit="${SITE_CRON_LIMIT:-1800}" code=0
    # Komutun açtığı bütün süreçler aynı grupta; süre dolunca grup birlikte kapanır.
    expired="/run/studio-cron-$3.timeout"
    rm -f "$expired"
    ( trap 'kill "$!" 2>/dev/null; exit 0' TERM
      sleep "$limit" & wait "$!"
      : > "$expired"
      kill -KILL -- "-$job" ) >/dev/null 2>&1 8>&- &
    timer=$!
    # Yönlendirme, bash'in "Killed" satırını kullanıcının çıktısından uzak tutar.
    { wait "$job"; } 2>/dev/null || code=$?
    kill "$timer" 2>/dev/null || true
    kill -KILL -- "-$job" 2>/dev/null || true
    if [ -e "$expired" ]; then
      rm -f "$expired"
      echo "Süre sınırı ($limit sn) doldu, görev durduruldu."
      code=124
    fi
    exit "$code"
    ;;
  exec|export)
    need_domain; need_root_dir; need_isolated
    drop=(setpriv --reuid="$SITE_UID" --regid="$SITE_UID" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all
      env -i PATH=/usr/bin:/bin HOME=/nonexistent LANG=C.UTF-8 TMPDIR="$SITE_TMP/$SITE_UID" STUDIO_SITE_WORKER=1)
    if [ "$CMD" = export ]; then
      exec "${drop[@]}" tar -C "$ROOT" --exclude=./mail -cf - .
    fi
    # İmajdaki kopya root'undur; panel dizinindeki kopyayı panel değiştirebilir.
    cd /opt/panel-template
    exec "${drop[@]}" node apps/api/dist/site-worker.js "$DOMAIN"
    ;;
  sync)
    lock
    find /etc/php84/php-fpm.d -maxdepth 1 -name 'site-*.conf' -delete
    isolated=0
    for entry in "$REGISTRY"/*; do
      [ -f "$entry" ] || continue
      DOMAIN="${entry##*/}"; need_domain; SITE_UID="$(site_uid "$DOMAIN")"
      if [ -z "$SITE_UID" ] || [ ! -d "$ROOT" ]; then echo "  ! $DOMAIN: site kaydı atlandı" >&2; continue; fi
      ensure_user "$SITE_UID"
      write_pool "$DOMAIN" "$SITE_UID"
      isolated=$((isolated + 1))
    done
    write_shared_pool
    # Nginx'in varsayılan 1 MB sınırı telefon fotoğrafına bile yetmez. PHP'deki
    # sınırla aynıdır; kendi sınırını yazan site ve panel etkilenmez.
    echo 'client_max_body_size 64m;' > /etc/nginx/conf.d/upload-limit.conf
    if [ "$isolated" -gt 0 ]; then gate_all; fi
    echo "✓ $isolated izole PHP sitesi hazır."
    ;;
  *)
    echo "Kullanım: $0 {isolate|release|refresh|reload|adopt|remove|gate|check|repair|usage|redis-usage|cron|exec|export|sync} [domain]" >&2
    exit 2
    ;;
esac
