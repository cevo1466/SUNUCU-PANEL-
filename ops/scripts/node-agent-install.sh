#!/usr/bin/env bash
# Studio Panel — uzak sunucunun kurulumu. Panelin verdiği betik bu dosyayı,
# agent'ı ve sertifikaları yerine koyup çalıştırır. Yeniden çalıştırmak günceller;
# çalışan uygulamalar ve siteler durmaz.
#
# Kurulan üç parça birbirinden bağımsız yaşar:
#   user@sp-apps               uygulamaların rootless Docker'ı
#   studio-panel-node-web      Nginx: alan adları, HTTPS (agent ve panel kapalıyken de çalışır)
#   studio-panel-node-agent    panelin karşılıklı TLS ile konuştuğu agent
set -Eeuo pipefail

CONF_DIR="${STUDIO_AGENT_CONF_DIR:-/etc/studio-panel-agent}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE=/var/lib/studio-panel-agent
WEB="$STATE/web"
NODE_MAJOR=24

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail 'root olarak çalıştırın.'
for file in ca.crt agent.crt agent.key agent.env; do
  [ -f "$CONF_DIR/$file" ] || fail "$CONF_DIR/$file bulunamadı. Paneldeki kurulum betiğini çalıştırın."
done
[ -f "$APP_DIR/agent.mjs" ] || fail "$APP_DIR/agent.mjs bulunamadı. Paneldeki kurulum betiğini çalıştırın."

# shellcheck source=apps-module.sh
source "$APP_DIR/apps-module.sh"   # say, as_apps, install_packages, create_user, limit_user, start_engine
# shellcheck source=host-packages.sh
source "$APP_DIR/host-packages.sh"
detect_host_os || exit 1

say 'Docker hazırlanıyor'
if ! command -v docker >/dev/null || ! command -v openssl >/dev/null || ! command -v curl >/dev/null; then install_host_tools; fi
install_host_docker

APPS_UID="$(id -u "$APPS_USER" 2>/dev/null || true)"
socket="/run/user/${APPS_UID:-yok}/docker.sock"
if [ -S "$socket" ] && runuser -u "$APPS_USER" -- env DOCKER_HOST="unix://$socket" docker info >/dev/null 2>&1; then
  # Uygulamaların Docker'ı zaten çalışıyor; yeniden başlatmak onları durdururdu.
  APPS_GID="$(id -g "$APPS_USER")"
else
  [ -n "$APPS_UID" ] || require_resources
  install_packages
  create_user
  limit_user
  start_engine
  socket="/run/user/$APPS_UID/docker.sock"
fi
# apps-module.sh ikinci bir soket açar; yolu oturumdan bağımsızdır.
[ ! -S "$APPS_HOME/run/docker.sock" ] || socket="$APPS_HOME/run/docker.sock"

# v2.1.0 öncesinin betiği yeniden çalıştırılınca bu klasörün izni bozuluyordu.
[ ! -d "$APP_DIR/node" ] || chmod 0755 "$APP_DIR/node" "$APP_DIR/node/bin"
node_ok() { [ -x "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0] >= 20')" = true ]; }
node="$(command -v node || true)"
if ! node_ok "${node:-/yok}"; then
  node="$APP_DIR/node/bin/node"
  if ! node_ok "$node"; then
    say 'Node.js indiriliyor'
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    base="https://nodejs.org/dist/latest-v$NODE_MAJOR.x"
    curl -fsSL --retry 3 "$base/SHASUMS256.txt" -o "$tmp/sums"
    archive="$(awk '$2 ~ /-linux-x64\.tar\.gz$/ {print $2}' "$tmp/sums")"
    [ -n "$archive" ] || fail 'Node.js sürümü bulunamadı.'
    curl -fsSL --retry 3 "$base/$archive" -o "$tmp/$archive"
    (cd "$tmp" && grep -F "  $archive" sums | sha256sum -c - >/dev/null) || fail 'Node.js arşivi doğrulanamadı.'
    install -d "$APP_DIR/node/bin"
    tar -xzf "$tmp/$archive" -C "$tmp" "${archive%.tar.gz}/bin/node"
    install -m 0755 "$tmp/${archive%.tar.gz}/bin/node" "$node"
  fi
fi

say 'Web sunucusu hazırlanıyor'
# 80 ve 443'ü başka bir program kullanıyorsa ona dokunulmaz.
busy=""
# Sunucuda önceden yazılmış ayar dosyası (ör. /etc/letsencrypt/cli.ini) korunur; dpkg yoksa soru sorup durur.
apt_install() { DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends -o Dpkg::Options::=--force-confold "$1" >/dev/null; }
systemctl is-active --quiet studio-panel-node-web.service || busy="$(ss -Hltnp '( sport = :80 or sport = :443 )' | awk '{print $4, $6}' | sort -u)"
if [ -z "$busy" ]; then
  if ! command -v nginx >/dev/null; then
    # Paketin kendi servisi 80 portunu almasın.
    systemctl mask nginx.service >/dev/null 2>&1 || true
    if [ "$PANEL_PACKAGE_MANAGER" = apt ]; then
      apt_install nginx
    else
      dnf install -y -q nginx >/dev/null
    fi
  fi
  if ! command -v certbot >/dev/null; then
    if [ "$PANEL_PACKAGE_MANAGER" = apt ]; then
      apt_install certbot
    else
      dnf install -y -q epel-release >/dev/null && dnf install -y -q certbot >/dev/null
    fi
  fi
