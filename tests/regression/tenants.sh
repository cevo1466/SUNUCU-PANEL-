#!/usr/bin/env bash
# Müşterinin kendi uygulamaları: sahiplik, roller ve paket sınırları. Bir
# yönetici, iki bayi, dört müşteri. Uygulama agent'ı sahtedir
# (tests/fixtures/stub-agent.mjs): burada panelin kararları sınanır; derleme ve
# çalışma yalıtımı gerçek Docker ile tests/node-vm-test.sh içindedir.
source "$(dirname "$0")/lib.sh"
start_panel
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
docker cp "$HERE/fixtures/stub-agent.mjs" "$NAME:/tmp/stub-agent.mjs" >/dev/null
docker exec -d -u 0 "$NAME" node /tmp/stub-agent.mjs
until_ok 20 px test -S /var/lib/panel-state/apps/agent.sock || die 'sahte agent açılmadı'
pg() { px su - "$PANEL_USER" -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -tAc \"$1\""; }

plan() { jq -nc --arg n "$1" --argjson o "${2:-{\}}" '{name:$n,max_domains:null,disk_mb:500,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null,max_apps:2,max_memory_mb:1024,max_cpus:2} + $o'; }
open_plan='{"apps_enabled":true,"allow_github":true,"allow_store":true,"app_servers":[0],"daily_deploys":6}'
account() { # account <ad> <paket id|null> [role] [oturum]: id'yi ACCOUNT_ID'ye yazar, giriş yapar
  local jar="${4:-$JAR}"
  api_as "$jar" POST /api/customers "$(jq -nc --arg n "$1" --argjson p "$2" --arg r "${3:-customer}" --arg w "$TEST_PASSWORD" '{username:$n,email:"\($n)@example.com",password:$w,plan_id:$p,role:$r}')"
  [[ "$CODE" == 2* ]] || die "$1 hesabı: $CODE $BODY"
  ACCOUNT_ID="$(json .id)"
  login "$WORK/$1.jar" "$1@example.com" "$TEST_PASSWORD"; [[ "$CODE" == 200 ]] || die "$1 girişi: $CODE $BODY"
}
give() { must POST "/api/customers/$1/domains" "{\"domain_id\":$2}"; }
app() { jq -nc --arg n "$1" --argjson d "${2:-null}" --argjson o "${3:-{\}}" '{name:$n,repo:"ornek/depo",branch:"main",domain_id:$d,memory_mb:256,cpus:0.5} + $o'; }
settled() { api GET "/api/apps/$1"; [[ "$(json '.releases[0].status')" =~ ^(live|failed)$ ]]; }
last_agent() { px sh -c "grep '\"path\":\"$1\"' /tmp/agent-istekler.jsonl | tail -1"; }

echo '» Varsayılan kapalı'
must POST /api/plans "$(plan Kapali)"; CLOSED="$(json .plan.id)"
is 'yeni pakette uygulama yayınlama kapalı' 'false false false false false 0' "$(json '.plan | [.apps_enabled,.allow_github,.allow_auto_deploy,.allow_store,.allow_compose,(.app_servers|length)] | map(tostring) | join(" ")')"
api POST /api/plans "$(plan Sinirsiz '{"apps_enabled":true,"app_servers":[0],"max_memory_mb":null}')"; is 'sınırsız bellekle yayınlama açılamıyor' 400 "$CODE"
api POST /api/plans "$(plan Sunucusuz '{"apps_enabled":true}')"; is 'hedef sunucu seçilmeden açılamıyor' 400 "$CODE"
must POST /api/plans "$(plan Acik "$open_plan")"; OPEN="$(json .plan.id)"
must POST /api/plans "$(plan Bayi "$(jq -c '. + {max_apps:3,max_memory_mb:700,max_cpus:4,max_customers:5,daily_deploys:null}' <<< "$open_plan")")"; RESELLER_PLAN="$(json .plan.id)"

