#!/usr/bin/env bash
# Kalıcılık ve boşta kaynak tüketimi.
source "$(dirname "$0")/lib.sh"
start_panel
sleep 60 # açılış yükü ölçüme karışmasın
usage() {
  note "$1 boşta: $(docker stats --no-stream --format 'CPU {{.CPUPerc}}, RAM {{.MemUsage}}' "$NAME")"
}
usage 'boş panel'
note "imaj boyutu: $(( $(docker image inspect -f '{{.Size}}' "$IMAGE") / 1048576 )) MiB"

new_domain kalici.test; D=$DOMAIN_ID
put_file "$D" public/index.php '<?php echo "kalici-php";'
use_php "$D"
must POST "/api/domains/$D/ftp" "{\"username\":\"kaliciftp\",\"password\":\"$TEST_PASSWORD\"}"
must POST "/api/domains/$D/mail" "{\"localPart\":\"kutu\",\"password\":\"$TEST_PASSWORD\"}"
must POST "/api/domains/$D/databases" '{"engine":"mysql","dbName":"kalicidb","dbUser":"kalicidb"}'; PW="$(json .password)"
my() { px env MYSQL_PWD="$PW" mariadb -h 127.0.0.1 -u kalicidb kalicidb -N -e "$1" 2>&1; }
my "create table t(a int); insert into t values (42)" >/dev/null
alive() { # alive <ne zaman>
  is "$1: PHP sitesi" kalici-php "$(site kalici.test)"
  is "$1: DNS" "$IP" "$(dig +short +time=3 @"$IP" kalici.test A)"
  ok "$1: FTP" until_ok 90 curl -s -m 10 "ftp://$IP/" --user "kaliciftp:$TEST_PASSWORD"
  ok "$1: IMAP" until_ok 90 curl -sk -m 10 "imaps://$IP/" --user "kutu@kalici.test:$TEST_PASSWORD"
  is "$1: veritabanı" 42 "$(my 'select a from t')"
  api GET /api/domains; is "$1: panel oturumu ve kayıtlar" kalici.test "$(json '.domains[0].domain_name')"
}
alive 'ilk kurulum'
docker restart -t 60 "$NAME" >/dev/null; sleep 3
until_ok 240 curl -fsS "http://$IP/api/health" || die 'yeniden başlatmadan sonra açılmadı'
until_ok 60 sh -c "curl -fsS -H 'Host: kalici.test' http://$IP/ | grep -q kalici-php"
alive 'yeniden başlatma'
recreate_panel
alive 'konteyner yenileme'
usage 'bir siteli panel'
