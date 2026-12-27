#!/usr/bin/env bash
# Yetkiler: yönetici/müşteri ayrımı ve müşterilerin birbirinden yalıtılması.
source "$(dirname "$0")/lib.sh"
start_panel

customer() { # customer <domain id> <ad>
  must POST "/api/domains/$1/customer-account" "{\"username\":\"$2\",\"email\":\"$2@example.com\",\"password\":\"$TEST_PASSWORD\"}"
  login "$WORK/$2.jar" "$2@example.com" "$TEST_PASSWORD"; [[ "$CODE" == 200 ]] || die "$2 girişi: $CODE $BODY"
}
new_domain bir.test; ONE=$DOMAIN_ID
new_domain iki.test; TWO=$DOMAIN_ID
put_file "$TWO" public/gizli.txt iki-gizli
must POST "/api/domains/$TWO/mail" "{\"localPart\":\"posta\",\"password\":\"$TEST_PASSWORD\"}"
must POST "/api/domains/$TWO/ftp" "{\"username\":\"ikiftp\",\"password\":\"$TEST_PASSWORD\"}"
must POST "/api/domains/$TWO/databases" '{"engine":"mysql","dbName":"ikidb","dbUser":"ikidb"}'
customer "$ONE" birmusteri
customer "$TWO" ikimusteri
CJ="$WORK/birmusteri.jar"

echo '» Müşteri kendi alanında'
api_as "$CJ" GET /api/domains
is 'müşteri yalnız kendi domainini görüyor' bir.test "$(json '[.domains[].domain_name]|join(",")')"
api_as "$CJ" POST "/api/domains/$ONE/files" '{"path":"public/index.html","content":"bir-site"}'; is 'müşteri dosya oluşturabiliyor' 201 "$CODE"
api_as "$CJ" POST "/api/domains/$ONE/nginx-config"; is 'müşteri sitesini yayınlayabiliyor' true "$(json .applied)"
is 'müşterinin sitesi açık' bir-site "$(site bir.test)"

echo '» Başka müşterinin verisi'
denied=0
while read -r method path body; do
  api_as "$CJ" "$method" "/api/domains/$TWO$path" ${body:+"$body"}
  [[ "$CODE" == 40[34] ]] || { denied=1; fail "başka müşteriye $method $path — $CODE"; }
done <<'LIST'
GET /files?path=
GET /files/read?path=public/gizli.txt
GET /files/download?path=public/gizli.txt
PUT /files {"path":"public/gizli.txt","content":"x"}
DELETE /files?path=public/gizli.txt
GET /ftp
POST /ftp {"username":"sizma"}
GET /mail
POST /mail {"localPart":"sizma"}
GET /databases
POST /databases {"engine":"mysql","dbName":"sizma","dbUser":"sizma"}
GET /dns
POST /dns {"record_type":"A","name":"x.iki.test","content":"203.0.113.9"}
GET /ssl
GET /backups
POST /backups
GET /runtime
PUT /runtime {"runtime_type":"static"}
POST /nginx-config
POST /publish/pause
LIST
(( denied )) || pass 'başka müşterinin 20 ucunun tamamı kapalı'
is 'başka müşterinin dosyası değişmedi' iki-gizli "$(px cat /var/www/vhosts/iki.test/public/gizli.txt)"

echo '» Yönetici işlemleri müşteriye kapalı'
while read -r what method path body; do
  api_as "$CJ" "$method" "$path" ${body:+"$body"}
  is "müşteriye kapalı: ${what//_/ }" 403 "$CODE"
done <<LIST
domain_açma POST /api/domains {"domain_name":"yeni.test"}
domain_silme DELETE /api/domains/$ONE {"confirm":"bir.test"}
müşteri_hesabı_açma POST /api/domains/$ONE/customer-account {"username":"abc","email":"a@example.com"}
yedekten_geri_yükleme POST /api/domains/$ONE/backups/restore {"name":"x","confirm_domain":"bir.test"}
yedek_zamanlaması GET /api/backups/schedule
panel_güncellemesi GET /api/server/update
panelin_iç_portu PUT /api/domains/$ONE/runtime {"runtime_type":"proxy","proxy_port":3001}
sunucu_sağlığı GET /api/server/health
izleme_listesi GET /api/metrics/uptime
LIST
api GET /api/server/health; is 'sunucu sağlığı yöneticiye açık' 200 "$CODE"

