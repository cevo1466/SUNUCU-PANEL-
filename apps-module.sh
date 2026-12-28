#!/usr/bin/env bash
# Uygulamalar modülü: müşteri uygulamalarını panelden ayrı, yetkisiz bir
# kullanıcının rootless Docker'ında çalıştırır. Varsayılan kapalıdır.
#
#   apps-module.sh enable   kurar ve açar (tekrar çalıştırılabilir)
#   apps-module.sh disable  uygulamaları durdurur; veriler silinmez
#   apps-module.sh status   durumu yazar
#
# Sunucuda (konteynerin dışında) root ile çalışır. Paneli, siteleri, ana
# Docker'ı ve güvenlik duvarını yeniden başlatmaz ya da değiştirmez.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
APPS_USER=sp-apps
APPS_HOME=/var/lib/sp-apps
# Konteyner içindeki kullanıcıların sunucudaki numaraları buradan başlar.
APPS_SUBID=700000000
PANEL_GID=1001
NGINX_GID=101
# Uygulamaların kendi ağları. Bunun dışındaki özel ağlar kapalıdır.
APPS_NET=10.213.0.0/16

err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
say() { printf '\n» %s\n' "$*"; }
compose() { docker compose --env-file "$ROOT/.env" "$@"; }

set_env() { # set_env <ad> [değer]: değer yoksa satırı kaldırır
  local next
  next=$(mktemp "$ROOT/.env.XXXXXX")
  grep -v "^$1=" "$ROOT/.env" > "$next" || true
  [[ $# -lt 2 ]] || printf '%s=%s\n' "$1" "$2" >> "$next"
  chmod 0600 "$next"
  mv -f "$next" "$ROOT/.env"
}

as_apps() {
  runuser -u "$APPS_USER" -- env -i -C "$APPS_HOME" HOME="$APPS_HOME" USER="$APPS_USER" \
    PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin XDG_RUNTIME_DIR="/run/user/$APPS_UID" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$APPS_UID/bus" \
    DOCKER_HOST="unix://$APPS_HOME/run/docker.sock" "$@"
}
wait_for() { # wait_for <saniye> <komut...>
  local end=$((SECONDS + $1)); shift
  until "$@" >/dev/null 2>&1; do (( SECONDS < end )) || return 1; sleep 1; done
}

require_panel() {
  [[ $EUID -eq 0 ]] || err "root ile çalıştırın: sudo bash apps-module.sh $command"
  [[ -f "$ROOT/.env" ]] || err 'Kurulu panel bulunamadı.'
  container=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' "$ROOT/.env" | head -1)
  [[ "$container" =~ ^[a-z][a-z0-9_-]{1,49}$ ]] || err 'Konteyner adı kurulum ayarlarında geçersiz.'
  APPS_UID=$(id -u "$APPS_USER" 2>/dev/null || true)
}

# Ortak havuzdaki PHP, panel kullanıcısıyla çalışır ve agent soketine erişir.
require_isolated_sites() {
  local shared
  [[ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null)" == true ]] || err 'Panel çalışmıyor.'
  shared=$(docker exec "$container" sh -c \
    "grep -lE '^[^#]*fastcgi_pass +[0-9.]+:9000;' /etc/nginx/conf.d/*.conf /etc/nginx/conf.d/*.paused 2>/dev/null | sed 's#.*/##; s#\.conf.*##'" || true)
  [[ -z "$shared" ]] || err "Önce şu PHP sitelerini panelden izole edin: $(xargs <<< "$shared")"
}

require_resources() {
  local free_mib free_gib
  [[ -f /sys/fs/cgroup/cgroup.controllers ]] || err 'Kaynak sınırları için cgroup v2 gerekli.'
  free_mib=$(awk '/MemAvailable:/ {print int($2 / 1024)}' /proc/meminfo)
  free_gib=$(df -Pk /var/lib | awk 'NR == 2 {print int($4 / 1048576)}')
  (( free_mib >= 700 )) || err "Boş bellek yetersiz: en az 700 MB gerekli, $free_mib MB var."
  (( free_gib >= 10 )) || err "Boş disk yetersiz: en az 10 GB gerekli, $free_gib GB var."
}

# Ek paket ana Docker ile aynı sürüm olmalı: hem uyumsuzluk çıkmasın hem de
# ana Docker yükselip paneli ve siteleri durdurmasın.
install_packages() {
  local engine
  # shellcheck disable=SC1091
  source "$ROOT/host-packages.sh"
  detect_host_os || exit 1
  if [[ $PANEL_PACKAGE_MANAGER == apt ]]; then
    export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
    engine=$(dpkg-query -W -f '${Version}' docker-ce 2>/dev/null) || err 'Docker Engine (docker-ce) paketi kurulu değil.'
    apt-get update -qq
    # Boruyla grep -q kullanılmaz: ilk eşleşmede kapanan boru, pipefail altında "bulunamadı" sayılırdı.
    if [[ "$(apt-cache madison docker-ce-rootless-extras)" != *" $engine "* ]]; then
      add_docker_repo
      apt-get update -qq
      [[ "$(apt-cache madison docker-ce-rootless-extras)" == *" $engine "* ]] \
        || err "Docker $engine sürümüne uygun ek paket bulunamadı. Önce Docker'ı güncelleyin."
    fi
    # Ubuntu 24.04+ yetkisiz kullanıcı alanını AppArmor ile kapatır; rootlesskit'in izni apparmor paketindedir.
    [[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" != 1 ]] \
      || apt-get install -y -qq --no-install-recommends apparmor >/dev/null
    apt-get install -y -qq --no-install-recommends uidmap dbus-user-session slirp4netns iptables \
      "docker-ce-rootless-extras=$engine" >/dev/null
    [[ "$(dpkg-query -W -f '${Version}' docker-ce)" == "$engine" ]] || err 'Ana Docker sürümü değişti; işlem durduruldu.'
  else
    engine=$(rpm -q --qf '%{VERSION}-%{RELEASE}' docker-ce 2>/dev/null) || err 'Docker Engine (docker-ce) paketi kurulu değil.'
    if ! dnf list -q "docker-ce-rootless-extras-$engine" >/dev/null 2>&1; then
      add_docker_repo
      dnf list -q "docker-ce-rootless-extras-$engine" >/dev/null 2>&1 \
        || err "Docker $engine sürümüne uygun ek paket bulunamadı. Önce Docker'ı güncelleyin."
    fi
    dnf install -y -q shadow-utils dbus-daemon slirp4netns iptables-nft "docker-ce-rootless-extras-$engine" >/dev/null
    [[ "$(rpm -q --qf '%{VERSION}-%{RELEASE}' docker-ce)" == "$engine" ]] || err 'Ana Docker sürümü değişti; işlem durduruldu.'
  fi
}

create_user() {
  local uid file
  if [[ -z "$APPS_UID" ]]; then
    # Panel ve site kullanıcılarının numaralarıyla (1001, 20001+) çakışmasın.
    for uid in {64100..64199}; do
      if ! getent passwd "$uid" >/dev/null && ! getent group "$uid" >/dev/null; then break; fi
    done
    groupadd -g "$uid" "$APPS_USER"
    useradd -u "$uid" -g "$uid" -M -d "$APPS_HOME" -s /usr/sbin/nologin "$APPS_USER"
    APPS_UID=$uid
  fi
  APPS_GID=$(id -g "$APPS_USER")
  for file in /etc/subuid /etc/subgid; do
    touch "$file"
    grep -q "^$APPS_USER:$APPS_SUBID:65536$" "$file" && continue
    sed -i "/^$APPS_USER:/d" "$file"
    printf '%s:%s:65536\n' "$APPS_USER" "$APPS_SUBID" >> "$file"
  done
  install -d -m 0700 -o "$APPS_UID" -g "$APPS_GID" "$APPS_HOME" "$APPS_HOME/run" "$APPS_HOME/agent"
}

# Kaynak yetkisi ve ağ sınırı yalnız bu kullanıcıya uygulanır.
limit_user() {
  local dir="/etc/systemd/system/user@$APPS_UID.service.d" resolvers
  resolvers=$(awk '$1 == "nameserver" && $2 !~ /%/ {print $2}' /etc/resolv.conf | xargs)
  install -d "$dir"
  cat > "$dir/studio-panel.conf" <<EOF
[Service]
Delegate=cpu cpuset io memory pids
IPAddressDeny=10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 fc00::/7 fe80::/10
IPAddressAllow=$APPS_NET 10.0.2.0/24 $resolvers
EOF
  systemctl daemon-reload
}

# Yetkisiz Docker çekirdek modülü yükleyemez, yüklü bekler. Çoğu sunucuda ana Docker yan etki olarak yükler;
# o kapalıysa veya sunucu yeniden başlarken geç kalırsa uygulamalar açılmazdı.
load_firewall_module() {
  local module=nf_tables
  [[ "$(iptables --version 2>/dev/null)" != *legacy* ]] || module=ip_tables
  grep -q "^$module " /proc/modules || modprobe "$module" || err "Çekirdek modülü yüklenemedi: $module. Sunucunun çekirdeği uygulamaları desteklemiyor."
  printf '%s\n' "$module" > /etc/modules-load.d/studio-panel-apps.conf
}

start_engine() {
  local config="$APPS_HOME/.config"
  as_apps mkdir -p "$config/docker" "$config/systemd/user/docker.service.d"
  as_apps tee "$config/docker/daemon.json" >/dev/null <<EOF
{
  "hosts": ["unix:///run/user/$APPS_UID/docker.sock", "unix://$APPS_HOME/run/docker.sock"],
  "bip": "10.213.0.1/24",
  "default-address-pools": [{ "base": "$APPS_NET", "size": 24 }],
  "log-driver": "local",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "live-restore": false
}
EOF
  # Bazı sunucular XDG_* ayarını makine genelinde dağıtır; servis kendi yolunu kullanır.
  as_apps tee "$config/systemd/user/docker.service.d/studio-panel.conf" >/dev/null <<EOF
[Service]
Environment=HOME=$APPS_HOME XDG_RUNTIME_DIR=/run/user/$APPS_UID XDG_CONFIG_HOME=$config XDG_DATA_HOME=$APPS_HOME/.local/share
EOF
  # Aynı ayar oturumun açılış yardımcılarına da ulaşır: yanlış klasöre bağlanmaya çalışıp birbirlerini
  # beklerler, 90 saniye sonra oturum ve bütün uygulamalar kapalı kalırdı. Bu dosya /etc/environment'tan sonra okunur.
  as_apps mkdir -p "$config/environment.d"
  as_apps tee "$config/environment.d/99-studio-panel.conf" >/dev/null <<EOF
XDG_RUNTIME_DIR=/run/user/$APPS_UID
XDG_CONFIG_HOME=$config
XDG_DATA_HOME=$APPS_HOME/.local/share
EOF
  load_firewall_module
  loginctl enable-linger "$APPS_USER"
  systemctl start "user@$APPS_UID.service"
  wait_for 30 test -S "/run/user/$APPS_UID/bus" || err 'Uygulama kullanıcısının oturumu açılmadı.'
  if ! as_apps dockerd-rootless-setuptool.sh install > "$APPS_HOME/setup.log" 2>&1; then
    tail -n 20 "$APPS_HOME/setup.log" >&2
    journalctl --no-pager -n 20 -o cat "_UID=$APPS_UID" >&2 || true
    err 'Ayrı Docker açılamadı.'
  fi
  as_apps systemctl --user enable docker.service >/dev/null 2>&1
  as_apps systemctl --user restart docker.service
  wait_for 60 as_apps docker info || err 'Ayrı Docker yanıt vermiyor.'
  [[ "$(as_apps docker info -f '{{.CgroupDriver}} {{.SecurityOptions}}')" == systemd*rootless* ]] \
    || err 'Ayrı Docker kaynak sınırlarını uygulayamıyor.'
}

start_agent() {
  # Klasöre yalnız agent ve Nginx girer; site kullanıcıları soketlere ulaşamaz.
  install -d -m 2750 -o "$APPS_UID" -g "$NGINX_GID" "$ROOT/data/vhosts/_apps"
  install -d -m 2750 -o "$APPS_UID" -g "$PANEL_GID" "$ROOT/data/state/apps"
  set_env APPS_UID "$APPS_UID"
  set_env APPS_GID "$APPS_GID"
  set_env COMPOSE_PROFILES apps
  compose up -d --no-deps --no-build app-agent
  wait_for 60 docker exec -u "$PANEL_GID" "$container" \
    curl -fsS --unix-socket /var/lib/panel-state/apps/agent.sock http://agent/v1/info \
    || { compose logs --tail 30 app-agent >&2; err 'Uygulama servisi yanıt vermiyor.'; }
}

enable() {
  require_isolated_sites
  # Zaten kuruluysa çalışan uygulamaların kullandığı bellek engel sayılmaz.
  [[ -n "$APPS_UID" ]] || require_resources
  say 'Gerekli paketler kuruluyor'
  install_packages
  say 'Yetkisiz uygulama kullanıcısı hazırlanıyor'
  create_user
  limit_user
  say 'Ayrı Docker açılıyor'
  start_engine
  say 'Uygulama servisi açılıyor'
  start_agent
  say 'Uygulamalar modülü açık.'
}

disable() {
  [[ -z "$(docker ps -q --filter "name=^$container-apps-h")" ]] || err 'Hesapların ayrı ortamları açık. Önce onları kapatın: sudo bash apps-accounts.sh status'
  if grep -q '^COMPOSE_PROFILES=apps$' "$ROOT/.env"; then
    compose rm -sf app-agent
    set_env COMPOSE_PROFILES
  fi
  if [[ -n "$APPS_UID" ]]; then
    loginctl disable-linger "$APPS_USER" 2>/dev/null || true
    systemctl stop "user@$APPS_UID.service" 2>/dev/null || true
  fi
  rm -f "$ROOT/data/state/apps/agent.sock"
  say "Uygulamalar modülü kapalı. Uygulama verileri duruyor: $APPS_HOME"
}

status() {
  if grep -q '^COMPOSE_PROFILES=apps$' "$ROOT/.env"; then echo 'modül: açık'; else echo 'modül: kapalı'; return 0; fi
  if as_apps docker info >/dev/null 2>&1; then echo 'ayrı Docker: çalışıyor'; else echo 'ayrı Docker: yanıt vermiyor'; fi
  echo "uygulama servisi: $(docker inspect -f '{{.State.Status}}' "$container-apps" 2>/dev/null || echo yok)"
}

main() {
  command="${1:-}"
  [[ $# -eq 1 && "$command" =~ ^(enable|disable|status)$ ]] || err 'Kullanım: apps-module.sh enable|disable|status'
  require_panel
  "$command"
}
# Uzak sunucu kurulumu (ops/scripts/node-agent-install.sh) işlevleri kullanmak için kaynak alır.
[[ "${BASH_SOURCE[0]}" != "$0" ]] && return 0
main "$@"; exit $?
