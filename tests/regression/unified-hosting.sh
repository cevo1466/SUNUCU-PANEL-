#!/usr/bin/env bash
# Studio Panel v3.5.0 — Unified Linux & Windows Hosting regresyon testi.
# Platform kartları, devre dışı nedenleri, yalnız Linux / yalnız Windows / çift platform,
# sunucu kapasite & bakım durumu, otomatik sunucu seçimi, müşteri sunucu kısıtlamaları,
# 10. adım paket atama ve mevcut Linux hosting koruması.
source "$(dirname "$0")/lib.sh"
start_panel
db() { px sh -c 'set -a; . "$1/.env.loopkit"; psql "$DATABASE_URL" -Atqc "$2"' sh "$PANEL" "$1"; }

plan() {
  jq -nc --arg n "$1" --argjson o "${2:-{\}}" '{name:$n,max_domains:5,disk_mb:500,max_databases:5,max_mail_accounts:5,max_ftp_accounts:5,max_cron_jobs:5,allow_domain_create:true,allow_domain_delete:true} + $o'
}
account() {
  local jar="${4:-$JAR}"
  api_as "$jar" POST /api/customers "$(jq -nc --arg n "$1" --argjson p "$2" --arg r "${3:-customer}" --arg w "$TEST_PASSWORD" '{username:$n,email:"\($n)@example.com",password:$w,plan_id:$p,role:$r}')"
  [[ "$CODE" == 2* ]] || die "$1 hesabı açılamadı: $CODE $BODY"
  ACCOUNT_ID="$(json .id)"
  login "$WORK/$1.jar" "$1@example.com" "$TEST_PASSWORD"; [[ "$CODE" == 200 ]] || die "$1 girişi: $CODE $BODY"
}

echo '» 1. Platform bazlı hosting paketleri'
must POST /api/plans "$(plan SadeceLinux '{"allow_linux_hosting":true,"allow_windows_hosting":false,"default_platform":"linux","allow_platform_choice":false,"allow_php":true,"allow_mysql":true}')"; LIN_PLAN="$(json .plan.id)"
must POST /api/plans "$(plan SadeceWindows '{"allow_linux_hosting":false,"allow_windows_hosting":true,"default_platform":"windows","allow_platform_choice":false,"server_assignment_mode":"auto","allow_aspnet_core":true,"allow_aspnet_framework":true,"allow_mssql":true,"windows_max_sites":2,"windows_max_mssql_dbs":1}')"; WIN_PLAN="$(json .plan.id)"
must POST /api/plans "$(plan CiftPlatform '{"allow_linux_hosting":true,"allow_windows_hosting":true,"default_platform":"linux","allow_platform_choice":true,"server_assignment_mode":"auto","allow_php":true,"allow_mysql":true,"allow_aspnet_core":true,"allow_aspnet_framework":true,"allow_mssql":true}')"; DUAL_PLAN="$(json .plan.id)"

account linmusteri "$LIN_PLAN"; LIN_ID=$ACCOUNT_ID L="$WORK/linmusteri.jar"
account winmusteri "$WIN_PLAN"; WIN_ID=$ACCOUNT_ID W="$WORK/winmusteri.jar"
account ciftmusteri "$DUAL_PLAN"; DUAL_ID=$ACCOUNT_ID B="$WORK/ciftmusteri.jar"

echo '» 2. Yalnız Linux ve Windows altyapısı yokken platform kartı nedenleri'
api_as "$L" GET /api/hosting/platforms
is 'yalnız Linux müşteride Linux hazır' true "$(json .platforms.linux.available)"
is 'yalnız Linux müşteride Windows kapalı' false "$(json .platforms.windows.available)"
is 'yalnız Linux nedeni' 'Hosting paketiniz Windows desteği içermiyor.' "$(json .platforms.windows.disabled_reason)"

api_as "$B" GET /api/hosting/platforms
is 'Windows altyapısı yokken Windows kapalı' false "$(json .platforms.windows.available)"
is 'Windows altyapısı yok nedeni' 'Windows hosting altyapısı henüz hazır değil.' "$(json .platforms.windows.disabled_reason)"

api_as "$L" POST /api/domains '{"domain_name":"lin-ok.test","dns_provider":"none","hosting_platform":"linux"}'
is 'yalnız Linux müşteri Linux domain açıyor' 201 "$CODE"
LIN_DOM_ID="$(json .domain.id)"
api_as "$L" POST /api/domains '{"domain_name":"lin-win-yasak.test","dns_provider":"none","hosting_platform":"windows"}'
is 'yalnız Linux müşteri Windows açamıyor' 403 "$CODE"
api_as "$L" GET "/api/domains/$LIN_DOM_ID/windows"
is 'Linux alan adında Windows IIS ucu 409' 409 "$CODE"

