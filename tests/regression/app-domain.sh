#!/usr/bin/env bash
# Alan adının uygulamaya geçişi ve geri dönüşü: uygulama ayrılınca site eski
# yayın ayarıyla açılmalı. Uygulama agent'ı sahtedir (tests/fixtures/stub-agent.mjs);
# gerçek Docker ile yayınlama apps-*-test.sh içindedir.
source "$(dirname "$0")/lib.sh"
start_panel

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
stub() {
  docker cp "$HERE/fixtures/stub-agent.mjs" "$NAME:/tmp/stub-agent.mjs" >/dev/null
  docker exec -d -u 0 "$NAME" node /tmp/stub-agent.mjs
  until_ok 20 px test -S /var/lib/panel-state/apps/agent.sock || die 'sahte agent açılmadı'
}
pg() { px su - "$PANEL_USER" -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -tAc \"$1\""; }
runtime() { must GET "/api/domains/$1/runtime"; json '.runtime | [.runtime_type, .php_version // "-", .proxy_port // "-"] | join(" ")'; }
conf() { px cat "/etc/nginx/conf.d/$1.conf"; }
preview() { must GET "/api/domains/$1/publish-preview"; }
new_app() { # new_app <ad> <domain id|null> [dal]: id'yi APP_ID'ye yazar, yayını bekler
  must POST /api/apps "$(jq -nc --arg n "$1" --argjson d "$2" --arg b "${3:-main}" '{name:$n,repo:"ornek/depo",branch:$b,domain_id:$d}')"
  APP_ID="$(json .id)"
  settled() { api GET "/api/apps/$APP_ID"; [[ "$(json '.releases[0].status')" =~ ^(live|failed)$ ]]; }
  until_ok 30 settled || die 'yayın bitmedi'
}
bind() { api PUT "/api/apps/$1/domain" "{\"domain_id\":$2${3:+,\"restore\":$3}}"; }
remove_app() { api DELETE "/api/apps/$1" "{\"confirm\":\"$2\"${3:+,\"restore\":$3}}"; }
stub

echo '» PHP → uygulama → PHP'
new_domain php.test; P=$DOMAIN_ID
put_file "$P" public/index.php '<?php echo "php-site ".trim(shell_exec("id -u"));'
use_php "$P"
before_site="$(site php.test)"; before_conf="$(conf php.test)"
is 'PHP sitesi kendi kullanıcısıyla açık' "php-site $((20000 + P))" "$before_site"
preview "$P"
is 'bağlamadan önce mevcut ayar gösteriliyor' 'php 8.4 true false' "$(json '.preview | [.previous.runtime_type, .previous.php_version, (.published|tostring), (.custom_vhost|tostring)] | join(" ")')"
new_app magaza "$P"; A=$APP_ID
is 'alan adı uygulamayı gösteriyor' uygulama:magaza "$(site php.test)"
preview "$P"
is 'dönülecek ayar kayıtlı' 'php 8.4 false' "$(json '.preview | [.previous.runtime_type, .previous.php_version, (.previous_unknown|tostring)] | join(" ")')"
bind "$A" null
is 'uygulama ayrıldı' 200 "$CODE"
is 'çalışma tipi PHP ye döndü' 'php 8.4 -' "$(runtime "$P")"
is 'PHP sitesi aynı kullanıcıyla yeniden açıldı' "$before_site" "$(site php.test)"
is 'Nginx dosyası öncekiyle birebir aynı' "$before_conf" "$(conf php.test)"
must GET "/api/domains/$P/isolation"; is 'PHP yalıtımı korundu' true "$(json .isolated)"

echo '» WordPress → uygulama → WordPress'
new_domain wp.test; W=$DOMAIN_ID
install_wordpress "$W" wp.test || die 'WordPress imajı indirilemedi'
has 'WordPress açık' ci-wordpress "$(site wp.test)"; before_conf="$(conf wp.test)"
bind "$A" "$W"; is 'alan adı uygulamayı gösteriyor' uygulama:magaza "$(site wp.test)"
bind "$A" null; is 'uygulama ayrıldı' 200 "$CODE"
has 'WordPress içeriğiyle geri döndü' ci-wordpress "$(site wp.test)"
is 'WordPress yönetim girişi açık' 200 "$(site_code wp.test /wp-login.php)"
is 'Nginx dosyası öncekiyle birebir aynı' "$before_conf" "$(conf wp.test)"

