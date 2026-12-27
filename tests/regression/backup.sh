#!/usr/bin/env bash
# Yedek: alma, gerçekten yükleyerek doğrulama ve geri yükleme.
source "$(dirname "$0")/lib.sh"
start_panel

new_domain yedek.test; D=$DOMAIN_ID
put_file "$D" public/index.php '<?php echo "surum-1";'
put_file "$D" public/ozel.php '<?php file_put_contents(__DIR__."/ozel.dat","ozel-veri"); chmod(__DIR__."/ozel.dat",0600); mkdir(__DIR__."/kapali",0700); file_put_contents(__DIR__."/kapali/ic.txt","ic-veri"); mkdir(__DIR__."/saltokunur"); file_put_contents(__DIR__."/saltokunur/s.txt","salt-okunur"); chmod(__DIR__."/saltokunur",0555); echo "tamam";'
use_php "$D"
is 'site hazır' surum-1 "$(site yedek.test)"
is 'site yalnız kendisinin okuyabildiği dosya oluşturdu' tamam "$(site yedek.test /ozel.php)"
for engine in mysql postgres; do
  must POST "/api/domains/$D/databases" "{\"engine\":\"$engine\",\"dbName\":\"yedek$engine\",\"dbUser\":\"yedek$engine\"}"
  declare "PW_$engine=$(json .password)" "PORT_$engine=$(json .connection.port)"
done
my() { px env MYSQL_PWD="$PW_mysql" mariadb -h 127.0.0.1 -u yedekmysql yedekmysql -N -e "$1" 2>&1; }
pq() { px env PGPASSWORD="$PW_postgres" psql -h 127.0.0.1 -p "$PORT_postgres" -U yedekpostgres -d yedekpostgres -qtAc "$1" 2>&1; }
my "create table t(a varchar(20)); insert into t values ('mysql-1')" >/dev/null
pq "create table t(a text); insert into t values ('pg-1')" >/dev/null
# Site veritabanına kendi ayar dosyasındaki parolayla bağlanır.
put_file "$D" public/db.php "<?php \$m=new PDO('mysql:host=127.0.0.1;dbname=yedekmysql','yedekmysql','$PW_mysql'); \$p=new PDO('pgsql:host=127.0.0.1;port=$PORT_postgres;dbname=yedekpostgres','yedekpostgres','$PW_postgres'); echo \$m->query('select a from t')->fetchColumn().' '.\$p->query('select a from t')->fetchColumn();"
is 'site iki veritabanına bağlanıyor' 'mysql-1 pg-1' "$(site yedek.test /db.php)"
must POST "/api/domains/$D/ftp" "{\"username\":\"yedekftp\",\"password\":\"$TEST_PASSWORD\"}"
ftp_reads() { curl -sS -m 20 "ftp://$IP/public/saltokunur/s.txt" --user "yedekftp:$TEST_PASSWORD" 2>&1; }
must POST "/api/domains/$D/dns" '{"record_type":"A","name":"ozel.yedek.test","content":"203.0.113.77"}'
must POST "/api/domains/$D/dns/local-apply"
dns() { dig +short +time=3 @"$IP" "$@"; }
DKIM="$(dns default._domainkey.yedek.test TXT)"
must POST "/api/domains/$D/mail" "{\"localPart\":\"kutu\",\"password\":\"$TEST_PASSWORD\"}"
printf 'From: kutu@yedek.test\r\nTo: kutu@yedek.test\r\nSubject: saklanan\r\n\r\ngovde\r\n' > "$WORK/m.eml"
curl -sSk -m 30 --ssl-reqd --mail-from kutu@yedek.test --mail-rcpt kutu@yedek.test -T "$WORK/m.eml" "smtp://$IP:587" --user "kutu@yedek.test:$TEST_PASSWORD"
mail_there() { curl -sSk -m 20 "imaps://$IP/INBOX" --user "kutu@yedek.test:$TEST_PASSWORD" -X 'SEARCH SUBJECT saklanan' | grep -qE 'SEARCH [0-9]'; }
ok 'posta kutusunda ileti var' until_ok 40 mail_there

echo '» Alma ve doğrulama'
api POST "/api/domains/$D/backups"
is 'yedek alma' 201 "$CODE"; is 'yedek eksiksiz' true "$(json .complete)"; ARCHIVE="$(json .name)"
[[ "$CODE" == 201 ]] || die "yedek alınamadı: $BODY"
api POST "/api/domains/$D/backups/verify" "{\"name\":\"$ARCHIVE\"}"
is 'yedek gerçekten yüklenerek doğrulandı' 200 "$CODE"
[[ "$BODY" == *'"ok":true'* ]] && pass 'doğrulama sonucu sağlam' || fail "doğrulama sonucu sağlam — ${BODY:0:400}"
curl -sS -b "$JAR" "http://$IP/api/domains/$D/backups/download?name=$ARCHIVE" -o "$WORK/y.tar.gz"
listing="$(tar -tzf "$WORK/y.tar.gz")"
for part in yedek.test/public/index.php yedek.test/public/ozel.dat yedek.test/public/kapali/ic.txt _studio-panel/panel-records.json _studio-panel/dns-records.json _studio-panel/dkim.private _studio-panel/nginx.conf _studio-panel/db-mysql-yedekmysql.sql _studio-panel/db-postgres-yedekpostgres.sql; do
  has "arşivde var: $part" "$part" "$listing"
