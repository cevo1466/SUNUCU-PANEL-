#!/usr/bin/env bash
# Kabul senaryosu: klasik hosting ile uygulama yayınlama yan yana, panel
# üzerinden. Uygulama yayınlanırken siteler, DNS ve e-posta sürekli yoklanır.
#
#   sudo IMAGE=clean-panel:test REPO=sahip/depo COMMIT=<sha> BRANCH=<dal> tests/apps-accept-test.sh
SUITE=kabul
# shellcheck source=tests/apps-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-lib.sh"
: "${REPO:?}" "${COMMIT:?}" "${BRANCH:?}"

IP=127.0.0.1 DNS_IP=127.0.0.2 JAR="$WORK/admin.jar" PW='Ci-only-Pass-2026'
request() { # request <çerez> <METOT> <yol> [json] [curl argümanları]
  local jar="$1" method="$2" path="$3" data="${4:-}" out; shift 3; shift || true
  out="$(curl -sS -m 200 -X "$method" -b "$jar" -c "$jar" -w '\n%{http_code}' ${data:+-H 'Content-Type: application/json' --data-binary "$data"} "$@" "http://$IP$path" 2>&1)"
  CODE="${out##*$'\n'}" BODY="${out%$'\n'*}"
}
api() { request "$JAR" "$@"; }
must() { api "$@"; [[ "$CODE" == 2* ]] || { fail "$1 $2: $CODE ${BODY:0:400}"; exit 1; }; }
json() { jq -r "$1" <<< "$BODY"; }
new_domain() { must POST /api/domains "{\"domain_name\":\"$1\",\"dns_provider\":\"local\"}"; DOMAIN_ID="$(json .domain.id)"; }
put_file() { must POST "/api/domains/$1/files" "$(jq -nc --arg p "$2" --arg c "$3" '{path:$p,content:$c}')"; }
publish() { must POST "/api/domains/$1/nginx-config"; [[ "$(json .applied)" == true ]] || { fail "Nginx ayarı uygulanmadı: $BODY"; exit 1; }; }
use_php() { must PUT "/api/domains/$1/runtime" '{"runtime_type":"php","php_version":"8.4"}'; publish "$1"; }
site() { curl -sS -m 20 -H "Host: $1" "http://$IP${2:-/}" 2>&1; }
https() { curl -sS -m 20 --cacert "$WORK/ca.crt" --resolve "$1:443:$IP" "https://$1${2:-/}" 2>&1; }
certify() { # certify <domain id> <alan adı>: test kökünden imzalı özel sertifika
  must POST "/api/domains/$1/ssl/csr" "{\"commonName\":\"$2\",\"sans\":[\"www.$2\"],\"organization\":\"CI\",\"country\":\"TR\"}"
  json .csr > "$WORK/$2.csr"
  openssl x509 -req -in "$WORK/$2.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial -days 20 -copy_extensions copy -out "$WORK/$2.crt" 2>/dev/null
  must POST "/api/domains/$1/ssl/custom" "$(jq -nc --rawfile c "$WORK/$2.crt" '{certificate:$c}')"
}
STATUS='' ERROR=''
wait_release() { # wait_release <uygulama id>: son yayın bitene kadar
  local end=$((SECONDS + 600))
  while (( SECONDS < end )); do
    api GET "/api/apps/$1"; STATUS="$(json '.releases[0].status')" ERROR="$(json '.releases[0].error // ""')" RELEASE="$(json '.releases[0].id')"
    [[ "$STATUS" != live && "$STATUS" != failed ]] || return 0
    sleep 2
  done
}
expect() { # expect <ad> <durum> <uygulama id>
  wait_release "$3"
  if [[ "$STATUS" == "$2" ]]; then pass "$1"; else
    fail "$1 — beklenen $2, gelen $STATUS: $ERROR"; api GET "/api/apps/$3/releases/$RELEASE/logs"; json '.lines[-30:][]' | sed 's/^/    /'
  fi
}
settings() { # settings <env json> [ek json]
  jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --argjson env "$1" --argjson extra "${2:-{\}}" \
    '{repo:$repo,branch:$branch,root_dir:"tests/fixtures/apps/next",health_path:"/saglik",memory_mb:384,cpus:1,env:$env} + $extra'
}

start_panel
printf 'Ci-only-Admin-2026\n' | docker exec -i -w /var/www/vhosts/studio-panel "$NAME" node ops/scripts/seed-admin.mjs admin@example.com ci-admin >/dev/null
until_ok 60 curl -fsS "http://$IP/api/health"
must POST /api/auth/login '{"email":"admin@example.com","password":"Ci-only-Admin-2026"}'

echo '» Klasik hosting'
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj '/CN=CI Kok' -keyout "$WORK/ca.key" -out "$WORK/ca.crt" 2>/dev/null
docker cp "$WORK/ca.crt" "$NAME:/usr/local/share/ca-certificates/ci-kok.crt" >/dev/null; px update-ca-certificates >/dev/null 2>&1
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
request "$WORK/m.jar" GET /api/apps; is 'müşteri uygulamaları göremiyor' 403 "$CODE"
request "$WORK/m.jar" POST "/api/apps/$APP/deploy"; is 'müşteri yayınlama başlatamıyor' 403 "$CODE"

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
expect 'sağlıksız sürüm yayına alınmadı' failed "$APP"; note "gerekçe: $ERROR"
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
