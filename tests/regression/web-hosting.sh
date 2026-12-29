#!/usr/bin/env bash
# Çoklu PHP, PHP ayarları ve eklentileri, Apache/.htaccess, ek adlar, alt alan adları,
# yönlendirmeler ve hata sayfaları: hepsi dışarıdan gerçek HTTP ile ölçülür.
source "$(dirname "$0")/lib.sh"
start_panel

INFO='<?php echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION."|".ini_get("memory_limit")."|".ini_get("upload_max_filesize")."|".($_SERVER["HTTPS"]??"")."|".$_SERVER["REQUEST_URI"]."|".$_SERVER["REMOTE_ADDR"];'
php_site() { new_domain "$1"; put_file "$DOMAIN_ID" public/index.php "$INFO"; api DELETE "/api/domains/$DOMAIN_ID/files?path=public/index.html"; use_php "$DOMAIN_ID"; }
# Var olan dosyayı da yazar.
write() { api PUT "/api/domains/$1/files" "$(jq -nc --arg p "$2" --arg c "$3" '{path:$p,content:$c}')"; [[ "$CODE" == 2* ]] || put_file "$@"; }
web() { api PUT "/api/domains/$1/web" "$2"; }

php_site a.test; A=$DOMAIN_ID
php_site b.test; B=$DOMAIN_ID
is 'yeni PHP sitesi varsayılan 8.4 ile açıldı' 8.4 "$(site a.test | cut -d'|' -f1)"

# --- Aynı anda iki sürüm ---
web "$A" '{"php_version":"8.5"}'; is 'site 8.5 sürümüne geçti' 200 "$CODE"
web "$B" '{"php_version":"8.3"}'; is 'komşu site 8.3 sürümüne geçti' 200 "$CODE"
both() { for _ in $(seq 1 30); do site a.test | cut -d'|' -f1; done > "$WORK/a" & for _ in $(seq 1 30); do site b.test | cut -d'|' -f1; done > "$WORK/b"; wait; echo "$(sort -u "$WORK/a" | tr '\n' ' ')/ $(sort -u "$WORK/b" | tr '\n' ' ')"; }
is 'iki alan adı aynı anda iki ayrı PHP sürümüyle yanıt verdi' '8.5 / 8.3 ' "$(both)"
api GET "/api/domains/$A/php/actual"; has 'gerçek sürüm havuzun içinden okundu' 8.5. "$(json .version)"
is 'havuz sitenin kendi kullanıcısıyla çalışıyor' "$((20000 + A))" "$(json .user)"
is 'eski sürümün havuzu kapandı' '' "$(px sh -c "ls /etc/php84/php-fpm.d/site-$((20000 + A)).conf 2>/dev/null")"
api PUT "/api/domains/$A/runtime" '{"runtime_type":"php","php_version":"8.2"}'; is 'kurulu olmayan sürüm reddedildi' 400 "$CODE"
is 'ret siteyi değiştirmedi' 8.5 "$(site a.test | cut -d'|' -f1)"
publish "$A"; is 'yeniden yayınlamak sürümü değiştirmedi' 8.5 "$(site a.test | cut -d'|' -f1)"

