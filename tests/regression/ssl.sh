#!/usr/bin/env bash
# SSL: gerçek certbot, yerel ACME sunucusu (Pebble) ve panelin kendi BIND'i.
# Gerçek Let's Encrypt'e ya da internete açık bir alan adına bağlanılmaz.
source "$(dirname "$0")/lib.sh"
for host in guvenli.test www.guvenli.test www2.guvenli.test webmail.guvenli.test; do PANEL_RUN_ARGS+=(--add-host "$host:$IP"); done
start_panel

cat > "$WORK/pebble.json" <<'JSON'
{"pebble":{"listenAddress":"0.0.0.0:14000","managementListenAddress":"0.0.0.0:15000",
"certificate":"test/certs/localhost/cert.pem","privateKey":"test/certs/localhost/key.pem",
"httpPort":80,"tlsPort":443,"ocspResponderURL":"","externalAccountBindingRequired":false,
"profiles":{"default":{"description":"ci","validityPeriod":7776000}}}}
JSON
chmod 755 "$WORK"; chmod 644 "$WORK/pebble.json"
docker run -d --name "$NAME-pebble" --network "$NET" --ip "$LAN".20 -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 \
  -v "$WORK/pebble.json:/ci/pebble.json:ro" ghcr.io/letsencrypt/pebble:2.10.3 \
  -config /ci/pebble.json -dnsserver "$IP:53" >/dev/null || die 'Pebble açılmadı'
until_ok 30 curl -sk https://$LAN.20:14000/dir || die 'Pebble yanıt vermiyor'
px sh -c 'printf "server = https://'"$LAN"'.20:14000/dir\nno-verify-ssl = true\nno-random-sleep-on-renew = true\n" > /etc/letsencrypt/cli.ini'

served() { openssl s_client -connect "$IP:443" -servername "$1" </dev/null 2>/dev/null | openssl x509 -noout "${@:2}" 2>/dev/null; }
https() { curl -sSk -m 30 --resolve "$1:443:$IP" "https://$1${2:-/}" 2>&1; }

echo '» Sertifika alma'
new_domain guvenli.test; D=$DOMAIN_ID
put_file "$D" public/index.html guvenli-site
publish "$D"
api POST "/api/domains/$D/ssl/request"; ISSUE="$BODY"
is 'panelden sertifika alma' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "${BODY:0:600}"
is 'HTTPS yayında' guvenli-site "$(https guvenli.test)"
has 'sertifika www adını kapsıyor' www.guvenli.test "$(served guvenli.test -ext subjectAltName)"
is 'HTTP kalıcı olarak HTTPS adresine gidiyor' '301 https://guvenli.test/' "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Host: guvenli.test' "http://$IP/")"
has 'webmail sertifikası' webmail.guvenli.test "$(served webmail.guvenli.test -ext subjectAltName)"
[[ -n "$(served webmail.guvenli.test -serial)" ]] || { note "$(jq -c '{webmail,www}' <<<"$ISSUE" 2>/dev/null)"; note "$(px /opt/panel-template/ops/scripts/webmail-ssl.sh guvenli.test 2>&1 | tail -n 8 | tr '\n' ' ')"; }

echo '» Yenileme'
serial="$(served guvenli.test -serial)"
px sh -c 'for f in /etc/letsencrypt/renewal/*.conf; do sed -i "1i renew_before_expiry = 3650 days" "$f"; done'
ok 'yenileme betiği' px su - "$PANEL_USER" -c 'sudo -n /opt/panel-template/ops/scripts/root.sh ssl-renew.sh'
renewed="$(served guvenli.test -serial)"
[[ -n "$renewed" && "$renewed" != "$serial" ]] && pass 'Nginx yenilenen sertifikayı sunuyor' || fail "Nginx yenilenen sertifikayı sunuyor — eski $serial, yeni $renewed"
is 'yenilemeden sonra site açık' guvenli-site "$(https guvenli.test)"
use_php "$D"
is 'panel HTTPS yayınını tanıyor' true "$(json .https)"
[[ "$(json .https)" == true ]] || note "$(px sh -c 'ls -l /etc/nginx/conf.d/; grep -n listen /etc/nginx/conf.d/guvenli.test.conf' | tr '\n' ' ')"
put_file "$D" public/t.php '<?php echo "php-https";'
is 'yayın türü değişince HTTPS korunuyor' php-https "$(https guvenli.test /t.php)"

