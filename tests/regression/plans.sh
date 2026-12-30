#!/usr/bin/env bash
# Hosting paketleri: sınırlar gerçek hesap, dosya ve veritabanı üzerinde sınanır.
source "$(dirname "$0")/lib.sh"
start_panel

plan() { # plan <ad> [değişen alanlar]
  jq -nc --arg n "$1" --argjson o "${2:-{\}}" '{name:$n,max_domains:null,disk_mb:null,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null} + $o'
}
new_domain bir.test; ONE=$DOMAIN_ID
new_domain iki.test; TWO=$DOMAIN_ID
new_domain uc.test; THREE=$DOMAIN_ID

echo '» Müşteri ve paket'
must POST /api/plans "$(plan Baslangic '{"max_domains":2,"disk_mb":20,"max_databases":1,"max_mail_accounts":2,"max_ftp_accounts":0,"max_cron_jobs":1}')"; PLAN="$(json .plan.id)"
api POST /api/plans "$(plan Baslangic)"; is 'aynı adda ikinci paket açılmıyor' 409 "$CODE"
api POST /api/plans "$(plan Bozuk '{"max_domains":-1}')"; is 'eksi sınır kabul edilmiyor' 400 "$CODE"
must POST /api/customers "{\"username\":\"paketli\",\"email\":\"paketli@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":$PLAN}"; CUSTOMER="$(json .id)"
api POST /api/customers "{\"username\":\"paketli\",\"email\":\"baska@example.com\",\"plan_id\":null}"; is 'aynı kullanıcı adı ikinci kez alınamıyor' 409 "$CODE"
api POST /api/customers "{\"username\":\"yanlis\",\"email\":\"yanlis@example.com\",\"plan_id\":9999}"; is 'olmayan paket seçilemiyor' 404 "$CODE"
must POST "/api/customers/$CUSTOMER/domains" "{\"domain_id\":$ONE}"
must POST "/api/customers/$CUSTOMER/domains" "{\"domain_id\":$TWO}"
api POST "/api/customers/$CUSTOMER/domains" "{\"domain_id\":$THREE}"; is 'domain sınırı uygulanıyor' 409 "$CODE"
CJ="$WORK/paketli.jar"; login "$CJ" paketli@example.com "$TEST_PASSWORD"; is 'müşteri giriş yapıyor' 200 "$CODE"
api_as "$CJ" GET /api/domains; is 'müşteri verilen domainleri görüyor' bir.test,iki.test "$(json '[.domains[].domain_name]|sort|join(",")')"

echo '» Sayılı haklar'
db() { printf '{"engine":"mysql","dbName":"%s","dbUser":"%s"}' "$1" "$1"; }
api_as "$CJ" POST "/api/domains/$ONE/databases" "$(db paketdb)"; is 'ilk veritabanı açılıyor' 201 "$CODE"
api_as "$CJ" POST "/api/domains/$TWO/databases" "$(db paketdb2)"; is 'sınır bütün domainlerde birlikte sayılıyor' 409 "$CODE"
has 'neden reddedildiği yazıyor' 'en çok 1 veritabanı' "$BODY"
api GET "/api/domains/$TWO/databases"; is 'reddedilen veritabanı oluşmadı' 0 "$(json '.databases|length')"
api_as "$CJ" POST "/api/domains/$ONE/ftp" '{"username":"paketftp"}'; is 'sıfır hak hiç açtırmıyor' 409 "$CODE"
for i in 1 2 3 4; do
  curl -s -o /dev/null -w '%{http_code}\n' -m 120 -b "$CJ" -H 'Content-Type: application/json' \
    -d "{\"localPart\":\"posta$i\",\"password\":\"$TEST_PASSWORD\"}" "http://$IP/api/domains/$ONE/mail" > "$WORK/mail$i" &
