#!/usr/bin/env bash
# WAF: saldırı engelleniyor mu, gerçek siteler çalışmaya devam ediyor mu, hata siteleri kapatıyor mu?
# İmaj indirilemeyen yerde WAF_IMAGE_TAR ile önceden derlenmiş modül verilebilir.
source "$(dirname "$0")/lib.sh"
start_panel
W=/api/security/waf
SQLI='/?id=1%27%20UNION%20SELECT%20password%20FROM%20users--%20-'
mode() { api PUT "$W/sites/$1" "$(jq -nc --arg m "$2" --argjson e "${3:-[]}" '{mode:$m,exceptions:$e}')"; }
events() { api GET $W; jq -c "[.events[]|select($1)]|length" <<<"$BODY"; }
ctl() { px /opt/panel-template/ops/scripts/root.sh waf-ctl.py "$@"; }

echo '» Siteler ve kurulum'
new_domain a.test; A=$DOMAIN_ID; put_file "$A" public/index.html 'A sitesi'; publish "$A"
new_domain b.test; B=$DOMAIN_ID; put_file "$B" public/index.html 'B sitesi'; publish "$B"
new_domain api.test; P=$DOMAIN_ID
put_file "$P" public/index.php '<?php $b=file_get_contents("php://input"); echo $_SERVER["REQUEST_METHOD"], " ", strlen($b), " ", array_sum(array_map(fn($f)=>$f["size"], $_FILES));'
use_php "$P"; api DELETE "/api/domains/$P/files?path=public/index.html"
api GET $W; is 'başta kurulu değil' 'false 3' "$(json '"\(.installed) \(.sites|length)"')"
is 'WAF yokken istek siteye ulaşır' 200 "$(site_code a.test "$SQLI")"
[ -z "${WAF_IMAGE_TAR:-}" ] || docker exec -i "$NAME" docker load < "$WAF_IMAGE_TAR" >/dev/null
# Kurulum boyunca site yoklanır.
( while [ ! -e "$WORK/dur" ]; do site_code a.test /; echo; sleep 0.2; done > "$WORK/yoklama" ) & probe=$!
api POST $W/install; is 'kurulum başlar' 202 "$CODE"
installed() { api GET $W; [[ "$(json '.installed and .job.state == "done"')" == true ]]; }
if until_ok 900 installed; then pass 'modül derlenip eklendi'; else fail "modül eklenemedi: $(json .job.error)"; fi
touch "$WORK/dur"; wait "$probe"
is 'kurulum sırasında site hiç kapanmadı' '200' "$(sort -u "$WORK/yoklama" | xargs)"
is 'kurulum hiçbir sitede incelemeyi açmaz' 200 "$(site_code a.test "$SQLI")"

echo '» İzleme ve engelleme'
mode a.test monitor; is 'izleme açılır' 200 "$CODE"
is 'izleme engellemez' 200 "$(site_code a.test "$SQLI")"
is 'ama yazar' 1 "$(events '.domain == "a.test" and (.blocked|not)')"
api GET $W; has 'neden anlaşılır' 'SQL enjeksiyonu' "$(json '.events[0].rules')"
hasnt 'sorgu dizesi olduğu gibi gösterilmez' 'UNION' "$(json '.events[0].path')"
mode a.test block; is 'engelleme açılır' 200 "$CODE"
is 'SQL enjeksiyonu engellenir' 403 "$(site_code a.test "$SQLI")"
is 'XSS engellenir' 403 "$(site_code a.test '/?q=%3Cscript%3Ealert(1)%3C/script%3E')"
is 'dosya okuma engellenir' 403 "$(site_code a.test '/?f=../../../../etc/passwd')"
is 'düz ziyaret sürer' 200 "$(site_code a.test /)"
is 'başka site etkilenmez' 200 "$(site_code b.test "$SQLI")"
is 'engellenen istek yazılır' 3 "$(events '.domain == "a.test" and .blocked')"
curl -s -o /dev/null -H 'Host: a.test' -H 'Cookie: oturum=gizli-cerez' -d 'parola=gizli-parola&x=<script>alert(1)</script>' "http://$IP/giris"
RAW="$(ctl log 5)"; hasnt 'çerez günlüğe yazılmaz' gizli-cerez "$RAW"; hasnt 'başka alandaki parola yazılmaz' gizli-parola "$RAW"