echo '» Ek adlar, www tercihi ve düz HTTP'
api POST "/api/domains/$D/aliases" '{"name":"www2.guvenli.test"}'; is 'ek ad eklendi' 201 "$CODE"
must POST "/api/domains/$D/dns" "{\"record_type\":\"A\",\"name\":\"www2\",\"content\":\"$IP\",\"ttl\":300}"; api POST "/api/domains/$D/dns/local-apply"
is 'sertifika kapsamadan ek ad HTTPS açmıyor' 000 "$(curl -sk -m 10 -o /dev/null -w '%{http_code}' --resolve "www2.guvenli.test:443:$IP" https://www2.guvenli.test/)"
is 'ek ad HTTP üzerinden çalışıyor' php-https "$(site www2.guvenli.test /t.php)"
api POST "/api/domains/$D/ssl/request"; is 'ek adla yeni sertifika' '200 []' "$CODE $(json -c .aliases_missing)"; [[ "$(json -c .aliases_missing)" == '[]' ]] || note "$(json .log | tr '\n' ' '; px sh -c 'dig +short @127.0.0.1 www2.guvenli.test A')"
has 'sertifika ek adı kapsıyor' www2.guvenli.test "$(served guvenli.test -ext subjectAltName)"
is 'ek ad HTTPS üzerinden açık' php-https "$(https www2.guvenli.test /t.php)"
api PUT "/api/domains/$D/web" '{"canonical":"www"}'; is 'www asıl ad yapıldı' 200 "$CODE"
is 'www içeriği sunuyor' php-https "$(https www.guvenli.test /t.php)"
is 'www olmayan ad www adresine gidiyor' '301 https://www.guvenli.test/t.php' "$(curl -sk -o /dev/null -w '%{http_code} %{redirect_url}' --resolve "guvenli.test:443:$IP" https://guvenli.test/t.php)"
is 'HTTP tek sıçramada www adresine gidiyor' '301 https://www.guvenli.test/t.php' "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Host: guvenli.test' "http://$IP/t.php")"
api PUT "/api/domains/$D/web" '{"canonical":"both"}'
is 'iki ad da aynı içeriği sunuyor' 'php-https php-https' "$(https guvenli.test /t.php) $(https www.guvenli.test /t.php)"
api PUT "/api/domains/$D/web" '{"canonical":"auto","https_redirect":false}'
is 'HTTPS yönlendirmesi kapatılınca HTTP açık' php-https "$(site guvenli.test /t.php)"
api PUT "/api/domains/$D/web" '{"https_redirect":true}'
api GET "/api/domains/$D/web"; is 'sertifikanın kapsadığı adlar gösteriliyor' 'true true' "$(json '(.www_covered|tostring)+" "+(.aliases[0].https|tostring)')"

echo '» Ücretli (özel) sertifika'
new_domain ozel.test; C=$DOMAIN_ID
put_file "$C" public/index.html ozel-site; publish "$C"
must POST "/api/domains/$C/ssl/csr" '{"commonName":"ozel.test","sans":["www.ozel.test"],"organization":"CI","country":"TR"}'
json .csr > "$WORK/ozel.csr"
# Gerçek bir CA gibi: sistemin güvendiği kök, onun imzaladığı ara sertifika.
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj '/CN=CI Kok' -keyout "$WORK/ca.key" -out "$WORK/ca.crt" 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=CI Ara' -keyout "$WORK/ara.key" -out "$WORK/ara.csr" 2>/dev/null
printf 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n' > "$WORK/ara.ext"
openssl x509 -req -in "$WORK/ara.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial -days 25 -extfile "$WORK/ara.ext" -out "$WORK/ara.crt" 2>/dev/null
openssl x509 -req -in "$WORK/ozel.csr" -CA "$WORK/ara.crt" -CAkey "$WORK/ara.key" -CAcreateserial -days 20 -copy_extensions copy -out "$WORK/ozel.crt" 2>/dev/null
docker cp "$WORK/ca.crt" "$NAME:/usr/local/share/ca-certificates/ci-kok.crt" >/dev/null; px update-ca-certificates >/dev/null 2>&1
api POST "/api/domains/$C/ssl/custom" "$(jq -nc --rawfile c "$WORK/ozel.crt" '{certificate:$c}')"
is 'ara sertifikası eksik zincir reddediliyor' 409 "$CODE"
is 'reddedilen sertifika siteyi bozmadı' ozel-site "$(site ozel.test)"
api POST "/api/domains/$C/ssl/custom" "$(jq -nc --rawfile c "$WORK/ozel.crt" --rawfile a "$WORK/ara.crt" '{certificate:$c,chain:$a}')"
is 'özel sertifika yükleme' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "${BODY:0:600}"
has 'özel sertifika sunuluyor' 'CI Ara' "$(served ozel.test -issuer)"
is 'özel sertifika zinciri doğrulanıyor' ozel-site "$(curl -sS -m 20 --cacert "$WORK/ca.crt" --resolve "ozel.test:443:$IP" https://ozel.test/ 2>&1)"