echo '» 3. İki Windows sunucusu: bakım modu, kapasite ve otomatik sunucu seçimi'
WIN_A="$(db "INSERT INTO managed_servers (name,slug,host,port,enabled,platform,token_encrypted,ca_cert_pem,client_cert_pem,client_key_encrypted,agent_cert_pem,agent_key_encrypted,status,maintenance_mode,accepting_accounts,max_domains_capacity,latency_ms,last_metrics) VALUES ('WinA','wina','192.0.2.10',9445,TRUE,'windows','x','x','x','x','x','x','online',TRUE,TRUE,10,90,'{\"cpu_percent\":80,\"memory_percent\":80}') RETURNING id")"
api_as "$B" GET /api/hosting/platforms
is 'bakımdaki Windows sunucusu nedeni' 'Windows sunucusu geçici olarak bakımda.' "$(json .platforms.windows.disabled_reason)"

must PUT "/api/servers/$WIN_A" '{"name":"WinA","host":"192.0.2.10","port":9445,"enabled":true,"maintenance_mode":false,"accepting_accounts":false,"max_domains_capacity":0,"notes":null,"public_ip":null}'
api_as "$B" GET /api/hosting/platforms
is 'kapasitesi dolu Windows sunucusu nedeni' 'Kullanılabilir sunucu kapasitesi bulunmuyor.' "$(json .platforms.windows.disabled_reason)"

must PUT "/api/servers/$WIN_A" '{"name":"WinA","host":"192.0.2.10","port":9445,"enabled":true,"maintenance_mode":false,"accepting_accounts":true,"max_domains_capacity":10,"notes":null,"public_ip":null}'
WIN_B="$(db "INSERT INTO managed_servers (name,slug,host,port,enabled,platform,token_encrypted,ca_cert_pem,client_cert_pem,client_key_encrypted,agent_cert_pem,agent_key_encrypted,status,maintenance_mode,accepting_accounts,max_domains_capacity,latency_ms,last_metrics) VALUES ('WinB','winb','192.0.2.11',9445,TRUE,'windows','x','x','x','x','x','x','online',FALSE,TRUE,50,10,'{\"cpu_percent\":10,\"memory_percent\":15}') RETURNING id")"

api_as "$W" GET /api/hosting/platforms
is 'yalnız Windows müşteride Linux kapalı' false "$(json .platforms.linux.available)"
is 'yalnız Windows müşteride Windows hazır' true "$(json .platforms.windows.available)"
api_as "$W" POST /api/domains '{"domain_name":"win-lin-yasak.test","dns_provider":"none","hosting_platform":"linux"}'
is 'yalnız Windows müşteri Linux açamıyor' 403 "$CODE"

api_as "$W" POST /api/domains '{"domain_name":"win-auto.test","dns_provider":"none","hosting_platform":"windows"}'
is 'otomatik sunucu seçimiyle Windows domain açılıyor' 201 "$CODE"
is 'en uygun (hafif) Windows sunucusu WinB otomatik seçildi' "$WIN_B" "$(json .domain.windows_server_id)"

echo '» 4. Müşteri bazlı sunucu kısıtlaması ve 10. adım paket ataması'
must PUT "/api/customers/$DUAL_ID/server-restrictions" "{\"restrictions\":[{\"server_id\":$WIN_A,\"mode\":\"deny\"},{\"server_id\":$WIN_B,\"mode\":\"deny\"}]}"
api_as "$B" POST /api/domains '{"domain_name":"kisitli-win.test","dns_provider":"none","hosting_platform":"windows"}'
is 'tüm Windows sunucuları kısıtlıysa 409/403 engellenir' 409 "$CODE"
must PUT "/api/customers/$DUAL_ID/server-restrictions" '{"restrictions":[]}'
api_as "$B" POST /api/domains '{"domain_name":"serbest-win.test","dns_provider":"none","hosting_platform":"windows"}'
is 'kısıt kaldırılınca Windows domain açılır' 201 "$CODE"

must POST "/api/windows/servers/$WIN_B/assign-plans" "{\"plan_ids\":[$LIN_PLAN],\"enable_windows_hosting\":true}"
api_as "$L" GET /api/hosting/platforms
is 'assign-plans sonrası paket Windows yetkisi kazanır' true "$(json .platforms.windows.available)"

echo '» 5. Sunucular envanteri platform ve kapasite alanları'
must GET /api/servers
is 'yerel Linux sunucusu görünür' linux "$(json .local.platform)"
is 'Windows sunucuları listelenir' 2 "$(json '[.servers[] | select(.platform == "windows")] | length')"
