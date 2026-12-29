#!/usr/bin/env bash
set -Eeuo pipefail

STATE=/var/lib/panel-state
PANEL=/var/www/vhosts/studio-panel
export HOME=/root

log() { printf '[panel] %s\n' "$*"; }
die() { printf '[panel] HATA: %s\n' "$*" >&2; exit 1; }
# Beklenmeyen bir hata açılışı sessizce bitirmesin: hangi komut olduğu yazılır.
trap 'log "HATA: $LINENO. satırdaki komut $? koduyla bitti: $BASH_COMMAND" >&2' ERR
rm -f /run/panel-boot-failed /run/panel-boot-done
need() { [[ -n "${!1:-}" ]] || die "$1 eksik"; }
for key in PANEL_HOSTNAME MAIL_HOSTNAME SERVER_PUBLIC_IP PANEL_OWNER_EMAIL DATABASE_URL STUDIO_PG_PASSWORD SESSION_SECRET PANEL_SHELL_USER MYSQL_ADMIN_PASSWORD; do need "$key"; done

# Site kullanıcısı başka sitenin ya da servisin süreçlerini, komut satırlarını ve çekirdek günlüğünü görmesin.
mount -o "remount,hidepid=2,gid=$(id -g "$PANEL_SHELL_USER")" /proc 2>/dev/null || log "UYARI: Süreç listesi siteler arasında gizlenemedi"
chmod 0600 /dev/kmsg 2>/dev/null || true

# cgroup v2'de içinde süreç duran grubun alt gruplarına sınır konamaz. Açılıştaki süreçler ayrı bir gruba alınır;
# hesap sınırları (limits-ctl.py) ve iç Docker'ın kendi sınırları ancak böyle çalışır. Konteynerin kendi cgroup
# ad alanı yoksa kök, sunucunun köküdür ve dokunulmaz.
if [[ -f /sys/fs/cgroup/cgroup.controllers && "$(cat /proc/self/cgroup)" == '0::/' ]]; then
  mkdir -p /sys/fs/cgroup/panel
  while read -r pid; do echo "$pid" > /sys/fs/cgroup/panel/cgroup.procs || true; done 2>/dev/null < <(cat /sys/fs/cgroup/cgroup.procs)
  for controller in $(cat /sys/fs/cgroup/cgroup.controllers); do
    echo "+$controller" > /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null || true
  done
fi

mkdir -p "$STATE" /var/www/vhosts /etc/nginx
# Domain creation runs as the panel account; the bind-mount root must be
# writable even when Docker created the host directory as root.
chown "$PANEL_SHELL_USER:$PANEL_SHELL_USER" /var/www/vhosts
if [[ ! -f "$PANEL/package.json" ]]; then
  mkdir -p "$PANEL"
  cp -a /opt/panel-template/. "$PANEL/"
  chown -R "$PANEL_SHELL_USER:$PANEL_SHELL_USER" "$PANEL"
  log "Temiz panel kodu kuruldu"
fi
mkdir -p "$PANEL/ops/generated" "$PANEL/ops/backups" "$PANEL/ops/run" /var/www/vhosts/_acme/.well-known/acme-challenge
# Eski sürümde root olarak yazılmış ayar dosyaları panele geri verilir.
chown -hR "$PANEL_SHELL_USER:$PANEL_SHELL_USER" "$PANEL/ops/generated"
chown "$PANEL_SHELL_USER:$PANEL_SHELL_USER" "$PANEL/ops" "$PANEL/ops/generated" "$PANEL/ops/backups" "$PANEL/ops/run" /var/www/vhosts/_acme