done
grep -q 'yedek.test/mail/kutu/.*/' <<<"$listing" && pass 'arşivde posta kutusu var' || fail 'arşivde posta kutusu var'

echo '» Geri yükleme'
must PUT "/api/domains/$D/files" '{"path":"public/index.php","content":"<?php echo \"bozuk\";"}'
must DELETE "/api/domains/$D/files?path=public/ozel.php"
my "update t set a='mysql-bozuk'" >/dev/null; pq "update t set a='pg-bozuk'" >/dev/null
is 'site bozuldu' bozuk "$(site yedek.test)"
api POST "/api/domains/$D/backups/restore" "{\"name\":\"$ARCHIVE\",\"confirm_domain\":\"yedek.test\",\"restore_databases\":true}"
is 'geri yükleme' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "${BODY:0:600}"
is 'site eski haline döndü' surum-1 "$(site yedek.test)"
is 'silinen dosya geri geldi ve çalışıyor' 200 "$(site_code yedek.test /ozel.php)"
is 'MariaDB verisi geri geldi' mysql-1 "$(my 'select a from t')"
is 'PostgreSQL verisi geri geldi' pg-1 "$(pq 'select a from t')"
ok 'posta iletisi geri yüklemeden sonra okunuyor' until_ok 20 mail_there
put_file "$D" public/sonra.php '<?php echo file_put_contents(__DIR__."/index.php.yeni","x") ? "yazdi" : "hata";'
is 'site geri yüklemeden sonra yazabiliyor' yazdi "$(site yedek.test /sonra.php)"

echo '» Hesapları ve ayarları geri yükleme'
MAIL_ID="$(api GET "/api/domains/$D/mail"; json '.accounts[0].id')"
must DELETE "/api/domains/$D/mail/$MAIL_ID"
must POST "/api/domains/$D/mail" "{\"localPart\":\"sonradan\",\"password\":\"$TEST_PASSWORD\"}"
must PUT "/api/domains/$D/runtime" '{"runtime_type":"static"}'; publish "$D"
api POST "/api/domains/$D/backups/restore" "{\"name\":\"$ARCHIVE\",\"confirm_domain\":\"yedek.test\",\"restore_settings\":true}"
is 'ayarlarla geri yükleme' '200 0' "$CODE $(json '.settings.failed|length')"; [[ "$(json '.settings.failed|length')" == 0 ]] || note "$(json -c .settings)"
ok 'silinen posta hesabı eski parolasıyla açılıyor' until_ok 20 mail_there
is 'yayın türü PHP hâline döndü' surum-1 "$(site yedek.test)"
is 'yedekten sonra açılan posta hesabı duruyor' 'kutu sonradan' "$(api GET "/api/domains/$D/mail"; json '[.accounts[].local_part]|sort|join(" ")')"

echo '» Panel hesapları ve ayarları'
must POST "/api/domains/$D/customer-account" "{\"username\":\"yedekmusteri\",\"email\":\"yedek@example.com\",\"password\":\"$TEST_PASSWORD\"}"
CJ="$WORK/customer.jar"; login "$CJ" yedek@example.com "$TEST_PASSWORD"
denied=''; for path in GET:/api/backups/panel POST:/api/backups/panel POST:/api/backups/panel/restore; do api_as "$CJ" "${path%%:*}" "${path#*:}"; denied+="$CODE "; done
is 'müşteri panel yedeğine erişemiyor' '403 403 403 ' "$denied"
must PUT /api/backups/schedule '{"enabled":true}'
ok 'zamanlanmış yedek panel ayarlarını da alıyor' px su - "$PANEL_USER" -c "cd $PANEL && ops/scripts/backup-run.sh"
ok 'zamanlanmış doğrulama' px su - "$PANEL_USER" -c "cd $PANEL && ops/scripts/backup-verify.sh"
must GET /api/backups/panel
is 'panel yedeği doğrulandı' '1 ok' "$(json '"\(.backups|length) \(.backups[0].verify_status)"')"; STATE="$(json '.backups[0].name')"

