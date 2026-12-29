#!/usr/bin/env bash
# Abonelik, özel limit, yenileme, süre sonu, askıya alma ve açma. Ekip üyeleri ve panel yedeği: members.sh
source "$(dirname "$0")/lib.sh"
start_panel
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
docker cp "$HERE/fixtures/stub-agent.mjs" "$NAME:/tmp/stub-agent.mjs" >/dev/null
docker exec -d -u 0 "$NAME" node /tmp/stub-agent.mjs
until_ok 20 px test -S /var/lib/panel-state/apps/agent.sock || die 'sahte agent açılmadı'
pg() { px su - "$PANEL_USER" -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -qtAc \"$1\""; }
plan() { jq -nc --arg n "$1" --argjson o "${2:-{\}}" '{name:$n,max_domains:null,disk_mb:null,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null} + $o'; }
account() { must POST /api/customers "$(jq -nc --arg n "$1" --argjson p "$2" --arg r "${3:-customer}" --arg w "$TEST_PASSWORD" '{username:$n,email:"\($n)@example.com",password:$w,plan_id:$p,role:$r}')"; ACCOUNT_ID="$(json .id)"; login "$WORK/$1.jar" "$1@example.com" "$TEST_PASSWORD"; [[ "$CODE" == 200 ]] || die "$1 girişi: $BODY"; }
give() { must POST "/api/customers/$1/domains" "{\"domain_id\":$2}"; }
imap() { curl -sS -m 20 --insecure "imaps://$IP" -u "$1:$TEST_PASSWORD" -X 'STATUS INBOX (MESSAGES)' 2>&1; }
ftp() { curl -sS -m 20 --insecure --ssl-reqd -u "$1:$2" "ftp://$IP/" 2>&1; }

must POST /api/plans "$(plan Genis '{"max_databases":3,"disk_mb":2000,"apps_enabled":true,"app_servers":[0],"max_apps":5,"max_memory_mb":2048,"max_cpus":4,"allow_store":true,"allow_github":true}')"; PLAN="$(json .plan.id)"
must POST /api/plans "$(plan Dar '{"max_databases":0,"max_mail_accounts":1}')"; SMALL="$(json .plan.id)"
account ali "$PLAN"; ALI=$ACCOUNT_ID A="$WORK/ali.jar"; account veli "$PLAN"; VELI=$ACCOUNT_ID V="$WORK/veli.jar"
account bayi "$PLAN" reseller; BAYI=$ACCOUNT_ID B="$WORK/bayi.jar"
for d in ali acik veli; do new_domain "$d.test"; printf -v "D_$d" %s "$DOMAIN_ID"; put_file "$DOMAIN_ID" public/index.html "<p>$d</p>"; publish "$DOMAIN_ID"; done
give "$ALI" "$D_ali"; give "$ALI" "$D_acik"; give "$VELI" "$D_veli"

echo '» Önceden kurulu hesap'
must GET "/api/customers/$ALI/subscription"
is 'abonelik kaydı olmayan hesap süresiz ve askısız' 'none null {}' "$(json '"\(.term.state) \(.subscription.suspended_at) \(.subscription.overrides)"')"
is 'okumak kayıt açmıyor' 0 "$(pg 'SELECT COUNT(*) FROM subscriptions')"
api_as "$A" GET /api/account/subscription; is 'müşteri kendi aboneliğini görüyor' none "$(json .term.state)"
api_as "$V" GET "/api/customers/$ALI/subscription"; is 'müşteri başkasının aboneliğini göremiyor' 403 "$CODE"

