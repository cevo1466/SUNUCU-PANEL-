#!/usr/bin/env bash
# Kabul senaryosu: klasik hosting ile uygulama yayınlama yan yana, panel
# üzerinden. Uygulama yayınlanırken siteler, DNS ve e-posta sürekli yoklanır.
#
#   sudo IMAGE=clean-panel:test REPO=sahip/depo COMMIT=<sha> BRANCH=<dal> tests/apps-accept-test.sh
SUITE=kabul
# shellcheck source=tests/apps-panel-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-panel-lib.sh"
: "${REPO:?}" "${COMMIT:?}" "${BRANCH:?}"

settings() { # settings <env json> [ek json]
  jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --argjson env "$1" --argjson extra "${2:-{\}}" \
    '{repo:$repo,branch:$branch,root_dir:"tests/fixtures/apps/next",health_path:"/saglik",memory_mb:384,cpus:1,env:$env} + $extra'
}

start_with_admin

echo '» Klasik hosting'
new_domain statik.test; STATIC=$DOMAIN_ID; put_file "$STATIC" public/index.html statik-site; publish "$STATIC"; certify "$STATIC" statik.test
is 'statik site HTTPS ile açılıyor' statik-site "$(https statik.test)"
new_domain php.test; PHP=$DOMAIN_ID
must POST "/api/domains/$PHP/databases" '{"engine":"mysql","dbName":"kabuldb","dbUser":"kabuldb"}'
put_file "$PHP" public/index.php "<?php \$d=new PDO('mysql:host=127.0.0.1;dbname=kabuldb','kabuldb','$(json .password)'); echo 'php-db-'.\$d->query('select 6*7')->fetchColumn();"
use_php "$PHP"
is 'PHP sitesi veritabanına bağlanıyor' php-db-42 "$(site php.test)"
must POST "/api/domains/$PHP/mail" "{\"localPart\":\"ali\",\"password\":\"$PW\"}"
mail_send() { printf 'From: ali@php.test\r\nTo: ali@php.test\r\nSubject: %s\r\n\r\ngovde\r\n' "$1" | curl -sSk -m 20 --ssl-reqd --mail-from ali@php.test --mail-rcpt ali@php.test -T - "smtp://$IP:587" --user "ali@php.test:$PW"; }
mail_find() { curl -sSk -m 20 "imaps://$IP/INBOX" --user "ali@php.test:$PW" -X "SEARCH SUBJECT $1" | grep -qE 'SEARCH [0-9]'; }
until_ok 30 mail_send once && until_ok 40 mail_find once && pass 'e-posta gönderilip alınıyor' || fail 'e-posta gönderilip alınıyor'
is 'DNS yanıt veriyor' "$DNS_IP" "$(dig +short +time=3 @"$DNS_IP" statik.test A)"

echo '» Modül kapalıyken'
api GET /api/docker/status; is 'modül kapalı görünüyor' false "$(json .enabled)"
api POST /api/apps "$(settings '{}' '{"name":"magaza"}')"; is 'modül kapalıyken uygulama açılamıyor' 409 "$CODE"
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }

echo '» Yoklama başlıyor'
P="$WORK/yoklama"; mkdir "$P"
probe() { # probe <ad> <aralık> <beklenen> <komut...>
  local name="$1" every="$2" want="$3"; shift 3
  ( while [[ ! -e "$WORK/dur" ]] && kill -0 $$ 2>/dev/null; do
      got="$("$@" 2>&1)"; if [[ "$got" == "$want" ]]; then echo ok; else printf '%s %s\n' "$(date +%T.%N | cut -c1-12)" "$(head -c 150 <<< "$got" | tr '\n' ' ')"; fi >> "$P/$name"; sleep "$every"
    done ) &
}
smtp_banner() { exec 9<>"/dev/tcp/$IP/25" && read -rt 10 line <&9 && echo "${line:0:3}"; }
imap_login() { curl -sSk -m 10 "imaps://$IP/" --user "ali@php.test:$PW" >/dev/null && echo giris; }
probe statik 0.3 statik-site https statik.test
probe php 0.3 php-db-42 site php.test
probe dns 0.3 "$DNS_IP" dig +short +time=2 +tries=1 @"$DNS_IP" statik.test A
probe smtp 1 220 smtp_banner
probe imap 1 giris imap_login

