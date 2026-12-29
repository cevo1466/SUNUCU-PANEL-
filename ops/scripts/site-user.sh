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
#   php-set <domain>         stdin'deki PHP sürümü ve ayarlarını dener ve uygular
#   php-finish <domain>      geçiş onaylandı: önceki sürümün havuzunu kapatır
#   php-undo <domain>        önceki sürüm ve ayarlara döner
#   pool <domain>            yanıt vermeyen havuzu yeniden kurar
#   php-probe <domain>       havuzun içinden gerçek sürüm ve ayarları okur (JSON)
#   php-ensure               sitelerin kullandığı PHP sürümlerini ve Apache'leri ayakta tutar
#   rehome <domain>          hesabın işlem sınırı eklenince veya kalkınca PHP'yi doğru gruba taşır
#   engine <domain> [klasör] siteye özel Apache'yi açar; klasör yoksa kapatır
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
# Sitenin PHP sürümü ve ayarları: ilk satır "version=85", sonrakiler havuz satırı.
SITE_PHP="$STATE/site-php"
# Kaydı olmayan site bu sürümle çalışır; v2.x kurulumlarında tek sürüm buydu.
DEFAULT_PHP=84
PHP_VERSIONS="83 84 85"
POOLS=/etc/php$DEFAULT_PHP/php-fpm.d
APACHE="$STATE/site-apache"
CONF_DIR=/etc/nginx/conf.d
# proxy-server imajındaki (nginx:alpine) nginx kullanıcısı.
NGINX_UID=101
MIN_UID=20000

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."

HERE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
CMD="${1:-}" DOMAIN="${2:-}" ROOT="" SITE_UID=""
# shellcheck source=ops/scripts/limits-lib.sh
source "$HERE/limits-lib.sh"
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
  rm -f "${REGISTRY:?}/${DOMAIN:?}" "${SOCKETS:?}/${1:?}.sock" "${SOCKETS:?}/${1:?}"-[0-9]*.sock
  rm -f "${SITE_PHP:?}/${DOMAIN:?}" "${SITE_PHP:?}/${DOMAIN:?}.old"
  rm -rf "${SITE_TMP:?}/${1:?}"
  rm -f "${LIMITS:?}/sites/${1:?}"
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

site_php() { # <domain>: 83 | 84 | 85
  local line=""
  if [ -f "$SITE_PHP/$1" ]; then read -r line < "$SITE_PHP/$1" || true; fi
  case " $PHP_VERSIONS " in *" ${line#version=} "*) printf '%s' "${line#version=}" ;; *) printf '%s' "$DEFAULT_PHP" ;; esac
}
# Varsayılan sürümün soket adı v2.x ile aynıdır: yükseltmede Nginx ayarı değişmez.
site_socket() { # <uid> <sürüm>
  if [ "$2" = "$DEFAULT_PHP" ]; then printf '%s' "$SOCKETS/$1.sock"; else printf '%s' "$SOCKETS/$1-$2.sock"; fi
}
# Havuz dosyalarını siler (istenirse bir sürümü saklar) ve değişen sürümleri yazar.
drop_pools() { # <uid> [saklanacak sürüm]
  local v
  for v in $PHP_VERSIONS; do
    [ "$v" != "${2:-}" ] || continue
    own_fpm_off "$1" "$v"
    [ -f "/etc/php$v/php-fpm.d/site-$1.conf" ] || continue
    rm -f "/etc/php${v:?}/php-fpm.d/site-${1:?}.conf"
    printf '%s ' "$v"
  done
}