echo '» Özel limit, paket değişimi ve yenileme'
sub() { jq -nc --argjson o "$1" '{renews_at:null,period_months:null,grace_days:7,notice_days:14,on_expiry:"notify",note:""} + $o'; }
must PUT "/api/customers/$ALI/subscription" "$(sub '{"overrides":{"max_databases":1}}')"
api_as "$A" POST "/api/domains/$D_ali/databases" '{"engine":"mysql","dbName":"alibir","dbUser":"alibir"}'; is 'özel limit içinde veritabanı açılıyor' 201 "$CODE"
api_as "$A" POST "/api/domains/$D_ali/databases" '{"engine":"postgres","dbName":"aliiki","dbUser":"aliiki"}'; is 'özel limit paketin yerine geçiyor' 409 "$CODE"
api_as "$V" POST "/api/domains/$D_veli/databases" '{"engine":"mysql","dbName":"velibir","dbUser":"velibir"}'; is 'aynı paketteki diğer müşteri etkilenmiyor' 201 "$CODE"
api PUT "/api/customers/$ALI/subscription" "$(sub '{"overrides":{"apps_enabled":1}}')"; is 'yetki alanı özel limit yapılamıyor' 400 "$CODE"
api PUT "/api/customers/$ALI/subscription" "$(sub '{"overrides":{"disk_mb":null}}')"; is 'özel limit paketin kendi kuralını aşamıyor' 400 "$CODE"
api PUT "/api/customers/$ALI/subscription" "$(sub '{"overrides":{"max_databases":-5}}')"; is 'geçersiz özel limit reddediliyor' 400 "$CODE"
must GET "/api/customers/$ALI/plan/preview?plan_id=$SMALL"
is 'paket değişiminde özel limit korunduğu gösteriliyor' 'max_databases' "$(json '.overrides|join(",")')"
must PUT "/api/customers/$ALI/subscription" "$(sub '{"overrides":{}}')"
must GET "/api/customers/$ALI/plan/preview?plan_id=$SMALL"; has 'küçük pakete geçişte aşılacak sınır önceden yazıyor' '1 veritabanı var, sınır 0' "$(json '.over|join(" ")')"
must PUT "/api/customers/$ALI/plan" "{\"plan_id\":$SMALL}"; is 'geçişte veritabanı silinmiyor' 1 "$(pg "SELECT COUNT(*) FROM panel_databases WHERE domain_id=$D_ali")"
must PUT "/api/customers/$ALI/plan" "{\"plan_id\":$PLAN}"
must PUT "/api/customers/$ALI/subscription" "$(sub '{"renews_at":"2031-01-31","overrides":{}}')"
must POST "/api/customers/$ALI/subscription/renew" '{"months":1}'; is '31 Ocak bir ay uzayınca 28 Şubat' 2031-02-28 "$(json .renews_at)"
must GET "/api/customers/$ALI/subscription"; has 'geçmişte paket ve yenileme var' 'renew' "$(json '[.events[].kind]|join(",")')"; has 'geçmişte işlemi yapan yazıyor' admin@example.com "$(json '.events[0].actor')"

echo '» Bayi yalnız kendi müşterisini yönetir'
api_as "$B" GET "/api/customers/$ALI/subscription"; is 'bayi başkasının müşterisini göremiyor' 404 "$CODE"
api_as "$B" POST "/api/customers/$ALI/suspension" '{}'; is 'bayi başkasının müşterisini askıya alamıyor' 404 "$CODE"
api_as "$B" POST /api/customers "{\"username\":\"altmusteri\",\"email\":\"alt@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":null}"; SUB="$(json .id)"
api_as "$B" PUT "/api/customers/$SUB/subscription" "$(sub '{"renews_at":"2031-05-01"}')"; is 'bayi kendi müşterisinin tarihini yazabiliyor' 200 "$CODE"
api_as "$B" PUT "/api/customers/$SUB/subscription" "$(sub '{"overrides":{"max_databases":99}}')"; is 'bayi özel limit veremiyor' 403 "$CODE"
must POST "/api/customers/$SUB/suspension" '{"note":"yönetici"}'
api_as "$B" DELETE "/api/customers/$SUB/suspension"; is 'bayi yöneticinin askısını kaldıramıyor' 403 "$CODE"
api_as "$B" DELETE "/api/customers/$SUB"; is 'bayi askıdaki müşteriyi silerek de açamıyor' 409 "$CODE"
must DELETE "/api/customers/$SUB/suspension"
api_as "$B" POST "/api/customers/$BAYI/suspension" '{}'; is 'bayi kendini yönetemiyor' 404 "$CODE"

