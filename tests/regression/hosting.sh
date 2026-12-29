#!/usr/bin/env bash
# Klasik hosting: statik, PHP, WordPress, DNS, FTP, veritabanı, dosya yöneticisi.
source "$(dirname "$0")/lib.sh"
start_panel

echo '» Statik site'
new_domain statik.test; STATIC=$DOMAIN_ID
put_file "$STATIC" public/index.html '<h1>statik-site</h1>'
publish "$STATIC"
is 'statik site yayında' '<h1>statik-site</h1>' "$(site statik.test)"
is 'www adresi aynı siteyi açıyor' '<h1>statik-site</h1>' "$(site www.statik.test)"
is 'olmayan sayfa 404 veriyor' 404 "$(site_code statik.test /yok.html)"
put_file "$STATIC" public/ayar.php.bak gizli
is 'yedek uzantılı dosya sunulmuyor' 403 "$(site_code statik.test /ayar.php.bak)"

echo '» Alt alan adı'
new_domain blog.statik.test; SUB=$DOMAIN_ID
put_file "$SUB" public/index.html blog-sitesi
publish "$SUB"
is 'alt alan adı ayrı site olarak yayında' blog-sitesi "$(site blog.statik.test)"
is 'ana alan adı etkilenmedi' '<h1>statik-site</h1>' "$(site statik.test)"

echo '» PHP'
new_domain php.test; PHP=$DOMAIN_ID
put_file "$PHP" public/index.php '<?php echo "php-", 6*7, "-", $_GET["q"] ?? "yok";'
use_php "$PHP"
is 'PHP sitesi çalışıyor' php-42-deneme "$(site php.test '/?q=deneme')"
is 'PHP kaynağı düz metin sunulmuyor' php-42-yok "$(site php.test /index.php)"
put_file "$PHP" public/yaz.php '<?php file_put_contents(__DIR__."/yazildi.txt", "php-yazdi"); echo file_get_contents(__DIR__."/yazildi.txt");'
is 'PHP kendi klasörüne yazabiliyor' php-yazdi "$(site php.test /yaz.php)"
is 'PHP dosyası Nginx üzerinden okunuyor' php-yazdi "$(site php.test /yazildi.txt)"
api GET "/api/domains/$PHP/files/read?path=public/yazildi.txt"
is 'dosya yöneticisi PHP dosyasını okuyor' php-yazdi "$(json .content)"
api PUT "/api/domains/$PHP/files" '{"path":"public/yazildi.txt","content":"panel-degistirdi"}'
is 'dosya yöneticisi PHP dosyasını değiştiriyor' panel-degistirdi "$(site php.test /yazildi.txt)"
put_file "$PHP" public/panelden.txt panelden
put_file "$PHP" public/ekle.php '<?php file_put_contents(__DIR__."/panelden.txt", "+php", FILE_APPEND); echo file_get_contents(__DIR__."/panelden.txt");'
is 'PHP panelden yüklenen dosyayı değiştirebiliyor' panelden+php "$(site php.test /ekle.php)"
put_file "$PHP" public/oturum.php '<?php session_start(); $_SESSION["n"]=($_SESSION["n"]??0)+1; echo $_SESSION["n"];'
site php.test /oturum.php -c "$WORK/php.jar" >/dev/null
is 'PHP oturumları saklanıyor' 2 "$(site php.test /oturum.php -b "$WORK/php.jar")"

echo '» DNS'
is 'A kaydı' "$IP" "$(dig +short +time=3 @"$IP" statik.test A)"
is 'MX kaydı' '10 mail.statik.test.' "$(dig +short +time=3 @"$IP" statik.test MX)"
has 'SPF kaydı' 'v=spf1' "$(dig +short +time=3 @"$IP" statik.test TXT)"
has 'DKIM kaydı' 'v=DKIM1' "$(dig +short +time=3 @"$IP" default._domainkey.statik.test TXT)"
has 'DMARC kaydı' 'v=DMARC1' "$(dig +short +time=3 @"$IP" _dmarc.statik.test TXT)"
must POST "/api/domains/$STATIC/dns" '{"record_type":"A","name":"ozel.statik.test","content":"203.0.113.77"}'
must POST "/api/domains/$STATIC/dns/local-apply"
is 'eklenen kayıt yayında' 203.0.113.77 "$(dig +short +time=3 @"$IP" ozel.statik.test A)"