# İşlem sınırı olan hesabın sitesi ortak PHP ana sürecinden ayrılır: işçiler, sınırların konduğu
# gruba ancak o grupta başlayan bir ana süreçten doğar. Dosyası /etc/php altında durmaz ki ortak
# ana süreç onu okumasın.
own_conf() { printf '%s' "$LIMITS/fpm/$1-$2.conf"; } # <uid> <sürüm>
own_master() { pgrep -o -f "^php-fpm: master process \($(own_conf "$1" "$2" | sed 's/\./\\./g')" || true; }
own_fpm_off() { # <uid> <sürüm>
  local pid i
  rm -f "$(own_conf "${1:?}" "${2:?}")"
  pid="$(own_master "$1" "$2")"
  [ -n "$pid" ] || return 0
  kill -QUIT "$pid" 2>/dev/null || true
  for i in $(seq 1 60); do [ -n "$(own_master "$1" "$2")" ] || return 0; sleep 0.2; done
  kill -KILL -- "$pid" 2>/dev/null || true
}
own_fpm_on() { # <uid> <sürüm>
  local conf master i socket
  conf="$(own_conf "$1" "$2")"; socket="$(site_socket "$1" "$2")"
  "/usr/sbin/php-fpm$2" -t --fpm-config "$conf" >&2 || return 1
  master="$(own_master "$1" "$2")"
  if [ -n "$master" ]; then kill -USR2 "$master"
  else ( enter_limits "$1"; exec "/usr/sbin/php-fpm$2" --fpm-config "$conf" ) >/dev/null 2>&1 9>&- || return 1; fi
  for i in $(seq 1 100); do
    if [ -n "$(own_master "$1" "$2")" ] && [ -S "$socket" ]; then return 0; fi
    sleep 0.2
  done
  return 1
}

write_pool() { # <domain> <uid>
  local uid="$2" tmp="$SITE_TMP/$2" version settings="" workers target
  version="$(site_php "$1")"
  if [ -f "$SITE_PHP/$1" ]; then settings="$(tail -n +2 "$SITE_PHP/$1")"; fi
  target="/etc/php$version/php-fpm.d/site-$uid.conf"
  if [ -n "$(limited_account "$uid")" ]; then
    mkdir -p "$LIMITS/fpm"; rm -f "$target"; target="$(own_conf "$uid" "$version")"
  else rm -f "$(own_conf "$uid" "$version")"; fi
  workers="$(sed -n 's/^; workers=\([0-9]*\)$/\1/p' <<<"$settings")"
  mkdir -p "$SOCKETS"; chown root:root "$SOCKETS"; chmod 0711 "$SOCKETS"
  {
    if [ "$target" = "$(own_conf "$uid" "$version")" ]; then
      printf '[global]\nprocess_control_timeout = 10s\nerror_log = /var/log/php%s/error.log\n' "$version"
    fi
    cat <<POOL
; $1 — ops/scripts/site-user.sh üretir, elle değiştirmeyin.
[sp$uid]
user = sp$uid
group = sp$uid
listen = $(site_socket "$uid" "$version")
listen.owner = $NGINX_UID
listen.group = sp$uid
listen.mode = 0660
pm = ondemand
pm.max_children = ${workers:-4}
pm.status_path = /sp-status
ping.path = /sp-ping
pm.process_idle_timeout = 30s
pm.max_requests = 500
php_admin_value[open_basedir] = $VHOSTS/$1/:$tmp/
php_admin_value[sys_temp_dir] = $tmp
php_admin_value[upload_tmp_dir] = $tmp
php_admin_value[session.save_path] = $tmp
php_admin_flag[log_errors] = on
php_admin_value[error_log] = $tmp/php-error.log
POOL
    case "$settings" in *upload_max_filesize*) ;; *) printf 'php_value[upload_max_filesize] = 64M\nphp_value[post_max_size] = 64M\n' ;; esac
    case "$settings" in *opcache.enable*) ;; *) echo 'php_admin_flag[opcache.enable] = off' ;; esac
    printf '%s\n' "$settings"
  } > "$target"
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
php_admin_flag[opcache.enable] = off
POOL
}

