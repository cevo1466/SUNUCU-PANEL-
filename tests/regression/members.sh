#!/usr/bin/env bash
# Ekip üyesinin yetkisi, eşzamanlı istek ve veritabanı bağlantısı sınırı, aboneliğin panel yedeğinde taşınması.
# Hesap başına CPU, bellek ve süreç sınırlarının çekirdekte uygulanması: site-limits.sh
source "$(dirname "$0")/lib.sh"
start_panel
pg() { px su - "$PANEL_USER" -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -qtAc \"$1\""; }
plan() { jq -nc --arg n "$1" --argjson o "${2:-{\}}" '{name:$n,max_domains:null,disk_mb:null,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null} + $o'; }
account() { must POST /api/customers "$(jq -nc --arg n "$1" --argjson p "$2" --arg r "${3:-customer}" --arg w "$TEST_PASSWORD" '{username:$n,email:"\($n)@example.com",password:$w,plan_id:$p,role:$r}')"; ACCOUNT_ID="$(json .id)"; login "$WORK/$1.jar" "$1@example.com" "$TEST_PASSWORD"; [[ "$CODE" == 200 ]] || die "$1 girişi: $BODY"; }
give() { must POST "/api/customers/$1/domains" "{\"domain_id\":$2}"; }

must POST /api/plans "$(plan Genis '{"max_databases":3,"disk_mb":2000,"apps_enabled":true,"app_servers":[0],"max_apps":5,"max_memory_mb":2048,"max_cpus":4,"allow_store":true}')"; PLAN="$(json .plan.id)"
account ali "$PLAN"; ALI=$ACCOUNT_ID A="$WORK/ali.jar"; account veli "$PLAN"; VELI=$ACCOUNT_ID V="$WORK/veli.jar"
for d in ali acik veli; do new_domain "$d.test"; printf -v "D_$d" %s "$DOMAIN_ID"; put_file "$DOMAIN_ID" public/index.html "<p>$d</p>"; publish "$DOMAIN_ID"; done
give "$ALI" "$D_ali"; give "$ALI" "$D_acik"; give "$VELI" "$D_veli"
sub() { jq -nc --argjson o "$1" '{renews_at:null,period_months:null,grace_days:7,notice_days:14,on_expiry:"notify",note:""} + $o'; }
api_as "$A" POST "/api/domains/$D_ali/databases" '{"engine":"mysql","dbName":"alibir","dbUser":"alibir"}'; [[ "$CODE" == 201 ]] || die "veritabanı: $BODY"
ALI_DB="$(json '.password // .database.password')"
must POST "/api/domains/$D_veli/databases" '{"engine":"mysql","dbName":"velibir","dbUser":"velibir"}'

echo '» İki müşteri birbirinin hiçbir verisine ulaşamaz'
leaks=''; for path in files files/read?path=public/index.html files/download?path=public/index.html dns dns/export dns/history mail mail/rules mail/imports databases ftp ssl ssl/details cron redis backups backups/contents backups/download backups/jobs diagnosis logs web runtime isolation php/actual node-dns; do
  api_as "$V" GET "/api/domains/$D_ali/$path"; [[ "$CODE" == 40[34] && "$BODY" != *'"Route '* ]] || leaks+=" $path:$CODE"; done
is 'başkasının alan adında okunabilen uç yok' '' "$leaks"
leaks=''; for call in "POST files {\"path\":\"x\",\"content\":\"x\"}" "POST mail {\"localPart\":\"x\",\"password\":\"$TEST_PASSWORD\"}" 'POST ftp {"username":"x"}' 'POST backups {}' 'POST publish/pause {}' 'POST cron {"name":"x","schedule":"*_*_*_*_*","command":"id"}' 'DELETE'; do
  read -r method path body <<< "$call"; api_as "$V" "$method" "/api/domains/$D_ali${path:+/$path}" "$body"; [[ "$CODE" == 40[34] && "$BODY" != *'"Route '* ]] || leaks+=" $method $path:$CODE"; done