echo '» Boş bir sunucuda yeniden açma'
move_to_new_server
api POST /api/backups/panel/restore "{\"name\":\"$STATE\"}"; is 'domaini olmayan müşteri eklenmiyor, bildiriliyor' '200 true' "$CODE $(json '.notes|any(contains("yedek@example.com"))')"
until_ok 30 api GET /api/backups/recoverable
is 'taşınan domain listeleniyor' yedek.test "$(json '.domains[].domain_name')"
api POST /api/backups/recover "{\"domain_name\":\"yok.test\",\"name\":\"$ARCHIVE\"}"; is 'olmayan yedek reddediliyor' 404 "$CODE"
api POST /api/backups/recover "{\"domain_name\":\"../yedek.test\",\"name\":\"$ARCHIVE\"}"; is 'geçersiz ad reddediliyor' 400 "$CODE"
api POST /api/backups/recover "{\"domain_name\":\"yedek.test\",\"name\":\"$ARCHIVE\"}"
is 'domain yedekten açıldı' '201 0 0' "$CODE $(json '.databases_failed|length') $(json '.settings.failed|length')"
[[ "$CODE" == 201 ]] && note "$(json '.settings|tojson')" || note "${BODY:0:600}"
D="$(json .domain_id)"
is 'site açılıyor' surum-1 "$(site yedek.test)"
is 'site eski parolalarıyla veritabanlarına bağlanıyor' 'mysql-1 pg-1' "$(site yedek.test /db.php)"
is 'site kendi kullanıcısıyla çalışıyor' true "$(api GET "/api/domains/$D/isolation"; json .isolated)"
ok 'posta girişi ve eski ileti' until_ok 30 mail_there
is 'FTP girişi ve salt okunur klasör' salt-okunur "$(until_ok 20 ftp_reads; ftp_reads)"
is 'özel DNS kaydı yanıtlanıyor' 203.0.113.77 "$(dns ozel.yedek.test A)"
is 'DKIM açık anahtarı aynı' "$DKIM" "$(dns default._domainkey.yedek.test TXT)"
curl -sSk -m 30 --ssl-reqd --mail-from kutu@yedek.test --mail-rcpt kutu@yedek.test -T <(sed 's/saklanan/tasindi/' "$WORK/m.eml") "smtp://$IP:587" --user "kutu@yedek.test:$TEST_PASSWORD"
signed() { curl -sSk -m 20 "imaps://$IP/INBOX;MAILINDEX=2" --user "kutu@yedek.test:$TEST_PASSWORD" | grep -q '^DKIM-Signature:.*'; }
ok 'yeni ileti geri gelen DKIM anahtarıyla imzalanıyor' until_ok 40 signed
api POST /api/backups/recover "{\"domain_name\":\"yedek.test\",\"name\":\"$ARCHIVE\"}"; is 'kayıtlı domain ikinci kez açılmıyor' 409 "$CODE"
api POST /api/backups/panel/restore "{\"name\":\"$STATE\"}"; is 'panel hesapları geri yüklendi' '200 0' "$CODE $(json '.failed|length')"; note "$(json 'tojson')"
login "$CJ" yedek@example.com "$TEST_PASSWORD"; is 'müşteri eski parolasıyla giriyor' 200 "$CODE"
api_as "$CJ" GET /api/domains; is 'müşteri yine yalnız kendi domainini görüyor' yedek.test "$(json '[.domains[].domain_name]|join(",")')"
login "$WORK/yonetici.jar" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"; is 'yeni sunucunun yönetici parolası değişmedi' 200 "$CODE"
must GET /api/backups/schedule; is 'otomatik yedekleme ayarı döndü' true "$(json .enabled)"
must GET '/api/audit?kind=change'; is 'eski işlem geçmişi döndü' true "$(json '.events|any(.id<0)')"
api POST /api/backups/panel/restore "{\"name\":\"$STATE\"}"; is 'ikinci kez yüklemek bir şey eklemiyor' '200 0' "$CODE $(json '.restored|length')"

echo '» Birden çok domaini olan müşteri'
new_domain ikinci.test; SECOND=$DOMAIN_ID
px sh -c "set -a; . $PANEL/.env.loopkit; psql \"\$DATABASE_URL\" -qc \"UPDATE domains SET user_id = (SELECT user_id FROM domains WHERE id=$D) WHERE id=$SECOND\"" >/dev/null || die 'ikinci domain müşteriye bağlanamadı'
api DELETE "/api/domains/$SECOND/customer-account"; is 'bir domainden erişim kaldırılınca hesap kalıyor' '200 true' "$CODE $(json .account_kept)"
must GET /api/domains; is 'müşterinin diğer domaini silinmedi' 'ikinci.test yedek.test' "$(json '[.domains[].domain_name]|sort|join(" ")')"
login "$CJ" yedek@example.com "$TEST_PASSWORD"; api_as "$CJ" GET /api/domains; is 'müşteri yalnız kalan domainini görüyor' yedek.test "$(json '[.domains[].domain_name]|join(",")')"
api DELETE "/api/domains/$D/customer-account"; is 'son domainden kaldırılınca hesap siliniyor' '200 false' "$CODE $(json .account_kept)"
login "$CJ" yedek@example.com "$TEST_PASSWORD"; is 'silinen hesap giremiyor' 401 "$CODE"