echo '» İstisna ve geri dönüş'
SQLRULES="$(ctl log 50 | jq -sc '[.[]|select(.transaction.request.uri|test("UNION"))][0].transaction.messages|map(.details.ruleId)|map(select(test("^94[12]|^93")))|unique|map({rule:.,path:"/arama"})')"
mode a.test block "$SQLRULES"; is 'istisna kaydedilir' 200 "$CODE"
is 'istisna o yolda geçerli' 404 "$(site_code a.test "/arama$(cut -c2- <<<"$SQLI")")"
is 'başka yolda kural sürer' 403 "$(site_code a.test "$SQLI")"
mode b.test block "$SQLRULES"; is 'aynı istisna ikinci sitede de kullanılabilir' 200 "$CODE"
mode a.test block '[{"rule":"949110","path":""}]'; is 'sonucu uygulayan kural kapatılamaz' 409 "$CODE"
mode a.test block '[{"rule":"942100","path":"/x\" \"id:1,phase:1,ctl:ruleEngine=Off"}]'; is 'yola kural metni eklenemez' 409 "$CODE"
mode a.test block "[{\"rule\":\"942100'; } \",\"path\":\"\"}]"; is 'numaraya metin eklenemez' 400 "$CODE"
mode a.test off; is 'kapatılınca istek geçer' 200 "$(site_code a.test "$SQLI")"
api POST $W/sites/a.test/undo; is 'önceki ayara dönülür' 200 "$CODE"; is 'dönünce yeniden engeller' 403 "$(site_code a.test "$SQLI")"
mode yok.test block; is 'panelde olmayan site ayarlanamaz' 404 "$CODE"

echo '» Uygulamaların istek biçimleri'
mode api.test block; is 'uygulama sitesinde açılır' 200 "$CODE"
send() { local what="$1" want="$2"; shift 2; is "$what" "$want" "$(site api.test "$@")"; }
send 'Laravel formu' 'POST 0 0' / -F _token=Qm9vdHN0cmFwVG9rZW4 -F '_method=PUT' -F 'aciklama=Ürün 3 & 4 için "%20 indirim" (yeni)'
J='{"components":[{"snapshot":"{\"data\":{\"ad\":\"Ayşe\"},\"memo\":{\"id\":\"x1\",\"path\":\"/\"}}","updates":{"ad":"Ali"},"calls":[]}]}'
send 'Livewire JSON' "POST $(printf %s "$J" | wc -c) 0" /livewire/update -H 'Content-Type: application/json' -H 'X-Livewire: 1' --data-binary "$J" || true
send 'Next.js sunucu işlemi' 'POST 4 0' / -H 'Next-Action: 7f3c9a' -H 'Content-Type: text/plain;charset=UTF-8' --data-binary '["1]'
is 'Next.js RSC isteği' 'GET 0 0' "$(site api.test '/?_rsc=1ab2c' -H 'RSC: 1' -H 'Next-Router-State-Tree: %5B%22%22%2C%7B%7D%5D')"
for m in PUT PATCH DELETE; do send "REST $m" "$m 14 0" /v1/urun/5 -X $m -H 'Content-Type: application/json' --data-binary '{"fiyat":1250}'; done
send 'GraphQL' 'POST 68 0' /graphql -H 'Content-Type: application/json' --data-binary '{"query":"query($id: ID!){ urun(id:$id){ ad fiyat } }","vars":{}}   '
python3 -c 'import json; print(json.dumps({"liste":[{"ad":"ürün %d"%i,"fiyat":i} for i in range(25000)]}),end="")' > "$WORK/buyuk.json"
send '1 MB JSON' "POST $(stat -c %s "$WORK/buyuk.json") 0" / -H 'Content-Type: application/json' --data-binary "@$WORK/buyuk.json"
head -c 1500000 /dev/urandom > "$WORK/resim.jpg"; send 'dosya yükleme' 'POST 0 1500000' / -F "dosya=@$WORK/resim.jpg;type=image/jpeg"
send 'ikili PUT' 'PUT 1500000 0' /v1/dosya/5 -X PUT -H 'Content-Type: application/octet-stream' --data-binary "@$WORK/resim.jpg"
is '64 MB üstü geri çevrilir' 413 "$(head -c 70000000 /dev/zero | curl -s -o /dev/null -w '%{http_code}' -H 'Host: api.test' -H 'Expect: 100-continue' -T - "http://$IP/")"

