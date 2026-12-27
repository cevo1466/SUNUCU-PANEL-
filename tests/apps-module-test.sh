#!/usr/bin/env bash
# Uygulamalar modülü: gerçek panel, gerçek rootless Docker. Sunucuya kullanıcı
# ve paket eklediği için yalnız boş ve geçici bir makinede çalışır.
#
#   sudo IMAGE=clean-panel:test tests/apps-module-test.sh
SUITE=apps
# shellcheck source=tests/apps-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-lib.sh"

echo '» Modül kapalıyken'
start_panel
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
apps_docker tag "$APP_IMAGE" "sp-test-v2:1"
agent POST "/containers/$ID/update" '{"image":"sp-test-v2:1"}'
is 'konteyner güncellendi' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
ID="$(jq -r .id <<< "$BODY")"
agent GET /containers
is 'güncel imaj görünüyor' 'sp-test-v2:1' "$(jq -r '.[]|select(.name=="sp-ornek").image' <<< "$BODY")"
is 'geri dönüş açık' true "$(jq -r '.[]|select(.name=="sp-ornek").can_rollback' <<< "$BODY")"
is 'önceki sürüm listede gizli' '' "$(jq -r '.[]|select(.name=="sp-ornek.prev").name' <<< "$BODY")"
is 'güncelleme sonrası veri duruyor' kalici "$(apps_docker exec sp-ornek cat /veri/dosya)"
agent GET "/containers/$ID"; has 'güncelleme sonrası değişken adı duruyor' GIZLI "$BODY"
agent POST "/containers/$ID/update" '{"image":"nginx:boyle-bir-surum-yok"}'
is 'hatalı güncelleme reddediliyor' 400 "$CODE"
agent GET /containers
is 'hatalı güncellemede mevcut sürüm çalışıyor' "running sp-test-v2:1" "$(jq -r '.[]|select(.name=="sp-ornek")|"\(.state) \(.image)"' <<< "$BODY")"
agent POST "/containers/$ID/rollback"
is 'önceki sürüme dönüldü' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
ID="$(jq -r .id <<< "$BODY")"
agent GET /containers
is 'eski imaj geri geldi' "$APP_IMAGE" "$(jq -r '.[]|select(.name=="sp-ornek").image' <<< "$BODY")"
is 'geri dönüş kapandı' false "$(jq -r '.[]|select(.name=="sp-ornek").can_rollback' <<< "$BODY")"
is 'geri dönüş sonrası veri duruyor' kalici "$(apps_docker exec sp-ornek cat /veri/dosya)"
has 'sistem konteynerleri proxy-server içeriyor' 'proxy-server' "$(px sudo /opt/panel-template/ops/scripts/root.sh system-containers)"
agent POST /containers/proxy-server/stop; is 'agent sistem konteynerini durduramıyor' 404 "$CODE"
agent DELETE /containers/proxy-server; is 'agent sistem konteynerini silemiyor' 404 "$CODE"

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
