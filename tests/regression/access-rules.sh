#!/usr/bin/env bash
# IP ve ülke bazlı erişim: site, panel girişi, sertifika doğrulaması, Cloudflare arkası, silme.
# Uydurma ülke verisi kullanılır; ziyaretçiler yardımcı konteynerden farklı adreslerle gelir.
source "$(dirname "$0")/lib.sh"
start_panel
C=/opt/panel-template/ops/scripts/access-ctl.py
A=/api/security/access TR=198.51.100.5 DE=203.0.113.5 CF=173.245.48.9
docker run -d --init --name "$NAME-ns1" --cap-add NET_ADMIN --network "$NET" --ip "$LAN.21" --entrypoint sleep "$IMAGE" infinity >/dev/null
for ip in $TR $DE $CF; do docker exec "$NAME-ns1" ip addr add "$ip/32" dev eth0; px ip route add "$ip" via "$LAN.21"; done
from() { docker exec "$NAME-ns1" curl -s -m 10 -o /dev/null -w '%{http_code}' --interface "$1" -H "Host: $2" "${@:4}" "http://$IP$3"; } # from <adres> <site> <yol> [curl]
geo_file() { python3 - "$1" <<'PY'
import gzip, ipaddress, sys
rows = [f"{ipaddress.ip_address(16777216 + i * 256)},{ipaddress.ip_address(16777216 + i * 256 + 255)},US" for i in range(1500)]
rows += [f"198.51.100.0,198.51.100.255,{sys.argv[1]}", "203.0.113.0,203.0.113.255,DE", "2001:db8:1::,2001:db8:1:ffff:ffff:ffff:ffff:ffff,TR"]
rows += [f"2a00:{i:x}::,2a00:{i:x}:ffff:ffff:ffff:ffff:ffff:ffff,US" for i in range(1500)]
sys.stdout.buffer.write(gzip.compress("\n".join(rows).encode()))
PY
}
policy() { jq -nc --arg c "$1" --arg k "$2" --arg a "${3:-}" --arg d "${4:-}" '{countries:$c,codes:($k|split(" ")),allow:($a|split(" ")),deny:($d|split(" "))}'; }
site_rule() { api POST $A/site "{\"domain\":\"$1\",\"policy\":$2}"; }

new_domain kural.test; D=$DOMAIN_ID; put_file "$D" public/index.html merhaba; publish "$D"
new_domain serbest.test; put_file "$DOMAIN_ID" public/index.html merhaba; publish "$DOMAIN_ID"

echo '» Ülke verisi'
api GET $A; is 'başta veri ve kural yok' 'null null 0' "$(json '"\(.geo) \(.panel) \([.sites[]|select(.policy)]|length)"')"
site_rule kural.test "$(policy only TR)"; is 'veri yokken ülke seçilemez' 409 "$CODE"
echo bozuk | docker exec -i "$NAME" $C import >/dev/null 2>&1 && fail 'bozuk dosya yüklendi' || pass 'bozuk dosya reddedilir'
geo_file TR | docker exec -i "$NAME" $C import >/dev/null; is 'adresin ülkesi bulunur' '{"198.51.100.5":"TR","203.0.113.5":"DE","2001:db8:1::9":"TR","9.9.9.9":""}' "$(px $C countries $TR $DE 2001:db8:1::9 9.9.9.9 | jq -c .)"

