#!/usr/bin/env bash
# Yedek: alma, gerçekten yükleyerek doğrulama ve geri yükleme.
source "$(dirname "$0")/lib.sh"
start_panel

new_domain yedek.test; D=$DOMAIN_ID
put_file "$D" public/index.php '<?php echo "surum-1";'
put_file "$D" public/ozel.php '<?php file_put_contents(__DIR__."/ozel.dat","ozel-veri"); chmod(__DIR__."/ozel.dat",0600); mkdir(__DIR__."/kapali",0700); file_put_contents(__DIR__."/kapali/ic.txt","ic-veri"); echo "tamam";'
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
for part in yedek.test/public/index.php yedek.test/public/ozel.dat yedek.test/public/kapali/ic.txt _studio-panel/panel-records.json _studio-panel/dns-records.json _studio-panel/db-mysql-yedekmysql.sql _studio-panel/db-postgres-yedekpostgres.sql; do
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
