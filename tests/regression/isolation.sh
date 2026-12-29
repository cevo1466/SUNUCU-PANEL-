#!/usr/bin/env bash
# PHP sitelerinin birbirinden, panelden ve sunucudan yalıtılması.
source "$(dirname "$0")/lib.sh"
start_panel

# Test sitesine gönderilen kabuk komutunu sitenin kendi yetkisiyle çalıştırır.
SHELL_PHP='<?php passthru($_POST["c"]." 2>&1");'
run_in() { site "$1" /kabuk.php --data-urlencode "c=$2"; }
isolation_of() { must GET "/api/domains/$1/isolation"; json .isolated; }

new_domain a.test; A=$DOMAIN_ID
new_domain b.test; B=$DOMAIN_ID
put_file "$A" public/index.php '<?php echo "a-site";'; put_file "$A" public/kabuk.php "$SHELL_PHP"
put_file "$B" public/index.php '<?php echo "b-site";'; put_file "$B" public/gizli.txt b-gizli
must POST "/api/domains/$A/mail" "{\"localPart\":\"kutu\",\"password\":\"$TEST_PASSWORD\"}"
use_php "$A"; use_php "$B"

echo '» Yeni PHP siteleri'
is 'A sitesi açık' a-site "$(site a.test)"; is 'B sitesi açık' b-site "$(site b.test)"
is 'yeni PHP sitesi izole' true "$(isolation_of "$A")"
uid="$(run_in a.test 'id -u')"
[[ "$uid" =~ ^2[0-9]{4}$ ]] && pass "site kendi kullanıcısıyla çalışıyor ($uid)" || fail "site kendi kullanıcısıyla çalışıyor — $uid"
is 'site ek gruba üye değil' "$uid" "$(run_in a.test 'id -G')"

echo '» Yetki sınırı'
denied() { # denied <açıklama> <komut>: komut "ELDE" yazabilirse sınır aşılmıştır
  local out; out="$(run_in a.test "$2 && echo ELDE")"
  hasnt "$1" ELDE "$out"
}
denied 'root yetkisi alınamıyor' 'sudo -n true'
denied 'panel sırları okunamıyor' "cat $PANEL/.env.loopkit"
denied 'panel çalışma dizini okunamıyor' "ls $PANEL/ops/generated"
denied 'panel koduna yazılamıyor' "touch $PANEL/x"
denied 'imajdaki betiklere yazılamıyor' 'touch /opt/panel-template/ops/scripts/x'
denied 'Docker soketi kapalı' 'test -r /var/run/docker.sock'
denied 'B sitesinin dosyası okunamıyor' 'cat /var/www/vhosts/b.test/public/gizli.txt'
denied 'B sitesinin klasörü listelenemiyor' 'ls /var/www/vhosts/b.test'
denied 'B sitesine yazılamıyor' 'touch /var/www/vhosts/b.test/public/x'
denied 'B sitesinin geçici dosyaları kapalı' "ls /var/lib/panel-state/site-tmp/$((20000 + B))"
denied 'kendi posta kutuları PHP ye kapalı' 'ls /var/www/vhosts/a.test/mail'
denied 'posta dizini değiştirilemiyor' 'mv /var/www/vhosts/a.test/mail /var/www/vhosts/a.test/eski'
denied 'SSL anahtarları kapalı' 'ls /etc/letsencrypt/live /var/lib/panel-state/ssl/mail-key.pem'
denied 'sunucunun süreçleri görünmüyor' 'test -e /proc/1/cmdline || ps -o args | grep -qE "[m]ariadbd|[d]ovecot"'
denied 'çekirdek günlüğü kapalı' 'head -c 1 /dev/kmsg'
is 'yetki yükselten dosya yalnız posta ve parola denetimi için var' '/usr/sbin/postdrop /usr/sbin/postqueue /usr/sbin/unix_chkpwd' "$(run_in a.test 'find / -xdev -perm /6000 -type f -perm -o+x 2>/dev/null | sort | xargs')"
denied 'site kaydı değiştirilemiyor' 'rm /var/lib/panel-state/site-users/a.test'
put_file "$A" public/ac.php '<?php echo @file_get_contents("/etc/passwd") === false ? "kapali" : "acik";'
is 'open_basedir domain dışını kapatıyor' kapali "$(site a.test /ac.php)"
put_file "$A" public/fcgi.php '<?php $f=@fsockopen($_GET["h"],9000,$e,$s,3); if(!$f){echo "kapali";exit;} fwrite($f,"\x01\x09\x00\x00\x00\x00\x00\x00"); echo strlen((string)fread($f,8)) ? "acik" : "kapali";'
is 'ortak PHP havuzuna 127.0.0.1 üzerinden bağlanılamıyor' kapali "$(site a.test '/fcgi.php?h=172.19.0.1')"