account ayse "$CLOSED"; AYSE=$ACCOUNT_ID A="$WORK/ayse.jar"
account bora "$OPEN"; BORA=$ACCOUNT_ID B="$WORK/bora.jar"
account bayibir "$RESELLER_PLAN" reseller; R1=$ACCOUNT_ID J1="$WORK/bayibir.jar"
account bayiiki "$CLOSED" reseller; R2=$ACCOUNT_ID J2="$WORK/bayiiki.jar"
account cem "$OPEN" customer; CEM=$ACCOUNT_ID C="$WORK/cem.jar"
account deniz "$OPEN" customer; DENIZ=$ACCOUNT_ID D="$WORK/deniz.jar"
pg "UPDATE users SET reseller_id = $R1 WHERE id = $CEM" >/dev/null
pg "UPDATE users SET reseller_id = $R2 WHERE id = $DENIZ" >/dev/null
new_domain ayse.test; AD=$DOMAIN_ID; give "$AYSE" "$AD"
new_domain bora.test; BD=$DOMAIN_ID; give "$BORA" "$BD"
new_domain boraiki.test; BD2=$DOMAIN_ID; give "$BORA" "$BD2"
new_domain cem.test; CD=$DOMAIN_ID; pg "UPDATE domains SET user_id = $CEM WHERE id = $CD" >/dev/null

api_as "$A" POST /api/apps "$(app site "$AD")"; is 'paketi kapalı müşteri uygulama açamıyor' 403 "$CODE"
api_as "$A" POST /api/apps/detect '{"repo":"ornek/depo","branch":"main"}'; is 'paketi kapalı müşteri depo da okutamıyor' 403 "$CODE"
api_as "$A" GET /api/apps/rights; is 'neden kapalı olduğu yazıyor' 'false true' "$(json '[.rights.enabled, (.rights.reason|length > 10)] | map(tostring) | join(" ")')"

echo '» Müşteri kendi uygulamasında'
api_as "$B" POST /api/apps "$(app magaza "$BD" '{"env":{"GIZLI":"bora-sirri"}}')"; is 'müşteri uygulama açabiliyor' 201 "$CODE"; APP="$(json .id)"
until_ok 30 settled "$APP"; is 'yayında' live "$(json '.releases[0].status')"
is 'adı hesabının önekini taşıyor' "m$BORA-magaza" "$(json .name)"
is 'alan adında açık' "uygulama:m$BORA-magaza" "$(site bora.test)"
is 'agent hesabın sınırlarını alıyor' "{\"owner\":$BORA,\"compose\":false,\"build_minutes\":20,\"disk_mb\":500}" "$(last_agent /releases | jq -c .policy)"
api_as "$B" GET /api/apps; is 'listede yalnız kendi uygulaması' "m$BORA-magaza" "$(json '[.apps[].name]|join(",")')"
api_as "$B" GET "/api/apps/$APP/logs"; is 'kendi günlüğünü okuyor' 200 "$CODE"
api_as "$B" GET "/api/apps/$APP"; hasnt 'ortam değişkeninin değeri tarayıcıya gitmiyor' bora-sirri "$BODY"
api_as "$B" POST "/api/apps/$APP/deploy"; is 'yeniden yayınlayabiliyor' 202 "$CODE"; until_ok 30 settled "$APP"

must POST /api/apps "$(app yonetim)"; ADMIN_APP="$(json .id)"; until_ok 30 settled "$ADMIN_APP"
is 'yöneticinin uygulaması sınırsız ve öneksiz' 'yonetim null' "$(json .name) $(last_agent /releases | jq -c '.policy // null')"
api_as "$C" POST /api/apps "$(app dukkan "$CD")"; is 'bayinin müşterisi uygulama açabiliyor' 201 "$CODE"; CAPP="$(json .id)"; until_ok 30 settled "$CAPP"

echo '» Başkasının uygulaması'
closed=0
while read -r who jar id; do
  while read -r method path body; do
    api_as "$WORK/$jar.jar" "$method" "/api/apps/$id${path#-}" ${body:+"$body"}
    [[ "$CODE" == 404 ]] || { closed=1; fail "$who: $method $path — $CODE ${BODY:0:120}"; }
  done <<LIST
GET
GET /logs
GET /releases/1/logs
GET /archives
GET /backups
PUT - $(app magaza null | jq -c 'del(.name,.domain_id)')
PUT /domain {"domain_id":null}
POST /deploy
POST /rollback {"release_id":1}
POST /webhook
DELETE /webhook
POST /archives
POST /start
DELETE - {"confirm":"x","delete_data":true}
LIST
done <<WHO
kapalı_müşteri ayse $APP
başka_bayinin_müşterisi cem $APP
bayi_kendi_müşterisi_olmayana bayibir $APP
öteki_bayi bayiiki $CAPP
müşteri_yöneticininkine bora $ADMIN_APP
müşteri_başka_müşterininkine bora $CAPP
WHO
(( closed )) || pass 'başkasının uygulamasının 14 ucu altı ayrı hesaba da kapalı'
api GET "/api/apps/$APP"; is 'uygulama değişmedi' 'live' "$(json '.releases[0].status')"
api_as "$J1" GET /api/apps; is 'bayi kendi müşterisinin uygulamasını görüyor' "m$CEM-dukkan" "$(json '[.apps[].name]|join(",")')"
api_as "$J1" POST "/api/apps/$CAPP/deploy"; is 'bayi kendi müşterisininkini yayınlayabiliyor' 202 "$CODE"; until_ok 30 settled "$CAPP"
api_as "$J2" GET /api/apps; is 'öteki bayi hiçbirini görmüyor' 0 "$(json '.apps|length')"