# Her sürümün ayrı ana süreci vardır; varsayılan dışındakiler yalnız o sürümü
# kullanan site varken çalışır.
fpm_master() { pgrep -o -f "^php-fpm: master process \(/etc/php$1/" || true; }
fpm_wanted() { [ "$1" = "$DEFAULT_PHP" ] || [ -n "$(find "/etc/php$1/php-fpm.d" -maxdepth 1 -name 'site-*.conf' -print -quit)" ]; }
reload_fpm() { # [beklenecek soket] [sürüm]
  local version="${2:-$DEFAULT_PHP}" conf master i
  # Beklenen soket sınırlı bir siteninse onun kendi ana süreci yenilenir, ortak olan değil.
  if [ -n "${1:-}" ] && [ -n "$SITE_UID" ] && [ -f "$(own_conf "$SITE_UID" "$version")" ]; then own_fpm_on "$SITE_UID" "$version"; return; fi
  conf="/etc/php$version/php-fpm.conf"
  master="$(fpm_master "$version")"
  if ! fpm_wanted "$version"; then
    if [ -n "$master" ]; then kill -QUIT "$master" 2>/dev/null || true; fi
    return 0
  fi
  if [ "$version" != "$DEFAULT_PHP" ]; then
    rm -f "/etc/php${version:?}/php-fpm.d/www.conf"
    printf '[global]\nprocess_control_timeout = 10s\n' > "/etc/php$version/php-fpm.d/00-panel.conf"
  fi
  "/usr/sbin/php-fpm$version" -t --fpm-config "$conf" >&2 || return 1
  if [ -n "$master" ]; then kill -USR2 "$master"
  else "/usr/sbin/php-fpm$version" --fpm-config "$conf" >/dev/null 2>&1 9>&- || return 1; fi
  for i in $(seq 1 100); do
    if [ -n "$(fpm_master "$version")" ] && { [ -z "${1:-}" ] || [ -S "$1" ]; }; then return 0; fi
    sleep 0.2
  done
  return 1
}
reload_versions() { local v; for v in "$@"; do reload_fpm "" "$v" || echo "  ! PHP $v yeniden yüklenemedi" >&2; done; }
# Havuz gerçekten yanıt veriyor mu? Soketin varlığı tek başına kanıt değildir.
fpm_answers() { # <soket>
  local i
  for i in $(seq 1 25); do
    if [ "$(python3 "$HERE/fcgi.py" "$1" /sp-ping 2>/dev/null)" = pong ]; then return 0; fi
    sleep 0.2
  done
  return 1
}

# Panelden gelen ayar satırı yalnız bu adlarla ve bu biçimde kabul edilir: dosya
# root'un FPM ayarına eklendiği için başka hiçbir satır geçemez.
check_php_settings() { # stdin
  local line
  local size='^php_admin_value\[(memory_limit|upload_max_filesize|post_max_size)\] = [0-9]{1,5}M$'
  local number='^php_admin_value\[(max_input_vars|opcache\.revalidate_freq|session\.gc_maxlifetime)\] = [0-9]{1,6}$'
  local value='^php_value\[(max_execution_time|max_input_time|error_reporting)\] = [0-9]{1,5}$'
  local limit='^request_terminate_timeout = [0-9]{1,5}s$'
  local flag='^php_admin_flag\[(display_errors|log_errors|opcache\.enable|opcache\.validate_timestamps|allow_url_fopen|short_open_tag)\] = (on|off)$'
  local zone='^php_admin_value\[date\.timezone\] = [A-Za-z]{1,20}(/[A-Za-z_]{1,30}){0,2}$'
  local functions='^php_admin_value\[disable_functions\] = [a-z_,]{1,300}$'
  local workers='^; workers=[1-9][0-9]{0,2}$'
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    [[ "$line" =~ $size || "$line" =~ $number || "$line" =~ $value || "$line" =~ $limit || "$line" =~ $flag \
      || "$line" =~ $zone || "$line" =~ $functions || "$line" =~ $workers ]] || fail "PHP ayarı kabul edilmedi: ${line:0:80}"
    printf '%s\n' "$line"
  done
}