echo '» İlk yayın: panelden Next.js'
new_domain uygulama.test; APPDOM=$DOMAIN_ID; put_file "$APPDOM" public/index.html eski-site; publish "$APPDOM"
must POST /api/apps/branches "{\"repo\":\"https://github.com/$REPO\"}"
[[ "$(jq --arg b "$BRANCH" '.branches | index($b) != null' <<< "$BODY")" == true ]] && pass 'depo dalları listeleniyor' || fail "depo dalları — ${BODY:0:300}"
must POST /api/apps "$(settings '{"SURUM":"bir","PAROLA":"ci-only-cok-gizli"}' "{\"name\":\"magaza\",\"domain_id\":$APPDOM}")"; APP="$(json .id)"
is 'yayın sürerken alan adı eski siteyi gösteriyor' eski-site "$(site uygulama.test)"
expect 'uygulama yayında' live "$APP"
has 'alan adı uygulamayı gösteriyor' next-bir "$(site uygulama.test)"
api GET "/api/apps/$APP"; [[ "$BODY" != *cok-gizli* && "$(json '.env_names|join(",")')" == PAROLA,SURUM ]] && pass 'gizli değerler tarayıcıya gönderilmiyor' || fail 'gizli değerler tarayıcıya gönderilmiyor'
row="$(px sh -c 'psql "$DATABASE_URL" -tAc "SELECT * FROM apps"' 2>&1)"
[[ "$row" == *magaza* && "$row" != *cok-gizli* ]] && pass 'gizli değerler veritabanında şifreli' || fail "gizli değerler veritabanında şifreli — ${row:0:200}"
certify "$APPDOM" uygulama.test
has 'uygulama HTTPS ile açılıyor' next-bir "$(https uygulama.test)"
probe uygulama 0.3 200 curl -s -m 5 -o /dev/null -w '%{http_code}' --cacert "$WORK/ca.crt" --resolve "uygulama.test:443:$IP" https://uygulama.test/saglik

echo '» Çakışmalar ve yetki'
api POST /api/apps "$(settings '{}' '{"name":"magaza"}')"; is 'aynı ad reddediliyor' 409 "$CODE"
api POST /api/apps "$(settings '{}' "{\"name\":\"ikinci\",\"domain_id\":$APPDOM}")"; is 'başka uygulamanın alan adı reddediliyor' 409 "$CODE"
must POST "/api/domains/$PHP/customer-account" "{\"username\":\"musteri\",\"email\":\"musteri@example.com\",\"password\":\"$PW\"}"
request "$WORK/m.jar" POST /api/auth/login "{\"email\":\"musteri@example.com\",\"password\":\"$PW\"}"
# Müşteri yalnız kendi uygulamalarını görür; yöneticininki onun için yoktur.
api GET "/api/apps/$APP"; releases="$(json '.releases|length')"
request "$WORK/m.jar" GET /api/apps; is 'müşteri yöneticinin uygulamalarını göremiyor' '200 {"apps":[]}' "$CODE $BODY"
for call in "GET /api/apps/$APP" "POST /api/apps/$APP/deploy" "POST /api/apps/$APP/start"; do
  request "$WORK/m.jar" ${call% *} "${call#* }"; is "müşteri yöneticinin uygulamasına ulaşamıyor: ${call% *} ${call##*/}" 404 "$CODE"
done
request "$WORK/m.jar" POST /api/apps "$(settings '{}' '{"name":"musteri-app","domain_id":null}')"; is 'paketi olmayan müşteri uygulama açamıyor' 403 "$CODE"
api GET "/api/apps/$APP"; is 'müşterinin denemesi yayın başlatmadı' "$releases" "$(json '.releases|length')"

echo '» GitHub bildirimiyle otomatik yayın'
must POST "/api/apps/$APP/webhook"; SECRET="$(json .secret)"
hook() { # hook <bildirim kimliği> <dal> [imza anahtarı]
  local data; data="$(jq -nc --arg r "refs/heads/$2" --arg a "$COMMIT" '{ref:$r,after:$a,deleted:false}')"
  request /dev/null POST "/api/webhooks/github/$APP" "$data" -H 'X-GitHub-Event: push' -H "X-GitHub-Delivery: $1" \
    -H "X-Hub-Signature-256: sha256=$(printf %s "$data" | openssl dgst -sha256 -hmac "${3:-$SECRET}" -r | cut -d' ' -f1)"
}
must PUT "/api/apps/$APP" "$(settings '{"SURUM":"iki","PAROLA":null}')"
hook d-1 "$BRANCH" yanlis; is 'yanlış imza reddediliyor' 401 "$CODE"
hook d-2 baska-dal; is 'başka dal yayın başlatmıyor' dal "$(json .ignored)"
hook d-3 "$BRANCH"; is 'imzalı bildirim yayın başlatıyor' 202 "$CODE"
hook d-3 "$BRANCH"; is 'yinelenen bildirim yok sayılıyor' yinelenen "$(json .ignored)"
expect 'otomatik yayın tamamlandı' live "$APP"; SECOND="$RELEASE"
has 'yeni sürüm yayında' next-iki "$(https uygulama.test)"

echo '» Bilerek bozuk sürüm ve geri dönüş'
must PUT "/api/apps/$APP" "$(settings '{"SURUM":"uc","BOZUK":"1"}')"; must POST "/api/apps/$APP/deploy"
api DELETE "/api/apps/$APP" '{"confirm":"magaza"}'; is 'yayın sürerken silinemiyor' 409 "$CODE"
has 'silinemeyen uygulama alan adında kalıyor' next-iki "$(https uygulama.test)"
expect 'sağlıksız sürüm yayına alınmadı' failed "$APP"; has 'nedeni sağlık kontrolü' '/saglik: 500 yanıtı' "$ERROR"
has 'önceki sürüm yayında' next-iki "$(https uygulama.test)"
api GET "/api/apps/$APP"; FIRST="$(json '[.releases[]|select(.status=="live")][-1].id')"
must POST "/api/apps/$APP/rollback" "{\"release_id\":$FIRST}"; expect 'geri dönüş tamamlandı' live "$APP"
has 'ilk sürüm yeniden yayında' next-bir "$(https uygulama.test)"

