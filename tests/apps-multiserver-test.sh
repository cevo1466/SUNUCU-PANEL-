#!/usr/bin/env bash
# Çoklu sunucu yönetimi uçtan uca sınaması: mTLS sertifika üretimi, uzak agent
# bağlantısı, yetkisiz erişim reddi, sunucu bazlı RBAC, uzak Docker konteyner
# yaşam döngüsü ve bağlantı kesintisinde konteynerlerin çalışmaya devam etmesi.
#
#   sudo CI=true IMAGE=clean-panel:test tests/apps-multiserver-test.sh
SUITE=multiserver
# shellcheck source=tests/apps-panel-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-panel-lib.sh"

start_with_admin
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }

GW_IP="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}' "$NAME")"
APPS_UID="$(id -u sp-apps)"
APPS_GID="$(id -g sp-apps)"
REMOTE_NAME="$NAME-remote"
REMOTE_PORT=19443

cleanup_and_finish() {
  local st=$?
  docker rm -f "$REMOTE_NAME" >/dev/null 2>&1 || true
  (exit "$st")
  finish
}
trap cleanup_and_finish EXIT

echo '» Uzak sunucu ekleme ve mTLS kurulum betiği'
must POST /api/servers "{\"name\":\"Uzak Düğüm 1\",\"slug\":\"uzak-1\",\"host\":\"$GW_IP\",\"port\":$REMOTE_PORT,\"notes\":\"CI uzak düğüm\"}"
SRV_ID="$(json .server.id)"
is 'başlangıç durumu pending' pending "$(json .server.status)"

api GET /api/servers
has 'yerel sunucu listeleniyor' 'Bu sunucu (yerel)' "$(json '.local.name')"
is 'uzak sunucu listede' "$SRV_ID" "$(json '.servers[0].id')"

must GET "/api/servers/$SRV_ID/install-script"
json .script > "$WORK/install.sh"
has 'kurulum betiği mTLS CA içeriyor' 'BEGIN CERTIFICATE' "$(cat "$WORK/install.sh")"
has 'kurulum betiği Bearer token içeriyor' 'AGENT_AUTH_TOKEN=' "$(cat "$WORK/install.sh")"

# Kurulum betiğinden sertifikaları ve ortam dosyasını çıkar (gerçek düğüm kurulumu gibi).
CONF_DIR="$WORK/remote-conf"
mkdir -p "$CONF_DIR" "$WORK/remote-work" "$WORK/remote-sock"
awk '/EOF_CA/{f=!f;next} f' "$WORK/install.sh" > "$CONF_DIR/ca.crt"
awk '/EOF_CERT/{f=!f;next} f' "$WORK/install.sh" > "$CONF_DIR/agent.crt"
awk '/EOF_KEY/{f=!f;next} f' "$WORK/install.sh" > "$CONF_DIR/agent.key"
awk '/EOF_ENV/{f=!f;next} f' "$WORK/install.sh" > "$CONF_DIR/agent.env"
chown -R "$APPS_UID:$APPS_GID" "$CONF_DIR" "$WORK/remote-work" "$WORK/remote-sock"
chmod 700 "$CONF_DIR"
chmod 600 "$CONF_DIR/ca.crt" "$CONF_DIR/agent.crt" "$CONF_DIR/agent.key" "$CONF_DIR/agent.env"

start_remote_agent() {
  docker rm -f "$REMOTE_NAME" >/dev/null 2>&1 || true
  docker run -d --name "$REMOTE_NAME" \
    --network host \
    --user "$APPS_UID:$APPS_GID" \
    --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --tmpfs /tmp:size=64m \
    --env-file "$CONF_DIR/agent.env" \
    -v /var/lib/sp-apps/run:/run/apps-docker \
    -v "$CONF_DIR:/etc/studio-panel-agent:ro" \
    -v "$WORK/remote-work:/work" \
    -v "$WORK/remote-sock:/var/lib/apps-sockets" \
    --entrypoint node \
    "$NAME:local" /opt/panel-template/apps/api/dist/agent/main.js >/dev/null
}
start_remote_agent

remote_ready() {
  api POST "/api/servers/$SRV_ID/test"
  [[ "$CODE" == 200 && "$(json .ok)" == true ]]
}
until_ok 30 remote_ready && pass 'uzak agent mTLS ile bağlandı' || { docker logs --tail 30 "$REMOTE_NAME" 2>&1 || true; fail "uzak agent bağlanamadı: $BODY"; exit 1; }
is 'sağlık durumu online' online "$(json .status)"
[[ "$(json '.latency_ms // 0')" -gt 0 ]] && pass 'gerçek gecikme ölçüldü' || fail "latency_ms: $BODY"
[[ -n "$(json '.docker_version // ""')" ]] && pass 'uzak Docker sürümü okundu' || fail "docker_version: $BODY"
[[ "$(json '.cpu_cores // 0')" -ge 1 ]] && pass 'uzak CPU çekirdeği okundu' || fail "cpu_cores: $BODY"