echo '» FTP'
must POST "/api/domains/$PHP/ftp" "{\"username\":\"phpftp\",\"password\":\"$TEST_PASSWORD\"}"
until_ok 20 curl -s "ftp://$IP/" --user "phpftp:$TEST_PASSWORD" || true
echo ftp-icerik > "$WORK/ftp.txt"
ok 'FTP ile yükleme' curl -sS -m 30 -T "$WORK/ftp.txt" "ftp://$IP/public/ftp.txt" --user "phpftp:$TEST_PASSWORD"
is 'FTP ile yüklenen dosya sitede' ftp-icerik "$(site php.test /ftp.txt)"
is 'FTP ile indirme' ftp-icerik "$(curl -sS -m 30 "ftp://$IP/public/ftp.txt" --user "phpftp:$TEST_PASSWORD" 2>&1)"
is 'şifreli FTP' ftp-icerik "$(curl -sSk -m 30 --ssl-reqd "ftp://$IP/public/ftp.txt" --user "phpftp:$TEST_PASSWORD" 2>&1)"
put_file "$PHP" public/ftp-php.php '<?php echo file_put_contents(__DIR__."/ftp.txt", "php-degistirdi") ? "tamam" : "hata";'
is 'PHP FTP ile yüklenen dosyayı değiştirebiliyor' tamam "$(site php.test /ftp-php.php)"
ok 'FTP PHP dosyasının üzerine yazabiliyor' curl -sS -m 30 -T "$WORK/ftp.txt" "ftp://$IP/public/yazildi.txt" --user "phpftp:$TEST_PASSWORD"
if curl -s -m 15 "ftp://$IP/" --user "phpftp:yanlis" >/dev/null; then fail 'yanlış FTP parolası reddediliyor'; else pass 'yanlış FTP parolası reddediliyor'; fi

echo '» Dosya yöneticisi'
mkdir -p "$WORK/paket/alt"; echo zip-icerik > "$WORK/paket/alt/sayfa.txt"
(cd "$WORK/paket" && zip -qr "$WORK/paket.zip" .)
upload "$PHP" public "$WORK/paket.zip"; is 'arşiv yükleme' 201 "$CODE"
api POST "/api/domains/$PHP/files/extract" '{"path":"public/paket.zip"}'; is 'arşiv açma' 200 "$CODE"
is 'arşiv içeriği sitede' zip-icerik "$(site php.test /alt/sayfa.txt)"
api POST "/api/domains/$PHP/files/rename" '{"from":"public/alt/sayfa.txt","to":"public/alt/yeni.txt"}'
is 'yeniden adlandırma' zip-icerik "$(site php.test /alt/yeni.txt)"
curl -sS -b "$JAR" "http://$IP/api/domains/$PHP/files/download?path=public/paket.zip" -o "$WORK/inen.zip"
ok 'indirilen dosya birebir aynı' cmp "$WORK/paket.zip" "$WORK/inen.zip"
api DELETE "/api/domains/$PHP/files?path=public/alt"; is 'klasör silme' 200 "$CODE"
hasnt 'silinen dosya sitede yok' zip-icerik "$(site php.test /alt/yeni.txt)"
api GET "/api/domains/$PHP/files?path=../statik.test"; is 'domain dışına çıkış engelli' 403 "$CODE"