echo '» Vekil → uygulama → vekil, uygulama silinerek'
docker exec -d "$NAME" node -e 'require("http").createServer((q,r)=>r.end("vekil-site")).listen(8200)'
new_domain vekil.test; V=$DOMAIN_ID
must PUT "/api/domains/$V/runtime" '{"runtime_type":"proxy","proxy_port":8200}'; publish "$V"
until_ok 10 grep -q vekil-site <(site vekil.test)
is 'vekil site açık' vekil-site "$(site vekil.test)"
bind "$A" "$V"; is 'çalışan uygulama ikinci alan adına bağlandı' 'uygulama:magaza' "$(site vekil.test)"
remove_app "$A" magaza; is 'uygulama silindi' 200 "$CODE"
is 'vekil ayarı portuyla döndü' 'proxy - 8200' "$(runtime "$V")"
is 'vekil site yeniden açık' vekil-site "$(site vekil.test)"

echo '» Statik → uygulama → statik, alan adı değiştirilerek'
new_domain duz.test; S=$DOMAIN_ID; put_file "$S" public/index.html duz-site; publish "$S"
new_app gezgin "$S"; G=$APP_ID
is 'statik site uygulamaya geçti' uygulama:gezgin "$(site duz.test)"
bind "$G" "$P"
is 'uygulama PHP sitesine taşındı' uygulama:gezgin "$(site php.test)"
is 'bıraktığı statik site geri geldi' duz-site "$(site duz.test)"
is 'statik ayar geri yüklendi' 'static - -' "$(runtime "$S")"

echo '» Bağlantı sürerken yapılan bağımsız değişiklikler'
must POST "/api/domains/$P/isolation" '{"enabled":false}' 
bind "$G" null
is 'yalıtım bağlıyken kapatıldı; geri dönüş bunu ezmedi' false "$(must GET "/api/domains/$P/isolation"; json .isolated)"
has 'site ortak havuzla çalışıyor' "php-site $(px id -u "$PANEL_USER")" "$(site php.test)"
must POST "/api/domains/$P/isolation" '{"enabled":true}'

echo '» Elle düzenlenmiş Nginx ayarı ve özel yönlendirme'
px sed -i 's|^ *location / {|    location = /eski-adres { return 301 /yeni-adres; }\n&|' /etc/nginx/conf.d/duz.test.conf
px docker exec proxy-server nginx -s reload; sleep 1
is 'özel yönlendirme çalışıyor' 301 "$(site_code duz.test /eski-adres)"
custom="$(conf duz.test)"
preview "$S"; is 'elle düzenleme fark edildi' true "$(json .preview.custom_vhost)"
bind "$G" "$S"; is 'uygulama bağlandı' uygulama:gezgin "$(site duz.test)"
recreate_panel; stub; login "$JAR" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
preview "$S"; is 'panel yeniden kurulunca önceki ayar duruyor' 'static true' "$(json '.preview | [.previous.runtime_type, (.custom_vhost|tostring)] | join(" ")')"
bind "$G" null
is 'elle düzenlenmiş ayar geri kondu' "$custom" "$(conf duz.test)"
is 'özel yönlendirme yeniden çalışıyor' 301 "$(site_code duz.test /eski-adres)"

echo '» SSL'
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj '/CN=CI Kok' -keyout "$WORK/ca.key" -out "$WORK/ca.crt" 2>/dev/null
certify() {
  must POST "/api/domains/$1/ssl/csr" "{\"commonName\":\"$2\",\"sans\":[\"www.$2\"],\"organization\":\"CI\",\"country\":\"TR\"}"
  json .csr > "$WORK/x.csr"
  openssl x509 -req -in "$WORK/x.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial -days 20 -copy_extensions copy -out "$WORK/x.crt" 2>/dev/null
  must POST "/api/domains/$1/ssl/custom" "$(jq -nc --rawfile c "$WORK/x.crt" '{certificate:$c}')"
}
docker cp "$WORK/ca.crt" "$NAME:/usr/local/share/ca-certificates/ci-kok.crt" >/dev/null; px update-ca-certificates >/dev/null 2>&1
https() { curl -sS -m 20 --cacert "$WORK/ca.crt" --resolve "$1:443:$IP" "https://$1/" 2>&1; }
certify "$P" php.test
has 'PHP sitesi https ile açık' php-site "$(https php.test)"
new_app gorsel null; R=$APP_ID; bind "$R" "$P"
is 'uygulama aynı sertifikayla açık' uygulama:gorsel "$(https php.test)"
bind "$R" null
has 'ayrılınca https korunuyor' php-site "$(https php.test)"
# Sertifika uygulama bağlıyken alınırsa geri dönüşte kaybolmamalı.
bind "$R" "$S"; certify "$S" duz.test; bind "$R" null
is 'bağlıyken alınan sertifika geri dönüşte duruyor' duz-site "$(https duz.test)"

