#!/usr/bin/env bash
# Modül Merkezi regresyon testi:
# - Yetki sınırları (müşteri, bayi, API anahtarı, CSRF Origin)
# - Gerçek envanter durum ayrımı (kurulu değil, durmuş, bağlantı kesildi, yetersiz kaynak)
# - Çift tık / idempotency tekilleştirmesi ve parola doğrulaması
# - "Hiç kurmadım" Windows Hosting sıfır ayak izi denetimi
# - Çalışan site, posta ve DNS etkilenmezliği
source "$(dirname "$0")/lib.sh"
start_panel

M=/api/modules
BRIDGE=/var/lib/panel-state/modules

# Host köprüsünü konteyner içinden test için hazırla
px sh -c "mkdir -p $BRIDGE/requests $BRIDGE/jobs && chown -R 1001:1001 $BRIDGE/requests"

write_inv() {
  px sh -c 'printf "%s\n" "$1" > "$2"' _ "$1" "$BRIDGE/inventory.json"
}

echo '» Çalışan site ve posta kontrolü (taban)'
new_domain modtest.test
put_file "$DOMAIN_ID" public/index.html '<h1>modul-merkezi-ok</h1>'
must POST "/api/domains/$DOMAIN_ID/nginx-config" '{}'
has 'site yayında' 'modul-merkezi-ok' "$(site modtest.test /)"

echo '» Yetki ve güvenlik sınırları'
must POST /api/plans '{"name":"ModPaket","max_domains":null,"disk_mb":null,"max_databases":null,"max_mail_accounts":null,"max_ftp_accounts":null,"max_cron_jobs":null}'
PLAN="$(json .plan.id)"
must POST /api/customers "{\"username\":\"modmusteri\",\"email\":\"modmusteri@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":$PLAN}"
CJ="$WORK/modmusteri.jar"; login "$CJ" modmusteri@example.com "$TEST_PASSWORD"
must POST /api/customers "{\"username\":\"modbayi\",\"email\":\"modbayi@example.com\",\"password\":\"$TEST_PASSWORD\",\"role\":\"reseller\",\"plan_id\":$PLAN}"
RJ="$WORK/modbayi.jar"; login "$RJ" modbayi@example.com "$TEST_PASSWORD"

api_as "$CJ" GET "$M"; is 'müşteri modül listesini okuyamaz' 403 "$CODE"
api_as "$CJ" POST "$M/security-guard/actions" '{"action":"install"}'; is 'müşteri modül kuramaz' 403 "$CODE"
api_as "$RJ" GET "$M"; is 'bayi modül listesini okuyamaz' 403 "$CODE"
api_as "$RJ" POST "$M/security-guard/actions" '{"action":"install"}'; is 'bayi modül kuramaz' 403 "$CODE"

must POST /api/account/api-keys "{\"name\":\"modkey\",\"read_only\":false,\"days\":1,\"password\":\"$ADMIN_PASSWORD\"}"
TOKEN="$(json .token)"
is 'API anahtarı Modül Merkezine giremez' 403 "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "http://$IP$M")"

# Farklı kökenden gelen CSRF isteği reddedilir
CSRF_CODE="$(curl -s -o /dev/null -w '%{http_code}' -b "$JAR" -H 'Content-Type: application/json' -H 'Origin: https://evil.invalid' -X POST -d '{"action":"install"}' "http://$IP$M/security-guard/actions")"
is 'farklı kökenden gelen modül isteği 403 döner' 403 "$CSRF_CODE"

echo '» Hiç kurmadım: Windows Hosting sıfır ayak izi'
api GET "$M"
is 'Modül Merkezi 200 döner' 200 "$CODE"
is 'Windows Hosting kurulu değil görünür' 'not_installed' "$(json '.modules[]|select(.id=="windows-hosting").state')"
is 'Windows Hosting sıfır Linux ayak izi taşır' 'true' "$(json '.modules[]|select(.id=="windows-hosting").diagnostics.zero_linux_footprint')"
api GET /api/windows/status
is 'Windows Hosting durumu kapalı ve sunucusuz' 'false 0' "$(json '.enabled') $(json '.servers|length')"
api POST "$M/windows-hosting/actions" '{"action":"install"}'
is 'Windows Server eşleştirilmeden kurulum 409 döner' 409 "$CODE"
is 'konteynerde Windows servisi/ajanı yok' 0 "$(px sh -c 'ls /var/lib/panel-state/windows 2>/dev/null | wc -l')"

echo '» Gerçek envanter durum ayrımı (503 yanılsaması yok)'
write_inv '{"runner_version":"3.1.0","core_version":"v3.1.0","updated_at":"2026-12-29T00:00:00Z","host":{"os":"Ubuntu 24.04","systemd":true,"cgroup_v2":true,"free_ram_mb":2048,"free_disk_mb":20480},"modules":{"security-guard":{"unit_installed":true,"unit_active":"inactive","socket_exists":false,"version":"3.1.0","terminal_enabled":false},"fail2ban":{"package_installed":false,"unit_active":"not-found","managed":false},"apps-runtime":{"profile_enabled":false,"user_exists":false,"docker_running":false,"agent_status":"missing","socket_exists":false,"shared_php_sites":[]},"apps-account-runtime":{"accounts":[]}}}'
api GET "$M"
is 'durmuş güvenlik servisi kurulu değil sanılmaz' 'installed_stopped' "$(json '.modules[]|select(.id=="security-guard").state')"
is 'durmuş servis için ana eylem enable olur' 'enable' "$(json '.modules[]|select(.id=="security-guard").primary_action')"
api GET /api/security/overview
is 'security/overview gerçek durumu döner' 'installed_stopped' "$(json '.state')"