# --- Siteye özel Apache ---
# Seçilen sitede .htaccess çalışsın diye Nginx'in arkasında, SİTENİN KULLANICISIYLA
# ayrı bir Apache açılır. Ortak bir Apache bütün sitelerin PHP soketlerine erişebilir;
# .htaccess içindeki SetHandler bir siteyi komşusunun kullanıcısına geçirirdi.
APACHE_MODULES="mpm_event unixd authz_core authz_host authz_user authz_groupfile authn_core authn_file auth_basic access_compat dir mime rewrite headers expires alias setenvif env filter deflate log_config remoteip proxy proxy_fcgi reqtimeout negotiation autoindex"
# Site numarası 20000'den başlar; 40000 altındaki portlar panel ve uygulamalarındır.
apache_port() { printf '%s' "$((40000 + $1 - MIN_UID))"; }
as_site() { # <uid> <komut...>
  local uid="$1"; shift
  ( enter_limits "$uid"
    exec setpriv --reuid="$uid" --regid="$uid" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all \
      env -i PATH=/usr/sbin:/usr/bin:/bin LANG=C.UTF-8 "$@" 9>&- )
}
# Pid dosyasını site yazabilir; numara yalnız sitenin KENDİ süreciyse sayılır.
apache_alive() { # <uid>
  local pid
  pid="$(head -c 10 "$SITE_TMP/$1/apache.pid" 2>/dev/null | tr -cd 0-9 || true)"
  [ -n "$pid" ] && site_pids "$1" | grep -xF "$pid" >/dev/null
}
apache_start() { # <uid>
  local i
  as_site "$1" httpd -t -f "$APACHE/$1.conf" >&2 || return 1
  if apache_alive "$1"; then as_site "$1" httpd -k graceful -f "$APACHE/$1.conf" >&2 || return 1; return 0; fi
  rm -f "${SITE_TMP:?}/${1:?}/apache.pid"
  as_site "$1" httpd -k start -f "$APACHE/$1.conf" >&2 || return 1
  for i in $(seq 1 50); do if apache_alive "$1"; then return 0; fi; sleep 0.1; done
  return 1
}
apache_off() { # <uid>
  [ -f "$APACHE/$1.conf" ] || return 0
  if apache_alive "$1"; then as_site "$1" httpd -k stop -f "$APACHE/$1.conf" >/dev/null 2>&1 || true; fi
  rm -f "${APACHE:?}/${1:?}.conf" "${SITE_TMP:?}/${1:?}/apache.pid"
}
apache_conf() { # <site klasörü>
  local tmp="$SITE_TMP/$SITE_UID" module
  cat <<CONF
# $DOMAIN — ops/scripts/site-user.sh üretir, elle değiştirmeyin.
ServerRoot /usr
ServerName $DOMAIN
Listen 172.19.0.1:$(apache_port "$SITE_UID")
CONF
  for module in $APACHE_MODULES; do echo "LoadModule ${module}_module lib/apache2/mod_$module.so"; done
  cat <<CONF
PidFile $tmp/apache.pid
DefaultRuntimeDir $tmp
Mutex pthread
ErrorLog $tmp/apache-error.log
LogLevel warn
ServerTokens Prod
ServerSignature Off
TraceEnable Off
FileETag MTime Size
StartServers 1
ServerLimit 2
ThreadsPerChild 25
MaxRequestWorkers 50
MinSpareThreads 5
MaxSpareThreads 30
TypesConfig /etc/apache2/mime.types
RemoteIPHeader X-Real-IP
RemoteIPInternalProxy 172.19.0.2
SetEnvIf X-Forwarded-Proto ^https$ HTTPS=on
DocumentRoot $1
DirectoryIndex index.php index.html index.htm
AccessFileName .htaccess
# Yalnız Nginx bağlanabilir: güvenlik duvarı ve erişim kuralları oradadır.
RewriteEngine On
RewriteCond expr "%{CONN_REMOTE_ADDR} != '172.19.0.2'"
RewriteRule ^ - [F]
<Directory />
  AllowOverride None
  Options None
  Require all denied
</Directory>
<Directory $1>
  AllowOverride FileInfo AuthConfig Indexes Limit Options=Indexes,MultiViews,SymLinksIfOwnerMatch,FollowSymLinks
  Options SymLinksIfOwnerMatch
  Require all granted
</Directory>
<FilesMatch "^\.(ht|env|git|user\.ini)">
  Require all denied
</FilesMatch>
<FilesMatch "\.php\$">
  SetHandler "proxy:unix:$(site_socket "$SITE_UID" "$(site_php "$DOMAIN")")|fcgi://localhost"
</FilesMatch>
<Proxy "fcgi://localhost">
  ProxySet timeout=3600
</Proxy>
CONF
}
apache_on() { # <site klasörü>
  local conf="$APACHE/$SITE_UID.conf" old=""
  mkdir -p "$APACHE"; chmod 0755 "$APACHE"
  if [ -f "$conf" ]; then old="$(cat "$conf")"; fi
  apache_conf "$1" > "$conf"
  chmod 0644 "$conf"
  if ! apache_start "$SITE_UID"; then
    if [ -n "$old" ]; then printf '%s\n' "$old" > "$conf"; apache_start "$SITE_UID" || true; else rm -f "${conf:?}"; fi
    fail "Apache bu site için açılamadı."
  fi
}
# PHP sürümü değişince Apache yeni sokete bağlanır.
apache_retarget() {
  local docroot
  [ -f "$APACHE/$SITE_UID.conf" ] || return 0
  docroot="$(sed -n 's/^DocumentRoot //p' "$APACHE/$SITE_UID.conf")"
  apache_on "$docroot"
}

