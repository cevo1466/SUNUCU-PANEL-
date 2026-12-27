#!/usr/bin/env bash
# Aşama 3 kararı için deneme: rootless Docker'daki bir uygulamaya, panelin iç
# Nginx'i hangi yoldan ulaşabilir? Yalnız boş ve geçici bir makinede çalıştırın:
# kullanıcı açar, güvenlik duvarını değiştirir.
#
#   A) uygulama portu panel ağının geçidinde (host-gateway) yayınlanır
#   B) port 127.0.0.1'de yayınlanır, bir Unix soketi ona aktarır
set -Eeuo pipefail
[[ "${CI:-}" == true ]] || { echo 'Yalnız CI makinesinde çalışır.' >&2; exit 2; }

cd "$(dirname "$0")/../.."
OUT="${RESULTS:-/tmp/apps-path.tsv}"; : > "$OUT"
row() { printf '%s\t%s\n' "$1" "$2" | tee -a "$OUT"; }
trap 'row "DURDU" "satır $LINENO"' ERR

APP_USER=sp-apps APP_HOME=/var/lib/sp-apps
IMAGE="$(sed -n 's/^FROM //p' deploy/proxy/Dockerfile)"
DIND="$(sed -n 's/^FROM \(docker:[^ ]*\).*/\1/p' Dockerfile | head -1)"
GW=172.28.0.1 PANEL_IP=172.28.0.10 SHARED=/srv/probe/vhosts

echo '» Rootless Docker'
# shellcheck disable=SC1091
source host-packages.sh; detect_host_os
export DEBIAN_FRONTEND=noninteractive
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL "https://download.docker.com/linux/$PANEL_DOCKER_REPO/gpg" -o /etc/apt/keyrings/docker.asc
if ! apt-cache policy docker-ce-rootless-extras | grep -q download.docker.com; then
  echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$PANEL_DOCKER_REPO $VERSION_CODENAME stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
fi
sudo apt-get update -qq
engine="$(dpkg-query -W -f '${Version}' docker-ce)"
sudo apt-get install -y -qq --no-install-recommends uidmap dbus-user-session slirp4netns "docker-ce-rootless-extras=$engine" >/dev/null
row 'ana Docker sürümü değişmedi' "$([[ "$(dpkg-query -W -f '${Version}' docker-ce)" == "$engine" ]] && echo evet || echo HAYIR) ($engine)"
row 'sürüm' "$(. /etc/os-release; echo "$PRETTY_NAME") · $(docker version -f '{{.Server.Version}}') · çekirdek $(uname -r)"

# CI makinesi kendi kullanıcısının XDG_* yollarını bütün oturumlara dağıtıyor.
grep -n '^XDG_' /etc/environment || true
sudo sed -i '/^XDG_/d' /etc/environment
sudo useradd -m -d "$APP_HOME" -s /usr/sbin/nologin "$APP_USER"
APP_UID="$(id -u "$APP_USER")"
grep -q "^$APP_USER:" /etc/subuid || echo "$APP_USER:1000000:65536" | sudo tee -a /etc/subuid /etc/subgid >/dev/null
# Yetki devri bütün kullanıcılara değil yalnız bu kullanıcıya verilir.
sudo install -d "/etc/systemd/system/user@$APP_UID.service.d"
# Özel ağlar ve üstveri adresi kapalı; uygulamaların kendi ağı ve DNS açık.
resolvers="$(awk '$1=="nameserver"{print $2}' /etc/resolv.conf | xargs)"
printf '[Service]\nDelegate=cpu cpuset io memory pids\nIPAddressDeny=10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 fc00::/7 fe80::/10\nIPAddressAllow=10.213.0.0/16 10.0.2.0/24 %s\n' "$resolvers" | sudo tee "/etc/systemd/system/user@$APP_UID.service.d/delegate.conf" >/dev/null
sudo systemctl daemon-reload
sudo loginctl enable-linger "$APP_USER"
for _ in $(seq 30); do sudo test -S "/run/user/$APP_UID/bus" && break; sleep 1; done
as_app() {
  sudo runuser -u "$APP_USER" -- env -i -C "$APP_HOME" USER="$APP_USER" HOME="$APP_HOME" PATH=/usr/bin:/usr/sbin:/bin:/sbin \
    XDG_RUNTIME_DIR="/run/user/$APP_UID" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$APP_UID/bus" \
    DOCKER_HOST="unix:///run/user/$APP_UID/docker.sock" "$@"
}
diagnose() {
  echo '--- servis günlüğü'; sudo journalctl --no-pager -n 60 -o cat "_UID=$APP_UID" || true
  echo '--- aralıklar'; grep -H . /etc/subuid /etc/subgid || true
  echo '--- paketler'; dpkg -l | awk '/docker|containerd|rootless|slirp|uidmap|passt/{print $2, $3}' || true
  echo '--- çekirdek'; sudo dmesg | grep -iE 'apparmor.*denied|userns' | tail -8 || true
  ls -ld "$APP_HOME" "/run/user/$APP_UID" /etc/docker /etc/docker/daemon.json 2>&1 || true
}
as_app mkdir -p "$APP_HOME/.config/docker"
echo '{"bip":"10.213.0.1/24","default-address-pools":[{"base":"10.213.0.0/16","size":24}]}' \
  | as_app tee "$APP_HOME/.config/docker/daemon.json" >/dev/null