is 'başkasının alan adında değiştirilebilen uç yok' '' "$leaks"
sql() { px mariadb -h127.0.0.1 -ualibir "-p$ALI_DB" -N -e "$1" 2>&1; }
is 'kendi veritabanına bağlanıyor' 1 "$(sql 'SELECT 1 FROM DUAL')"; has 'başkasının veritabanını açamıyor' denied "$(sql 'USE velibir')"
hasnt 'başkasının veritabanının adını görmüyor' velibir "$(sql 'SHOW DATABASES')"

echo '» Ekip üyesi'
member() { jq -nc --arg n "$1" --argjson s "$2" --arg w "$TEST_PASSWORD" '{username:$n,email:"\($n)@example.com",password:$w,scope:$s,confirm_password:$w}'; }
api_as "$A" POST /api/account/members "$(member tasarimci "{\"areas\":{\"files\":\"write\",\"dns\":\"read\"},\"domains\":[$D_ali]}")"; is 'ekip üyesi açıldı' 201 "$CODE"; MEMBER="$(json .id)"
api_as "$A" POST /api/account/members "$(member yabanci "{\"areas\":{\"files\":\"write\"},\"domains\":[$D_veli]}")"; is 'başkasının alan adı verilemiyor' 404 "$CODE"
api_as "$A" POST /api/account/members "$(member hepsi "{\"areas\":{\"apps\":\"write\"},\"domains\":[$D_ali]}")"; is 'uygulama yetkisi tek alan adıyla verilemiyor' 400 "$CODE"
M="$WORK/uye.jar"; login "$M" tasarimci@example.com "$TEST_PASSWORD"; is 'ekip üyesi giriş yapıyor' 200 "$CODE"
api_as "$M" GET /api/domains; is 'yalnız izinli alan adını görüyor' ali.test "$(json '[.domains[].domain_name]|join(",")')"
as_member() { api_as "$M" "$2" "$3" "${4:-}"; is "$1" "$5" "$CODE"; }
as_member 'izinli alanda yazabiliyor' POST "/api/domains/$D_ali/files" '{"path":"public/uye.txt","content":"a"}' 201
as_member 'okuma yetkisiyle DNS görüyor' GET "/api/domains/$D_ali/dns" '' 200
as_member 'okuma yetkisiyle DNS yazamıyor' POST "/api/domains/$D_ali/dns" '{"type":"A","name":"x","content":"192.0.2.1"}' 403
as_member 'verilmeyen alan kapalı' GET "/api/domains/$D_ali/databases" '' 403
as_member 'hesabın diğer alan adı kapalı' GET "/api/domains/$D_acik/files?path=public" '' 403
as_member 'başka müşterinin alan adı kapalı' GET "/api/domains/$D_veli/files?path=public" '' 403
as_member 'alan adı silemiyor' DELETE "/api/domains/$D_ali" '' 403
as_member 'alan adı açamıyor' POST /api/domains '{"domain":"uye.test"}' 403
as_member 'ekip yönetemiyor' GET /api/account/members '' 403
as_member 'API anahtarı açamıyor' POST /api/account/api-keys "{\"name\":\"x\",\"password\":\"$TEST_PASSWORD\"}" 403
as_member 'müşteri listesi kapalı' GET /api/customers '' 403
as_member 'uygulamalar kapalı' GET /api/apps '' 403
as_member 'sunucu ayarı kapalı' GET /api/security/overview '' 403
api_as "$M" POST /api/account/password "{\"password\":\"$TEST_PASSWORD\",\"new_password\":\"Uye-Yeni-Parola-1\"}"; is 'kendi parolasını değiştiriyor' 200 "$CODE"
login "$WORK/x.jar" ali@example.com "$TEST_PASSWORD"; is 'hesap sahibinin parolası değişmedi' 200 "$CODE"
login "$WORK/x.jar" tasarimci@example.com Uye-Yeni-Parola-1; is 'üyenin yeni parolası geçerli' 200 "$CODE"
api_as "$M" DELETE /api/account/sessions; api_as "$A" GET /api/auth/me; is 'üye sahibin oturumunu kapatamıyor' 200 "$CODE"
api_as "$A" PUT "/api/account/members/$MEMBER" "{\"scope\":{\"areas\":{\"mail\":\"read\"},\"domains\":null}}"; is 'yetki değişti' 200 "$CODE"
as_member 'yeni yetki açık oturumda hemen geçerli' POST "/api/domains/$D_ali/files" '{"path":"public/uye2.txt","content":"a"}' 403
as_member 'yeni verilen alan açık' GET "/api/domains/$D_ali/mail" '' 200
api_as "$V" DELETE "/api/account/members/$MEMBER"; is 'başka hesap üyeyi silemiyor' 404 "$CODE"
api_as "$A" GET /api/account/members; is 'sahip ekibini görüyor' tasarimci "$(json '.members[0].username')"
must GET /api/audit; has 'üyenin işlemi kendi adıyla kayıtlı' tasarimci@example.com "$(json '[.events[].actor]|join(",")')"