echo '» Yeni klasik PHP sitesi'
new_domain yeni.test; put_file "$DOMAIN_ID" public/index.php '<?php echo "yeni-php-", 6*7;'; use_php "$DOMAIN_ID"
is 'yeni PHP sitesi yayında' yeni-php-42 "$(site yeni.test)"
mail_send sonra && until_ok 40 mail_find sonra && pass 'e-posta hâlâ gönderilip alınıyor' || fail 'e-posta hâlâ gönderilip alınıyor'

touch "$WORK/dur"; wait
for name in statik php dns smtp imap uygulama; do
  total="$(wc -l < "$P/$name")" bad="$(grep -vc '^ok$' "$P/$name" || true)"
  note "$name yoklaması: $total istek, $bad hatalı"
  is "$name yayınlar boyunca kesilmedi" 0 "$bad"; grep -v '^ok$' "$P/$name" | head -5 | sed 's/^/    /'
done

echo "» GitHub'dan yayınlanan uygulamanın yedeği"
must POST /api/apps "$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" '{name:"belge",repo:$repo,branch:$branch,root_dir:"tests/fixtures/apps/docker",data_path:"/veri",memory_mb:128,env:{SURUM:"y1",PAROLA:"ci-only-yedek-gizli"}}')"; DOC="$(json .id)"
expect 'verisi olan uygulama yayında' live "$DOC"; DOCNAME="sp-belge-$RELEASE"
apps_docker exec -u 0 "$DOCNAME" sh -c 'echo onemli > /veri/kayit'
must POST "/api/backups/apps/$DOC"; ARCHIVE="$(json .name)"
is 'arşiv yalnız panele açık' 600 "$(px stat -c %a "/var/www/vhosts/studio-panel/ops/backups/_app-belge/$ARCHIVE")"
has 'yedekten sonra uygulama açık' true "$(apps_docker inspect -f '{{.State.Running}}' "$DOCNAME")"
api DELETE "/api/apps/$DOC" '{"confirm":"belge"}'; is 'verisi saklanarak silindi' '200 true' "$CODE $(json .data_kept)"
api POST /api/backups/apps/recover "{\"app\":\"belge\",\"name\":\"$ARCHIVE\"}"; is 'sunucuda duran verinin üzerine yazılmıyor' 409 "$CODE"; has 'ne yapılacağı yazıyor' sp-belge-veri "$(json .error)"
apps_docker volume rm sp-belge-veri >/dev/null
must POST /api/backups/apps/recover "{\"app\":\"belge\",\"name\":\"$ARCHIVE\"}"; DOC="$(json .id)"
expect 'yedekten açılan uygulama yayında' live "$DOC"; DOCNAME="sp-belge-$RELEASE"
is 'verisi ve gizli değişkenleri geri geldi' 'onemli ci-only-yedek-gizli' "$(apps_docker exec "$DOCNAME" sh -c 'echo "$(cat /veri/kayit) $PAROLA"')"
must POST "/api/apps/$DOC/deploy"; expect 'sonraki yayın' live "$DOC"; is 'sonraki yayın eski yedeği yeniden yüklemiyor' 'onemli 0' "$(apps_docker exec "sp-belge-$RELEASE" cat /veri/kayit) $(find /var/lib/sp-apps/agent/backups/belge -name '*.tar.gz' | wc -l)"
must DELETE "/api/apps/$DOC" '{"confirm":"belge","delete_data":true}'

echo '» Yeniden başlatma ve silme'
docker restart -t 60 "$NAME" >/dev/null; until_ok 300 curl -fsS "http://$IP/api/health" || fail 'panel yeniden açılmadı'
until_ok 60 https statik.test
has 'yeniden başlatmadan sonra uygulama açık' next-bir "$(https uygulama.test)"; is 'yeniden başlatmadan sonra PHP açık' php-db-42 "$(site php.test)"
must POST "/api/domains/$APPDOM/nginx-config"; has 'Nginx ayarı yeniden üretilince uygulama kalıyor' next-bir "$(https uygulama.test)"
api DELETE "/api/apps/$APP" '{"confirm":"yanlis"}'; is 'ad yazılmadan silinmiyor' 400 "$CODE"
api DELETE "/api/apps/$APP" '{"confirm":"magaza"}'; is 'uygulama silindi' 200 "$CODE"
is 'alan adı kendi dosyalarına döndü' eski-site "$(https uygulama.test)"
is 'işlem geçmişinde görünüyor' true "$(api GET '/api/audit?kind=change'; jq '[.. | strings] | any(. == "Uygulama silindi")' <<< "$BODY")"
module disable >/dev/null 2>&1; is 'modül kapanınca siteler çalışıyor' 'statik-site php-db-42' "$(https statik.test) $(site php.test)"