echo '» Başarısızlıkta tutarlılık'
new_app kirik "$S" bozuk; K=$APP_ID
is 'başarısız yayın siteye dokunmadı' duz-site "$(https duz.test)"
is 'başarısız yayında ayar değişmedi' 'static - -' "$(runtime "$S")"
state() { pg "SELECT runtime_type, php_version, proxy_port, previous_runtime IS NULL FROM domains WHERE id = $P"; pg "SELECT domain_id FROM apps WHERE id = $R"; conf php.test; }
before="$(state)"
# Başka bir dosyadaki hata Nginx'in bütün ayarını reddetmesine yol açar.
px sh -c 'echo "bozuk ayar;" > /etc/nginx/conf.d/aa-bozuk.conf'
bind "$R" "$P"; is 'Nginx reddedince bağlama başarısız' 500 "$CODE"
is 'veritabanı ve Nginx eski hâlinde' "$before" "$(state)"
px rm /etc/nginx/conf.d/aa-bozuk.conf
# Ayar geçerli ama Nginx yeniden yüklenemiyor.
px sh -c 'cp /opt/panel-template/ops/scripts/nginx-reload.sh /tmp/yukle.sh; printf "#!/bin/sh\nexit 1\n" > /opt/panel-template/ops/scripts/nginx-reload.sh'
bind "$R" "$P"; is 'yeniden yükleme başarısızsa bağlama da başarısız' 500 "$CODE"
is 'yüklenemeyen ayar geri alındı' "$before" "$(state)"
px sh -c 'cat /tmp/yukle.sh > /opt/panel-template/ops/scripts/nginx-reload.sh'
has 'site açık kaldı' php-site "$(https php.test)"
bind "$R" "$P"; bound="$(state)"
px sh -c 'echo "bozuk ayar;" > /etc/nginx/conf.d/aa-bozuk.conf'
bind "$R" null; is 'Nginx reddedince ayırma başarısız' 500 "$CODE"
is 'uygulama bağlı kaldı' "$bound" "$(state)"
px rm /etc/nginx/conf.d/aa-bozuk.conf
px touch /tmp/agent-silemez
remove_app "$R" gorsel; is 'agent silemeyince silme başarısız' 500 "$CODE"
is 'alan adı uygulamaya geri verildi' uygulama:gorsel "$(https php.test)"
px rm /tmp/agent-silemez
must POST "/api/domains/$P/publish/pause"
bind "$R" null; is 'durdurulmuş sitede ayırma reddediliyor' 409 "$CODE"
must POST "/api/domains/$P/publish/resume"

echo '» v2.0.0 dan kalan, önceki ayarı bilinmeyen bağlantı'
pg "UPDATE domains SET previous_runtime = NULL WHERE id = $P" >/dev/null
preview "$P"
is 'önceki ayar bilinmiyor diye gösteriliyor' 'true null' "$(json '.preview | [(.previous_unknown|tostring), (.previous|tostring)] | join(" ")')"
is 'Nginx kopyasındaki ayar öneriliyor' php "$(json .preview.suggestion.runtime_type)"
bind "$R" null; is 'seçim olmadan ayrılmıyor' '409 previous_unknown' "$CODE $(json .code)"
is 'seçim beklenirken uygulama yayında' uygulama:gorsel "$(https php.test)"
remove_app "$R" gorsel; is 'seçim olmadan silinmiyor' '409 previous_unknown' "$CODE $(json .code)"
bind "$R" null '{"runtime_type":"php"}'; is 'eksik seçim reddediliyor' 400 "$CODE"
bind "$R" null '{"runtime_type":"php","php_version":"8.4"}'
has 'seçilen ayarla PHP sitesi açıldı' php-site "$(https php.test)"