# Cron and helper scripts read this file. It is generated from Docker's
# environment and never copied into the image or Git repository.
umask 077
# Panel bu dosyanın yerine bağ koyduysa root onun hedefine yazmasın.
rm -f "$PANEL/.env.loopkit"
cat > "$PANEL/.env.loopkit" <<EOF
PANEL_DISPLAY_NAME="$PANEL_DISPLAY_NAME"
PANEL_OWNER_EMAIL=$PANEL_OWNER_EMAIL
PANEL_HOSTNAME=$PANEL_HOSTNAME
MAIL_HOSTNAME=$MAIL_HOSTNAME
PANEL_DOMAIN_PENDING=${PANEL_DOMAIN_PENDING:-0}
SERVER_PUBLIC_IP=$SERVER_PUBLIC_IP
DATABASE_URL=$DATABASE_URL
STUDIO_PG_USER=$STUDIO_PG_USER
STUDIO_PG_PASSWORD=$STUDIO_PG_PASSWORD
STUDIO_PG_DATABASE=$STUDIO_PG_DATABASE
SESSION_SECRET=$SESSION_SECRET
MYSQL_ADMIN_USER=$MYSQL_ADMIN_USER
MYSQL_ADMIN_PASSWORD=$MYSQL_ADMIN_PASSWORD
ALLOW_PUBLIC_REGISTRATION=false
ADMINER_URL=/adminer
DNS_PRIMARY_NS=${DNS_PRIMARY_NS:-}
DNS_SECONDARY_NS=${DNS_SECONDARY_NS:-}
DNS_HOSTMASTER_EMAIL=${DNS_HOSTMASTER_EMAIL:-}
EOF
write_optional_secret() {
  local name="$1" value="$2" escaped
  [[ "$value" != *$'\n'* && "$value" != *$'\r'* ]] || die "$name satır sonu içeremez"
  escaped=${value//\'/\'\\\'\'}
  printf "%s='%s'\n" "$name" "$escaped" >> "$PANEL/.env.loopkit"
}
write_optional_secret CLOUDFLARE_API_TOKEN "${CLOUDFLARE_API_TOKEN:-}"
write_optional_secret HETRIX_API_KEY "${HETRIX_API_KEY:-}"
write_optional_secret TELEGRAM_BOT_TOKEN "${TELEGRAM_BOT_TOKEN:-}"
write_optional_secret TELEGRAM_CHAT_ID "${TELEGRAM_CHAT_ID:-}"
chown "$PANEL_SHELL_USER:$PANEL_SHELL_USER" "$PANEL/.env.loopkit"
chmod 0600 "$PANEL/.env.loopkit"

persist_dir() {
  local name="$1" dest="$2" template="${3:-}"
  if [[ ! -e "$STATE/$name/.ready" ]]; then
    mkdir -p "$STATE/$name"
    if [[ -n "$template" && -d "$template" ]]; then cp -a "$template/." "$STATE/$name/"; fi
    touch "$STATE/$name/.ready"
  fi
  rm -rf "$dest"
  ln -s "$STATE/$name" "$dest"
}
persist_dir postfix /etc/postfix /opt/panel-config-defaults/postfix
persist_dir dovecot /etc/dovecot /opt/panel-config-defaults/dovecot
persist_dir bind /etc/bind /opt/panel-config-defaults/bind
persist_dir opendkim /etc/opendkim /opt/panel-config-defaults/opendkim
persist_dir letsencrypt /etc/letsencrypt
persist_dir mysql /var/lib/mysql
persist_dir nginx-conf /etc/nginx/conf.d
persist_dir postfix-spool /var/spool/postfix /var/spool/postfix
persist_dir pure-ftpd /etc/pure-ftpd
chmod 0755 "$STATE" "$STATE/postfix" "$STATE/dovecot" "$STATE/opendkim" \
  "$STATE/nginx-conf" "$STATE/postfix-spool" "$STATE/pure-ftpd"
# Eski sürüm bunları yalnız root'a açık bırakabiliyordu: OpenDKIM anahtarları,
# panel de yayındaki Nginx ayarını okuyamıyordu.
if [[ -d "$STATE/opendkim/keys" ]]; then find "$STATE/opendkim/keys" -type d -exec chmod 0755 {} +; fi
find "$STATE/nginx-conf" -maxdepth 1 -type f -name '*.conf*' ! -name '00-panel-edge.conf' -exec chmod 0644 {} +
if [[ -f "$STATE/nginx-conf/00-panel-edge.conf" ]]; then chmod 0600 "$STATE/nginx-conf/00-panel-edge.conf"; fi
mkdir -p "$STATE/ssl" /var/bind /run/opendkim /var/run/named
chown mysql:mysql "$STATE/mysql"
chown named:named /var/bind /var/run/named
chown opendkim:opendkim /run/opendkim

if [[ ! -f "$STATE/ssl/mail-key.pem" ]]; then
  openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 30 \
    -subj "/CN=$MAIL_HOSTNAME" \
    -keyout "$STATE/ssl/mail-key.pem" -out "$STATE/ssl/mail-cert.pem" >/dev/null 2>&1
fi
chmod 0600 "$STATE/ssl/mail-key.pem"
ln -sf "$STATE/ssl/mail-key.pem" /etc/ssl/private/mail-key.pem
ln -sf "$STATE/ssl/mail-cert.pem" /etc/ssl/private/mail-cert.pem
if [[ ! -f "$STATE/ssl/pure-ftpd.pem" ]]; then
  cat "$STATE/ssl/mail-cert.pem" "$STATE/ssl/mail-key.pem" > "$STATE/ssl/pure-ftpd.pem"
  chmod 0600 "$STATE/ssl/pure-ftpd.pem"
fi
ln -sf "$STATE/ssl/pure-ftpd.pem" /etc/ssl/private/pure-ftpd.pem

if [[ ! -f "$STATE/postfix/.panel-configured" ]]; then
  postconf -e "myhostname = $MAIL_HOSTNAME"
  postconf -e 'mydestination = localhost'
  postconf -e 'inet_protocols = ipv4'
  postconf -e 'mynetworks = 127.0.0.0/8, [::1]/128'
  postconf -e 'virtual_mailbox_base = /var/www/vhosts'
  postconf -e 'virtual_mailbox_domains = lmdb:/etc/postfix/vmailbox_domains'
  postconf -e 'virtual_transport = lmtp:unix:private/dovecot-lmtp'
  postconf -e 'smtpd_relay_restrictions = permit_mynetworks, permit_sasl_authenticated, reject_unauth_destination'
  postconf -e 'smtpd_sasl_type = dovecot'
  postconf -e 'smtpd_sasl_path = private/auth'
  postconf -e 'smtpd_sender_login_maps = regexp:/etc/postfix/sender_login.regexp'
  postconf -e 'smtpd_tls_cert_file = /etc/ssl/private/mail-cert.pem'
  postconf -e 'smtpd_tls_key_file = /etc/ssl/private/mail-key.pem'
  postconf -e 'smtpd_tls_security_level = may'
  postconf -e 'smtp_tls_security_level = may'
  postconf -e 'smtpd_milters = inet:localhost:8891'
  postconf -e 'non_smtpd_milters = inet:localhost:8891'
  postconf -e 'milter_default_action = accept'
  postconf -e 'milter_protocol = 6'
  touch /etc/postfix/sender_login.regexp /etc/postfix/vmailbox_domains
  postmap lmdb:/etc/postfix/vmailbox_domains
  cat >> /etc/postfix/master.cf <<'EOF'
submission inet n - n - - smtpd
  -o smtpd_tls_security_level=encrypt
  -o smtpd_sasl_auth_enable=yes
  -o smtpd_relay_restrictions=permit_sasl_authenticated,reject
  -o smtpd_sasl_type=dovecot
  -o smtpd_sasl_path=private/auth
  -o smtpd_sasl_security_options=noanonymous
smtps inet n - n - - smtpd
  -o smtpd_tls_wrappermode=yes
  -o smtpd_sasl_auth_enable=yes
  -o smtpd_relay_restrictions=permit_sasl_authenticated,reject
EOF
  touch "$STATE/postfix/.panel-configured"
fi
postconf -e "myhostname = $MAIL_HOSTNAME"
# Bu veritabanı yokken her smtpd süreci hata yazar, yerel adresler reddedilir.
if [[ ! -f /etc/postfix/aliases.lmdb ]]; then
  [[ -f /etc/postfix/aliases ]] || printf 'postmaster: root\n' > /etc/postfix/aliases
  chmod 0644 /etc/postfix/aliases
  postalias lmdb:/etc/postfix/aliases || log "UYARI: posta takma adları derlenemedi"
fi

if [[ ! -f "$STATE/dovecot/.panel-configured" ]]; then
  cat > /etc/dovecot/dovecot.conf <<'EOF'
dovecot_config_version = 2.4.0
dovecot_storage_version = 2.4.0
protocols {
  imap = yes
  lmtp = yes
  pop3 = yes
}
mail_driver = maildir
mail_path = ~
mail_plugins = quota
namespace inbox {
  inbox = yes
  separator = /
}
passdb passwd-file {
  passwd_file_path = /etc/dovecot/passwd
}
userdb passwd-file {
  passwd_file_path = /etc/dovecot/passwd
}
protocol imap {
  mail_plugins = quota imap_quota
}
quota "User quota" {
  driver = maildir
  storage_grace = 0
}
ssl_server {
  cert_file = /etc/ssl/private/mail-cert.pem
  key_file = /etc/ssl/private/mail-key.pem
}
service lmtp {
  unix_listener /var/spool/postfix/private/dovecot-lmtp {
    group = postfix
    mode = 0660
    user = postfix
  }
}
service auth {
  unix_listener /var/spool/postfix/private/auth {
    group = postfix
    mode = 0660
    user = postfix
  }
}
EOF
  touch /etc/dovecot/passwd "$STATE/dovecot/.panel-configured"
  chown root:dovecot /etc/dovecot/passwd
  chmod 0640 /etc/dovecot/passwd
fi
# Yeri dolan kutuya gelen posta gönderene geri dönmesin; Postfix kuyruğunda
# beklesin ve yer açılınca teslim edilsin. Eski kurulumlara da eklenir.
grep -q '^quota_full_tempfail' /etc/dovecot/dovecot.conf || printf 'quota_full_tempfail = yes\n' >> /etc/dovecot/dovecot.conf

# Çekirdeğinde IPv6 bulunmayan sunucuda Dovecot [::] adresini dinleyemediği için hiç açılmıyordu.
sed -i '/# ipv6-yok$/d' /etc/dovecot/dovecot.conf
[[ -e /proc/net/if_inet6 ]] || printf 'listen = * # ipv6-yok\n' >> /etc/dovecot/dovecot.conf

# Dış ağda IPv6 varsa ziyaretçi buraya kendi adresiyle gelir; posta da orada dinlemelidir.
# Giden posta IPv4'te kalır: IPv6 adresinin ters kaydı (PTR) çoğu sunucuda yoktur ve ileti reddedilir.
ipv6_ready() { awk '$4 == "00" && $6 != "lo" { found = 1 } END { exit !found }' /proc/net/if_inet6 2>/dev/null; }
if ipv6_ready; then postconf -e 'inet_protocols = all'; else postconf -e 'inet_protocols = ipv4'; fi
postconf -P 'smtp/unix/inet_protocols=ipv4' 'relay/unix/inet_protocols=ipv4'

if [[ ! -f "$STATE/opendkim/.panel-configured" ]]; then
  cat > /etc/opendkim/opendkim.conf <<'EOF'
BaseDirectory /run/opendkim
PidFile /run/opendkim/opendkim.pid
Syslog yes
Canonicalization relaxed/simple
Mode sv
UMask 002
KeyTable /etc/opendkim/KeyTable
SigningTable refile:/etc/opendkim/SigningTable
Socket inet:8891@localhost
EOF
  touch /etc/opendkim/KeyTable /etc/opendkim/SigningTable "$STATE/opendkim/.panel-configured"
  chown root:opendkim /etc/opendkim/KeyTable /etc/opendkim/SigningTable
  chmod 0640 /etc/opendkim/KeyTable /etc/opendkim/SigningTable
fi

if [[ ! -f "$STATE/bind/.panel-configured" ]]; then
  rndc-confgen -a -c /etc/bind/rndc.key >/dev/null
  cat > /etc/bind/named.conf <<'EOF'
options {
  directory "/var/bind";
  listen-on { any; };
  listen-on-v6 { none; };
  allow-transfer { none; };
  pid-file "/var/run/named/named.pid";
  allow-recursion { none; };
  recursion no;
};
include "/etc/bind/rndc.key";
controls {
  inet 127.0.0.1 port 953 allow { 127.0.0.1; } keys { "rndc-key"; };
};
include "/etc/bind/named.conf.local";
EOF
  touch /etc/bind/named.conf.local "$STATE/bind/.panel-configured"
  mkdir -p /etc/bind/zones
fi
chown root:named /etc/bind/named.conf /etc/bind/named.conf.local /etc/bind/rndc.key
chmod 0640 /etc/bind/named.conf /etc/bind/named.conf.local /etc/bind/rndc.key
chmod 0751 /etc/bind /etc/bind/zones

# PHP-FPM ayarı konteynerin katmanındadır; ortak havuz ve izole siteler her
# açılışta kayıttan yeniden kurulur.
/opt/panel-template/ops/scripts/php-ctl.py restore >/dev/null || log "UYARI: PHP eklenti seçimleri tam uygulanamadı"
/opt/panel-template/ops/scripts/site-user.sh sync || die "PHP havuzları kurulamadı"

if [[ ! -f /etc/nginx/conf.d/studio-panel.conf ]]; then
  cat > /etc/nginx/conf.d/studio-panel.conf <<'EOF'
server {
  listen 80 default_server;
  listen [::]:80 default_server;
  server_name _;
  client_max_body_size 2048m;
  location ^~ /.well-known/acme-challenge/ { root /var/www/vhosts/_acme; }
  location /api/ {
    proxy_pass http://172.19.0.1:3001;
    proxy_read_timeout 3600s;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Real-IP $remote_addr;
  }
  location / {
    proxy_pass http://172.19.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
  }
}
EOF
  cp "$PANEL/ops/nginx/catch-all.conf.example" /etc/nginx/conf.d/catch-all.conf
  cp "$PANEL/ops/nginx/webmail.conf.example" /etc/nginx/conf.d/webmail.conf
fi
# Eski kurulumlarda 60 saniyeyi aşan yedekleme ve geri yükleme isteği kesiliyordu.
if ! grep -q proxy_read_timeout /etc/nginx/conf.d/studio-panel.conf; then
  sed -i 's|^\( *\)proxy_pass http://172\.19\.0\.1:3001;$|&\n\1proxy_read_timeout 3600s;|' /etc/nginx/conf.d/studio-panel.conf
fi

# IPv6 ile sunucu adresine gelen istek panel yerine listedeki ilk siteye düşüyordu.
if grep -q '^ *listen 80 default_server;' /etc/nginx/conf.d/studio-panel.conf && ! grep -qF 'listen [::]:80 default_server;' /etc/nginx/conf.d/studio-panel.conf; then
  sed -i 's|^\( *\)listen 80 default_server;$|&\n\1listen [::]:80 default_server;|' /etc/nginx/conf.d/studio-panel.conf
fi

log "İç Docker başlıyor"
# Çökmüş ya da çalışırken kopyalanmış konteynerden kalan izler; o süreçler artık yok,
# bağlı bir şey de kalmaz (her açılış yeni ad alanıdır).
rm -rf /run/docker /run/docker.pid /run/containerd
dockerd --host=unix:///var/run/docker.sock >> "$STATE/dockerd.log" 2>&1 &
docker_pid=$!
# Konteyner durunca veritabanları düzgün kapanır; yoksa SIGKILL yer ve sonraki
# açılışta kurtarma yapmaları gerekir.
shut_down() {
  trap - EXIT TERM INT
  log "Servisler durduruluyor"
  kill $(pidof crond) 2>/dev/null || true
  mysqladmin shutdown >/dev/null 2>&1 &
  setpriv --reuid=1001 --regid=1001 --init-groups -- /usr/libexec/postgresql16/pg_ctl -D "$PANEL/packages/db/.pgdata" -m fast -t 30 -w stop >/dev/null 2>&1 &
  postfix stop >/dev/null 2>&1 &
  kill "$docker_pid" 2>/dev/null || true
  local end=$((SECONDS + 40))
  while (( SECONDS < end )) && { pidof mariadbd postgres dockerd >/dev/null; }; do sleep 0.3; done
  exit 0
}
trap 'kill "$docker_pid" 2>/dev/null || true; wait "$docker_pid" 2>/dev/null || true' EXIT
trap shut_down TERM INT
for i in {1..120}; do docker info >/dev/null 2>&1 && break; kill -0 "$docker_pid" || die "İç Docker açılmadı"; sleep 1; done
docker info >/dev/null 2>&1 || die "İç Docker zaman aşımı"
# Sitelerin ağı. IPv6 sonradan geldiyse ağ yenilenir; bağlı konteynerler aynı adresle geri bağlanır.
PROXY6=fd53:7475:6469:6f::2
create_network() { docker network create --subnet 172.19.0.0/16 "$@" routing-net >/dev/null; }
with_ipv6=(--ipv6 --subnet "${PROXY6%2}/64")
if ! docker network inspect routing-net >/dev/null 2>&1; then
  if ipv6_ready; then create_network "${with_ipv6[@]}" || create_network; else create_network; fi
elif ipv6_ready && [[ "$(docker network inspect -f '{{.EnableIPv6}}' routing-net)" != true ]]; then
  log "Sitelerin ağına IPv6 ekleniyor"
  attached=$(docker ps -a --filter network=routing-net --format '{{.Names}}' \
    | while read -r name; do printf '%s %s\n' "$name" "$(docker inspect -f '{{(index .NetworkSettings.Networks "routing-net").IPAMConfig.IPv4Address}}' "$name" 2>/dev/null || true)"; done)
  while read -r name _; do [[ -z "$name" ]] || { docker stop "$name" >/dev/null 2>&1 || true; docker network disconnect -f routing-net "$name" >/dev/null 2>&1 || true; }; done <<<"$attached"
  docker network rm routing-net >/dev/null && { create_network "${with_ipv6[@]}" || create_network; }
  while read -r name address; do
    [[ -n "$name" ]] || continue
    extra=(); [[ ! "$address" =~ ^172\.19\. ]] || extra=(--ip "$address")
    if [[ "$name" == proxy-server && "$(docker network inspect -f '{{.EnableIPv6}}' routing-net)" == true ]]; then extra+=(--ip6 "$PROXY6"); fi
    docker network connect "${extra[@]}" routing-net "$name" || log "UYARI: $name sitelerin ağına bağlanamadı"
    docker start "$name" >/dev/null || true
  done <<<"$attached"
fi
proxy6=(); [[ "$(docker network inspect -f '{{.EnableIPv6}}' routing-net)" != true ]] || proxy6=(--ip6 "$PROXY6")
proxy_image=$(sed -n 's/^FROM //p' /usr/local/share/panel/proxy.Dockerfile)
create_proxy() {
  docker create --name proxy-server --log-opt max-size=10m --log-opt max-file=3 --restart unless-stopped --network routing-net --ip 172.19.0.2 "${proxy6[@]}" \
    -p 80:80 -p 443:443 \
    -v /etc/nginx/conf.d:/etc/nginx/conf.d \
    -v /var/www/vhosts:/var/www/vhosts \
    "$proxy_image" >/dev/null || return 1
  # HTTPS siteleri sertifikasız açılmaz; dosyalar ilk başlatmadan önce konur.
  local certs=() cert_dir
  for cert_dir in /etc/letsencrypt/live/* /etc/letsencrypt/custom/*; do
    if [[ -f "$cert_dir/fullchain.pem" && -f "$cert_dir/privkey.pem" ]]; then
      certs+=("${cert_dir#/}/fullchain.pem" "${cert_dir#/}/privkey.pem")
    fi
  done
  if (( ${#certs[@]} )); then
    tar -C / -chf - "${certs[@]}" | docker cp - proxy-server:/ || return 1
  fi
  docker start proxy-server >/dev/null || return 1
  sleep 2
  docker exec proxy-server nginx -t || return 1
  # Sürüm başlığını gizleyen ayar konteynerin içinde durur, yenilenince kaybolur.
  /opt/panel-template/ops/scripts/nginx-harden.sh || log "UYARI: Nginx sıkılaştırması uygulanamadı"
}
# Nginx sürümü panel sürümüyle birlikte yenilenir. Yeni sürüm mevcut site
# ayarlarıyla açılamazsa eskisi geri konur; siteler Nginx'siz kalmaz.
if ! docker container inspect proxy-server >/dev/null 2>&1; then
  if docker container inspect proxy-server-old >/dev/null 2>&1; then
    docker rename proxy-server-old proxy-server
    docker start proxy-server >/dev/null || true
  else
    create_proxy || die "Nginx açılamadı"
  fi
elif [[ "$(docker inspect -f '{{.Config.Image}}' proxy-server)" != "$proxy_image" ]] \
  && docker pull -q "$proxy_image" >/dev/null; then
  docker rm -f proxy-server-old >/dev/null 2>&1 || true
  docker stop proxy-server >/dev/null || true
  docker rename proxy-server proxy-server-old
  old_proxy_image=$(docker inspect -f '{{.Image}}' proxy-server-old)
  if create_proxy; then
    docker rm -f proxy-server-old >/dev/null
    docker rmi "$old_proxy_image" >/dev/null 2>&1 || true
    log "Nginx yenilendi: $proxy_image"
  else
    log "UYARI: $proxy_image mevcut ayarlarla açılmadı; eski Nginx kullanılıyor"
    docker rm -f proxy-server >/dev/null 2>&1 || true
    docker rename proxy-server-old proxy-server
    docker start proxy-server >/dev/null
  fi
else
  docker start proxy-server >/dev/null || true
fi
docker exec proxy-server nginx -t

# The inner proxy does not share /etc/letsencrypt with the outer container.
# Restore its certificate copies whenever it was recreated. live/ holds the
# Let's Encrypt certificates; custom/ holds paid-CA certificates installed from
# the panel (ops/scripts/ssl-custom.sh) and must be restored the same way, or
# nginx fails with "BIO_new_file() failed" for every domain that uses one.
if [[ -d /etc/letsencrypt/live || -d /etc/letsencrypt/custom ]]; then
  for cert_dir in /etc/letsencrypt/live/* /etc/letsencrypt/custom/*; do
    [[ -f "$cert_dir/fullchain.pem" && -f "$cert_dir/privkey.pem" ]] || continue
    docker exec proxy-server mkdir -p "$cert_dir"
    docker cp -L "$cert_dir/fullchain.pem" "proxy-server:$cert_dir/fullchain.pem"
    docker cp -L "$cert_dir/privkey.pem" "proxy-server:$cert_dir/privkey.pem"
  done
  docker exec proxy-server nginx -s reload || true
fi

# Siteler panelden ve veritabanlarından önce açılır: güncelleme ve yeniden
# başlatmada kesinti Nginx ile PHP'nin açılışı kadar sürer.
(umask 022; /usr/sbin/php-fpm84 --fpm-config /etc/php84/php-fpm.conf) >/dev/null 2>&1 || log "UYARI: PHP açılamadı; gözetmen yeniden deneyecek"
# Diğer PHP sürümleri ve siteye özel Apache'ler yalnız onları kullanan site varsa açılır.
/opt/panel-template/ops/scripts/site-user.sh php-ensure || log "UYARI: Bazı site servisleri açılamadı; gözetmen yeniden deneyecek"
log "Siteler açık"

# Parolasız ortak Redis yalnız onu kullanan eski kurulumlarda sürer.
if [[ ! -d "$STATE/mysql/mysql" ]]; then install -d -m 0755 "$STATE/redis"; : > "$STATE/redis/.shared-off"; fi
if [[ ! -d "$STATE/mysql/mysql" ]]; then mariadb-install-db --user=mysql --datadir=/var/lib/mysql >/dev/null; fi
# Redis yalnız önbellektir: açılamaması siteleri ve paneli durdurmaz, gözetmen
# dakikada bir yeniden dener.
/opt/panel-template/ops/scripts/redis-ctl.sh ensure || log "UYARI: Redis açılamadı"
if ! mysqladmin ping >/dev/null 2>&1; then
  mysqld_safe --user=mysql --datadir=/var/lib/mysql --bind-address=127.0.0.1 \
    --skip-networking=0 --port=3306 >> "$STATE/mariadb-start.log" 2>&1 &
  for i in {1..60}; do mysqladmin ping >/dev/null 2>&1 && break; sleep 1; done
fi
mysqladmin ping >/dev/null 2>&1 || die "MariaDB açılamadı"
for i in {1..30}; do
  if mysqladmin --protocol=tcp -h 127.0.0.1 ping >/dev/null 2>&1; then break; fi
  sleep 1
done
mysqladmin --protocol=tcp -h 127.0.0.1 ping >/dev/null 2>&1 || die "MariaDB TCP 3306 açılmadı"
mysql -uroot <<EOF
CREATE USER IF NOT EXISTS 'panel_admin'@'localhost' IDENTIFIED BY '$MYSQL_ADMIN_PASSWORD';
ALTER USER 'panel_admin'@'localhost' IDENTIFIED BY '$MYSQL_ADMIN_PASSWORD';
GRANT ALL PRIVILEGES ON *.* TO 'panel_admin'@'localhost' WITH GRANT OPTION;
FLUSH PRIVILEGES;
EOF
touch "$PANEL/ops/generated/pureftpd.passwd"
# Listeyi panel kullanıcısı okur; root'un açtığı boş dosya (0600) FTP'nin
# yeniden başlatılmasını engelliyordu.
chown -h 1001:1001 "$PANEL/ops/generated/pureftpd.passwd"
if [[ ! -f /etc/pure-ftpd/pureftpd.pdb ]]; then pure-pw mkdb /etc/pure-ftpd/pureftpd.pdb -f "$PANEL/ops/generated/pureftpd.passwd" || true; fi

# Yukarıdaki 077 yalnız sırları yazarken gerekir. Servisler devralsaydı panelden
# açılan klasörler 0700, dosyalar 0600 olur ve Nginx siteyi okuyamazdı (404).
umask 022
cd "$PANEL"
log "PostgreSQL başlıyor ve şema kuruluyor"
setpriv --reuid=1001 --regid=1001 --init-groups -- env HOME="/home/$PANEL_SHELL_USER" npm run db:start
setpriv --reuid=1001 --regid=1001 --init-groups -- env HOME="/home/$PANEL_SHELL_USER" npm run db:migrate
setpriv --reuid=1001 --regid=1001 --init-groups -- env HOME="/home/$PANEL_SHELL_USER" ops/scripts/service.sh install-watchdog
setpriv --reuid=1001 --regid=1001 --init-groups -- env HOME="/home/$PANEL_SHELL_USER" ops/scripts/boot.sh || boot_code=$?
# Bir servisin (ör. posta) açılamaması siteleri ve veritabanlarını kapatmaz;
# dakikalık gözetmen eksik olanı yeniden dener.
[[ "${boot_code:-0}" == 0 ]] || log "UYARI: Bazı servisler açılamadı; gözetmen dakikada bir yeniden deneyecek (ops/watchdog.log)"
# 3 dışındaki hatada panelin kendisi yanıt vermiyordur. Siteler açık kalır;
# kurulum bunu "hazır" saymaz, güncelleme beklemeden eski sürüme döner.
if [[ "${boot_code:-0}" == @(0|3) ]]; then touch "$PANEL/ops/run/.installer-ready"; else touch /run/panel-boot-failed; fi
awk '{print $22}' /proc/1/stat > /run/panel-boot-done # bu açılışın işareti (update.sh)
log "Panel servisleri başladı"
wait "$docker_pid"
