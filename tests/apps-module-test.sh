#!/usr/bin/env bash
# Uygulamalar modülü: gerçek panel, gerçek rootless Docker. Sunucuya kullanıcı
# ve paket eklediği için yalnız boş ve geçici bir makinede çalışır.
#
#   sudo IMAGE=clean-panel:test tests/apps-module-test.sh
set -Euo pipefail
[[ $EUID -eq 0 ]] || { echo 'root gerekli' >&2; exit 2; }
[[ "${CI:-}" == true ]] || { echo 'Yalnız geçici test makinesinde çalışır.' >&2; exit 2; }

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)" ROOT="" NAME=panel-apps
ROOT="$WORK/panel"
RESULTS="${RESULTS:-$WORK/results.tsv}"; : > "$RESULTS"
APP_IMAGE="$(sed -n 's/^FROM //p' "$SRC/deploy/proxy/Dockerfile")"
PASS=0 FAIL=0
pass() { PASS=$((PASS + 1)); printf '✓ %s\n' "$*"; printf 'apps\tgecti\t%s\n' "$*" >> "$RESULTS"; }
fail() { FAIL=$((FAIL + 1)); printf '✗ %s\n' "$*" >&2; printf 'apps\tkaldi\t%s\n' "$*" >> "$RESULTS"; }
note() { printf '  %s\n' "$*"; printf 'apps\tolcum\t%s\n' "$*" >> "$RESULTS"; }
is() { if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1 — beklenen '$2', gelen '${3:0:300}'"; fi; }
has() { if [[ "$3" == *"$2"* ]]; then pass "$1"; else fail "$1 — '$2' yok: '${3:0:400}'"; fi; }
until_ok() { local end=$((SECONDS + $1)); shift; until "$@" >/dev/null 2>&1; do (( SECONDS < end )) || return 1; sleep 1; done; }
finish() {
  local status=$?
  if (( FAIL > 0 || status != 0 )); then
    docker logs --tail 40 "$NAME-apps" 2>&1 || true
    journalctl --no-pager -n 40 -o cat "_UID=$(id -u sp-apps 2>/dev/null || echo 0)" 2>/dev/null | grep -v 'loading plugin' || true
  fi
  printf '\napps: %d geçti, %d kaldı\n' "$PASS" "$FAIL"
  (( status == 0 && FAIL == 0 )) || exit 1
}
trap finish EXIT

px() { docker exec "$NAME" "$@"; }
module() { bash "$ROOT/apps-module.sh" "$@"; }
CODE='' BODY=''
agent() { # agent <METOT> <yol> [json]: panel kullanıcısı olarak agent'a istek
  local out args=(-sS -m 200 -X "$1" -w '\n%{http_code}' --unix-socket /var/lib/panel-state/apps/agent.sock)
  (( $# < 3 )) || args+=(-H 'Content-Type: application/json' --data-binary "$3")
  out="$(docker exec -u 1001 "$NAME" curl "${args[@]}" "http://agent/v1$2" 2>&1)"
  CODE="${out##*$'\n'}" BODY="${out%$'\n'*}"
}
apps_docker() { docker -H unix:///var/lib/sp-apps/run/docker.sock "$@"; }

mkdir -p "$ROOT/data"/{docker,vhosts,state}
cp "$SRC"/{compose.yaml,apps-module.sh,host-packages.sh} "$ROOT/"
chmod 0700 "$ROOT/data"; chmod 0755 "$WORK"
cat > "$ROOT/.env" <<EOF
PANEL_DISPLAY_NAME=Deneme Paneli
PANEL_CONTAINER_NAME=$NAME
PANEL_SHELL_USER=panelops
PANEL_HOSTNAME=panel.invalid
MAIL_HOSTNAME=mail.panel.invalid
PANEL_DOMAIN_PENDING=1
DNS_PRIMARY_NS=ns1.panel.invalid
DNS_SECONDARY_NS=
DNS_HOSTMASTER_EMAIL=hostmaster@example.com
SERVER_PUBLIC_IP=127.0.0.2
PANEL_OWNER_EMAIL=admin@example.com
STUDIO_PG_USER=studio
STUDIO_PG_PASSWORD=ci-only-pg-password
STUDIO_PG_DATABASE=studio_panel
MYSQL_ADMIN_USER=panel_admin
MYSQL_ADMIN_PASSWORD=ci-only-mysql-password
DATABASE_URL=postgres://studio:ci-only-pg-password@127.0.0.1:5433/studio_panel
SESSION_SECRET=ci-only-session-secret-long-enough-123456
EOF
docker tag "${IMAGE:-clean-panel:test}" "$NAME:local"

echo '» Modül kapalıyken'
(cd "$ROOT" && docker compose --env-file .env up -d --no-build) || exit 1
until_ok 300 px curl -fsS http://127.0.0.1:3001/api/health || { docker logs --tail 60 "$NAME"; exit 1; }
is 'yalnız panel çalışıyor' "$NAME" "$(docker ps --format '{{.Names}}' | xargs)"
has 'durum: kapalı' 'modül: kapalı' "$(module status)"
STARTED="$(docker inspect -f '{{.State.StartedAt}}' "$NAME")"
ENGINE="$(dpkg-query -W -f '${Version}' docker-ce)"
RULES="$(iptables -S; iptables -t nat -S)"

echo '» İzole olmayan site varken'
px sh -c 'printf "server { listen 8099; location ~ x { fastcgi_pass 172.19.0.1:9000; } }\n" > /etc/nginx/conf.d/eski.test.conf'
out="$(module enable 2>&1)"; is 'modül açılmıyor' 1 $?
has 'hangi site olduğu yazıyor' 'eski.test' "$out"
is 'kullanıcı oluşturulmadı' '' "$(id -u sp-apps 2>/dev/null)"
px rm /etc/nginx/conf.d/eski.test.conf

echo '» Açma'
begin=$SECONDS
out="$(module enable 2>&1)"; code=$?
is 'modül açıldı' 0 $code; (( code == 0 )) || { printf '%s\n' "$out"; exit 1; }
note "açılış süresi: $((SECONDS - begin)) sn"
is 'panel yeniden başlamadı' "$STARTED" "$(docker inspect -f '{{.State.StartedAt}}' "$NAME")"
is 'ana Docker sürümü değişmedi' "$ENGINE" "$(dpkg-query -W -f '${Version}' docker-ce)"
is 'güvenlik duvarı değişmedi' "$RULES" "$(iptables -S; iptables -t nat -S)"
APPS_UID="$(id -u sp-apps)"
(( APPS_UID >= 64100 )) && pass 'kullanıcı numarası panelinkilerle çakışmıyor' || fail "kullanıcı numarası: $APPS_UID"
is 'agent ayrıcalıksız' "false $APPS_UID:$APPS_UID [ALL]" "$(docker inspect -f '{{.HostConfig.Privileged}} {{.Config.User}} {{.HostConfig.CapDrop}}' "$NAME-apps")"
sleep 10; note "boşta bellek: ayrı Docker $(( $(cat "/sys/fs/cgroup/user.slice/user-$APPS_UID.slice/memory.current") / 1048576 )) MiB, agent $(docker stats --no-stream --format '{{.MemUsage}}' "$NAME-apps")"

echo '» Yetki'
agent GET /info; is 'panel agent ile konuşuyor' 200 "$CODE"
is 'başka kullanıcı agent soketine ulaşamıyor' 7 "$(docker exec -u 20001 "$NAME" curl -s --unix-socket /var/lib/panel-state/apps/agent.sock http://agent/v1/info >/dev/null; echo $?)"
is 'agent ana Docker soketini görmüyor' 1 "$(docker exec "$NAME-apps" sh -c 'test -e /var/run/docker.sock'; echo $?)"
agent POST /containers '{"name":"kotu","image":"nginx","memory_mb":64,"cpus":0.5,"privileged":true}'; is 'ayrıcalıklı konteyner reddediliyor' 400 "$CODE"

echo '» Konteyner'
pulled() { # pulled <imaj>: indirme bitince durumunu yazar
  local state=running end=$((SECONDS + 180))
  while [[ "$state" == running ]] && (( SECONDS < end )); do
    sleep 1; agent GET /pulls; state="$(jq -r --arg i "$1" '.[]|select(.image==$i).status' <<< "$BODY")"
  done
  printf '%s' "$state"
}
agent POST /images/pull "{\"image\":\"$APP_IMAGE\"}"; is 'imaj indirildi' ok "$(pulled "$APP_IMAGE")"
agent POST /images/pull '{"image":"nginx:boyle-bir-surum-yok"}'; is 'olmayan imaj hata veriyor' failed "$(pulled nginx:boyle-bir-surum-yok)"
agent POST /networks '{"name":"ornek"}'; is 'ağ oluşturuldu' 201 "$CODE"
agent POST /containers "{\"name\":\"ornek\",\"image\":\"$APP_IMAGE\",\"port\":80,\"memory_mb\":96,\"cpus\":0.5,\"network\":\"ornek\",\"env\":{\"GIZLI\":\"ci-only-deger\"},\"volumes\":[{\"name\":\"veri\",\"path\":\"/veri\"}]}"
is 'konteyner açıldı' 201 "$CODE"; [[ "$CODE" == 201 ]] || note "$BODY"
ID="$(jq -r .id <<< "$BODY")"
is 'sınırlar uygulanıyor' '100663296 50000 100000 512' "$(apps_docker exec sp-ornek sh -c 'echo $(cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.max /sys/fs/cgroup/pids.max)')"
PORT="$(apps_docker port sp-ornek 80/tcp)"; has 'port yalnız 127.0.0.1 üzerinde' '127.0.0.1:' "$PORT"
is 'uygulama yanıt veriyor' 200 "$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://$PORT/")"
agent GET /containers; is 'listede görünüyor' running "$(jq -r '.[]|select(.name=="sp-ornek").state' <<< "$BODY")"
[[ "$BODY" != *ci-only-deger* ]] && pass 'liste ortam değişkeni sızdırmıyor' || fail 'liste ortam değişkeni sızdırıyor'
agent PUT "/containers/$ID/limits" '{"memory_mb":128,"cpus":0.25}'; is 'sınır değişti' 200 "$CODE"
is 'yeni sınır hemen uygulanıyor' '134217728 25000 100000' "$(apps_docker exec sp-ornek sh -c 'echo $(cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.max)')"
agent GET "/containers/$ID"; has 'ayrıntıda değişken adı var' GIZLI "$BODY"
[[ "$BODY" != *ci-only-deger* ]] && pass 'ayrıntı değişken değerini göstermiyor' || fail 'ayrıntı değişken değerini gösteriyor'
agent GET /stats; is 'bellek ölçülüyor' true "$(jq '.[0].memory_bytes > 0' <<< "$BODY")"
agent GET "/containers/$ID/logs?tail=50"; is 'günlük okunuyor' true "$(jq '.lines|length > 0' <<< "$BODY")"
apps_docker exec sp-ornek sh -c 'echo kalici > /veri/dosya'
is 'uygulama internete çıkıyor' 0 "$(apps_docker exec sp-ornek wget -T 8 -q -O /dev/null http://example.com/; echo $?)"
PANEL_ADDRESS="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$NAME")"
# Önce aracın ve hedefin gerçekten çalıştığı gösterilir; yoksa "ulaşamıyor" bir şey kanıtlamaz.
is 'kontrol: bağlantı aracı dışarıya bağlanıyor' 0 "$(apps_docker exec sp-ornek nc -w 6 -z example.com 80 >/dev/null 2>&1; echo $?)"
is 'kontrol: panel adresi sunucudan açık' 0 "$(curl -s -o /dev/null -m 5 "http://$PANEL_ADDRESS/"; echo $?)"
for target in "$PANEL_ADDRESS" 169.254.169.254; do
  apps_docker exec sp-ornek nc -w 4 -z "$target" 80 >/dev/null 2>&1 && fail "uygulama $target adresine ulaşıyor" || pass "uygulama $target adresine ulaşamıyor"
done
agent DELETE /volumes/sp-veri; is 'kullanılan veri alanı silinmiyor' 409 "$CODE"
agent POST "/containers/$ID/stop"; agent GET /containers; is 'durdurma' exited "$(jq -r '.[]|select(.name=="sp-ornek").state' <<< "$BODY")"
agent POST "/containers/$ID/start"; is 'başlatma' 200 "$CODE"

echo '» Kapatma ve yeniden açma'
module disable >/dev/null 2>&1; is 'modül kapandı' 0 $?
is 'panel çalışmaya devam ediyor' 200 "$(px curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health)"
is 'yalnız panel kaldı' "$NAME" "$(docker ps --format '{{.Names}}' | xargs)"
is 'uygulama kullanıcısının süreci kalmadı' '' "$(until_ok 20 sh -c '! pgrep -u sp-apps' || pgrep -lu sp-apps | xargs)"
out="$(module enable 2>&1)"; code=$?; is 'yeniden açıldı' 0 $code; (( code == 0 )) || printf '%s\n' "$out"
until_ok 40 sh -c "curl -fsS --unix-socket '$ROOT/data/state/apps/agent.sock' http://agent/v1/containers | jq -e '.[]|select(.name==\"sp-ornek\" and .state==\"running\")'" && pass 'uygulama kendiliğinden geri geldi' || fail 'uygulama geri gelmedi'
is 'uygulama verisi duruyor' kalici "$(apps_docker exec sp-ornek cat /veri/dosya)"
agent DELETE "/containers/$ID"; is 'konteyner silindi' 200 "$CODE"
agent GET /volumes; has 'silinen konteynerin verisi duruyor' sp-veri "$BODY"
is 'panel hiç yeniden başlamadı' "$STARTED" "$(docker inspect -f '{{.State.StartedAt}}' "$NAME")"
