#!/usr/bin/env bash
# WordPress merkezi: keşif, kopyada denenen güncelleme, kötü sürümün canlıya geçmemesi, geri dönüş, staging ve seçmeli aktarım.
# Güncellemeler gerçektir (WP-CLI ve WordPress'in kendi yükselticisi); yalnız paket wordpress.org yerine sitenin klasöründen gelir.
source "$(dirname "$0")/lib.sh"
start_panel
new_domain asil.test; A=$DOMAIN_ID
install_wordpress "$A" asil.test || die 'WordPress imajı indirilemedi'

# wait_job: BODY'deki işin bitmesini bekler; STATE ve BODY dolar
wait_job() {
  local id; id="$(json .job)"; [[ "$CODE" == 202 ]] || { STATE="başlamadı: $BODY"; return; }
  for _ in {1..240}; do api GET "/api/wordpress/jobs/$id"; STATE="$(json .job.state)"; [[ "$STATE" == running ]] || break; sleep 1; done
  JOB_ID="$id"
}
in_site() { px setpriv --reuid="$(px cat "/var/lib/panel-state/site-users/$1")" --regid="$(px cat "/var/lib/panel-state/site-users/$1")" --clear-groups env HOME=/tmp php84 -d memory_limit=512M /usr/local/share/wp-cli.phar --path="/var/www/vhosts/$1/public" "${@:2}" 2>&1; }
installed() { px sed -n 's/^ \* Version: //p' "/var/www/vhosts/$1/public/wp-content/plugins/ornek/ornek.php"; }

# Örnek eklenti: 1.0 kurulu, 1.1 sağlam, 2.0 siteyi düşürür, 3.0 içeriğin çoğunu gizler.
plugin() { mkdir -p "$WORK/p/ornek"; printf '<?php\n/*\n * Plugin Name: Örnek Eklenti\n * Version: %s\n */\n%s\n' "$1" "$2" > "$WORK/p/ornek/ornek.php"; (cd "$WORK/p" && rm -f "$1.zip" && python3 -c "import zipfile,sys; zipfile.ZipFile('$1.zip','w').write('ornek/ornek.php')"); }
plugin 1.0 'add_action("wp_footer", function () { echo "<i>ornek-1.0</i>"; });'; plugin 1.1 'add_action("wp_footer", function () { echo "<i>ornek-1.1</i>"; });'
plugin 2.0 'add_action("wp_footer", function () { olmayan_islev(); });'; plugin 3.0 'add_action("template_redirect", function () { ob_start(function ($html) { return preg_replace("~<main.*</main>~s", "", $html); }); });'
put_file "$A" public/wp-content/paket/surum ""
for v in 1.0 1.1 2.0 3.0; do upload "$A" public/wp-content/paket "$WORK/p/$v.zip"; done
put_file "$A" public/wp-content/mu-plugins/paket.php '<?php
add_filter("site_transient_update_plugins", function ($t) {
  $t = is_object($t) ? $t : new stdClass; $want = trim((string) @file_get_contents(WP_CONTENT_DIR . "/paket/surum"));
  if (!function_exists("get_plugin_data")) require_once ABSPATH . "wp-admin/includes/plugin.php";
  $file = WP_PLUGIN_DIR . "/ornek/ornek.php"; $have = is_file($file) ? get_plugin_data($file, false, false)["Version"] : "99";
  if ($want && version_compare($want, $have, ">")) $t->response = ["ornek/ornek.php" => (object) ["slug" => "ornek", "plugin" => "ornek/ornek.php", "new_version" => $want, "package" => WP_CONTENT_DIR . "/paket/$want.zip", "url" => ""]];
  $t->last_checked = time(); return $t;
});'
offer() { px sh -c "printf %s '$1' > /var/www/vhosts/asil.test/public/wp-content/paket/surum; chmod 644 /var/www/vhosts/asil.test/public/wp-content/paket/surum"; }
in_site asil.test plugin install /var/www/vhosts/asil.test/public/wp-content/paket/1.0.zip --activate | tail -3
in_site asil.test rewrite structure '/%postname%/' >/dev/null