# --- PHP ayarları ---
web "$A" '{"php":{"memory_mb":256,"upload_mb":100,"post_mb":110,"max_execution_time":90,"opcache":true,"timezone":"Europe/Istanbul","workers":6}}'
is 'PHP ayarları kaydedildi' 200 "$CODE"
is 'ayarlar gerçek istekte geçerli' '256M|100M' "$(site a.test | cut -d'|' -f2,3)"
is 'komşunun ayarı değişmedi' '128M|64M' "$(site b.test | cut -d'|' -f2,3)"
api GET "/api/domains/$A/php/actual"; is 'OPcache ve saat dilimi havuzda etkin' '1 Europe/Istanbul' "$(json '.values|.["opcache.enable"]+" "+.["date.timezone"]')"
web "$A" '{"php":{"upload_mb":500,"post_mb":100,"memory_mb":256}}'; is 'tutarsız sınırlar reddedildi' 400 "$CODE"; has 'neden anlaşılır yazıldı' 'küçük olamaz' "$BODY"
head -c 80000000 /dev/zero > "$WORK/buyuk"; is '64 MB üstü gönderim artık Nginx sınırına takılmıyor' 200 "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: a.test' -H 'Expect:' -F "f=@$WORK/buyuk" "http://$IP/")"
px sh -c "printf 'version=85\nphp_admin_value[open_basedir] = /\n' | /opt/panel-template/ops/scripts/site-user.sh php-set a.test" >/dev/null 2>&1 && fail 'tehlikeli havuz satırı kabul edildi' || pass 'betik listede olmayan havuz satırını reddetti'
# Siteyi bozan sürüm geçişi geri alınır.
write "$B" public/index.php '<?php if (PHP_VERSION_ID >= 80500) { http_response_code(500); exit; } echo "calisiyor ".PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;'
web "$B" '{"php_version":"8.5"}'; is 'siteyi bozan sürüm geçişi reddedildi' 409 "$CODE"; has 'geri alındığı bildirildi' 'geri alındı' "$BODY"
is 'site eski sürümüyle çalışmayı sürdürdü' 'calisiyor 8.3' "$(site b.test)"
api GET "/api/domains/$B/web"; is 'kayıt da eski sürümde' '8.3 8.3' "$(json '.php.recorded+" "+.php.actual')"

# --- Eklentiler ve sürüm koruması ---
api GET /api/php; is 'üç sürüm listelendi' '8.3 8.4 8.5' "$(json '[.versions[].name]|join(" ")')"
is 'sürümü kullanan site gösterildi' a.test "$(json '.versions[]|select(.id=="85").sites|join(",")')"
api PUT /api/php/8.5 '{"enabled":false}'; is 'kullanılan sürüm kapatılamadı' 409 "$CODE"
api PUT /api/php/8.5/extensions/mysqli '{"enabled":false}'; is 'zorunlu eklenti kapatılamadı' 409 "$CODE"
api PUT /api/php/8.5/extensions/soap '{"enabled":false}'; is 'eklenti kapatıldı' 200 "$CODE"
api GET "/api/domains/$A/php/actual"; is 'kapatılan eklenti havuzdan kalktı' false "$(json '.extensions|index("soap")!=null')"
api PUT /api/php/8.5/extensions/xmlreader '{"enabled":true}'
api PUT /api/php/8.5/extensions/igbinary '{"enabled":false}'; is 'başka eklentinin gereği kapatılamadı' 409 "$CODE"; has 'bağlı eklenti adıyla söylendi' redis "$BODY"
api PUT /api/php/8.5/extensions/bz2 '{"enabled":true}'
if [[ "$CODE" == 200 ]]; then api GET "/api/domains/$A/php/actual"; is 'yeni eklenti kuruldu ve havuzda' true "$(json '.extensions|index("bz2")!=null')"
else note "eklenti kurulumu denenemedi (paket deposuna erişim yok): $BODY"; fi