lock() {
  mkdir -p "$REGISTRY"; chmod 0755 "$REGISTRY"
  exec 9> /run/studio-site-users.lock
  flock -w 60 9 || fail "Başka bir site işlemi sürüyor; biraz sonra tekrar deneyin."
}

do_release() {
  local dropped
  apache_off "$SITE_UID"
  dropped="$(drop_pools "$SITE_UID")"
  # shellcheck disable=SC2086
  reload_versions ${dropped//$DEFAULT_PHP/}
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
  local public="$ROOT/public" chosen
  # Yayındaki site klasörü değiştirilmişse o okunur.
  chosen="$(sed -n 's/^[[:space:]]*root[[:space:]]\{1,\}\(\/[^;]*\);.*/\1/p' "$CONF_DIR/$DOMAIN.conf" 2>/dev/null | grep -F "$ROOT/" | head -1 || true)"
  if [ -n "$chosen" ]; then public="$chosen"; fi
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
    version="$(site_php "$DOMAIN")"
    reload_fpm "$(site_socket "$SITE_UID" "$version")" "$version"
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
    for version in $PHP_VERSIONS; do reload_fpm "" "$version" || fail "PHP $version yeniden yüklenemedi."; done
    # Eklenti ayarı değişmiş olabilir: sınırlı sitelerin ana süreçleri de yenilenir.
    for entry in "$LIMITS"/fpm/*.conf; do
      [ -f "$entry" ] || continue
      entry="${entry##*/}"; entry="${entry%.conf}"
      own_fpm_on "${entry%-*}" "${entry##*-}" || fail "PHP ${entry##*-} yeniden yüklenemedi."
    done
    ;;
  php-ensure)
    lock
    for version in $PHP_VERSIONS; do
      [ "$version" != "$DEFAULT_PHP" ] || continue
      if fpm_wanted "$version" && [ -z "$(fpm_master "$version")" ]; then
        echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] PHP $version çalışmıyor, başlatılıyor"
        reload_fpm "" "$version" || true
      fi
    done
    for entry in "$LIMITS"/fpm/*.conf; do
      [ -f "$entry" ] || continue
      entry="${entry##*/}"; entry="${entry%.conf}"; uid="${entry%-*}"
      grep -q "^sp$uid:" /etc/passwd || continue
      if [ -z "$(own_master "$uid" "${entry##*-}")" ]; then
        echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] Sınırlı sitenin PHP'si ($uid) çalışmıyor, başlatılıyor"
        own_fpm_on "$uid" "${entry##*-}" || true
      fi
    done
    for entry in "$APACHE"/*.conf; do
      [ -f "$entry" ] || continue
      uid="${entry##*/}"; uid="${uid%.conf}"
      # Kullanıcısı silinmiş sitenin artığı başlatılmaz.
      grep -q "^sp$uid:" /etc/passwd || continue
      if ! apache_alive "$uid"; then
        echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] Apache ($uid) çalışmıyor, başlatılıyor"
        apache_start "$uid" || true
      fi
    done
    ;;
  php-set)
    need_domain; need_root_dir; lock; need_isolated
    IFS= read -r first || true
    [[ "$first" =~ ^version=([0-9]{2})$ ]] || fail "PHP sürümü belirtilmedi."
    version="${BASH_REMATCH[1]}"
    case " $PHP_VERSIONS " in *" $version "*) ;; *) fail "Desteklenmeyen PHP sürümü: $version" ;; esac
    if [ "$version" != "$(site_php "$DOMAIN")" ] && python3 -c 'import json,sys; sys.exit(sys.argv[1] not in json.load(open("/var/lib/panel-state/php/php.json"))["off_versions"])' "$version" 2>/dev/null; then
      fail "PHP ${version:0:1}.${version:1} yeni seçime kapalı."
    fi
    [ -x "/usr/sbin/php-fpm$version" ] || fail "PHP $version bu sunucuda kurulu değil. Altyapı güncellemesi gerekiyor."
    settings="$(check_php_settings)"
    mkdir -p "$SITE_PHP"; chmod 0755 "$SITE_PHP"
    record="$SITE_PHP/$DOMAIN" before="$(site_php "$DOMAIN")"
    if [ -f "$record" ]; then cp -p "$record" "$record.old"; else printf 'version=%s\n' "$before" > "$record.old"; fi
    printf 'version=%s\n%s\n' "$version" "$settings" > "$record.new"
    chmod 0644 "$record.new"; mv -f "$record.new" "$record"
    socket="$(site_socket "$SITE_UID" "$version")"
    write_pool "$DOMAIN" "$SITE_UID"
    if ! reload_fpm "$socket" "$version" || ! fpm_answers "$socket"; then
      # Eski sürümün havuzu hiç kapanmadı; yalnız kayıt ve yeni havuz geri alınır.
      cp -p "$record.old" "$record"
      write_pool "$DOMAIN" "$SITE_UID"
      if [ -n "$(limited_account "$SITE_UID")" ]; then
        if [ "$before" = "$version" ]; then own_fpm_on "$SITE_UID" "$version" || true; else own_fpm_off "$SITE_UID" "$version"; fi
      elif [ "$before" = "$version" ]; then reload_versions "$before"
      else rm -f "/etc/php${version:?}/php-fpm.d/site-${SITE_UID:?}.conf"; reload_versions "$before" "$version"; fi
      fail "PHP bu ayarlarla açılmadı; önceki ayar korunuyor."
    fi
    apache_retarget
    echo "previous=$before"
    ;;
  php-finish)
    need_domain; lock; need_isolated
    # shellcheck disable=SC2046
    reload_versions $(drop_pools "$SITE_UID" "$(site_php "$DOMAIN")")
    rm -f "${SITE_PHP:?}/${DOMAIN:?}.old"
    ;;
  php-undo)
    need_domain; need_root_dir; lock; need_isolated
    [ -f "$SITE_PHP/$DOMAIN.old" ] || fail "Geri dönülecek PHP ayarı yok."
    mv -f "$SITE_PHP/$DOMAIN.old" "$SITE_PHP/$DOMAIN"
    version="$(site_php "$DOMAIN")"
    write_pool "$DOMAIN" "$SITE_UID"
    reload_fpm "$(site_socket "$SITE_UID" "$version")" "$version" || fail "Önceki PHP havuzu açılamadı."
    apache_retarget
    ;;
  pool)
    need_domain; need_root_dir; lock; need_isolated
    version="$(site_php "$DOMAIN")"; socket="$(site_socket "$SITE_UID" "$version")"
    write_pool "$DOMAIN" "$SITE_UID"
    # Ana süreç yeniden yüklenirken soketi eskisinden devralır: silinmiş soket dosyası geri gelmez.
    # Yalnız o durumda sürümün ana süreci kapatılıp açılır; aynı sürümdeki siteler bir an bekler.
    if ! { reload_fpm "$socket" "$version" && fpm_answers "$socket"; }; then
      echo "» PHP $version ana süreci baştan başlatılıyor"
      if [ -f "$(own_conf "$SITE_UID" "$version")" ]; then own_fpm_off "$SITE_UID" "$version"; write_pool "$DOMAIN" "$SITE_UID"; master=""
      else master="$(fpm_master "$version")"; fi
      if [ -n "$master" ]; then
        kill -QUIT "$master" 2>/dev/null || true
        for _ in $(seq 1 75); do [ -n "$(fpm_master "$version")" ] || break; sleep 0.2; done
      fi
      reload_fpm "$socket" "$version" || true
      fpm_answers "$socket" || fail "PHP havuzu yanıt vermiyor. Ayrıntı: /var/log/php$version/error.log"
    fi
    echo "✓ $DOMAIN PHP havuzu yanıt veriyor."
    ;;
  rehome)
    need_domain; need_root_dir; lock; need_isolated
    version="$(site_php "$DOMAIN")"; socket="$(site_socket "$SITE_UID" "$version")"
    # Aynı soketi iki ana süreç dinleyemez: önce eskisi bırakır, sonra yenisi açar (bir saniyenin altında).
    own_fpm_off "$SITE_UID" "$version"
    if [ -n "$(limited_account "$SITE_UID")" ]; then
      write_pool "$DOMAIN" "$SITE_UID"
      reload_fpm "" "$version" || fail "PHP $version yeniden yüklenemedi."
      for _ in $(seq 1 50); do [ -S "$socket" ] || break; sleep 0.1; done
    else write_pool "$DOMAIN" "$SITE_UID"; fi
    reload_fpm "$socket" "$version" && fpm_answers "$socket" || fail "PHP havuzu yeni grupta açılamadı."
    echo "✓ $DOMAIN PHP havuzu taşındı."
    ;;
  php-probe)
    need_domain; need_root_dir; need_isolated
    # Dosya web kökünün dışındadır ve yalnız sitenin kendi soketinden çağrılır; hemen silinir.
    probe="$SITE_TMP/$SITE_UID/sp-probe-$$.php"
    trap 'rm -f "${probe:?}"' EXIT
    as_site "$SITE_UID" sh -c 'umask 077; cat > "$1"' sh "$probe" < "$HERE/php-probe.php"
    python3 "$HERE/fcgi.py" "$(site_socket "$SITE_UID" "$(site_php "$DOMAIN")")" /sp-probe.php "$probe"
    ;;
  engine)
    need_domain; need_root_dir; lock; need_isolated
    if [ -z "${3:-}" ]; then apache_off "$SITE_UID"; exit 0; fi
    docroot="$(as_owner readlink -f "$ROOT/$3" || true)"
    case "$docroot/" in "$ROOT/mail/"*) fail "Posta klasörü yayınlanamaz." ;; "$ROOT"/*) ;; *) fail "Site klasörü domain dizininin dışında." ;; esac
    [[ "$docroot" =~ ^[A-Za-z0-9._/-]+$ ]] || fail "Site klasörünün adında desteklenmeyen karakter var."
    apache_on "$docroot"
    echo "port=$(apache_port "$SITE_UID")"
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
    apache_off "$SITE_UID"
    # shellcheck disable=SC2046
    reload_versions $(drop_pools "$SITE_UID")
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
    ( enter_limits "$SITE_UID"
      ulimit -c 0 -u 64 -v 1048576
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
    for version in $PHP_VERSIONS; do
      find "/etc/php$version/php-fpm.d" -maxdepth 1 -name 'site-*.conf' -delete 2>/dev/null || true
    done
    rm -f "${LIMITS:?}"/fpm/*.conf
    # Gruplar bellekte durur; havuzlar yazılmadan önce son ayarla yeniden kurulur.
    "$HERE/limits-ctl.py" boot >/dev/null || echo "  ! hesap sınırları kurulamadı; panel birkaç dakika içinde yeniden dener" >&2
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
    # Hash kovası varsayılan 64 bayttır: "www." ile 60 karakteri geçen alan adı nginx -t'yi düşürüyordu.
    printf '%s\n' 'client_max_body_size 64m;' 'server_names_hash_bucket_size 512;' 'server_names_hash_max_size 4096;' > /etc/nginx/conf.d/upload-limit.conf
    if [ "$isolated" -gt 0 ]; then gate_all; fi
    # Staging kopyaları ilk istekten önce dışarıya kapalı olsun.
    "$HERE/wp-ctl.py" offline-sync - >/dev/null || echo "  ! kopyaların ağ engeli kurulamadı; panel birkaç dakika içinde yeniden dener" >&2
    echo "✓ $isolated izole PHP sitesi hazır."
    ;;
  *)
    echo "Kullanım: $0 {isolate|release|refresh|reload|adopt|remove|gate|check|repair|usage|redis-usage|cron|exec|export|sync|rehome|php-set|php-finish|php-undo|php-probe|php-ensure|engine} [domain]" >&2
    exit 2
    ;;
esac