echo '» Keşif ve envanter'
must POST /api/wordpress/discover '{}'
S="$(json '.sites[0].id')"
is 'kurulum bulundu' 'asil.test public null' "$(json '.sites[0] | "\(.domain_name) \(.path) \(.unsupported)"')"
is 'envanter gerçek sürümü gösterir' "$(in_site asil.test core version | tail -1)" "$(json '.sites[0].inventory.version')"
is 'eklenti ve yönetici listede' 'Örnek Eklenti 1.0 true ciadmin' "$(json '.sites[0].inventory | "\(.plugins[] | select(.slug == "ornek") | "\(.name) \(.version) \(.active)") \(.admins[0].login)"')"
px mkdir -p /var/www/vhosts/asil.test/public/coklu; px cp -r /var/www/vhosts/asil.test/public/wp-includes /var/www/vhosts/asil.test/public/coklu/; px sh -c "echo \"<?php define('MULTISITE', true);\" > /var/www/vhosts/asil.test/public/coklu/wp-config.php; chmod -R a+rX /var/www/vhosts/asil.test/public/coklu"
must POST /api/wordpress/discover "{\"domain_id\":$A}"; is 'çoklu site desteklenmiyor diye görünür' multisite "$(json '.sites[] | select(.path == "public/coklu") | .unsupported')"
api POST "/api/wordpress/sites/$(json '.sites[] | select(.path == "public/coklu") | .id')/update" '{"core":true}'; is 'desteklenmeyen kurulumda işlem yok' 409 "$CODE"
px rm -rf /var/www/vhosts/asil.test/public/coklu; must POST /api/wordpress/discover "{\"domain_id\":$A}"; is 'silinen kurulum listeden düşer' 1 "$(json '.sites | length')"

echo '» Güncelleme önce kopyada'
offer 1.1; must POST "/api/wordpress/sites/$S/refresh"; is 'yeni sürüm görünür' 1.1 "$(json '.site.inventory.plugins[] | select(.slug == "ornek") | .update')"
UPDATE='{"plugins":["ornek/ornek.php"]}'
api POST "/api/wordpress/sites/$S/update" "$UPDATE"; wait_job
is 'sağlam sürüm canlıya geçti' 'done 1.1' "$STATE $(installed asil.test)"; [[ "$STATE" == done ]] || json .job | cut -c1-2500
has 'ziyaretçi yeni sürümü görür' 'ornek-1.1' "$(site asil.test /)"; GOOD="$JOB_ID"
is 'görsel karşılaştırma yapılmadıysa söylenir' true "$(json '.job.result.visual | tostring | test("tarayıcı kurulu değil")')"
is 'deneme kopyasından iz kalmadı' '0 0 0' "$(px sh -c 'ls /var/lib/panel-state/wordpress-test | wc -l') $(px mariadb -N -e "SELECT COUNT(*) FROM mysql.user WHERE user LIKE 'sptest%'") $(px sh -c 'ls -A /var/www/vhosts/asil.test/public | grep -c "^\.sp-\|^\.maintenance"')"
offer 2.0; must POST "/api/wordpress/sites/$S/refresh"; api POST "/api/wordpress/sites/$S/update" "$UPDATE"; wait_job
is 'siteyi düşüren sürüm canlıya geçmedi' 'failed 1.1 200' "$STATE $(installed asil.test) $(site_code asil.test)"
has 'nedeni açık' 'canlı site değişmedi' "$(json .job.result.error)"; has 'hangi sayfanın bozulduğu yazar' '/: ' "$(json '.job.steps[] | select(.name | test("yeni sürümle")) | .detail')"
offer 3.0; must POST "/api/wordpress/sites/$S/refresh"; api POST "/api/wordpress/sites/$S/update" "$UPDATE"; wait_job
is 'içeriği yok eden sürüm de geçmedi' 1.1 "$(installed asil.test)"; hasnt 'bozulma "tamam" sayılmadı' done "$STATE"
in_site asil.test comment create --comment_post_ID=1 --comment_content=sonradan-gelen --comment_author=ziyaretci >/dev/null
api POST "/api/wordpress/jobs/$GOOD/revert" '{}'; wait_job
is 'geri dönüş eski sürümü koyar' 'done 1.0' "$STATE $(installed asil.test)"; has 'güncellemeden sonra gelen yorum duruyor' sonradan-gelen "$(in_site asil.test comment list --field=comment_content)"

