#!/usr/bin/env bash
# Studio Teşhis: gerçek ve kontrollü arızalar. Her arıza konteynerin içinde gerçekten oluşturulur, teşhis panelin
# API'siyle yapılır; her seferinde komşu sitenin sağlıklı kaldığı da ölçülür.
source "$(dirname "$0")/lib.sh"
start_panel
# Çözümleyici panelin kendi BIND'i olur: .test adları gerçekten çözülür, dışarı sorgu gitmez.
px sh -c "echo 'nameserver $IP' > /etc/resolv.conf"; docker exec -u 1001 "$NAME" "$PANEL/ops/scripts/service.sh" restart api >/dev/null 2>&1; until_ok 60 panel_ready || die 'API yeniden açılmadı'
new_domain ornek.test; D=$DOMAIN_ID
new_domain komsu.test; K=$DOMAIN_ID
for id in "$D" "$K"; do put_file "$id" public/index.php '<?php echo "calisiyor"; ?></html>'; use_php "$id"; must POST "/api/domains/$id/dns/local-apply"; done
U="$(px cat /var/lib/panel-state/site-users/ornek.test)"; UK="$(px cat /var/lib/panel-state/site-users/komsu.test)"

FALSE=0 MISSED=0
# tani <alan adı no> <belirti>: ölçer; CAUSES önemli bulguların nedenleridir
tani() { for _ in {1..14}; do api POST "/api/domains/$1/diagnosis" "{\"symptom\":\"$2\"}"; [[ "$CODE" == 429 ]] || break; sleep 5; done; [[ "$CODE" == 200 ]] || die "teşhis: $CODE $BODY"; RUN="$(json .id)"; CAUSES="$(json '[.findings[] | select(.severity != "info") | .cause] | join(",")')"; }
# bulur <açıklama> <beklenen nedenler> <belirti>
bulur() {
  tani "$D" "$3"
  [[ ",$CAUSES," == *",${2%%,*},"* ]] || MISSED=$((MISSED + 1))
  is "$1" "$2" "$CAUSES"
}
olay() { api GET "/api/domains/$D/diagnosis"; json "[.incidents[] | select(.cause == \"$1\")][0] | $2"; }
komsu() { tani "$K" slow; [[ -z "$CAUSES" ]] || FALSE=$((FALSE + 1)); is "komşu site sağlıklı ($1)" '' "$CAUSES"; }
onar() { api GET "/api/domains/$D/diagnosis"; local id; id="$(json "[.incidents[] | select(.closed_at == null and .cause == \"$1\")][0].id")"; api GET "/api/domains/$D/diagnosis/incidents/$id/repair"; PREVIEW="$BODY"; api POST "/api/domains/$D/diagnosis/incidents/$id/repair" '{"confirm":true}'; }

echo '» Sağlıklı site'
tani "$D" site_down; is 'sağlıklı sitede bulgu yok' '' "$CAUSES"; [[ -z "$CAUSES" ]] || { FALSE=$((FALSE + 1)); note "$(json -c '.findings')"; }
is 'ölçüm kaynağı ve zamanı görünür' true "$(json '[.checks[] | select(.state == "ok") | (.at != null and .source != "")] | all')"
is 'yetkili sunucu ölçülemeyince sağlıklı sayılmaz' unknown "$(json '.checks[] | select(.key == "dns.authority") | .state')"
komsu başlangıç

echo '» 502: soket yok, havuz kapalı'
px sh -c "rm -f /etc/php84/php-fpm.d/site-$U.conf /var/www/vhosts/.sp-php/$U.sock; pkill -USR2 -o -f '^php-fpm: master process .*php84'; sleep 2"
curl -s -o /dev/null -H 'Host: ornek.test' "http://$IP/"
bulur '502, günlük ve kapalı havuz tek olay' web:php-pool site_down
is 'üç bağımsız kanıt aynı bulguda' 'sunucu içi,günlük,panel' "$(json '.findings[] | select(.cause == "web:php-pool") | [.evidence[].vantage] | join(",")')"
komsu 'havuz kapalı'
tani "$D" site_down; is 'ikinci ölçüm yeni olay açmaz' 1 "$(api GET "/api/domains/$D/diagnosis"; json '[.incidents[] | select(.service == "web")] | length')"
api GET "/api/domains/$D/diagnosis"; I="$(json '.incidents[0].id')"
api POST "/api/domains/$D/diagnosis/incidents/$I/repair" '{}'; is 'onaysız onarım başlamaz' 400 "$CODE"
onar web:php-pool; has 'önizleme neyin değişmeyeceğini söyler' 'Site dosyaları' "$PREVIEW"
is 'onarım sonrası ölçüm sağlıklı' '200 fixed' "$CODE $(json .outcome)"; [[ "$CODE" == 200 ]] || note "$BODY"
is 'site açılıyor' calisiyor "$(curl -s -H 'Host: ornek.test' "http://$IP/" | cut -c1-9)"
is 'olay yeni ölçümle kapanır' true "$(olay web:php-pool '.closed_at != null')"
has 'geçmişte onarım ve kapanış' 'onarımı başlattı' "$(olay web:php-pool '[.history[].text] | join(" | ")')"
is 'işlem kaydında' 1 "$(api GET '/api/audit?limit=50'; json '[.. | objects | select(.outcome? == "ok" and .label? == "Teşhis onarımı uygulandı")] | length')"

echo '» Havuz çalışırken yanlış soket'
px sh -c "sed -i 's#/$U.sock#/$UK.sock#' /etc/nginx/conf.d/ornek.test.conf && docker exec proxy-server nginx -s reload; sleep 1"
bulur 'yanlış soket ayrı tanı' web:php-socket site_down
onar web:php-socket; is 'Nginx ayarı yeniden üretilir' '200 fixed' "$CODE $(json .outcome)"
has 'elle değişiklik uyarısı' 'elle yapılmış' "$PREVIEW"

echo '» Boş kök dizin ve izin'
px sh -c "mkdir /tmp/yedek && mv /var/www/vhosts/ornek.test/public/* /tmp/yedek/"
bulur 'boş kök dizin' web:empty-root site_down
api GET "/api/domains/$D/diagnosis"; is 'yer açmayan arızada otomatik onarım yok' null "$(json '.incidents[0].finding.repair')"
px sh -c "mv /tmp/yedek/* /var/www/vhosts/ornek.test/public/ && rmdir /tmp/yedek"
tani "$D" site_down; is 'dosyalar dönünce olay kapanır' true "$(olay web:empty-root '.closed_at != null')"
komsu 'boş dizin'
px sh -c "echo '<b>statik</b></html>' > /var/www/vhosts/ornek.test/public/index.html; mv /var/www/vhosts/ornek.test/public/index.php /tmp/i.php; chown $U:$U /var/www/vhosts/ornek.test/public/index.html; chmod 600 /var/www/vhosts/ornek.test/public/index.html"
bulur 'okuma izni' web:permissions site_down
onar web:permissions; is 'izin onarımı' '200 fixed' "$CODE $(json .outcome)"
is 'dosya herkese yazılır olmaz' 644 "$(px stat -c %a /var/www/vhosts/ornek.test/public/index.html)"
px sh -c "rm /var/www/vhosts/ornek.test/public/index.html; mv /tmp/i.php /var/www/vhosts/ornek.test/public/index.php"

echo '» Kod hatası'
yaz() { must PUT "/api/domains/$1/files" "$(jq -nc --arg p "$2" --arg c "$3" '{path:$p,content:$c}')"; }
yaz "$D" public/index.php '<?php olmayan_islev();'
bulur 'PHP hatası' web:php-error site_down
has 'kanıtta dosya var, sunucu yolu yok' 'public/index.php' "$(json '[.findings[0].evidence[].text] | join(" ")')"; hasnt 'sunucu yolu maskeli' /var/www/vhosts "$(json '[.findings[0].evidence[].text] | join(" ")')"
yaz "$D" public/index.php '<?php echo "calisiyor"; ?></html>'
tani "$D" site_down; is 'düzelince bulgu kalmaz' '' "$CAUSES"

echo '» DNS'
must POST "/api/domains/$D/dns" '{"record_type":"AAAA","name":"@","content":"2001:db8::99","ttl":300}'; AAAA="$(json '.record.id // .id')"; must POST "/api/domains/$D/dns/local-apply"
bulur 'yanlış AAAA' dns:wrong-aaaa:ornek.test site_down
must DELETE "/api/domains/$D/dns/$AAAA"; must POST "/api/domains/$D/dns/local-apply"
tani "$D" site_down; is 'kayıt silinince olay kapanır' true "$(olay dns:wrong-aaaa:ornek.test '.closed_at != null')"

echo '» SSL ad uyuşmazlığı'
openssl req -x509 -newkey rsa:2048 -nodes -days 90 -subj /CN=Deneme-CA -keyout "$WORK/ca.key" -out "$WORK/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj /CN=baska.test -keyout "$WORK/k.pem" -out "$WORK/c.csr" 2>/dev/null; openssl x509 -req -days 90 -in "$WORK/c.csr" -CA "$WORK/ca.pem" -CAkey "$WORK/ca.key" -CAcreateserial -extfile <(echo subjectAltName=DNS:baska.test) -out "$WORK/c.pem" 2>/dev/null
sql() { px sh -c "PGPASSWORD=ci-only-pg-password psql -h 127.0.0.1 -p 5433 -U studio studio_panel -qtAc \"$1\""; }
sql "UPDATE domains SET ssl_status = true WHERE id = $D"
px sh -c "docker exec proxy-server mkdir -p /etc/nginx/deneme"; docker cp "$WORK/k.pem" "$NAME:/tmp/k.pem" >/dev/null; docker cp "$WORK/c.pem" "$NAME:/tmp/c.pem" >/dev/null
px sh -c "docker cp /tmp/k.pem proxy-server:/etc/nginx/deneme/ >/dev/null; docker cp /tmp/c.pem proxy-server:/etc/nginx/deneme/ >/dev/null; printf 'server { listen 443 ssl; server_name ornek.test www.ornek.test; ssl_certificate /etc/nginx/deneme/c.pem; ssl_certificate_key /etc/nginx/deneme/k.pem; default_type text/html; return 200 calisiyor; }\n' > /etc/nginx/conf.d/zz-deneme.conf; docker exec proxy-server nginx -s reload; sleep 1"
bulur 'sertifika adı uyuşmuyor' ssl:name:ornek.test,ssl:name:www.ornek.test ssl
px sh -c "rm /etc/nginx/conf.d/zz-deneme.conf; docker exec proxy-server nginx -s reload; sleep 1"; sql "UPDATE domains SET ssl_status = false WHERE id = $D"

echo '» Posta'
must POST "/api/domains/$D/mail" "{\"localPart\":\"bilgi\",\"password\":\"$TEST_PASSWORD\",\"quotaMb\":50}"; M="$(json '.account.id // .id')"
api GET "/api/domains/$D/dns"; for id in $(json '.records[] | select(.record_type == "MX") | .id'); do must DELETE "/api/domains/$D/dns/$id"; done
must POST "/api/domains/$D/dns" '{"record_type":"MX","name":"@","content":"smtp.google.com","priority":1,"ttl":300}'; must POST "/api/domains/$D/dns/local-apply"
tani "$D" mail_in; [[ ",$CAUSES," == *,mail:local-with-external-mx,* ]] && pass 'harici MX varken yerel teslim' || { MISSED=$((MISSED + 1)); fail "harici MX varken yerel teslim: $CAUSES"; }
onar mail:local-with-external-mx; is 'posta yönü çevrilir' 'fixed external' "$(json .outcome) $(api GET "/api/domains/$D/mail/routing"; json .routing)"
is 'yerel kutu silinmez' 1 "$(api GET "/api/domains/$D/mail"; json '[.. | objects | select(.local_part? == "bilgi")] | length')"
must PUT "/api/domains/$D/mail/routing" '{"routing":"local","confirm":true}'
px sh -c "d=/var/www/vhosts/ornek.test/mail/bilgi/cur; mkdir -p \$d; dd if=/dev/zero of=\$d/1700000000.M1P1.x,S=52428800:2,S bs=1M count=50 2>/dev/null; chown -R --reference=/var/www/vhosts/ornek.test/mail /var/www/vhosts/ornek.test/mail/bilgi; doveadm quota recalc -u bilgi@ornek.test 2>/dev/null || true"
tani "$D" mail_in; [[ ",$CAUSES," == *,mail:quota,* ]] && pass 'dolu kutu' || { MISSED=$((MISSED + 1)); fail "dolu kutu: $CAUSES"; note "$(json -c '[.checks[] | select(.service == "mail")]')"; }

echo '» Eklenti kaynaklı 500'
new_domain blog.test; W=$DOMAIN_ID
if install_wordpress "$W" blog.test; then
  must POST "/api/domains/$W/dns/local-apply"
  put_file "$W" public/wp-content/plugins/bozuk/bozuk.php '<?php
/* Plugin Name: Bozuk Eklenti */
if (get_option("bozuk_acik")) olmayan_islev();'
  B="$(px cat /var/lib/panel-state/site-users/blog.test)"; wpc() { px setpriv --reuid="$B" --regid="$B" --clear-groups env HOME=/tmp php84 -d memory_limit=512M /usr/local/share/wp-cli.phar --path=/var/www/vhosts/blog.test/public "$@" 2>&1; }
  wpc plugin activate bozuk >/dev/null; must POST /api/wordpress/discover "{\"domain_id\":$W}"; wpc option update bozuk_acik 1 >/dev/null
  OLD=$D; D=$W
  bulur 'düşüren eklenti bulunur' wordpress:plugins:bozuk wordpress
  onar wordpress:plugins:bozuk; is 'eklenti kapatılır ve site açılır' '200 fixed 200' "$CODE $(json .outcome) $(curl -s -o /dev/null -w '%{http_code}' -H 'Host: blog.test' "http://$IP/")"; [[ "$(json .outcome)" == fixed ]] || note "${BODY:0:600}"
  is 'eklentinin dosyası durur' ok "$(px test -f /var/www/vhosts/blog.test/public/wp-content/plugins/bozuk/bozuk.php && echo ok)"
  D=$OLD
else fail 'WordPress imajı indirilemedi'; fi

echo '» Metinler ve yetki'
tani "$D" full
api GET "/api/domains/$D/diagnosis/$RUN/texts"; REPLY="$(json .reply)"
is 'müşteri yanıtı biçimi' 'Merhaba,|İyi Çalışmalar' "$(head -1 <<<"$REPLY")|$(tail -1 <<<"$REPLY")"
has 'teknik rapor kural sürümünü yazar' 'kural sürümü' "$(json .technical)"
must POST "/api/domains/$D/customer-account" "{\"username\":\"musteri1\",\"email\":\"musteri@ornek.test\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/m.jar" musteri@ornek.test "$TEST_PASSWORD"
as() { api_as "$WORK/m.jar" "$@"; }
as GET /api/diagnosis; is 'müşteri yalnız kendi sitesini görür' ornek.test "$(json '[.domains[].domain_name] | join(",")')"
as POST "/api/domains/$K/diagnosis" '{"symptom":"full"}'; is 'başkasının sitesi ölçülemez' 404 "$CODE"
as GET "/api/domains/$D/diagnosis/$RUN"; is 'sunucu geneli müşteriye görünmez' 0 "$(json '[.checks[] | select(.key == "resource.server" or .key == "mail.ptr")] | length')"
as GET "/api/domains/$K/diagnosis/$RUN"; is 'başka sitenin ölçümü açılmaz' 404 "$CODE"
api POST "/api/domains/$D/diagnosis" '{"symptom":"http://169.254.169.254/"}'; is 'rastgele hedef kabul edilmez' 400 "$CODE"

echo '» Güvenilmeyen yönlendirme'
yaz "$K" public/index.php '<?php header("Location: http://169.254.169.254/latest/meta-data/"); http_response_code(302);'
tani "$K" site_down; has 'dış yönlendirme izlenmez, yalnız söylenir' 'Başka bir adrese' "$(json '.checks[] | select(.key == "web.redirect") | .detail')"

echo '» Değişiklikten sonra kendiliğinden'
sql "DELETE FROM diagnosis_runs"
api PUT "/api/domains/$D/web" '{"canonical":"both"}'
otomatik() { api GET "/api/domains/$D/diagnosis"; [[ "$(json '.runs[0].reason')" == change ]]; }
until_ok 200 otomatik && pass 'değişiklik sonrası ölçüm yapıldı' || fail "değişiklik sonrası ölçüm yok: $(json -c .runs)"
note "gerçek arızalarda kaçırılan: $MISSED, yanlış alarm: $FALSE"
is 'kaçırılan vaka ve yanlış alarm yok' '0 0' "$MISSED $FALSE"