echo '» Yedekten geri kurma'
declare -A ARCHIVES
for item in "$D guvenli.test" "$C ozel.test"; do
  api POST "/api/domains/${item% *}/backups"; is "${item#* } yedeği eksiksiz" '201 true' "$CODE $(json .complete)"
  ARCHIVES[${item#* }]="$(json .name)"
done
SERIAL="$(served guvenli.test -serial)" WEBMAIL_SERIAL="$(served webmail.guvenli.test -serial)" CUSTOM_SERIAL="$(served ozel.test -serial)"
move_to_new_server
until_ok 30 api GET /api/backups/recoverable
# Yeni sunucuda sertifika makamı ayarı da yeniden yapılır; hesabı bilerek yok.
px sh -c 'mkdir -p /etc/letsencrypt; printf "server = https://'"$LAN"'.20:14000/dir\nno-verify-ssl = true\nno-random-sleep-on-renew = true\n" > /etc/letsencrypt/cli.ini'
for host in guvenli.test ozel.test; do
  api POST /api/backups/recover "$(jq -nc --arg d "$host" --arg n "${ARCHIVES[$host]}" '{domain_name:$d,name:$n}')"
  is "$host yedekten açıldı" '201 0' "$CODE $(json '.settings.failed|length')"; note "$(json '.settings|tojson')"
done
is "aynı Let's Encrypt sertifikası sunuluyor" "$SERIAL" "$(served guvenli.test -serial)"
is 'aynı webmail sertifikası sunuluyor' "$WEBMAIL_SERIAL" "$(served webmail.guvenli.test -serial)"
is 'aynı özel sertifika sunuluyor' "$CUSTOM_SERIAL" "$(served ozel.test -serial)"
is 'geri gelen site HTTPS üzerinden açılıyor' php-https "$(https guvenli.test /t.php)"
px sh -c 'for f in /etc/letsencrypt/renewal/*.conf; do sed -i "1i renew_before_expiry = 3650 days" "$f"; done'
ok 'geri gelen sertifikalar yenileniyor' px su - "$PANEL_USER" -c 'sudo -n /opt/panel-template/ops/scripts/root.sh ssl-renew.sh'
(( FAIL == 0 )) || note "certbot: $(px sh -c "grep -hiE 'error|detail|problem' /var/log/letsencrypt/letsencrypt.log | tail -n 8" | tr '\n' ' ')"
renewed="$(served guvenli.test -serial)"
[[ -n "$renewed" && "$renewed" != "$SERIAL" ]] && pass 'yenilenen sertifika sunuluyor' || fail "yenilenen sertifika sunuluyor — eski $SERIAL, yeni $renewed"

echo '» Kalıcılık'
recreate_panel
is 'konteyner yenilenince sertifika korunuyor' "$renewed" "$(served guvenli.test -serial)"
has 'konteyner yenilenince özel sertifika korunuyor' 'CI Ara' "$(served ozel.test -issuer)"
is 'konteyner yenilenince HTTPS açık' php-https "$(https guvenli.test /t.php)"

echo '» Sertifika durumu sahiplik denetimi'
must POST /api/customers "$(jq -nc --arg p "$TEST_PASSWORD" '{username:"sslbayi1",email:"sslbayi1@example.com",password:$p,plan_id:null,role:"reseller"}')"
R1="$(json .id)"
must POST /api/customers "$(jq -nc --arg p "$TEST_PASSWORD" '{username:"sslbayi2",email:"sslbayi2@example.com",password:$p,plan_id:null,role:"reseller"}')"
R2="$(json .id)"
R1J="$WORK/r1.jar"; login "$R1J" sslbayi1@example.com "$TEST_PASSWORD"
R2J="$WORK/r2.jar"; login "$R2J" sslbayi2@example.com "$TEST_PASSWORD"
api_as "$R1J" POST /api/customers "$(jq -nc --arg p "$TEST_PASSWORD" '{username:"sslm1",email:"sslm1@example.com",password:$p,plan_id:null}')"
is 'bayi kendi müşterisini açtı' 201 "$CODE"; M1="$(json .id)"
must POST /api/customers "$(jq -nc --arg p "$TEST_PASSWORD" '{username:"sslm2",email:"sslm2@example.com",password:$p,plan_id:null}')"
M2="$(json .id)"
must POST "/api/customers/$M1/domains" "{\"domain_id\":$D}"
M1J="$WORK/m1.jar"; login "$M1J" sslm1@example.com "$TEST_PASSWORD"
M2J="$WORK/m2.jar"; login "$M2J" sslm2@example.com "$TEST_PASSWORD"
api GET "/api/domains/$D/ssl"; is 'yönetici müşterinin sertifikasını okur' '200 active' "$CODE $(json .ssl.ssl_status)"
api_as "$R1J" GET "/api/domains/$D/ssl"; is 'bayi kendi müşterisinin sertifikasını okur' '200 active' "$CODE $(json .ssl.ssl_status)"
api_as "$M1J" GET "/api/domains/$D/ssl"; is 'müşteri kendi sertifikasını okur' '200 active' "$CODE $(json .ssl.ssl_status)"
api_as "$M2J" GET "/api/domains/$D/ssl"; is 'başka müşteri sertifikayı okuyamaz' 404 "$CODE"
api_as "$R2J" GET "/api/domains/$D/ssl"; is 'başka bayi sertifikayı okuyamaz' 404 "$CODE"