echo '» Giriş ve bakım'
ADMIN="$(in_site asil.test user get ciadmin --field=ID | tail -1)"
api POST "/api/wordpress/sites/$S/login" "{\"admin_id\":$ADMIN}"; URL="$(json .url)"; LINK="${URL#http://asil.test}"
has 'tek kullanımlık bağlantı yönetici oturumu açar' wordpress_logged_in "$(site asil.test "$LINK" -D - -o /dev/null)"
is 'aynı bağlantı ikinci kez çalışmaz' 0 "$(site asil.test "$LINK" -D - -o /dev/null | grep -c wordpress_logged_in)"
must POST "/api/wordpress/sites/$S/maintenance" '{"enabled":true}'; is 'bakım kipi' '503 true' "$(site_code asil.test) $(json .site.inventory.maintenance)"
must POST "/api/wordpress/sites/$S/maintenance" '{"enabled":false}'; is 'bakım bitti' 200 "$(site_code asil.test)"

echo '» İzole staging'
in_site asil.test option update sp_dizi '{"adres":"http://asil.test/sayfa","ic":{"json":"http:\/\/asil.test\/x"}}' --format=json >/dev/null
new_domain kopya.test; K=$DOMAIN_ID; new_domain dolu.test; put_file "$DOMAIN_ID" public/onemli.txt musteri
api POST "/api/wordpress/sites/$S/clone" "{\"domain_id\":$DOMAIN_ID}"; is 'dolu siteye kopya kurulmaz' '409 musteri' "$CODE $(px cat /var/www/vhosts/dolu.test/public/onemli.txt)"
api POST "/api/wordpress/sites/$S/clone" "{\"domain_id\":$K,\"staging\":true}"; wait_job; is 'staging kuruldu' done "$STATE"; [[ "$STATE" == done ]] || json .job | cut -c1-2500
is 'dışarı bağlantı kapalı' true "$(json .job.result.network_blocked)"
is 'kopya kendi adresiyle açılır' '200 0' "$(site_code kopya.test) $(site kopya.test / | grep -c 'asil\.test')"
is 'serileştirilmiş veri bozulmadı' 'http://kopya.test/sayfa http://kopya.test/x' "$(in_site kopya.test option get sp_dizi --format=json | tail -1 | jq -r '"\(.adres) \(.ic.json)"')"
has 'arama motorlarına kapalı' noindex "$(site kopya.test / -D - -o /dev/null)"
KU="$(px cat /var/lib/panel-state/site-users/kopya.test)"; as_copy() { px setpriv --reuid="$KU" --regid="$KU" --clear-groups "$@"; }
is 'kopya kendi kullanıcısı ve veritabanıyla' "false" "$([[ "$KU" == "$(px cat /var/lib/panel-state/site-users/asil.test)" ]] && echo true || echo false)"
hasnt 'kopya dışarı bağlanamaz' 200 "$(as_copy curl -s -m 5 -o /dev/null -w '%{http_code}' "http://$IP:80/")"
as_copy sh -c 'printf "Subject: kacak\n\nx\n" | /usr/sbin/sendmail disari@example.com' >/dev/null 2>&1; is 'kopya sendmail ile de posta atamaz' false "$( (( $? == 0 )) && echo true || echo false)"
in_site kopya.test eval 'wp_mail("disari@example.com", "kacak", "x"); echo count(get_option("sp_blocked_mail"));' > "$WORK/m"; has 'engellenen posta kayda geçer' 1 "$(cat "$WORK/m")"
must POST /api/wordpress/discover "{\"domain_id\":$K}"; T="$(json '.sites[0].id')"; is 'kopya aslına bağlı görünür' "$S" "$(json '.sites[0].staging_of')"
recreate_panel; hasnt 'yeniden kurulumdan sonra da kapalı' 200 "$(as_copy curl -s -m 5 -o /dev/null -w '%{http_code}' "http://$IP:80/")"