echo '» Eşzamanlı istek ve veritabanı bağlantısı sınırı'
must PUT "/api/customers/$ALI/subscription" "$(sub '{"overrides":{"entry_processes":2,"max_connections":40,"db_connections":3}}')"
rule() { px test -f /etc/nginx/conf.d/sp-limits.conf; }; ok 'Nginx sınırı yazıldı' until_ok 40 rule
put_file "$D_ali" public/yavas.php '<?php usleep(1500000); echo "tamam";'; use_php "$D_ali"; put_file "$D_veli" public/yavas.php '<?php usleep(1500000); echo "tamam";'; use_php "$D_veli"
burst() { for _ in $(seq 8); do curl -s -o /dev/null -w '%{http_code}\n' -H "Host: $1" "http://$IP/yavas.php" & done; wait; }
is 'sınırı aşan dinamik istek 429 alıyor' '2 200, 6 429' "$(burst ali.test | sort | uniq -c | awk '{printf "%s%s %s", (NR>1?", ":""), $1, $2}')"
is 'diğer müşteri sınırsız' '8 200' "$(burst veli.test | sort | uniq -c | awk '{print $1, $2}')"
maxconn() { px su - "$PANEL_USER" -c "mariadb -h127.0.0.1 -upanel_admin -pci-only-mysql-password -N -e \"SHOW CREATE USER 'alibir'@'localhost'\"" 2>&1 | grep -q 'MAX_USER_CONNECTIONS 3'; }; ok 'veritabanı bağlantı sınırı uygulandı' until_ok 40 maxconn
must GET /api/limits; note "bu sunucuda işlem sınırları: $(json '"\(.enforced) \(.reason)"')"
api_as "$A" GET /api/limits; is 'sunucu durumu yöneticiye özel' 403 "$CODE"
must PUT "/api/customers/$ALI/subscription" "$(sub '{"overrides":{}}')"; gone() { ! px test -f /etc/nginx/conf.d/sp-limits.conf; }; ok 'sınır kalkınca Nginx kuralı da kalkıyor' until_ok 40 gone
free() { [[ "$(burst ali.test | sort -u)" == 200 ]]; }; ok 'sınır kalkınca istekler geçiyor' until_ok 30 free

echo '» Panel yedeği'
must PUT "/api/customers/$ALI/subscription" "$(sub '{"renews_at":"2033-03-03","overrides":{"max_databases":2},"note":"özel anlaşma"}')"; must POST "/api/customers/$ALI/suspension" '{"note":"taşıma"}'
must POST /api/backups/panel; ARCHIVE="$(json .name)"
must DELETE "/api/customers/$ALI/suspension"; must DELETE "/api/customers/$ALI"; is 'hesap silinince ekip üyesi de gitti' 0 "$(pg "SELECT COUNT(*) FROM users WHERE role='member'")"
must POST /api/backups/panel/restore "{\"name\":\"$ARCHIVE\"}"; note "$(json -c '.restored // .')"
is 'abonelik yedekten döndü' '2033-03-03|{"max_databases": 2}|özel anlaşma|t' "$(pg "SELECT to_char(s.renews_at,'YYYY-MM-DD'), s.overrides, s.note, s.suspended_at IS NOT NULL FROM subscriptions s JOIN users u ON u.id=s.user_id WHERE u.email='ali@example.com'")"
is 'ekip üyesi yetkisiyle döndü' '{"mail": "read"}' "$(pg "SELECT member_scope->'areas' FROM users WHERE email='tasarimci@example.com'")"