done
wait
is 'aynı anda gelen istekler sınırı birlikte aşamıyor' '2 201,2 409' "$(sort "$WORK"/mail? | uniq -c | awk '{print $1" "$2}' | paste -sd,)"
api POST "/api/domains/$ONE/mail" "{\"localPart\":\"yonetici\",\"password\":\"$TEST_PASSWORD\"}"; is 'yönetici sınırın üstünde açabiliyor' 201 "$CODE"
use_php "$ONE"
cron='{"name":"gorev","schedule":"0 3 * * *","command":"true","enabled":true}'
api_as "$CJ" POST "/api/domains/$ONE/cron" "$cron"; is 'ilk görev açılıyor' 201 "$CODE"
api_as "$CJ" POST "/api/domains/$ONE/cron" "$cron"; is 'görev sınırı uygulanıyor' 409 "$CODE"

echo '» Disk'
up() { request "$CJ" POST "/api/domains/$TWO/files/upload" -F path=public -F "file=@$1"; }
head -c 12M /dev/urandom > "$WORK/a.bin"; cp "$WORK/a.bin" "$WORK/b.bin"
up "$WORK/a.bin"; is 'sınırın altındaki dosya yükleniyor' 201 "$CODE"
up "$WORK/b.bin"; is 'sınırı aşan dosya reddediliyor' 409 "$CODE"
api_as "$CJ" GET "/api/domains/$TWO/files?path=public"; hasnt 'reddedilen dosya yazılmadı' b.bin "$BODY"
api_as "$CJ" DELETE "/api/domains/$TWO/files?path=public/a.bin"
up "$WORK/b.bin"; is 'yer açınca hemen yüklenebiliyor' 201 "$CODE"
api_as "$CJ" GET /api/account/plan
is 'müşteri paketini görüyor' Baslangic "$(json .plan.name)"
is 'kullanım doğru sayılıyor' '2 1 3 0 1' "$(json '.usage|"\(.domains) \(.databases) \(.mail) \(.ftp) \(.cron)"')"
is 'disk tam ölçüldü ve 12-20 MB arasında' true "$(json '.disk|.complete and .bytes>12e6 and .bytes<21e6')"
note "ölçülen disk: $(json .disk.bytes) bayt"

echo '» Yetki'
for request in 'GET /api/plans' 'GET /api/customers' 'GET /api/customers/disk' "PUT /api/customers/$CUSTOMER/plan {\"plan_id\":null}" "DELETE /api/customers/$CUSTOMER"; do
  read -r method path body <<<"$request"
  api_as "$CJ" "$method" "$path" ${body:+"$body"}; is "müşteriye kapalı: $method $path" 403 "$CODE"
done

echo '» Paket değişince'
must POST /api/plans "$(plan Buyuk)"; BIG="$(json .plan.id)"
must PUT "/api/customers/$CUSTOMER/plan" "{\"plan_id\":$BIG}"
api_as "$CJ" POST "/api/domains/$TWO/databases" "$(db paketdb2)"; is 'paket yükselince sınır kalkıyor' 201 "$CODE"
must PUT "/api/customers/$CUSTOMER/plan" "{\"plan_id\":$PLAN}"
api GET "/api/domains/$TWO/databases"; is 'paket küçülünce var olan silinmiyor' 1 "$(json '.databases|length')"
api DELETE "/api/plans/$PLAN"; is 'kullanılan paket silinemiyor' 409 "$CODE"
must DELETE "/api/plans/$BIG"