echo '» Oturum'
api_as "$WORK/bos.jar" GET /api/domains; is 'oturumsuz erişim kapalı' 401 "$CODE"
login "$WORK/bos.jar" admin@example.com yanlis-parola; is 'yanlış parola reddediliyor' 401 "$CODE"
api_as "$WORK/bos.jar" POST /api/auth/register '{"username":"disardan","email":"d@example.com","password":"uzun-bir-parola"}'
[[ "$CODE" == 40[34] ]] && pass 'dışarıdan kayıt kapalı' || fail "dışarıdan kayıt kapalı — $CODE"
api_as "$CJ" POST /api/auth/logout
api_as "$CJ" GET /api/domains; is 'çıkış oturumu gerçekten kapatıyor' 401 "$CODE"

echo '» Deneme sınırı'
attacker() { docker run --rm --network "$NET" --ip 172.30.0.66 --entrypoint sh "$IMAGE" -c "$1"; }
last="$(attacker "for i in \$(seq 1 25); do curl -s -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' -H \"X-Forwarded-For: 198.51.100.\$i\" -H \"X-Real-IP: 198.51.100.\$i\" -d \"{\\\"email\\\":\\\"k\$i@example.com\\\",\\\"password\\\":\\\"x\\\"}\" http://$IP/api/auth/login; done" | tail -1)"
is 'aynı adresten parola denemesi durduruluyor (sahte başlıkla da)' 429 "$last"
login "$WORK/ikimusteri.jar" ikimusteri@example.com "$TEST_PASSWORD"
is 'başka adresteki kullanıcı bundan etkilenmiyor' 200 "$CODE"

echo '» Cloudflare arkasında gerçek adres'
edge() { px /opt/panel-template/ops/scripts/cloudflare-edge.sh "$@"; }
# burst <gizli> <adres kalıbı> <ad>: 25 giriş dener, son yanıtın kodunu yazar
burst() {
  attacker "for i in \$(seq 1 25); do curl -s -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' -H 'X-Studio-Edge: $1' -H \"CF-Connecting-IP: $2\" -d \"{\\\"email\\\":\\\"$3\$i@example.com\\\",\\\"password\\\":\\\"x\\\"}\" http://$IP/api/auth/login; done" | tail -1
}
panel_conf() { px cat /etc/nginx/conf.d/studio-panel.conf; }
before="$(panel_conf)"
is 'başlangıçta kapalı' kapalı "$(edge status)"
px sh -c 'echo bozuk > /etc/nginx/conf.d/zz-bozuk.conf'
if edge on >/dev/null 2>&1; then fail 'Nginx reddederse açılmıyor'; else pass 'Nginx reddederse açılmıyor'; fi
px rm -f /etc/nginx/conf.d/zz-bozuk.conf
is 'reddedilen ayar geri alındı' "$before" "$(panel_conf)"
is 'reddedilince kapalı kaldı' kapalı "$(edge status)"
secret="$(edge on | sed -n 's/^ *X-Studio-Edge: //p')"
[[ "$secret" =~ ^[0-9a-f]{32}$ ]] && pass 'gizli başlık üretildi' || fail "gizli başlık üretildi — $secret"
is 'açık görünüyor' açık "$(edge status)"
is 'gizli değer olmadan bildirilen adrese güvenilmiyor' 429 "$(burst yanlis '203.0.113.$i' yanlis)"
is 'Cloudflare üzerinden gelen ziyaretçiler ayrı sayılıyor' 401 "$(burst "$secret" '203.0.113.$i' ayri)"
is 'aynı ziyaretçi durduruluyor' 429 "$(burst "$secret" 198.51.100.7 ayni)"
is 'aynı IPv6 bloğu tek ziyaretçi sayılıyor' 429 "$(burst "$secret" '2001:db8:1:2::$i' blok)"
is 'gizli başlık dosyasını yalnız root okuyor' 600 "$(px stat -c %a /etc/nginx/conf.d/00-panel-edge.conf)"
docker restart -t 60 "$NAME" >/dev/null; until_ok 240 curl -fsS "http://$IP/api/health" || die 'yeniden başlatmadan sonra açılmadı'
is 'yeniden başlatınca da kapalı kalıyor' 600 "$(px stat -c %a /etc/nginx/conf.d/00-panel-edge.conf)"
is 'yeniden başlatınca ayar sürüyor' açık "$(edge status)"
ok 'kapatılabiliyor' edge off
is 'kapatınca ayar eski hâline döndü' "$before" "$(panel_conf)"