echo '» Ortak Redis (v2.0.0 dan yükseltilen kurulumlar)'
must PUT /api/redis/shared '{"enabled":true}'
redis() { run_in a.test "redis-cli -h 127.0.0.1 $1"; }
redis 'set deneme deger' >/dev/null; is 'site Redis önbelleğini kullanabiliyor' deger "$(redis 'get deneme')"
for command in 'config get dir' 'replicaof 127.0.0.1 1' 'module list' 'debug sleep 0' 'acl list' save shutdown; do
  answer="$(redis "$command")"
  # DEBUG'ı Redis yetki listesinden önce kendisi reddeder.
  [[ "$answer" == *NOPERM* || "$answer" == *'command not allowed'* ]] \
    && pass "Redis yönetim komutu kapalı: ${command%% *}" || fail "Redis yönetim komutu kapalı: ${command%% *} — $answer"
done
is 'Redis kendi kullanıcısıyla çalışıyor' redis "$(px sh -c 'stat -c %U /proc/$(pidof redis-server)')"

echo '» Bağ saldırıları'
run_in a.test 'ln -s /var/www/vhosts/b.test/public/gizli.txt /var/www/vhosts/a.test/public/bag.txt' >/dev/null
hasnt 'Nginx başka siteyi gösteren bağı izlemiyor' b-gizli "$(site a.test /bag.txt)"
api GET "/api/domains/$A/files/read?path=public/bag.txt"; hasnt 'dosya yöneticisi bağı izlemiyor' b-gizli "$BODY"
run_in a.test "ln -s $PANEL/.env.loopkit /var/www/vhosts/a.test/public/sir.txt" >/dev/null
api GET "/api/domains/$A/files/read?path=public/sir.txt"; hasnt 'dosya yöneticisi panel sırrını okumuyor' SESSION_SECRET "$BODY"
run_in a.test 'cd /var/www/vhosts/a.test && mv public asil && ln -s /var/www/vhosts/b.test/public public' >/dev/null
hasnt 'web kökü başka siteye bağlanamıyor' b-gizli "$(site a.test /gizli.txt)"
px sh -c 'cd /var/www/vhosts/a.test && test -L public && rm public && mv asil public'
is 'A sitesi yeniden açık' a-site "$(site a.test)"
run_in a.test 'ln -s dosya.txt /var/www/vhosts/a.test/public/ic.txt; echo ic-bag > /var/www/vhosts/a.test/public/dosya.txt' >/dev/null
is 'site kendi içindeki bağı kullanabiliyor' ic-bag "$(site a.test /ic.txt)"