echo '» Uzak metrikler, servisler ve günlükler'
must GET "/api/servers/$SRV_ID/metrics"
[[ "$(json '.metrics.memory.totalBytes // 0')" -gt 0 ]] && pass 'uzak bellek metriği gerçek okundu' || fail "metrics: $BODY"
must GET "/api/servers/$SRV_ID/services"
has 'uzak servis listesi docker içeriyor' docker "$BODY"
must GET "/api/servers/$SRV_ID/logs/agent"
[[ "$(json '.lines | length')" -ge 1 ]] && pass 'uzak agent günlüğü okundu' || fail "logs: $BODY"

echo '» mTLS ve Bearer güvenlik sınırları'
docker cp "$CONF_DIR/ca.crt" "$NAME:/tmp/test-ca.crt"
if px curl -sS -m 5 --cacert /tmp/test-ca.crt "https://$GW_IP:$REMOTE_PORT/v1/info" >/dev/null 2>&1; then
  fail 'istemci sertifikası olmadan bağlantı reddedilmeliydi'
else
  pass 'istemci sertifikası olmadan mTLS el sıkışması reddedildi'
fi

echo '» Sunucu bazlı yetkilendirme (RBAC)'
must POST /api/customers '{"username":"sunucumusteri","email":"srv-user@example.com","password":"Ci-only-User-2026","plan_id":null}'
USER_ID="$(json .id)"
USER_JAR="$WORK/user.jar"
request "$USER_JAR" POST /api/auth/login '{"email":"srv-user@example.com","password":"Ci-only-User-2026"}'
is 'müşteri giriş yaptı' 200 "$CODE"

request "$USER_JAR" GET /api/servers
is 'yetkisiz müşteri 0 sunucu görür' 0 "$(json '.servers | length')"
request "$USER_JAR" GET "/api/servers/$SRV_ID/metrics"
is 'yetkisiz müşteri uzak metriğe erişemez' 403 "$CODE"
request "$USER_JAR" GET "/api/docker/containers?server_id=$SRV_ID"
is 'yetkisiz müşteri uzak Docker listesine erişemez' 403 "$CODE"

must PUT "/api/servers/$SRV_ID/permissions" "{\"user_id\":$USER_ID,\"access_level\":\"viewer\"}"
request "$USER_JAR" GET "/api/servers/$SRV_ID/metrics"
is 'viewer yetkili kullanıcı uzak metriği okuyabilir' 200 "$CODE"
request "$USER_JAR" GET "/api/docker/containers?server_id=$SRV_ID"
is 'viewer yetkili kullanıcı uzak konteynerleri görebilir' 200 "$CODE"
request "$USER_JAR" POST "/api/docker/containers?server_id=$SRV_ID" "{\"name\":\"yasak\",\"image\":\"$APP_IMAGE\",\"memory_mb\":128,\"cpus\":0.5}"
is 'viewer yetkili kullanıcı konteyner açamaz' 403 "$CODE"

echo '» Operator yetkisi ile uzak Docker yönetimi ve kesinti dayanıklılığı'
must PUT "/api/servers/$SRV_ID/permissions" "{\"user_id\":$USER_ID,\"access_level\":\"operator\"}"
apps_docker pull "$APP_IMAGE" >/dev/null 2>&1 || true
request "$USER_JAR" POST "/api/docker/containers?server_id=$SRV_ID" "{\"name\":\"uzak-test\",\"image\":\"$APP_IMAGE\",\"memory_mb\":128,\"cpus\":0.5}"
is 'operator uzak sunucuda konteyner açtı' 201 "$CODE"
CID="$(json .id)"
is 'uzak konteyner gerçekten çalışıyor' true "$(apps_docker inspect -f '{{.State.Running}}' sp-uzak-test)"

# Agent bağlantısını kes: konteyner çalışmaya devam etmeli, panel offline göstermeli!
docker stop "$REMOTE_NAME" >/dev/null
is 'agent kapalıyken konteyner çalışmaya devam ediyor' true "$(apps_docker inspect -f '{{.State.Running}}' sp-uzak-test)"
api POST "/api/servers/$SRV_ID/test"
is 'panel kesintiyi dürüstçe offline bildiriyor' offline "$(json .status)"

# Agent'ı yeniden başlat: panel otomatik online'a dönmeli!
start_remote_agent
until_ok 30 remote_ready && pass 'agent geri gelince bağlantı yeniden kuruldu' || fail "yeniden bağlanamadı: $BODY"
request "$USER_JAR" GET "/api/docker/containers?server_id=$SRV_ID"
has 'konteyner yeniden bağlantı sonrası listede' sp-uzak-test "$BODY"

echo '» Temizlik'
request "$USER_JAR" DELETE "/api/docker/containers/$CID?server_id=$SRV_ID"
is 'operator uzak konteyneri sildi' 200 "$CODE"
must DELETE "/api/servers/$SRV_ID/permissions/$USER_ID"
request "$USER_JAR" GET "/api/servers/$SRV_ID/metrics"
is 'yetkisi alınan kullanıcı artık erişemez' 403 "$CODE"
must DELETE "/api/servers/$SRV_ID"
is 'uzak sunucu silindi' 200 "$CODE"