echo '» Seçmeli aktarım'
in_site kopya.test option update blogdescription stagingden >/dev/null; in_site kopya.test post create --post_title=Yeni-sayfa --post_status=publish --post_content='http://kopya.test/a' >/dev/null
put_file "$K" public/wp-content/themes/yeni.txt tema
in_site asil.test user create sonradan sonradan@example.com >/dev/null
must GET "/api/wordpress/sites/$T/push"
is 'kullanıcı tablosu korunur, içerik serbest' 'protected ok' "$(json '[.tables[] | select(.name == "users" or .name == "posts")] | sort_by(.name) | reverse | map(.state) | join(" ")')"
api POST "/api/wordpress/sites/$T/push" '{"tables":["users"],"overwrite":["users"]}'; wait_job; is 'kullanıcı tablosu zorla da yazılamaz' 'failed sonradan' "$STATE $(in_site asil.test user get sonradan --field=user_login | tail -1)"
in_site asil.test post create --post_title=Canlida-yazildi --post_status=publish >/dev/null
api POST "/api/wordpress/sites/$T/push" '{"tables":["posts"]}'; wait_job; is 'canlıda değişen tablo onaysız ezilmez' 'failed 1' "$STATE $(in_site asil.test post list --field=post_title | grep -c Canlida-yazildi)"
api POST "/api/wordpress/sites/$T/push" '{"files":["themes"],"tables":["posts","postmeta"],"overwrite":["posts","postmeta"]}'; wait_job; is 'onaylı aktarım' done "$STATE"; [[ "$STATE" == done ]] || json .job | cut -c1-2500
is 'içerik canlı adresiyle geldi' 'http://asil.test/a tema 200' "$(in_site asil.test post list --post_type=post --name=yeni-sayfa --field=post_content | tail -1) $(px cat /var/www/vhosts/asil.test/public/wp-content/themes/yeni.txt) $(site_code asil.test)"
is 'kopyanın koruması canlıya geçmedi' '0 0' "$(px sh -c 'ls /var/www/vhosts/asil.test/public/wp-content/mu-plugins | grep -c sp-offline') $(site asil.test / -D - -o /dev/null | grep -ci 'x-robots-tag')"
PUSH="$JOB_ID"; api POST "/api/wordpress/jobs/$PUSH/revert" '{"database":true}'; wait_job
is 'aktarım bütünüyle geri alınır' 'done 1' "$STATE $(in_site asil.test post list --field=post_title | grep -c Canlida-yazildi)"

echo '» Yetki, toplu işlem ve otomatik güncelleme'
new_domain baska.test; must POST "/api/domains/$DOMAIN_ID/customer-account" "{\"username\":\"baska\",\"email\":\"baska@example.com\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/baska.jar" baska@example.com "$TEST_PASSWORD"
api_as "$WORK/baska.jar" GET /api/wordpress/sites; is 'başka müşteri siteyi görmez' 0 "$(json '.sites | length')"
api_as "$WORK/baska.jar" POST "/api/wordpress/sites/$S/login" "{\"admin_id\":$ADMIN}"; is 'başka müşteri giriş bağlantısı alamaz' 404 "$CODE"
api_as "$WORK/baska.jar" POST /api/wordpress/bulk "{\"site_ids\":[$S],\"action\":\"maintenance_on\"}"; is 'toplu işlem de sahipliğe bakar' 'false 200' "$(json '.results[0].ok') $(site_code asil.test)"
api_as "$WORK/baska.jar" GET "/api/wordpress/jobs/$PUSH"; is 'iş kaydı sızmaz' 404 "$CODE"
offer 1.1; must PUT "/api/wordpress/sites/$S/auto-update" '{"plugins":true,"exclude":[]}'
must POST /api/wordpress/bulk "{\"site_ids\":[$S,$T],\"action\":\"refresh\"}"; is 'toplu denetim' 'true true' "$(json '[.results[].ok | tostring] | join(" ")')"
must POST /api/wordpress/bulk "{\"site_ids\":[$S],\"action\":\"update\"}"; CODE=202; BODY="$(jq -c '{job:.results[0].job}' <<<"$BODY")"; wait_job; is 'toplu güncelleme aynı güvenli yoldan geçer' 'done 1.1' "$STATE $(installed asil.test)"

echo '» Yarıda kesilen iş'
offer 1.2; plugin 1.2 'add_action("wp_footer", function () { echo "<i>ornek-1.2</i>"; });'; upload "$A" public/wp-content/paket "$WORK/p/1.2.zip"; must POST "/api/wordpress/sites/$S/refresh"
api POST "/api/wordpress/sites/$S/update" "$UPDATE"; J="$(json .job)"; sleep 3
docker exec -u 1001:1001 "$NAME" "$PANEL/ops/scripts/service.sh" restart api >/dev/null 2>&1; until_ok 60 panel_ready
gone() {
  [[ "$(px sh -c 'ls /var/lib/panel-state/wordpress-test | wc -l')" == 0 ]] || return 1
  api GET "/api/wordpress/jobs/$J" && [[ "$(json .job.state)" != running ]]
}; until_ok 30 gone
api GET "/api/wordpress/jobs/$J"; is 'yarıda kalan iş açıkça bildirilir, site sağlam' 'failed 200 0' "$(json .job.state) $(site_code asil.test) $(px sh -c 'ls /var/lib/panel-state/wordpress-test | wc -l')"