echo '» Başkasının alan adı, GitHub bağlantısı ve hesabı'
api_as "$B" POST /api/apps "$(app sizma "$AD")"; is 'başkasının alan adıyla uygulama açılamıyor' 404 "$CODE"
api_as "$B" PUT "/api/apps/$APP/domain" "{\"domain_id\":$AD}"; is 'uygulama başkasının alan adına bağlanamıyor' 404 "$CODE"
api_as "$B" POST /api/apps "$(app sizma null "{\"user_id\":$AYSE}")"; is 'başkası adına uygulama açılamıyor' 404 "$CODE"
api_as "$J1" POST /api/apps "$(app sizma null "{\"user_id\":$DENIZ}")"; is 'bayi başka bayinin müşterisi adına açamıyor' 404 "$CODE"
github="INSERT INTO github_apps (name, app_id, installation_id, private_key_encrypted, user_id) VALUES"
GH_ADMIN="$(pg "$github ('yonetici', '1', '1', 'x', NULL) RETURNING id" | head -1)"
GH_CEM="$(pg "$github ('yonetici', '2', '2', 'x', $CEM) RETURNING id" | head -1)"
api_as "$B" GET /api/github-apps; is 'müşteri yöneticinin bağlantısını görmüyor' 0 "$(json '.apps|length')"
api GET /api/github-apps; is 'yönetici listesinde yalnız kendi bağlantısı' "$GH_ADMIN" "$(json '[.apps[].id]|join(",")')"
for id in "$GH_ADMIN" "$GH_CEM"; do
  api_as "$B" POST /api/apps "$(app sizma null "{\"github_app_id\":$id}")"; is "başkasının GitHub bağlantısı kullanılamıyor (#$id)" 404 "$CODE"
  api_as "$B" POST /api/apps/branches "{\"repo\":\"ornek/depo\",\"github_app_id\":$id}"; is "başkasının bağlantısıyla depo okunamıyor (#$id)" 404 "$CODE"
  api_as "$B" DELETE "/api/github-apps/$id"; is "başkasının bağlantısı silinemiyor (#$id)" 404 "$CODE"
  api_as "$B" GET "/api/github-apps/$id/repositories"; is "başkasının depoları listelenemiyor (#$id)" 404 "$CODE"
done
api_as "$A" POST /api/github-apps "$(jq -nc --arg k "$(openssl genrsa 2048 2>/dev/null)" '{name:"kapali",app_id:"3",installation_id:"3",private_key:$k}')"; is 'paketi kapalı müşteri bağlantı ekleyemiyor' 403 "$CODE"
api_as "$J1" GET "/api/github-apps?user_id=$CEM"; is 'bayi müşterisinin bağlantısını görmüyor' 0 "$(json '.apps|length')"
api_as "$J1" POST /api/apps "$(app sizma null "{\"user_id\":$CEM,\"github_app_id\":$GH_CEM}")"; is 'bayi müşterisinin bağlantısıyla uygulama açamıyor' 403 "$CODE"
api_as "$J1" POST /api/apps/branches "{\"repo\":\"ornek/depo\",\"user_id\":$CEM,\"github_app_id\":$GH_CEM}"; is 'bayi müşterisinin bağlantısıyla depo okuyamıyor' 403 "$CODE"
source_of() { app x null "$1" | jq -c 'del(.name,.domain_id)'; }
api_as "$C" PUT "/api/apps/$CAPP" "$(source_of "{\"github_app_id\":$GH_CEM}")"; is 'müşteri kendi bağlantısını seçebiliyor' 200 "$CODE"
api_as "$J1" PUT "/api/apps/$CAPP" "$(source_of "{\"github_app_id\":$GH_CEM,\"repo\":\"ornek/gizli\"}")"; is 'bayi o bağlantıyı başka depoya çeviremiyor' 403 "$CODE"
api_as "$J1" PUT "/api/apps/$CAPP" "$(source_of "{\"github_app_id\":$GH_CEM,\"health_path\":\"/\"}")"; is 'bayi öteki ayarları değiştirebiliyor' 200 "$CODE"
api_as "$C" PUT "/api/apps/$CAPP" "$(source_of '{"github_app_id":null}')"; is 'müşteri bağlantıyı kaldırabiliyor' 200 "$CODE"
# Uygulama katmanı atlansa bile veritabanı kabul etmez.
has 'veritabanı başkasının alan adını reddediyor' app_owner_guard "$(pg "UPDATE apps SET domain_id = $AD WHERE id = $APP" 2>&1)"
has 'veritabanı başkasının GitHub bağlantısını reddediyor' app_owner_guard "$(pg "UPDATE apps SET github_app_id = $GH_ADMIN WHERE id = $APP" 2>&1)"
has 'bağlı alan adı el değiştiremiyor' app_owner_guard "$(pg "UPDATE domains SET user_id = $AYSE WHERE id = $BD" 2>&1)"

echo '» Yönetici işleri müşteriye ve bayiye kapalı'
while read -r method path body; do
  for jar in "$B" "$J1"; do
    api_as "$jar" "$method" "$path" ${body:+"$body"}; is "kapalı: $method $path" 403 "$CODE"
  done
done <<LIST
GET /api/docker/containers
POST /api/servers {"name":"x","slug":"x","host":"203.0.113.9","port":9443}
GET /api/backups/apps
POST /api/backups/apps/$APP
PUT /api/apps/$APP/owner {"user_id":null}
POST /api/plans {"name":"x"}
LIST
must POST /api/servers '{"name":"Uzak","slug":"uzak","host":"203.0.113.9","port":9443}'
api_as "$B" GET /api/servers; hasnt 'müşteri uzak sunucuyu görmüyor' 203.0.113.9 "$BODY"
api_as "$B" PUT "/api/apps/$APP/domain" '{"domain_id":null,"restore":{"runtime_type":"proxy","proxy_port":3001}}'; is 'ayrılırken panelin iç portuna vekil kurulamıyor' 403 "$CODE"

echo '» Paket sınırları'
api_as "$B" POST /api/apps "$(app compose null '{"compose_service":"web"}')"; is 'Compose izni yoksa kapalı' 403 "$CODE"
api_as "$B" POST "/api/apps/$APP/webhook"; is 'otomatik yayın izni yoksa kapalı' 403 "$CODE"
api_as "$B" POST /api/apps "$(app uzak null '{"server_id":7}')"; is 'pakette olmayan sunucu seçilemiyor' 403 "$CODE"
api_as "$B" POST /api/apps "$(app buyuk null '{"memory_mb":900}')"; is 'bellek toplamı aşılamıyor' 409 "$CODE"
api_as "$B" POST /api/apps "$(app hizli null '{"cpus":1.8}')"; is 'işlemci toplamı aşılamıyor' 409 "$CODE"
api_as "$B" PUT "/api/apps/$APP" "$(app x | jq -c 'del(.name,.domain_id) + {memory_mb:2048}')"; is 'sonradan büyütülemiyor' 409 "$CODE"
for i in 1 2 3; do curl -s -o /dev/null -w '%{http_code}\n' -m 60 -b "$B" -H 'Content-Type: application/json' -d "$(app "es$i" null '{"branch":"yavas"}')" "http://$IP/api/apps" > "$WORK/es$i" & done; wait
is 'aynı anda gelen istekler uygulama sayısını aşamıyor' '1 201,2 409' "$(sort "$WORK"/es? | uniq -c | awk '{print $1" "$2}' | paste -sd,)"
api_as "$B" POST "/api/apps/$APP/deploy"; is 'süren yayın varken ikincisi başlamıyor' 409 "$CODE"
px touch /tmp/agent-bitir
idle() { [[ "$(pg "SELECT COUNT(*) FROM app_releases WHERE status NOT IN ('live','failed')")" == 0 ]]; }
until_ok 30 idle || die 'yayınlar bitmedi'
codes=''; for _ in 1 2 3 4 5; do api_as "$B" POST "/api/apps/$APP/deploy"; codes+="$CODE "; until_ok 30 idle; done
is 'günlük yayın hakkı bitince duruyor' '202 202 202 429 429 ' "$codes"
first="$(pg "SELECT MIN(id) FROM app_releases WHERE app_id = $APP AND status = 'live'")"
api_as "$B" POST "/api/apps/$APP/rollback" "{\"release_id\":$first}"; is 'hak bitse de önceki sürüme dönülebiliyor' 202 "$CODE"; until_ok 30 idle
api_as "$C" POST /api/apps "$(app iki null '{"memory_mb":512}')"; is 'müşterinin hakkı yetse de bayinin toplamı aşılamıyor' 409 "$CODE"
has 'neden: bayinin paketi' 'Hosting sağlayıcınızın' "$BODY"
api_as "$D" POST /api/apps "$(app deneme)"; is 'bayisi kapalıysa müşterisi de yayınlayamıyor' 403 "$CODE"

echo '» Sınırların etrafından dolaşma'
must POST /api/plans "$(plan Olcu "$(jq -c '. + {max_apps:3,daily_deploys:null}' <<< "$open_plan")")"; MEASURED="$(json .plan.id)"
account efe "$MEASURED"; E="$WORK/efe.jar"
api_as "$E" POST /api/apps "$(app ilk null '{"memory_mb":800}')"; is 'büyük uygulama yayında' 201 "$CODE"; EAPP="$(json .id)"; until_ok 30 settled "$EAPP"
BIG="$(pg "SELECT MAX(id) FROM app_releases WHERE app_id = $EAPP")"
api_as "$E" PUT "/api/apps/$EAPP" "$(source_of '{"memory_mb":64}')"; is 'ayarı küçültülebiliyor' 200 "$CODE"
api_as "$E" POST /api/apps "$(app iki null '{"memory_mb":800}')"; is 'yeniden yayınlanmadan küçültmek yer açmıyor' 409 "$CODE"
api_as "$E" POST "/api/apps/$EAPP/deploy"; until_ok 30 settled "$EAPP"
api_as "$E" POST /api/apps "$(app iki null '{"memory_mb":800}')"; is 'küçük hâli yayınlanınca yer açılıyor' 201 "$CODE"; EAPP2="$(json .id)"; until_ok 30 settled "$EAPP2"
api_as "$E" POST "/api/apps/$EAPP/rollback" "{\"release_id\":$BIG}"; is 'eski büyük sürüme dönmek paketi aşamıyor' 409 "$CODE"
has 'nedeni yazıyor' 'daha yüksek sınırla' "$BODY"
api_as "$E" DELETE "/api/apps/$EAPP2" "{\"confirm\":\"m$ACCOUNT_ID-iki\",\"delete_data\":true}"
api_as "$E" POST "/api/apps/$EAPP/rollback" "{\"release_id\":$BIG}"; is 'yer varsa dönülebiliyor' 202 "$CODE"; until_ok 30 settled "$EAPP"
must POST /api/plans "$(plan 'Bayi dar' "$(jq -c '. + {max_apps:9,max_customers:5,daily_deploys:1}' <<< "$open_plan")")"
account bayiuc "$(json .plan.id)" reseller; J3="$WORK/bayiuc.jar"
account fadil "$MEASURED" customer "$J3"; FADIL=$ACCOUNT_ID
account gul "$MEASURED" customer "$J3"; G="$WORK/gul.jar"
api_as "$WORK/fadil.jar" POST /api/apps "$(app bir)"; is 'bayinin günlük hakkı içinde yayın' '201 true' "$CODE $(json '.release_id != null')"; FAPP="$(json .id)"; until_ok 30 settled "$FAPP"
api_as "$G" POST /api/apps "$(app bir)"; is 'bayinin hakkı müşterileri arasında ortak' '201 null' "$CODE $(json .release_id)"; GAPP="$(json .id)"
api_as "$J3" DELETE "/api/customers/$FADIL"; is 'bayi uygulaması olan müşteriyi silemiyor' 409 "$CODE"
is 'uygulama sahibinde kaldı' "$FADIL" "$(pg "SELECT user_id FROM apps WHERE id = $FAPP")"
api_as "$J3" DELETE "/api/apps/$FAPP" "{\"confirm\":\"m$FADIL-bir\",\"delete_data\":true}"; is 'bayi müşterisinin uygulamasını silebiliyor' 200 "$CODE"
api_as "$J3" DELETE "/api/customers/$FADIL"; is 'sonra hesabı silebiliyor' 200 "$CODE"
api_as "$G" POST "/api/apps/$GAPP/deploy"; is 'hesap silmek günlük hakkı tazelemiyor' 429 "$CODE"

echo '» Paket sonradan kapatılınca'
must PUT "/api/plans/$OPEN" "$(plan Acik)"
api_as "$B" POST "/api/apps/$APP/deploy"; is 'yeni yayın yapılamıyor' 403 "$CODE"
is 'çalışan uygulama açık kalıyor' "uygulama:m$BORA-magaza" "$(site bora.test)"
api_as "$B" GET "/api/apps/$APP"; is 'müşteri uygulamasını görmeye devam ediyor' 200 "$CODE"

echo '» Otomatik yayın ve sahip değiştirme'
must PUT "/api/plans/$OPEN" "$(plan Acik "$(jq -c '. + {allow_auto_deploy:true,daily_deploys:null}' <<< "$open_plan")")"
api_as "$B" POST "/api/apps/$APP/webhook"; is 'izin verilince otomatik yayın açılıyor' 200 "$CODE"; SECRET="$(json .secret)"
push() { # push <commit> <teslimat>
  local body; body="$(jq -nc --arg a "$1" '{ref:"refs/heads/main",after:$a,deleted:false,repository:{full_name:"ornek/depo"}}')"
  request "$WORK/bos.jar" POST "/api/webhooks/github/$APP" -H 'Content-Type: application/json' -H 'X-GitHub-Event: push' -H "X-GitHub-Delivery: $2" \
    -H "X-Hub-Signature-256: sha256=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')" --data-binary "$body"
}
push "$(printf 'a%.0s' {1..40})" 11111111-1111-4111-8111-111111111111; is 'imzalı bildirim yayın başlatıyor' 202 "$CODE"; until_ok 30 idle
is 'yayın bildirimden geldi' webhook "$(pg "SELECT trigger FROM app_releases WHERE app_id = $APP ORDER BY id DESC LIMIT 1")"
must PUT "/api/plans/$OPEN" "$(plan Acik "$open_plan")"
push "$(printf 'b%.0s' {1..40})" 22222222-2222-4222-8222-222222222222
is 'izin geri alınınca bildirim yayın başlatmıyor, nedeni yazılıyor' 'failed t' "$(pg "SELECT status, error LIKE '%otomatik yayınlama kapalı%' FROM app_releases WHERE app_id = $APP ORDER BY id DESC LIMIT 1" | tr '|' ' ')"
sleep 4; is 'reddedilen bildirim yinelenmiyor' 1 "$(pg "SELECT COUNT(*) FROM app_releases WHERE app_id = $APP AND status = 'failed'")"
api PUT "/api/apps/$APP/owner" "{\"user_id\":$CEM}"; is 'alan adı eski sahibindeyken devredilemiyor' 409 "$CODE"
api PUT "/api/apps/$ADMIN_APP/owner" "{\"user_id\":$AYSE}"; is 'paketi olan müşteriye devredilebiliyor' 200 "$CODE"
api_as "$A" GET "/api/apps/$ADMIN_APP"; is 'yeni sahibi görüyor' 200 "$CODE"
api_as "$A" POST "/api/apps/$ADMIN_APP/deploy"; is 'paketi kapalı olduğu için yayınlayamıyor' 403 "$CODE"

echo '» Mağaza, silme ve hesap kapatma'
api_as "$B" DELETE "/api/apps/$APP" "{\"confirm\":\"m$BORA-magaza\"}"; is 'veri sahipsiz bırakılamıyor' 400 "$CODE"
api_as "$B" DELETE "/api/apps/$APP" "{\"confirm\":\"m$BORA-magaza\",\"delete_data\":true}"; is 'müşteri uygulamasını silebiliyor' 200 "$CODE"
api_as "$B" POST /api/store/uptime-kuma/install "{\"name\":\"izle\",\"domain_id\":$BD,\"memory_mb\":256}"; is 'SSL olmadan mağaza uygulaması kurulmuyor' 409 "$CODE"
pg "UPDATE domains SET ssl_status = TRUE WHERE id IN ($BD, $AD)" >/dev/null
api_as "$B" POST /api/store/uptime-kuma/install "{\"name\":\"izle\",\"domain_id\":$AD,\"memory_mb\":256}"; is 'mağazadan başkasının alan adına kurulmuyor' 404 "$CODE"
api DELETE "/api/customers/$CEM"; is 'müşteri hesabı kapatılabiliyor' 200 "$CODE"
is 'uygulaması kapanmadı, yöneticiye geçti' "t uygulama:m$CEM-dukkan" "$(pg "SELECT user_id IS NULL FROM apps WHERE id = $CAPP") $(site cem.test)"
is 'GitHub anahtarı silindi' 0 "$(pg "SELECT COUNT(*) FROM github_apps WHERE id = $GH_CEM")"
