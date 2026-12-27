#!/usr/bin/env bash
# Deneme: sunucuda kurulu bir MySQL'in AppArmor profili, rootless Docker'daki
# MySQL konteynerinin durdurulmasını engelliyor mu? Hangi yol düzgün kapatıyor?
set -Euo pipefail
[[ "${CI:-}" == true ]] || { echo 'Yalnız CI makinesinde çalışır.' >&2; exit 2; }
cd "$(dirname "$0")/../.."
OUT="${RESULTS:-/tmp/db-stop.tsv}"; : > "$OUT"
row() { printf '%s\t%s\n' "$1" "$2" | tee -a "$OUT"; }
MYSQL="$(sed -n 's/.*image: "\(mysql:[^"]*\)".*/\1/p' apps/api/src/lib/store.ts | head -1)"

# Kurulum apps-module.sh / apps-path.sh ile aynı: Docker deposu + systemd user oturumu.
# shellcheck disable=SC1091
source host-packages.sh
detect_host_os || { row DURDU 'OS algılanamadı'; exit 1; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
engine="$(dpkg-query -W -f '${Version}' docker-ce 2>/dev/null || true)"
[[ -n "$engine" ]] || { row DURDU 'docker-ce kurulu değil'; exit 1; }
sudo apt-get update -qq
if ! apt-cache madison docker-ce-rootless-extras | grep -qF " $engine "; then
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL "https://download.docker.com/linux/$PANEL_DOCKER_REPO/gpg" -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$PANEL_DOCKER_REPO $VERSION_CODENAME stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -qq
fi
sudo apt-get install -y -qq --no-install-recommends uidmap dbus-user-session slirp4netns iptables "docker-ce-rootless-extras=$engine" \
  || { row DURDU 'rootless paketleri kurulamadı'; exit 1; }

sudo sed -i '/^XDG_/d' /etc/environment
sudo useradd -m -d /var/lib/sp-apps -s /usr/sbin/nologin sp-apps
APP_UID="$(id -u sp-apps)"
grep -q '^sp-apps:' /etc/subuid || echo "sp-apps:700000000:65536" | sudo tee -a /etc/subuid /etc/subgid >/dev/null
sudo install -d "/etc/systemd/system/user@$APP_UID.service.d"
printf '[Service]\nDelegate=cpu cpuset io memory pids\n' | sudo tee "/etc/systemd/system/user@$APP_UID.service.d/delegate.conf" >/dev/null
sudo systemctl daemon-reload
sudo loginctl enable-linger sp-apps
sudo systemctl start "user@$APP_UID.service"
for _ in $(seq 30); do sudo test -S "/run/user/$APP_UID/bus" && break; sleep 1; done

as_app() {
  sudo runuser -u sp-apps -- env -i -C /var/lib/sp-apps USER=sp-apps HOME=/var/lib/sp-apps \
    PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin \
    XDG_RUNTIME_DIR="/run/user/$APP_UID" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$APP_UID/bus" \
    DOCKER_HOST="unix:///run/user/$APP_UID/docker.sock" "$@"
}
d() { as_app docker "$@"; }

as_app dockerd-rootless-setuptool.sh install >/tmp/rootless.log 2>&1 || {
  row DURDU 'rootless kurulum başarısız'
  tail -30 /tmp/rootless.log
  sudo journalctl --no-pager -n 20 -o cat "_UID=$APP_UID" || true
  exit 1
}
for _ in $(seq 40); do d info >/dev/null 2>&1 && break; sleep 1; done
d info >/dev/null || { row DURDU 'rootless Docker açılmadı'; tail -30 /tmp/rootless.log; exit 1; }

row 'sürüm' "$(. /etc/os-release; echo "$PRETTY_NAME") · $(d version -f '{{.Server.Version}}') · çekirdek $(uname -r)"
row 'dockerd etiketi' "$(sudo cat "/proc/$(pgrep -u sp-apps -x dockerd | head -1)/attr/current" 2>&1 | tr -d '\0')"
row 'sunucudaki mysqld profili' "$(sudo aa-status 2>/dev/null | grep -c mysqld || true)"
d pull -q "$MYSQL" >/dev/null

up() { # up <ad> [docker seçenekleri]
  local name="$1"; shift
  d run -d --name "$name" --restart unless-stopped --security-opt no-new-privileges --cap-drop NET_RAW -m 768m \
    -e MYSQL_ROOT_PASSWORD=deneme "$@" "$MYSQL" >/dev/null
  for _ in $(seq 60); do d exec "$name" mysql -h127.0.0.1 -uroot -pdeneme -e 'SELECT 1' >/dev/null 2>&1 && break; sleep 1; done
  row "$name: mysqld etiketi" "$(d exec "$name" sh -c 'cat /proc/1/comm /proc/1/attr/current' 2>&1 | tr '\0\n' '  ')"
}
state() { d inspect -f '{{.State.Status}} çıkış={{.State.ExitCode}}' "$1"; }
timed_stop() { local t=$SECONDS e; e="$(d stop -t 30 "$1" 2>&1 | tail -1 | cut -c1-160)"; row "$1: docker stop" "$((SECONDS - t)) sn · $(state "$1") · $e"; }

up olagan; timed_stop olagan
sudo dmesg | grep -i 'apparmor="DENIED"' | tail -4 | cut -c1-300 | while read -r line; do row 'çekirdek' "$line"; done

up sql
d update --restart=no sql >/dev/null; t=$SECONDS
d exec -e MYSQL_PWD=deneme sql mysqladmin -h127.0.0.1 -uroot shutdown 2>&1 | tail -1
timeout 40 as_app docker wait sql >/dev/null 2>&1
row 'sql: mysqladmin shutdown' "$((SECONDS - t)) sn · $(state sql) · $(d logs sql 2>&1 | grep -c 'Shutdown complete')"
d start sql >/dev/null; d update --restart=unless-stopped sql >/dev/null; sleep 8; row 'sql: yeniden başladı' "$(state sql)"
d update --restart=no sql >/dev/null
d exec -e MYSQL_PWD=deneme sql mysqladmin -h127.0.0.1 -uroot shutdown >/dev/null 2>&1 || true
timeout 40 as_app docker wait sql >/dev/null 2>&1 || true
row 'sql: rm' "$(d rm sql 2>&1 | tail -1)"

up init --init; timed_stop init
up unconfined --security-opt apparmor=unconfined; timed_stop unconfined

if [[ -f /etc/apparmor.d/usr.sbin.mysqld ]]; then
  sudo apparmor_parser -R /etc/apparmor.d/usr.sbin.mysqld 2>/dev/null || true
  up profilsiz; timed_stop profilsiz
fi