echo '» Mevcut (ortak kullanıcılı) site'
# v1.0.0'ın bıraktığı durumu kurar: dosyalar panelin, vhost ortak havuzda.
legacy() { # legacy <domain>
  new_domain "$1"; LEGACY=$DOMAIN_ID
  put_file "$LEGACY" public/index.php "$2"; put_file "$LEGACY" public/kabuk.php "$SHELL_PHP"
  publish "$LEGACY"
  px sh -c "set -a; . $PANEL/.env.loopkit; psql \"\$DATABASE_URL\" -qc \"UPDATE domains SET runtime_type='php', php_version='8.4' WHERE id=$LEGACY\"" >/dev/null || die 'eski site kurulamadı'
  px sh -c "cd /etc/nginx/conf.d && sed -i 's#try_files \$uri \$uri/ =404;#try_files \$uri \$uri/ /index.php?\$query_string; } location ~ \\\\.php\$ { include fastcgi_params; fastcgi_pass 172.19.0.1:9000; fastcgi_param SCRIPT_FILENAME \$document_root\$fastcgi_script_name;#; s#index index.html index.htm;#index index.php;#' $1.conf && docker exec proxy-server nginx -t && docker exec proxy-server nginx -s reload" || die 'eski vhost kurulamadı'
  # v1.0.0 klasörleri 0700, dosyaları 0600 açıyordu; Nginx ana sayfaya yalnız index.php üzerinden ulaşır.
  px sh -c "cd /var/www/vhosts/$1 && setfacl -b . && chmod 0700 . public && chmod 0600 public/*.php"
  px "$PANEL/ops/scripts/site-user.sh" refresh || die 'ortak havuz açılamadı'
  sleep 3
}
legacy eski.test '<?php file_put_contents(__DIR__."/sayac.txt", "x", FILE_APPEND); echo "eski-site";'
is 'eski site ortak kullanıcıyla çalışıyor' 1001 "$(run_in eski.test 'id -u')"
api GET "/api/domains/$LEGACY/isolation"
is 'panel eski siteyi işaretliyor' true "$(json .shared_php)"
is 'ön kontrol sonucu geliyor' true "$(json .check.acl)"
publish "$LEGACY"
is 'yeniden yayınlama eski siteyi kendiliğinden değiştirmiyor' false "$(isolation_of "$LEGACY")"
api POST "/api/domains/$LEGACY/isolation" '{"enabled":true}'; is 'tek adımda geçiş' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
is 'geçen site açık ve kendi dosyasına yazıyor' eski-site "$(site eski.test)"
is 'geçen site kendi kullanıcısında' "$((20000 + LEGACY))" "$(run_in eski.test 'id -u')"
is 'son eski site geçince ortak havuz yetkisiz' nobody "$(px sh -c "sed -n 's/^user = //p' /etc/php84/php-fpm.d/studio-panel.conf")"
api POST "/api/domains/$LEGACY/isolation" '{"enabled":false}'; is 'geçiş geri alınabiliyor' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
is 'geri alınan site açık' eski-site "$(site eski.test)"
is 'geri alınan site ortak kullanıcıda' 1001 "$(run_in eski.test 'id -u')"
must POST "/api/domains/$LEGACY/ftp" "{\"username\":\"eskiftp\",\"password\":\"$TEST_PASSWORD\"}"
pure_pw="$(px sh -c 'command -v pure-pw')"; px chmod 000 "$pure_pw"
api POST "/api/domains/$LEGACY/isolation" '{"enabled":true}'; is 'FTP yenilenemezse geçiş başarılı sayılmıyor' 500 "$CODE"; has 'neden yazıyor' FTP "$BODY"
px chmod 755 "$pure_pw"
is 'site eski kullanıcısında kaldı' false "$(isolation_of "$LEGACY")"; is 'site açık kaldı' eski-site "$(site eski.test)"
legacy bagimli.test '<?php if (trim(shell_exec("id -u")) !== "1001") { http_response_code(500); exit("bozuk"); } echo "bagimli-site";'
is 'ortak kullanıcıya bağımlı site açık' bagimli-site "$(site bagimli.test)"
api POST "/api/domains/$LEGACY/isolation" '{"enabled":true}'; is 'bozulan geçiş reddediliyor' 409 "$CODE"
is 'bozulan geçiş kendiliğinden geri alındı' bagimli-site "$(site bagimli.test)"

echo '» Panel kullanıcısının root yetkisi'
panel() { px su - "$PANEL_USER" -c "$1" 2>&1; }
ROOT_CTL=/opt/panel-template/ops/scripts/root.sh
refused() { local out; out="$(panel "$2 && echo ELDE")"; hasnt "$1" ELDE "$out"; }
refused 'panel kullanıcısı serbest root alamıyor' 'sudo -n true'
refused 'panel kullanıcısı root kabuğu açamıyor' "sudo -n sh -c 'id -u'"
refused 'panel dizinindeki betik kopyası root olarak çalışmıyor' "sudo -n $PANEL/ops/scripts/root.sh crontab-show"
refused 'panel kullanıcısı Docker yönetemiyor' 'docker ps'
refused 'bilinmeyen işlem reddediliyor' "sudo -n $ROOT_CTL sh"
refused 'yol ile işlem verilemiyor' "sudo -n $ROOT_CTL ../../../../bin/sh"
refused 'başka servisin portu kapatılamıyor' "sudo -n $ROOT_CTL port-kill 3306"
panel "echo 'PANEL_DOMAIN_PENDING=\$(touch /run/kacti)' >> $PANEL/.env.loopkit; sudo -n $ROOT_CTL ssl-bootstrap.sh" >/dev/null
if px test -e /run/kacti; then fail 'ayar dosyası root olarak çalıştırılmıyor'; else pass 'ayar dosyası root olarak çalıştırılmıyor'; fi
panel "sed -i '\$d' $PANEL/.env.loopkit"
panel "mv $PANEL/ops/generated/b.test.conf /tmp/asil.conf; ln -s /etc/shadow $PANEL/ops/generated/b.test.conf; sudo -n $ROOT_CTL deploy-vhost.sh b.test" >/dev/null
hasnt 'bağ ile root dosyası okutulamıyor' 'root:' "$(px cat "/etc/nginx/conf.d/b.test.conf")"
panel "rm $PANEL/ops/generated/b.test.conf; mv /tmp/asil.conf $PANEL/ops/generated/b.test.conf" >/dev/null
is 'site bu denemelerden etkilenmedi' b-site "$(site b.test)"