echo '» WordPress'
new_domain wp.test; WP=$DOMAIN_ID
if install_wordpress "$WP" wp.test; then
  mode wp.test block; WJ="$WORK/wp.jar"
  site wp.test /wp-login.php -c "$WJ" >/dev/null
  is 'yönetici girişi' 302 "$(curl -s -o /dev/null -w '%{http_code}' -b "$WJ" -c "$WJ" -H 'Host: wp.test' --data-urlencode log=ciadmin --data-urlencode "pwd=$TEST_PASSWORD" -d 'testcookie=1&wp-submit=Log+In' "http://$IP/wp-login.php")"
  # WordPress çerezi alan adına yazılır; curl IP'ye bağlanırken aynı adı kullansın.
  wp() { curl -s -m 60 --resolve "wp.test:80:$IP" -b "$WJ" -c "$WJ" "$@"; }
  sed -i "s/$IP/wp.test/; s/#HttpOnly_$IP/#HttpOnly_wp.test/" "$WJ"
  NONCE="$(wp http://wp.test/wp-admin/admin-ajax.php?action=rest-nonce)"; [ "${#NONCE}" = 10 ] && pass 'oturum açık' || fail "oturum açık — $NONCE"
  CONTENT='<!-- wp:paragraph --><p>SELECT ürün <strong>FROM</strong> menü; <a href="https://ornek.test/?a=1&b=2">bağ</a></p><!-- /wp:paragraph --><!-- wp:html --><script>console.log("sayaç")</script><iframe src="https://ornek.test/embed"></iframe><!-- /wp:html -->'
  post() { wp -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' -w '\n%{http_code}' "$@" | tail -1; }
  SAVED="$(wp -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' -w '\n%{http_code}' --data-binary "$(jq -nc --arg c "$CONTENT" '{title:"Deneme",content:$c,status:"publish"}')" http://wp.test/index.php?rest_route=/wp/v2/posts)"
  is 'blok düzenleyici yazıyı kaydeder' 201 "${SAVED##*$'\n'}"; POST_ID="$(jq -r .id <<< "${SAVED%$'\n'*}")"
  is 'yazıyı günceller (PUT başlığıyla)' 200 "$(post -H 'X-HTTP-Method-Override: PUT' --data-binary "$(jq -nc --arg c "$CONTENT" '{content:$c}')" "http://wp.test/index.php?rest_route=/wp/v2/posts/$POST_ID")"
  printf '\x89PNG\r\n\x1a\n' > "$WORK/a.png"; head -c 300000 /dev/urandom >> "$WORK/a.png"
  hasnt 'ortam yükleme engellenmez' 403 "$(post -F "file=@$WORK/a.png;type=image/png" -H 'Content-Type:' http://wp.test/index.php?rest_route=/wp/v2/media)"
  is 'yönetim sayfaları açılır' '200 200 200' "$(for u in index.php plugins.php options-general.php; do wp -o /dev/null -w '%{http_code} ' "http://wp.test/wp-admin/$u"; done | xargs)"
  is 'yorum yazılır' 302 "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: wp.test' --data-urlencode 'comment=Teşekkürler, 5 > 3 & "güzel" yazı' -d 'author=Ali&email=ali@example.com&comment_post_ID=1&comment_parent=0' "http://$IP/wp-comments-post.php")"
  is 'WordPress aramasında saldırı engellenir' 403 "$(site_code wp.test '/?s=%27%20UNION%20SELECT%20user_pass%20FROM%20wp_users--%20-')"
  api GET $W; note "WordPress'te takılan istekler: $(json '[.events[]|select(.domain=="wp.test")|{path,rules:[.rules[].id]}]' | jq -c .)"
else note 'WordPress imajı indirilemedi; bu bölüm atlandı'; fi

echo '» WAF ile Apache/.htaccess, ACME ve ters proxy birlikte'
put_file "$P" public/.htaccess $'RewriteEngine On\nRewriteRule ^temiz/(.*)$ index.php?yol=$1 [L,QSA]\n'
api PUT "/api/domains/$P/web" '{"engine":"apache"}'; is 'WAF varken Apache kipine geçiş' 200 "$CODE"
mode api.test block; is 'Apache sitesinde WAF engelleme açıldı' 200 "$CODE"
is 'WAF + Apache temiz URL açık' 200 "$(site_code api.test /temiz/merhaba)"
is 'WAF + Apache saldırıyı engeller' 403 "$(site_code api.test "/temiz/merhaba$SQLI")"
px sh -c 'mkdir -p /var/www/vhosts/_acme/.well-known/acme-challenge && printf waf-acme-ok > /var/www/vhosts/_acme/.well-known/acme-challenge/waf-token'
is 'WAF engelleme açıkken ACME doğrulaması geçer' '200 waf-acme-ok' "$(site_code api.test /.well-known/acme-challenge/waf-token) $(site api.test /.well-known/acme-challenge/waf-token)"
new_domain vekilwaf.test; VW=$DOMAIN_ID
must PUT "/api/domains/$VW/runtime" '{"runtime_type":"proxy","proxy_port":8211}'; publish "$VW"
docker exec -d -u 1001 "$NAME" node -e 'require("http").createServer((q,r)=>r.end("vekilwaf-ok")).listen(8211,"0.0.0.0")'
until_ok 15 sh -c "curl -s -H 'Host: vekilwaf.test' http://$IP/ | grep -qx vekilwaf-ok"
mode vekilwaf.test block; is 'ters proxy sitesinde WAF engelleme açıldı' 200 "$CODE"
is 'WAF + ters proxy normal istek geçer' '200 vekilwaf-ok' "$(site_code vekilwaf.test /) $(site vekilwaf.test /)"
is 'WAF + ters proxy saldırıyı engeller' 403 "$(site_code vekilwaf.test "$SQLI")"

echo '» Hata siteleri kapatmaz'
px docker exec proxy-server sh -c 'cp /etc/nginx/waf/sites/a.test.conf /tmp/a; echo "bozuk" >> /etc/nginx/waf/main.conf'
mode b.test monitor; is 'bozuk kuralla değişiklik reddedilir' 409 "$CODE"
is 'siteler açık kalır' '200 200' "$(site_code a.test /) $(site_code b.test /)"
px docker rm -f proxy-server >/dev/null; docker restart -t 60 "$NAME" >/dev/null; until_ok 200 panel_ready || die 'panel açılmadı'
is 'Nginx yenilenince siteler açılır' '200 200' "$(site_code a.test /) $(site_code b.test /)"
back() { [[ "$(site_code a.test "$SQLI")" == 403 ]]; }
[ -z "${WAF_IMAGE_TAR:-}" ] || docker exec -i "$NAME" docker load < "$WAF_IMAGE_TAR" >/dev/null
ok 'WAF kendiliğinden geri gelir' until_ok 300 back

echo '» Kaldırma'
must DELETE "/api/domains/$B" '{"confirm":"b.test"}'; is 'silinen sitenin ayarı kalmaz' '' "$(px sh -c 'ls /var/lib/panel-state/waf/sites | grep "^b.test" || true')"
api POST $W/remove '{"password":"yanlis"}'; is 'yanlış parolayla kaldırılamaz' 403 "$CODE"
api POST $W/remove "{\"password\":\"$ADMIN_PASSWORD\"}"; is 'kaldırılır' 200 "$CODE"
is 'kaldırılınca inceleme durur, site açık' '200 200' "$(site_code a.test /) $(site_code a.test "$SQLI")"