# --- Apache ve .htaccess ---
write "$A" public/.htaccess $'RewriteEngine On\nRewriteRule ^temiz/(.*)$ index.php?yol=$1 [L,QSA]\nHeader set X-Htaccess calisti'
hasnt 'Nginx kipinde .htaccess başlığı yok' X-Htaccess "$(site a.test / -I)"
web "$A" '{"engine":"apache"}'; is 'site Apache kipine geçti' 200 "$CODE"
has '.htaccess başlığı uygulandı' 'X-Htaccess: calisti' "$(site a.test / -I)"
has '.htaccess yeniden yazma kuralı çalıştı' '/temiz/abc?x=1' "$(site a.test '/temiz/abc?x=1')"
is 'Apache sitenin PHP sürümünü ve ayarını kullanıyor' '8.5|256M' "$(site a.test | cut -d'|' -f1,2)"
is 'PHP ziyaretçinin gerçek adresini görüyor' "$LAN" "$(site a.test | cut -d'|' -f6 | sed 's/\.[0-9]*$//')"
is '.htaccess dosyası okunamıyor' 403 "$(site_code a.test /.htaccess)"
port=$((40000 + A)); is 'Apache doğrudan bağlantıyı reddediyor' 403 "$(px curl -s -o /dev/null -w '%{http_code}' "http://172.19.0.1:$port/")"
is 'Apache sitenin kullanıcısıyla çalışıyor' "$((20000 + A))" "$(px sh -c "awk '/^Uid:/{print \$2}' /proc/\$(cat /var/lib/panel-state/site-tmp/$((20000 + A))/apache.pid)/status")"
# Komşunun PHP'sini kendi .htaccess dosyasından çağıramaz.
write "$A" public/komsu/.htaccess $'<FilesMatch "\\.txt$">\nSetHandler "proxy:unix:/var/www/vhosts/.sp-php/'"$((20000 + B))-83"$'.sock|fcgi://localhost"\n</FilesMatch>'
write "$A" public/komsu/kod.txt '<?php echo "UID:".posix_getuid();'
hasnt '.htaccess ile komşunun PHP havuzu çalıştırılamadı' UID: "$(site a.test /komsu/kod.txt)"
write "$A" public/.htaccess 'Bozuk Satir'; is 'bozuk .htaccess yalnız o siteyi etkiledi' '500 200' "$(site_code a.test) $(site_code b.test)"
write "$A" public/.htaccess ''
web "$A" '{"engine":"nginx"}'; is 'site Nginx kipine döndü' 200 "$CODE"; is 'Apache süreci kapandı' '' "$(px sh -c "ls /var/lib/panel-state/site-apache/ | grep $((20000 + A))")"

# --- Site klasörü ---
write "$B" public/web/index.php '<?php echo "alt klasör";'
web "$B" '{"document_root":"public/web"}'; is 'site klasörü değişti' 200 "$CODE"; is 'yeni klasör yayında' 'alt klasör' "$(site b.test)"
web "$B" '{"document_root":"../a.test/public"}'; is 'hesap dışındaki klasör reddedildi' 400 "$CODE"
web "$B" '{"document_root":"yok"}'; is 'olmayan klasör reddedildi' 400 "$CODE"
web "$B" '{"document_root":"public"}'; has 'eski klasöre dönüldü' calisiyor "$(site b.test)"

# --- Yönlendirme ve hata sayfaları ---
write "$B" public/yok.html 'özel bulunamadı'
web "$B" '{"redirects":[{"from":"/eski.html","to":"/yeni"},{"from":"/blog","to":"https://disari.example/yazilar","match":"prefix","code":302},{"from":"/sorgusuz","to":"/x","keep_query":false}],"error_pages":{"404":"/yok.html"},"noindex":true}'
is 'yönlendirmeler kaydedildi' 200 "$CODE"
loc() { site "$1" "$2" -o /dev/null -w '%{http_code} %{redirect_url}'; }
has '301 ve sorgu korundu' "301 http://$IP/yeni?a=1" "$(loc b.test '/eski.html?a=1')"
is '302 önek kalan yolu korudu' '302 https://disari.example/yazilar/2026/yazi?p=2' "$(loc b.test '/blog/2026/yazi?p=2')"
hasnt 'sorgu istenince atıldı' 'a=1' "$(loc b.test '/sorgusuz?a=1')"
web "$B" '{"redirects":[{"from":"/a","to":"/b"},{"from":"/b","to":"/a"}]}'; is 'döngü reddedildi' 400 "$CODE"
has 'arama motoruna kapalı' 'X-Robots-Tag: noindex' "$(site b.test / -I)"
new_domain statik.test; S=$DOMAIN_ID; write "$S" public/yok.html 'özel bulunamadı'; publish "$S"; web "$S" '{"error_pages":{"404":"/yok.html"}}'
is 'özel hata sayfası 404 koduyla döndü' '404 özel bulunamadı' "$(site_code statik.test /olmayan) $(site statik.test /olmayan)"