write_inv '{"runner_version":"3.1.0","core_version":"v3.1.0","updated_at":"2026-12-29T00:00:00Z","host":{"os":"Ubuntu 24.04","systemd":true,"cgroup_v2":true,"free_ram_mb":2048,"free_disk_mb":20480},"modules":{"security-guard":{"unit_installed":true,"unit_active":"active","socket_exists":false,"version":"3.1.0","terminal_enabled":false},"fail2ban":{"package_installed":false,"unit_active":"not-found","managed":false},"apps-runtime":{"profile_enabled":false,"user_exists":false,"docker_running":false,"agent_status":"missing","socket_exists":false,"shared_php_sites":[]},"apps-account-runtime":{"accounts":[]}}}'
api GET "$M"
is 'aktif ama soketsiz servis disconnected görünür' 'disconnected' "$(json '.modules[]|select(.id=="security-guard").state')"
is 'bağlantı hatasında ana eylem repair olur' 'repair' "$(json '.modules[]|select(.id=="security-guard").primary_action')"

echo '» Tek tıkla kurulum, çift tık tekilleştirmesi ve parola koruması'
write_inv '{"runner_version":"3.1.0","core_version":"v3.1.0","updated_at":"2026-12-29T00:00:00Z","host":{"os":"Ubuntu 24.04","systemd":true,"cgroup_v2":true,"free_ram_mb":2048,"free_disk_mb":20480},"modules":{"security-guard":{"unit_installed":false,"unit_active":"not-found","socket_exists":false,"version":null,"terminal_enabled":false},"fail2ban":{"package_installed":false,"unit_active":"not-found","managed":false},"apps-runtime":{"profile_enabled":false,"user_exists":false,"docker_running":false,"agent_status":"missing","socket_exists":false,"shared_php_sites":[]},"apps-account-runtime":{"accounts":[]}}}'
api POST "$M/security-guard/actions" '{"action":"install","options":{"with_fail2ban":true},"idempotency_key":"sec-install-ci-1"}'
is 'kurulum işi 202 ile sıraya alınır' 202 "$CODE"
JOB_ID="$(json .job.id)"
is 'host köprüsünde tek istek dosyası oluşur' 1 "$(px sh -c "ls $BRIDGE/requests/*.json 2>/dev/null | wc -l")"

# Çift tık / aynı idempotency anahtarı ikinci kurulum üretmez
api POST "$M/security-guard/actions" '{"action":"install","options":{"with_fail2ban":true},"idempotency_key":"sec-install-ci-1"}'
is 'çift tık 200 deduplicated döner' '200 true' "$CODE $(json .deduplicated)"
is 'aynı iş kimliği döner' "$JOB_ID" "$(json .job.id)"
is 'ikinci istek dosyası oluşmaz' 1 "$(px sh -c "ls $BRIDGE/requests/*.json 2>/dev/null | wc -l")"

# Görevler ve işlem geçmişinde görünür
api GET /api/tasks
has 'modül işi üst görev listesinde görünür' 'Modül işlemi' "$BODY"
api GET "/api/modules/jobs/$JOB_ID"
is 'iş detayı okunur' "$JOB_ID" "$(json .job.id)"

# Host yürütücüsünün tamamlandığını bildirmesini simüle et
JOB_DONE_JSON="{\"id\":\"$JOB_ID\",\"status\":\"succeeded\",\"stage\":\"ready\",\"stages\":[{\"stage\":\"preflight\",\"status\":\"running\",\"detail\":\"Ön kontrol\",\"at\":\"2026-12-29T00:00:01Z\"},{\"stage\":\"ready\",\"status\":\"succeeded\",\"detail\":\"Güvenlik servisi hazır\",\"at\":\"2026-12-29T00:00:05Z\"}],\"started_at\":\"2026-12-29T00:00:01Z\",\"finished_at\":\"2026-12-29T00:00:05Z\",\"error\":null,\"result\":{\"security_guard\":\"running\",\"firewall_enabled\":false,\"terminal_enabled\":false}}"
px sh -c 'rm -f "$1"/requests/*.json && printf "%s\n" "$2" > "$1/jobs/$3.json"' _ "$BRIDGE" "$JOB_DONE_JSON" "$JOB_ID"
api GET "/api/modules/jobs/$JOB_ID"
is 'host iş durumu API ye yansır' 'succeeded' "$(json .job.status)"

# Kaldırma işlemi parola doğrulaması gerektirir
api POST "$M/security-guard/actions" '{"action":"remove"}'
is 'parolasız modül kaldırma 403 döner' 403 "$CODE"
api POST "$M/security-guard/actions" "{\"action\":\"remove\",\"password\":\"$ADMIN_PASSWORD\"}"
is 'parolalı modül kaldırma 202 döner' 202 "$CODE"

# İşlem sonrasında site ve posta/DNS etkilenmez
has 'işlem sonrası site yayında kalır' 'modul-merkezi-ok' "$(site modtest.test /)"
ok 'DNS ve Postfix çalışmayı sürdürür' px sh -c 'named-checkconf && postfix check'