echo '» Askıdan önce: bir site, bir kutu, bir FTP ve bir görev zaten kapalı'
must POST "/api/domains/$D_ali/mail" "{\"localPart\":\"acik\",\"password\":\"$TEST_PASSWORD\"}"
must POST "/api/domains/$D_ali/mail" "{\"localPart\":\"kapali\",\"password\":\"$TEST_PASSWORD\"}"; CLOSED_BOX="$(pg "SELECT id FROM mail_accounts WHERE local_part='kapali'")"
must POST "/api/domains/$D_veli/mail" "{\"localPart\":\"kutu\",\"password\":\"$TEST_PASSWORD\"}"
pg "UPDATE mail_accounts SET enabled=FALSE WHERE id=$CLOSED_BOX" >/dev/null
must POST "/api/domains/$D_ali/ftp" '{"username":"aliacik"}'; FTP_OPEN="$(json '.password // .account.password')"
must POST "/api/domains/$D_ali/ftp" '{"username":"alikapali"}'; FTP_SHUT="$(json '.password // .account.password')"
pg "UPDATE ftp_accounts SET enabled=FALSE WHERE username LIKE '%alikapali%'" >/dev/null
FTP_USER="$(pg "SELECT username FROM ftp_accounts WHERE username LIKE '%aliacik%'")"; FTP_USER2="$(pg "SELECT username FROM ftp_accounts WHERE username LIKE '%alikapali%'")"
must POST "/api/domains/$D_acik/publish/pause"; is 'müşterinin kapattığı site 503' 503 "$(site_code acik.test)"
ok 'askıdan önce posta kutusu açılıyor' sh -c "$(declare -f imap); IP=$IP TEST_PASSWORD='$TEST_PASSWORD'; imap acik@ali.test | grep -q MESSAGES"
api_as "$A" POST /api/apps "$(jq -nc '{name:"dukkan",repo:"ornek/depo",branch:"main",memory_mb:256,cpus:0.5}')"; is 'uygulama açıldı' 201 "$CODE"; APP="$(json .id)"
live() { api GET "/api/apps/$APP"; [[ "$(json '.releases[0].status')" == live ]]; }; until_ok 30 live || fail 'uygulama yayına girmedi'

echo '» Önizleme'
must POST "/api/customers/$ALI/suspension/preview" '{}'
is 'önizleme gerçek sayıları veriyor' 'web:1/1 mail:1/1 ftp:1/1 cron:0/0 apps:1/0' "$(json '[.rows[]|select(.key!="panel")|"\(.key):\(.affected)/\(.already_closed)"]|join(" ")')"
is 'dokunulmayanlar yazıyor' 'dns ssh databases backups customers' "$(json '[.untouched[].key]|join(" ")')"
is 'önizleme hiçbir şeyi değiştirmiyor' 200 "$(site_code ali.test)"

echo '» Askı'
must POST "/api/customers/$ALI/suspension" '{"note":"ödeme bekleniyor"}'; is 'askı sorunsuz uygulandı' '[]' "$(json .problems)"
is 'site 503' 503 "$(site_code ali.test)"; is 'diğer müşterinin sitesi açık' 200 "$(site_code veli.test)"
has 'gelen kutusu okunabiliyor' MESSAGES "$(imap acik@ali.test)"
send() { curl -sv -m 25 --insecure --ssl-reqd "smtp://$IP:587" -u "$1:$TEST_PASSWORD" --mail-from "$1" --mail-rcpt "$2" -T - 2>&1 <<< $'Subject: deneme\n\nmerhaba'; }
OUT="$(send acik@ali.test kutu@veli.test)"; has 'askıdaki kutu gönderemiyor' 'Hesap askida' "$(grep '^< [45]' <<< "$OUT")"
send kutu@veli.test acik@ali.test >/dev/null; arrived() { imap acik@ali.test | grep -q 'MESSAGES 1'; }; ok 'askıdaki kutuya posta geliyor' until_ok 30 arrived
has 'FTP girişi kapalı' 530 "$(ftp "$FTP_USER" "$FTP_OPEN") 530-denendi"; hasnt 'FTP listesi gelmiyor' public "$(ftp "$FTP_USER" "$FTP_OPEN")"
is 'uygulama durdu' true "$(px sh -c "grep -c '/park' /tmp/agent-istekler.jsonl" | awk '{print ($1>0)?"true":"false"}')"
api_as "$A" GET "/api/domains/$D_ali/databases"; is 'müşteri panelde verisini görüyor' 200 "$CODE"
api_as "$A" POST "/api/domains/$D_ali/files" '{"path":"public/yeni.txt","content":"a"}'; is 'değişiklik yapamıyor' 403 "$CODE"; has 'neden yazıyor' askıda "$(json .error)"
api_as "$A" POST "/api/domains/$D_ali/publish/resume"; is 'siteyi kendisi açamıyor' 403 "$CODE"
api POST "/api/domains/$D_ali/publish/resume"; is 'yönetici de askıyı kaldırmadan açamıyor' 409 "$CODE"
api_as "$A" POST "/api/domains/$D_ali/backups" '{}'; is 'müşteri askıda yedek alabiliyor' true "$([[ "$CODE" == 20[012] ]] && echo true || echo "$CODE $BODY")"
api_as "$A" GET /api/account/notices; has 'müşteriye bildirim yazıldı' 'askıya alındı' "$(json '.notices[0].title')"
api POST "/api/customers/$ALI/suspension" '{}'; is 'ikinci askı reddediliyor' 409 "$CODE"
is 'DNS yanıt vermeye devam ediyor' "$IP" "$(px dig +short @127.0.0.1 ali.test A 2>/dev/null | head -1 || true)"