echo '» Panel adı ve logosu'
LOGO="$(python3 -c "
import base64,struct,zlib
c=lambda t,d: struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d))
print(base64.b64encode(b'\x89PNG\r\n\x1a\n'+c(b'IHDR',struct.pack('>IIBBBBB',1,1,8,2,0,0,0))+c(b'IDAT',zlib.compress(b'\0\0\x80\xff'))+c(b'IEND',b'')).decode())")"
request "$WORK/bos.jar" GET /api/branding; is 'kurulumdaki ad oturumsuz okunuyor' 'Deneme Paneli null' "$(json '"\(.name) \(.logo_url)"')"
api_as "$CJ" PUT /api/branding '{"name":"Ele Gecirildi"}'; is 'müşteri değiştiremiyor' 403 "$CODE"
api PUT /api/branding "{\"name\":null,\"logo\":\"$(printf '<svg onload="alert(1)"/>' | base64 -w0)\"}"; is 'SVG reddediliyor' 400 "$CODE"
api PUT /api/branding "{\"name\":null,\"favicon\":\"$(printf '<svg onload="alert(1)"/>' | base64 -w0)\"}"; is 'favicon SVG reddediliyor' 400 "$CODE"
api PUT /api/branding '{"name":"<b>ad</b>"}'; is 'addaki etiket reddediliyor' 400 "$CODE"
must PUT /api/branding "{\"name\":\"Ornek Hosting\",\"logo\":\"$LOGO\",\"logo_dark\":\"$LOGO\",\"favicon\":\"$LOGO\",\"login_logo\":\"$LOGO\"}"
is 'logo aynı içerik ve türle geliyor' "image/png $(base64 -d <<<"$LOGO" | sha256sum | cut -c1-64)" "$(curl -sS -m 20 -o "$WORK/logo" -w '%{content_type}' "http://$IP$(json .logo_url)") $(sha256sum "$WORK/logo" | cut -c1-64)"
is 'koyu logo, favicon ve giriş logosu dönüyor' 'true true true' "$(json '"\(.logo_dark_url!=null) \(.favicon_url!=null) \(.login_logo_url!=null)"')"
is 'koyu logo servis ediliyor' 200 "$(curl -sS -m 20 -o /dev/null -w '%{http_code}' "http://$IP$(json .logo_dark_url)")"
is 'favicon servis ediliyor' 200 "$(curl -sS -m 20 -o /dev/null -w '%{http_code}' "http://$IP$(json .favicon_url)")"
is 'giriş logosu servis ediliyor' 200 "$(curl -sS -m 20 -o /dev/null -w '%{http_code}' "http://$IP$(json .login_logo_url)")"
has 'giriş ekranı ve sekme yeni adı gösteriyor' '<title>Ornek Hosting</title>' "$(curl -sS -m 30 "http://$IP/login")"

echo '» Yedek'
must POST /api/customers "{\"username\":\"domainsiz\",\"email\":\"domainsiz@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":$PLAN}"
must POST /api/backups/panel
move_to_new_server
api GET /api/plans; is 'yeni sunucuda paket yok' 0 "$(json '.plans|length')"
must GET /api/backups/panel; must POST /api/backups/panel/restore "{\"name\":\"$(json '.backups[0].name')\"}"
api GET /api/plans; is 'paket sınırlarıyla geri geldi' 'Baslangic 2 20 1 2 0 1' "$(json '.plans[0]|"\(.name) \(.max_domains) \(.disk_mb) \(.max_databases) \(.max_mail_accounts) \(.max_ftp_accounts) \(.max_cron_jobs)"')"
request "$WORK/bos.jar" GET /api/branding; is 'panel adı ve logoları geri geldi' 'Ornek Hosting true true true true' "$(json '"\(.name) \(.logo_url!=null) \(.logo_dark_url!=null) \(.favicon_url!=null) \(.login_logo_url!=null)"')"
must PUT /api/branding '{"reset":true}'
request "$WORK/bos.jar" GET /api/branding; is 'varsayılan markaya dönünce kurulum adı korunur' 'Deneme Paneli false false false false' "$(json '"\(.name) \(.logo_url!=null) \(.logo_dark_url!=null) \(.favicon_url!=null) \(.login_logo_url!=null)"')"
api GET /api/customers; is 'müşteri paketiyle geri geldi' 'domainsiz true' "$(json '.customers|map("\(.username) \(.plan_id!=null)")|join(",")')"