# --- Ek adlar ---
api POST "/api/domains/$A/aliases" '{"name":"ikinci.test"}'; is 'ek ad eklendi' 201 "$CODE"
is 'ek ad aynı siteyi açtı' 8.5 "$(site ikinci.test | cut -d'|' -f1)"
is 'ek adın www hâli de açık' 8.5 "$(site www.ikinci.test | cut -d'|' -f1)"
api POST "/api/domains/$A/aliases" '{"name":"park.test","kind":"redirect"}'
is 'park edilen ad ana ada yönlendi' '301 http://a.test/sayfa?x=1' "$(loc park.test '/sayfa?x=1')"
api POST "/api/domains/$B/aliases" '{"name":"ikinci.test"}'; is 'kullanılan ek ad başka siteye verilmedi' 409 "$CODE"
api POST "/api/domains/$A/aliases" '{"name":"b.test"}'; is 'var olan site ek ad yapılamadı' 409 "$CODE"
api POST /api/domains '{"domain_name":"ikinci.test","dns_provider":"none"}'; is 'ek ad ayrı site olarak açılamadı' 409 "$CODE"

# --- Müşteri sınırları ---
must POST /api/plans '{"name":"Küçük","max_domains":2,"disk_mb":null,"max_databases":1,"max_mail_accounts":1,"max_ftp_accounts":1,"max_cron_jobs":1,"max_subdomains":1,"max_aliases":1,"php_memory_mb":192,"php_workers":4,"php_version":"8.5"}'; PLAN="$(json .plan.id)"
must POST /api/customers "$(jq -nc --arg p "$TEST_PASSWORD" --argjson plan "$PLAN" '{email:"m@example.com",username:"musteri",password:$p,plan_id:$plan}')"; CUSTOMER="$(json '.customer.id // .id')"
must POST "/api/customers/$CUSTOMER/domains" "{\"domain_id\":$B}"
C="$WORK/m.jar"; login "$C" m@example.com "$TEST_PASSWORD"; is 'müşteri girişi' 200 "$CODE"
api_as "$C" GET "/api/domains/$A/web"; is 'müşteri komşunun site ayarını göremez' 404 "$CODE"
api_as "$C" PUT "/api/domains/$B/web" '{"php":{"memory_mb":512}}'; is 'paket bellek sınırı uygulandı' 409 "$CODE"
api_as "$C" POST "/api/domains/$B/aliases" '{"name":"alt.a.test"}'; is "başka hesabın alan adının altındaki ad reddedildi" 409 "$CODE"
api_as "$C" GET /api/php; is 'müşteri sunucu geneli PHP ayarını göremez' 403 "$CODE"
api_as "$C" POST "/api/domains/$B/subdomains" '{"label":"blog"}'; is 'müşteri alt alan adı açtı' 201 "$CODE"; SUB="$(json .domain.id)"
is 'alt alan adının DNS kaydı üst bölgeye yazıldı' true "$(json .dns.added)"
has 'alt alan adı DNS sunucusundan yanıtlandı' "$IP" "$(dig +short +time=3 "@$IP" blog.b.test A)"
api_as "$C" POST "/api/domains/$B/subdomains" '{"label":"webmail"}'; is 'panelin kullandığı ad verilmedi' 409 "$CODE"
api_as "$C" POST "/api/domains/$B/subdomains" '{"label":"iki"}'; is 'paket alt alan adı sınırı uygulandı' 409 "$CODE"
api_as "$C" GET "/api/domains/$SUB/web"; is 'alt alan adının varsayılan PHP sürümü paketten geldi' 8.5 "$(json .php.plan_default)"
write "$SUB" public/index.html alt; publish "$SUB"; is 'alt alan adı kendi klasöründen yayında' 200 "$(site_code blog.b.test)"
api_as "$C" DELETE "/api/domains/$B" '{"confirm":"b.test"}'; is 'müşteri ana alan adını silemez' 403 "$CODE"
api_as "$C" DELETE "/api/domains/$SUB" '{"confirm":"blog.b.test"}'; is 'müşteri kendi alt alan adını sildi' 200 "$CODE"