echo '» Veritabanları'
must POST "/api/domains/$PHP/databases" "{\"engine\":\"postgres\",\"dbName\":\"pgdeneme\",\"dbUser\":\"pgdeneme\"}"
PGPW="$(json .password)" PGPORT="$(json .connection.port)"
is 'PostgreSQL hesabı çalışıyor' 7 "$(px env PGPASSWORD="$PGPW" psql -h 127.0.0.1 -p "$PGPORT" -U pgdeneme -d pgdeneme -tAc 'select 3+4' 2>&1)"
px env PGPASSWORD="$PGPW" psql -h 127.0.0.1 -p "$PGPORT" -U pgdeneme -d pgdeneme -c 'CREATE TABLE olcu (v TEXT); INSERT INTO olcu SELECT repeat(md5(i::text), 4) FROM generate_series(1,50) i;' >/dev/null
api GET "/api/domains/$PHP/databases"
is 'PostgreSQL veritabanı boyutu ölçülüyor' true "$(json '.databases[] | select(.db_name=="pgdeneme") | (.size_bytes != null and .size_bytes > 0)')"
api GET /adminer; [[ "$CODE" == 200 ]] && pass 'Adminer açılıyor' || fail "Adminer açılıyor — $CODE"
for path in /adminer /adminer/ /Adminer /%61dminer /ADMINER/x /webmail/../adminer; do
  code="$(curl -s --path-as-is -o /dev/null -w '%{http_code}' -H 'Cookie: studio_session=uydurma' "http://$IP$path")"
  [[ "$code" == 30[78] || "$code" == 40[04] ]] && pass "Adminer geçersiz oturumla kapalı ($path)" || fail "Adminer geçersiz oturumla kapalı ($path) — $code"
done
is 'Adminer oturumsuz kapalı' 307 "$(curl -s -o /dev/null -w '%{http_code}' "http://$IP/adminer")"