echo '» Site'
is 'kuralsız site herkese açık' '200 200' "$(from $TR kural.test /) $(from $DE kural.test /)"
site_rule kural.test "$(policy only TR)"; is 'kural kaydedilir' 200 "$CODE"
is 'yalnız seçilen ülke girer' '200 403' "$(from $TR kural.test /) $(from $DE kural.test /)"
is 'diğer site etkilenmez' 200 "$(from $DE serbest.test /)"
px sh -c 'mkdir -p /var/www/vhosts/_acme/.well-known/acme-challenge; echo ok > /var/www/vhosts/_acme/.well-known/acme-challenge/deneme'
is 'sertifika doğrulaması her yerden açık' 200 "$(from $DE kural.test /.well-known/acme-challenge/deneme)"
is 'doğrulama yolu üzerinden siteye girilemez' 403 "$(from $DE kural.test /.well-known/acme-challenge/../../index.html --path-as-is)"
is 'uydurma X-Forwarded-For işe yaramaz' 403 "$(from $DE kural.test / -H "X-Forwarded-For: $TR")"
is 'Cloudflare arkasındaki ziyaretçinin kendi adresine bakılır' '200 403' "$(from $CF kural.test / -H "X-Forwarded-For: $TR") $(from $CF kural.test / -H "X-Forwarded-For: $TR, $DE")"
api GET $A/stats; is 'geri çevrilenler sayılır' 'DE' "$(json '.top[]|select(.ip=="203.0.113.5").country')"
hasnt 'giren ziyaretçi sayılmaz' "\"$TR\"" "$(json '.top')"
site_rule kural.test "$(policy only TR "$DE" "$TR")"; is 'yazılı adres ülkeden önce gelir' '403 200' "$(from $TR kural.test /) $(from $DE kural.test /)"
site_rule kural.test "$(policy only TR 198.51.100.0/24 "$TR")"; is 'dar aralık geniş aralıktan önce gelir' 403 "$(from $TR kural.test /)"
site_rule kural.test "$(policy except DE)"; is 'seçilen ülke dışında herkes girer' '200 403' "$(from $TR kural.test /) $(from $DE kural.test /)"
for ip in $TR $DE 9.9.9.9; do api POST $A/test "{\"policy\":$(policy except DE),\"ip\":\"$ip\"}"; printf '%s ' "$(json .allowed)"; done > "$WORK/deneme"; is 'deneme düğmesi Nginx ile aynı kararı verir' 'true false true ' "$(cat "$WORK/deneme")"
geo_file DE | docker exec -i "$NAME" $C import >/dev/null; is 'veri yenilenince kural da yenilenir' 403 "$(from $TR kural.test /)"; geo_file TR | docker exec -i "$NAME" $C import >/dev/null
publish "$D"; is 'yeniden yayınlanınca kural kalır' 403 "$(from $DE kural.test /)"
px sed -i '/conf.d\/access/d' /etc/nginx/conf.d/serbest.test.conf; site_rule serbest.test "$(policy any '' '' "$DE")"; is 'eski sürümde yayınlanmış siteye de uygulanır' '200 403' "$(from $TR serbest.test /) $(from $DE serbest.test /)"

echo '» Geçersiz kurallar'
for bad in "$(policy only '')" "$(policy except '')" "$(policy any '')" "$(policy only TR 300.1.1.1)" "$(policy only TR "$DE" "$DE")" "$(policy only TR '1.2.3.4;}')"; do site_rule kural.test "$bad"; [[ "$CODE" == 4* ]] || fail "kabul edildi: $bad"; done; pass 'boş, çelişkili ve bozuk kurallar reddedilir'
is 'reddedilen kural eskisini bozmaz' '200 403' "$(from $TR kural.test /) $(from $DE kural.test /)"
site_rule yok.test "$(policy any '' '' "$DE")"; is 'yayında olmayan alan adı' 409 "$CODE"

echo '» Panel girişi'
panel_rule() { api POST $A/panel "{\"policy\":$1,\"password\":\"${2:-$ADMIN_PASSWORD}\"}"; }
enter() { docker exec "$NAME-ns1" curl -s -m 10 -w '%{http_code}' --interface "$1" -H 'Content-Type: application/json' -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"${2:-$ADMIN_PASSWORD}\"}" "http://$IP/api/auth/login"; }
panel_rule "$(policy only TR)"; is 'yönetici kendini dışarıda bırakamaz' 409 "$CODE"
panel_rule "$(policy only TR "$LAN.0/24")" yanlis; is 'parola ister' 403 "$CODE"
panel_rule "$(policy only TR "$LAN.0/24")"; is 'kural kaydedilir' 200 "$CODE"
has 'izinli ülkeden girilir' 200 "$(enter $TR)"; has 'başka ülkeden girilemez' 'giriş kapalı' "$(enter $DE)"
has 'yanlış parolada kuraldan söz edilmez' 'parola hatalı' "$(enter $DE yanlis)"
api GET "/api/audit?kind=auth"; has 'geri çevrilen giriş geçmişe yazılır' 'izin verilmeyen adresten' "$BODY"
px $C panel-off >/dev/null; has 'sunucudaki komut kuralı kaldırır' 200 "$(enter $DE)"

echo '» Yetki ve silme'
must POST "/api/domains/$D/customer-account" "{\"username\":\"ayse\",\"email\":\"ayse@example.com\",\"password\":\"$TEST_PASSWORD\"}"; M="$WORK/m.jar"; login "$M" ayse@example.com "$TEST_PASSWORD"
api_as "$M" GET $A; is 'müşteri kuralları okuyamaz' 403 "$CODE"; api_as "$M" POST $A/site '{"domain":"kural.test","policy":null}'; is 'müşteri kural değiştiremez' 403 "$CODE"
site_rule kural.test null; is 'kural kaldırılır' 200 "$(from $DE kural.test /)"
site_rule kural.test "$(policy only TR)"; must DELETE "/api/domains/$D" '{"confirm":"kural.test"}'
is 'silinen alan adının kuralı kalmaz' '{"serbest.test"}' "{$(px $C status | jq -c '.sites|keys[]')}"
is 'Nginx ayarı geçerli' 0 "$(px docker exec proxy-server nginx -t >/dev/null 2>&1; echo $?)"