as_app dockerd-rootless-setuptool.sh install > /tmp/setup.log 2>&1 || { diagnose; false; }
for _ in $(seq 30); do as_app docker info >/dev/null 2>&1 && break; sleep 1; done
row 'rootless bilgisi' "$(as_app docker info -f 'depolama {{.Driver}}, cgroup {{.CgroupDriver}} v{{.CgroupVersion}}, {{.SecurityOptions}}')"
row 'boşta bellek (rootless servisler, KiB)' "$(ps -u "$APP_USER" -o rss=,comm= | awk '{t+=$1; s=s" "$2"="$1} END{print t " ·" s}')"

row 'boşta bellek (cgroup)' "$(( $(sudo cat "/sys/fs/cgroup/user.slice/user-$APP_UID.slice/memory.current") / 1048576 )) MiB"

echo '» Panel benzeri ortam'
sudo mkdir -p "$SHARED/_apps"; sudo chown "$APP_USER" "$SHARED/_apps"
docker network create --subnet 172.28.0.0/24 --gateway "$GW" sp-probe >/dev/null
docker run -d --name panel --privileged --network sp-probe --ip "$PANEL_IP" -e DOCKER_TLS_CERTDIR= \
  -v "$SHARED:/var/www/vhosts" "$DIND" >/dev/null
for _ in $(seq 60); do docker exec panel docker info >/dev/null 2>&1 && break; sleep 1; done
docker exec panel docker network create --subnet 172.19.0.0/16 routing-net >/dev/null
docker exec panel docker run -d --name proxy-server --network routing-net --ip 172.19.0.2 -p 80:80 \
  -v /var/www/vhosts:/var/www/vhosts "$IMAGE" >/dev/null

echo '» Uygulamalar'
app() { # app <ad> <port>
  as_app docker run -d --restart unless-stopped --name "$1" --cpus 0.5 --memory 96m --pids-limit 100 --cap-drop ALL \
    --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
    --network "net-$1" -p "$2" "$IMAGE" >/dev/null
  as_app docker exec "$1" sh -c "echo cevap-$1 > /usr/share/nginx/html/index.html"
}
as_app docker network create net-bir >/dev/null; as_app docker network create net-iki >/dev/null
if app bir "$GW:20001:80"; then row 'tek adrese yayın' "çalışıyor: $(sudo ss -Hltn 'sport = :20001' | awk '{print $4}' | xargs)"; else row 'tek adrese yayın' BAŞARISIZ; fi
app iki 127.0.0.1:20002:80
row 'uygulanan sınırlar' "$(as_app docker exec bir sh -c 'echo bellek=$(cat /sys/fs/cgroup/memory.max) cpu=$(cat /sys/fs/cgroup/cpu.max) süreç=$(cat /sys/fs/cgroup/pids.max)')"