echo '» WordPress'
new_domain wp.test; WP=$DOMAIN_ID
must POST "/api/domains/$WP/databases" "{\"engine\":\"mysql\",\"dbName\":\"wpdeneme\",\"dbUser\":\"wpdeneme\"}"
MYPW="$(json .password)"
is 'MariaDB hesabı çalışıyor' 7 "$(px env MYSQL_PWD="$MYPW" mariadb -h 127.0.0.1 -u wpdeneme wpdeneme -N -e 'select 3+4' 2>&1)"
px env MYSQL_PWD="$MYPW" mariadb -h 127.0.0.1 -u wpdeneme wpdeneme -e 'CREATE TABLE olcu (v TEXT); INSERT INTO olcu VALUES (REPEAT("x", 2048));' >/dev/null
api GET "/api/domains/$WP/databases"
is 'MariaDB veritabanı boyutu ölçülüyor' true "$(json '.databases[] | select(.db_name=="wpdeneme") | (.size_bytes != null and .size_bytes > 0)')"
wp_version=7.1.5
curl -fsSL -m 120 "https://wordpress.org/wordpress-$wp_version.tar.gz" -o "$WORK/wp.tar.gz" || die 'WordPress indirilemedi'
[[ "$(sha1sum "$WORK/wp.tar.gz" | cut -d' ' -f1)" == "$(curl -fsSL "https://wordpress.org/wordpress-$wp_version.tar.gz.sha1")" ]] || die 'WordPress özeti tutmuyor'
upload "$WP" public "$WORK/wp.tar.gz"; [[ "$CODE" == 201 ]] || die "WordPress yüklenemedi: $CODE $BODY"
must POST "/api/domains/$WP/files/extract" '{"path":"public/wp.tar.gz"}'
must DELETE "/api/domains/$WP/files?path=public/wp.tar.gz"
# Kullanıcının dosya yöneticisinde yaptığı gibi: içeriği web köküne al.
must DELETE "/api/domains/$WP/files?path=public"
must GET "/api/domains/$WP/files?path="
[[ "$BODY" != *'"public"'* ]] || die 'public silinmedi'
upload "$WP" '' "$WORK/wp.tar.gz"
must POST "/api/domains/$WP/files/extract" '{"path":"wp.tar.gz"}'
must POST "/api/domains/$WP/files/rename" '{"from":"wordpress","to":"public"}'
use_php "$WP"
put_file "$WP" public/wp-config.php "<?php
define('DB_NAME','wpdeneme'); define('DB_USER','wpdeneme'); define('DB_PASSWORD','$MYPW'); define('DB_HOST','127.0.0.1');
define('DB_CHARSET','utf8mb4'); define('DB_COLLATE','');
define('AUTH_KEY','ci'); define('SECURE_AUTH_KEY','ci'); define('LOGGED_IN_KEY','ci'); define('NONCE_KEY','ci');
define('AUTH_SALT','ci'); define('SECURE_AUTH_SALT','ci'); define('LOGGED_IN_SALT','ci'); define('NONCE_SALT','ci');
define('WP_HTTP_BLOCK_EXTERNAL', true);
\$table_prefix='wp_'; if (!defined('ABSPATH')) define('ABSPATH', __DIR__.'/'); require_once ABSPATH.'wp-settings.php';"
site wp.test '/wp-admin/install.php?step=2' --data-urlencode weblog_title=ci-wordpress --data-urlencode user_name=ciadmin \
  --data-urlencode "admin_password=$TEST_PASSWORD" --data-urlencode "admin_password2=$TEST_PASSWORD" \
  --data-urlencode admin_email=ci@example.com > "$WORK/wp-install.html"
has 'WordPress kurulumu' wp-login.php "$(cat "$WORK/wp-install.html")"
has 'WordPress ana sayfası' ci-wordpress "$(site wp.test)"
site wp.test /wp-login.php -c "$WORK/wp.jar" -b 'wordpress_test_cookie=WP%20Cookie%20check' \
  -d "log=ciadmin&pwd=$TEST_PASSWORD&wp-submit=Log+In&testcookie=1" -o /dev/null
has 'WordPress yönetimine giriş' adminmenu "$(site wp.test /wp-admin/ -b "$WORK/wp.jar")"
put_file "$WP" public/yontem.php '<?php require "wp-load.php"; require ABSPATH."wp-admin/includes/file.php"; echo get_filesystem_method();'
is 'WordPress eklenti/güncellemeyi FTP sormadan yazabiliyor' direct "$(site wp.test /yontem.php)"
put_file "$WP" public/eksik.php '<?php echo implode(",", array_filter(["curl","dom","exif","fileinfo","gd","iconv","intl","mbstring","mysqli","openssl","simplexml","xml","xmlreader","zip"], fn($e) => !extension_loaded($e)));'
is 'WordPress için önerilen PHP eklentileri tam' '' "$(site wp.test /eksik.php)"

echo '» Yayını durdurma ve silme'
must POST "/api/domains/$SUB/publish/pause"; sleep 2
hasnt 'durdurulan site içerik vermiyor' blog-sitesi "$(site blog.statik.test)"
must POST "/api/domains/$SUB/publish/resume"; sleep 2
is 'yayın geri açılıyor' blog-sitesi "$(site blog.statik.test)"
is 'silinecek domainin DNS yanıtı var' "$IP" "$(dig +short +time=3 @"$IP" php.test A)"
api DELETE "/api/domains/$PHP" '{"confirm":"php.test"}'
is 'PHP domaini silme' completed "$(json .cleanup_status)"
px test ! -e /var/www/vhosts/php.test && pass 'silinen domainin dosyaları kaldırıldı' || fail 'silinen domainin dosyaları kaldırıldı'
is 'silinen domainin DNS bölgesi kaldırıldı' '' "$(dig +short +time=3 @"$IP" php.test A)"
is 'diğer domainin DNS bölgesi duruyor' "$IP" "$(dig +short +time=3 @"$IP" statik.test A)"
is 'diğer siteler silmeden etkilenmedi' '<h1>statik-site</h1>' "$(site statik.test)"
has 'WordPress silmeden etkilenmedi' ci-wordpress "$(site wp.test)"

echo '» Uzun alan adı'
LONG=yesilbahce-mimarlik-ve-peyzaj-uygulamalari-tasarim-atolyesi.test
new_domain "$LONG"; put_file "$DOMAIN_ID" public/index.html uzun-ad; publish "$DOMAIN_ID"
is '64 karakteri geçen ad yayınlanıyor' uzun-ad "$(site "www.$LONG")"

echo '» Görev listesi (/api/tasks)'
must POST "/api/domains/$STATIC/backups"
api GET /api/tasks
is 'yönetici görev listesini görür' '200 true' "$CODE $(json '.tasks | any(.id != "" and .target == "statik.test")')"
must POST /api/customers "$(jq -nc --arg p "$TEST_PASSWORD" '{username:"gorevmusteri",email:"gorev@example.com",password:$p,plan_id:null}')"
GMJ="$WORK/gm.jar"; login "$GMJ" gorev@example.com "$TEST_PASSWORD"
api_as "$GMJ" GET /api/tasks
is 'müşteri başkasının görevini görmez' '200 false' "$CODE $(json '.tasks | any(.target == "statik.test")')"