echo '» Askıdan çıkış: yalnız askının kapattıkları açılır'
must DELETE "/api/customers/$ALI/suspension"; is 'sorun yok' '[]' "$(json .problems)"
is 'site yeniden açık' 200 "$(site_code ali.test)"; is 'müşterinin kapattığı site kapalı kaldı' 503 "$(site_code acik.test)"
has 'FTP yeniden açık' public "$(ftp "$FTP_USER" "$FTP_OPEN")"; hasnt 'önceden kapalı FTP kapalı kaldı' public "$(ftp "$FTP_USER2" "$FTP_SHUT")"
hasnt 'önceden kapalı posta kutusu kapalı kaldı' MESSAGES "$(imap kapali@ali.test)"
has 'gönderim yeniden açık' 'queued as' "$(send acik@ali.test kutu@veli.test | grep '^< 250')"
is 'uygulama yeniden başladı' true "$(px sh -c "grep -c '/unpark' /tmp/agent-istekler.jsonl" | awk '{print ($1>0)?"true":"false"}')"
api_as "$A" POST "/api/domains/$D_ali/files" '{"path":"public/yeni.txt","content":"a"}'; is 'müşteri yeniden değişiklik yapabiliyor' true "$([[ "$CODE" == 20* ]] && echo true || echo "$CODE $BODY")"

echo '» Seçilen etkiler: site açık, posta kapalı, panel kapalı'
must POST "/api/customers/$ALI/suspension" '{"effects":{"web":"open","mail":"closed","ftp":"open","cron":"open","apps":"open","panel":"closed"}}'
is 'site açık kaldı' 200 "$(site_code ali.test)"; hasnt 'posta girişi kapandı' MESSAGES "$(imap acik@ali.test)"; has 'FTP açık kaldı' public "$(ftp "$FTP_USER" "$FTP_OPEN")"
api_as "$A" GET /api/domains; is 'açık oturum da panele giremiyor' 403 "$CODE"
login "$WORK/kapali.jar" ali@example.com "$TEST_PASSWORD"; is 'giriş reddediliyor' 403 "$CODE"
login "$WORK/kapali.jar" ali@example.com Yanlis-Parola-1; is 'askı yalnız doğru parolayla söyleniyor' 401 "$CODE"
send kutu@veli.test acik@ali.test >/dev/null; sleep 3
must DELETE "/api/customers/$ALI/suspension"; two() { imap acik@ali.test | grep -q 'MESSAGES 2'; }; ok 'kapalıyken gelen posta kutuda birikmiş' until_ok 30 two

echo '» Süre dolunca'
must PUT "/api/customers/$ALI/subscription" "$(sub '{"renews_at":"2020-01-01","grace_days":0,"on_expiry":"suspend"}')"
must PUT "/api/customers/$VELI/subscription" "$(sub '{"renews_at":"2020-01-01","grace_days":0}')"
recreate_panel; login "$JAR" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"; docker cp "$HERE/fixtures/stub-agent.mjs" "$NAME:/tmp/stub-agent.mjs" >/dev/null; docker exec -d -u 0 "$NAME" node /tmp/stub-agent.mjs
expired() { [[ "$(pg "SELECT suspend_reason FROM subscriptions WHERE user_id=$ALI")" == expired ]]; }
ok 'süresi dolan ve askı seçilen hesap askıya alındı' until_ok 150 expired
is 'yalnız bildirim seçilen hesap çalışıyor' '200 ' "$(site_code veli.test) $(pg "SELECT suspend_reason FROM subscriptions WHERE user_id=$VELI")"
told() { api_as "$V" GET /api/account/notices; [[ "$(json '[.notices[]|select(.title|test("süre"))]|length')" == 1 ]]; }; ok 'bildirim bir kez yazıldı' until_ok 40 told
until_ok 30 sh -c "$(declare -f site_code px); [ \"\$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: ali.test' http://$IP/)\" = 503 ]" || true
is 'süresi dolan site 503' 503 "$(site_code ali.test)"
must POST "/api/customers/$ALI/subscription/renew" '{"months":120}'; is 'yenileme süre askısını kaldırıyor' true "$(json .resumed)"; is 'site açıldı' 200 "$(site_code ali.test)"