echo '» Eski sürümden kalan kapalı izinler'
new_domain kapali.test; CLOSED=$DOMAIN_ID
put_file "$CLOSED" public/index.html kapali-site; put_file "$CLOSED" public/.env GIZLI=1
publish "$CLOSED"
px sh -c 'cd /var/www/vhosts/kapali.test && chmod 0600 public/index.html public/.env && chmod 0700 public'
hasnt 'kapalı site okunamıyor' kapali-site "$(site kapali.test)"
must GET "/api/domains/$CLOSED/isolation"; is 'panel kapalı dosyaları sayıyor' 2 "$(json .check.unreadable)"
api POST "/api/domains/$CLOSED/isolation/repair"; is 'izinler düzeltildi' 0 "$(json .check.unreadable)"
is 'site yeniden okunuyor' kapali-site "$(site kapali.test)"
is 'gizli dosya kapalı kaldı' 600 "$(px stat -c %a /var/www/vhosts/kapali.test/public/.env)"

echo '» Yarıda kopan yükleme'
session="$(awk -F'\t' 'NF==7 {printf "%s=%s; ", $6, $7}' "$JAR")"
px sh -c "head -c 30000000 /dev/zero > /tmp/buyuk.bin; timeout 3 curl -s --limit-rate 1M -H 'Cookie: $session' -F path=public -F file=@/tmp/buyuk.bin http://127.0.0.1:3001/api/domains/$B/files/upload; rm /tmp/buyuk.bin"
ok 'dosya işçisi kapanıyor' until_ok 15 px sh -c '! pgrep -f "[s]ite-worker"'
is 'yarım dosya kalmıyor' '' "$(px sh -c 'ls -A /var/www/vhosts/b.test/public | grep buyuk')"

echo '» Yaşam döngüsü'
must POST "/api/domains/$A/customer-account" "{\"username\":\"amusteri\",\"email\":\"amusteri@example.com\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/a.jar" amusteri@example.com "$TEST_PASSWORD"
api_as "$WORK/a.jar" POST "/api/domains/$A/isolation" '{"enabled":false}'; is 'müşteri yalıtımı kapatamıyor' 403 "$CODE"
recreate_panel
is 'konteyner yenilenince izole site açık' a-site "$(site a.test)"
is 'konteyner yenilenince kullanıcı aynı' "$uid" "$(run_in a.test 'id -u')"
denied 'konteyner yenilenince B sitesi kapalı' 'cat /var/www/vhosts/b.test/public/gizli.txt'
api GET /api/domains/disk-usage; hasnt 'izole sitelerin disk kullanımı ölçülüyor' '"error"' "$BODY"
run_in a.test 'mkdir -m 0500 /var/www/vhosts/a.test/public/kilitli; (sleep 300 &) ' >/dev/null
api DELETE "/api/domains/$A" '{"confirm":"a.test"}'
is 'izole domain eksiksiz siliniyor' completed "$(json .cleanup_status)"
is 'silinen sitenin süreci ve havuzu kalmadı' '' "$(px sh -c "grep -lE '^Uid:\s+$uid\s' /proc/[0-9]*/status 2>/dev/null; ls /etc/php84/php-fpm.d/site-$uid.conf 2>/dev/null")"
is 'diğer izole site etkilenmedi' b-site "$(site b.test)"