# B yolu: systemd'nin kendi aktarıcısı, uygulama kullanıcısıyla.
as_app systemd-run --user --unit sp-iki --socket-property=ListenStream="$SHARED/_apps/iki.sock" --socket-property=SocketMode=0666 \
  /usr/lib/systemd/systemd-socket-proxyd 127.0.0.1:20002 >/dev/null
docker exec -i panel docker exec -i proxy-server sh -c 'cat > /etc/nginx/conf.d/default.conf' <<EOF
server { listen 80; location /tcp/ { proxy_pass http://$GW:20001/; } location /soket/ { proxy_pass http://unix:/var/www/vhosts/_apps/iki.sock:/; } }
EOF
docker exec panel docker exec proxy-server nginx -t
docker exec panel docker exec proxy-server nginx -s reload; sleep 1

via() { curl -s -m 5 -w ' [%{http_code}]' "http://$PANEL_IP/$1/" | tr -d '\n' | tail -c 60 || true; }
speed() { # speed <yol>: 300 sıralı istek, milisaniye
  local start end; start=$(date +%s%N)
  curl -s -m 5 -o /dev/null "http://$PANEL_IP/$1/?[1-300]" || true
  end=$(date +%s%N); echo "$(( (end - start) / 300000 )) µs/istek"
}
paths() { row "$1: A geçit portu" "$(via tcp)"; row "$1: B Unix soketi" "$(via soket)"; }
paths 'güvenlik duvarı yok'
# A yolu ağ sınırından sonra bilerek kapalı; hızı sınırsız koşuda B ile aynı ölçüldü.
row 'hız B' "$(speed soket)"
row 'aktarıcı belleği (KiB)' "$(ps -u "$APP_USER" -o rss=,args= | awk '/socket-proxyd/{print $1}' | xargs)"

echo '» Uygulamanın dışarıya erişimi'
HOST_IP="$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
reach() { # reach <açıklama> <adres>
  local code; code="$(as_app docker exec bir sh -c "wget -T 4 -q -O /dev/null 'http://$2' 2>&1; echo \$?" | tail -c 120 | tr '\n' ' ')"
  [[ "$code" == *' 0 ' || "$code" == '0 ' || "$code" == *'server returned error'* ]] && row "erişim: $1" "AÇIK ($code)" || row "erişim: $1" "kapalı ($code)"
}
iki_ip="$(as_app docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' iki)"
reach 'internet' example.com/
as_app docker run -d --name ortak --network net-bir "$IMAGE" >/dev/null; sleep 1
reach 'aynı uygulamanın diğer servisi' ortak/
reach 'diğer uygulama (kendi ağı)' "$iki_ip/"
reach 'diğer uygulama (sunucunun 127.0.0.1 portu, 10.0.2.2)' 10.0.2.2:20002/
reach 'geçitte yayınlanan port' "$GW:20001/"
reach 'panel konteyneri' "$PANEL_IP/soket/"
reach 'sunucu IP adresi' "$HOST_IP:20001/"
reach 'bulut üstveri adresi' 169.254.169.254/

echo '» Sunucu dosyaları'
sudo install -d -m 0700 /srv/probe/data; echo gizli | sudo tee /srv/probe/data/.env >/dev/null
row 'sunucu kökünü bağlayan konteyner' "$(as_app docker run --rm -v /:/host "$IMAGE" sh -c 'cat /host/etc/shadow /host/srv/probe/data/.env 2>&1; touch /host/etc/x 2>&1; true' | tr '\n' '·' | tail -c 260)"
row 'ana Docker soketi' "$(as_app docker -H unix:///var/run/docker.sock ps 2>&1 | tail -c 120 | tr '\n' ' ' || true)"

echo '» Güvenlik duvarı açık'
sudo ufw default deny incoming >/dev/null; sudo ufw allow 22/tcp >/dev/null; sudo ufw --force enable >/dev/null
paths 'ufw açık'
sudo ufw --force disable >/dev/null

echo '» Dayanıklılık'
sudo systemctl restart docker; sleep 5
row 'ana Docker yeniden başlayınca uygulama' "$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:20002/ || true)"
as_app systemctl --user restart docker; sleep 5
row 'rootless Docker yeniden başlayınca (restart unless-stopped)' "$(as_app docker ps -a --format '{{.Names}}={{.State}}' | xargs)"
trap - ERR