fi

chown -R "$APPS_UID:$APPS_GID" "$CONF_DIR"
chmod 700 "$CONF_DIR"
chmod 600 "$CONF_DIR"/{ca.crt,agent.crt,agent.key,agent.env}
install -d -m 0750 -o "$APPS_UID" -g "$APPS_GID" "$STATE" "$STATE/work" "$STATE/sockets" "$STATE/home" "$WEB"

# Alan adlarını sunan Nginx. Root değildir; tek ayrıcalığı 80/443'ü dinlemektir.
# Kabuk üzerinden açılır: SELinux açık sistemde httpd kısıtına girmeden kendi klasörünü okur.
cat > /etc/systemd/system/studio-panel-node-web.service <<EOF
[Unit]
Description=Studio Panel uzak sunucu web sunucusu
After=network-online.target
Wants=network-online.target
ConditionPathExists=$WEB/nginx.conf

[Service]
User=$APPS_USER
Group=$APPS_USER
ExecStartPre=/bin/rm -f $WEB/transit.sock
ExecStart=/bin/sh -c 'exec nginx -c $WEB/nginx.conf -g "daemon off;"'
KillSignal=SIGQUIT
TimeoutStopSec=30
Restart=always
RestartSec=2
LimitNOFILE=16384
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$WEB

[Install]
WantedBy=multi-user.target
EOF
cat > /etc/logrotate.d/studio-panel-node-web <<EOF
$WEB/logs/*.log {
  su $APPS_USER $APPS_USER
  daily
  size 50M
  rotate 4
  compress
  missingok
  notifempty
  sharedscripts
  postrotate
    systemctl kill -s USR1 --kill-who=main studio-panel-node-web.service 2>/dev/null || true
  endscript
}
EOF

# CAP_NET_BIND_SERVICE: "nginx -t" ayarı denerken portları da dener.
cat > /etc/systemd/system/studio-panel-node-agent.service <<EOF
[Unit]
Description=Studio Panel uzak sunucu agent'ı (karşılıklı TLS)
After=network-online.target user@$APPS_UID.service studio-panel-node-web.service
Wants=network-online.target

[Service]
User=$APPS_USER
Group=$APPS_USER
EnvironmentFile=$CONF_DIR/agent.env
Environment=HOME=$STATE/home NODE_ENV=production
Environment=AGENT_DOCKER_SOCKET=$socket
Environment=AGENT_WORK_DIR=$STATE/work
Environment=AGENT_RELAY_DIR=$STATE/sockets
$([ -n "$busy" ] || echo "Environment=AGENT_WEB_DIR=$WEB")
ExecStart=$node $APP_DIR/agent.mjs
Restart=always
RestartSec=3
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=read-only
ReadWritePaths=$STATE

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload

say 'Agent açılıyor'
systemctl enable studio-panel-node-agent.service >/dev/null 2>&1
systemctl restart studio-panel-node-agent.service
port="$(sed -n 's/^AGENT_TLS_PORT=//p' "$CONF_DIR/agent.env")"
wait_for 60 bash -c "ss -Hltn 'sport = :$port' | grep -q ." || { journalctl --no-pager -n 30 -u studio-panel-node-agent >&2; fail 'Agent açılmadı.'; }
if [ -z "$busy" ]; then
  systemctl enable studio-panel-node-web.service >/dev/null 2>&1
  # Çalışıyorsa yeniden başlatılmaz; agent yeni ayarı bağlantı koparmadan yükledi.
  systemctl start studio-panel-node-web.service
  wait_for 20 bash -c "ss -Hltn 'sport = :443' | grep -q ." || { journalctl --no-pager -n 30 -u studio-panel-node-web >&2; fail 'Web sunucusu açılmadı.'; }
else
  printf '\nUYARI: 80/443 portu kullanımda, dokunulmadı:\n%s\nUygulamalar çalışır ama alan adları bu sunucudan yayınlanamaz.\nPortları boşaltıp bu betiği yeniden çalıştırın.\n' "$busy" >&2
fi

say 'Uzak sunucu hazır.'
cat <<EOF
Güvenlik duvarında açık olması gerekenler:
  80, 443             herkese (siteler ve sertifika doğrulaması)
  $port, $((port + 1))          yalnız panel sunucusunun adresine
Kurulum dosyası gizli anahtar içerir; şimdi silebilirsiniz.
EOF