# --- Birleşik doğrulama: WordPress kalıcı bağlantı, Laravel public, statik, ACME ve ters proxy ---
new_domain wp-kural.test; WPK=$DOMAIN_ID
write "$WPK" public/index.php '<?php echo "wp-rota:".($_SERVER["REQUEST_URI"]??"");'
write "$WPK" public/statik.txt 'statik-dosya-ok'
write "$WPK" public/.htaccess $'RewriteEngine On\nRewriteBase /\nRewriteRule ^index\\.php$ - [L]\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteCond %{REQUEST_FILENAME} !-d\nRewriteRule . /index.php [L]\n'
api DELETE "/api/domains/$WPK/files?path=public/index.html"
use_php "$WPK"
web "$WPK" '{"engine":"apache"}'
is 'WordPress kalıcı bağlantı sitesi Apache kipinde' 200 "$CODE"
has 'WordPress kalıcı bağlantısı index.php üzerinden çalışıyor' 'wp-rota:/2026/merhaba-dunya/' "$(site wp-kural.test /2026/merhaba-dunya/)"
is 'WordPress sitesinde statik dosya doğrudan sunuluyor' 'statik-dosya-ok' "$(site wp-kural.test /statik.txt)"
px sh -c 'mkdir -p /var/www/vhosts/_acme/.well-known/acme-challenge && printf acme-wp-ok > /var/www/vhosts/_acme/.well-known/acme-challenge/wp-kural-token'
is 'Apache rewrite varken ACME doğrulaması bozulmuyor' 'acme-wp-ok' "$(site wp-kural.test /.well-known/acme-challenge/wp-kural-token)"

new_domain laravel.test; LV=$DOMAIN_ID
write "$LV" public/app/public/index.php '<?php echo "laravel-rota:".($_SERVER["REQUEST_URI"]??"");'
write "$LV" public/app/public/css/app.css 'body{color:#252b33}'
write "$LV" public/app/public/.htaccess $'RewriteEngine On\nRewriteCond %{REQUEST_FILENAME} !-d\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteRule ^ index.php [L]\n'
api DELETE "/api/domains/$LV/files?path=public/index.html"
use_php "$LV"
web "$LV" '{"document_root":"public/app/public","engine":"apache"}'
is 'Laravel public kök ve Apache kipi' 200 "$CODE"
has 'Laravel temiz rota çalışıyor' 'laravel-rota:/urunler/42' "$(site laravel.test /urunler/42)"
is 'Laravel statik varlığı doğrudan geliyor' 'body{color:#252b33}' "$(site laravel.test /css/app.css)"
is 'Laravel kökünde ACME doğrulaması çalışıyor' 'acme-wp-ok' "$(site laravel.test /.well-known/acme-challenge/wp-kural-token)"

new_domain vekil.test; VK=$DOMAIN_ID
must PUT "/api/domains/$VK/runtime" '{"runtime_type":"proxy","proxy_port":8210}'
publish "$VK"
docker exec -d -u 1001 "$NAME" node -e 'require("http").createServer((q,r)=>r.end("vekil-ok:"+q.url)).listen(8210,"0.0.0.0")'
until_ok 15 sh -c "curl -s -H 'Host: vekil.test' http://$IP/deneme | grep -qx 'vekil-ok:/deneme'"
is 'ters proxy yanıt veriyor' 'vekil-ok:/deneme' "$(site vekil.test /deneme)"
is 'ters proxy varken ACME doğrulaması çalışıyor' 'acme-wp-ok' "$(site vekil.test /.well-known/acme-challenge/wp-kural-token)"

# --- Panel yeniden kurulunca ---
web "$A" '{"engine":"apache"}'
recreate_panel; login "$JAR" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
until_ok 60 sh -c "curl -s -H 'Host: a.test' http://$IP/ | grep -q '^8.5|256M'"
is 'sürüm, ayar ve Apache konteyner yenilenince korundu' '8.5|256M' "$(site a.test | cut -d'|' -f1,2)"
is 'komşu site de kendi sürümünde' 'calisiyor 8.3' "$(site b.test)"
api GET "/api/domains/$A/php/actual"; is 'eklenti seçimi korundu' false "$(json '.extensions|index("soap")!=null')"