echo '» Hesap silme'
CUSTOMER="$(json '.customers[0].id')"
new_domain dort.test
must POST "/api/customers/$CUSTOMER/domains" "{\"domain_id\":$DOMAIN_ID}"
api DELETE "/api/customers/$CUSTOMER/domains/$DOMAIN_ID"; is 'domain hesap silinmeden geri alınıyor' '200 1' "$CODE $(api GET /api/customers; json '.customers|length')"
must POST "/api/customers/$CUSTOMER/domains" "{\"domain_id\":$DOMAIN_ID}"
must DELETE "/api/customers/$CUSTOMER"
api GET /api/domains; is 'müşteri silinince domaini duruyor' dort.test "$(json '[.domains[].domain_name]|join(",")')"

echo '» Bayi ve yeni kotalar'
must POST /api/plans "$(plan BayiPaketi '{"max_domains":2,"traffic_gb":50,"max_apps":1,"max_memory_mb":512,"max_cpus":1.5,"max_customers":1}')"; RPLAN="$(json .plan.id)"
api GET /api/plans; is 'yeni kota alanları saklandı' '50 1 512 1.5 1' "$(json '.plans[]|select(.name=="BayiPaketi")|"\(.traffic_gb) \(.max_apps) \(.max_memory_mb) \(.max_cpus) \(.max_customers)"')"
must POST /api/customers "{\"username\":\"bayi1\",\"email\":\"bayi1@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":$RPLAN,\"role\":\"reseller\"}"; RESELLER="$(json .id)"
new_domain bayisite.test; BDOM=$DOMAIN_ID
must POST "/api/customers/$RESELLER/domains" "{\"domain_id\":$BDOM}"
RJ="$WORK/bayi1.jar"; login "$RJ" bayi1@example.com "$TEST_PASSWORD"; is 'bayi giriş yapıyor' 200 "$CODE"
api_as "$RJ" GET /api/plans; is 'bayi paket listesini salt okunur görüyor' 200 "$CODE"
api_as "$RJ" POST /api/plans "$(plan Yasak)"; is 'bayi paket açamıyor' 403 "$CODE"
api_as "$RJ" GET /api/server/health; is 'bayi sunucu sağlığına giremiyor' 403 "$CODE"
api_as "$RJ" POST /api/customers "{\"username\":\"bayimusteri\",\"email\":\"bayimusteri@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":null,\"role\":\"reseller\"}"; is 'bayi başka bayi açamıyor' 403 "$CODE"
must_r() { api_as "$RJ" "$@"; [[ "$CODE" == 2* ]] || { fail "bayi $1 $2: $CODE $BODY"; exit 1; }; }
must_r POST /api/customers "{\"username\":\"bm1\",\"email\":\"bm1@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":null}"; BM1="$(json .id)"
api_as "$RJ" POST /api/customers "{\"username\":\"bm2\",\"email\":\"bm2@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":null}"; is 'bayi müşteri sayısı sınırı uygulanıyor' 409 "$CODE"
must_r POST "/api/customers/$BM1/domains" "{\"domain_id\":$BDOM}"
api_as "$RJ" POST "/api/customers/$BM1/domains" "{\"domain_id\":$ONE}"; is 'bayi yöneticinin domainini devredemiyor' 409 "$CODE"
api_as "$RJ" GET /api/domains; is 'bayi yalnız kendi ve müşterisinin domainini görüyor' bayisite.test "$(json '[.domains[].domain_name]|join(",")')"
api_as "$RJ" GET /api/customers/traffic; is 'bayi trafik ölçümünü okuyabiliyor' 200 "$CODE"
must_r DELETE "/api/customers/$BM1"
api_as "$RJ" GET /api/domains; is 'bayi müşterisi silinince domain bayiye dönüyor' bayisite.test "$(json '[.domains[].domain_name]|join(",")')"
must DELETE "/api/customers/$RESELLER"
must DELETE "/api/plans/$RPLAN"
