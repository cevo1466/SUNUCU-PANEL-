#!/usr/bin/env bash
# Yedek merkezi: artımlı zincir, seçmeli geri yükleme, tam hesap ve boş sunucuda kurtarma tatbikatı.
source "$(dirname "$0")/lib.sh"
start_panel
BACKUPS="$DATA/vhosts/studio-panel/ops/backups"
sql() { px sh -c "PGPASSWORD=ci-only-pg-password psql -h 127.0.0.1 -p 5433 -U studio studio_panel -qtAc \"$1\""; }
yaz() { must PUT "/api/domains/$1/files" "$(jq -nc --arg p "$2" --arg c "$3" '{path:$p,content:$c}')"; }
yedek() { api POST "/api/domains/$1/backups" "{\"mode\":\"$2\"}"; [[ "$CODE" == 201 ]] || die "yedek alınamadı: $CODE $BODY"; ARCHIVE="$(json .name)"; MODE="$(json .mode)"; }
dogrula() { api POST "/api/domains/$1/backups/verify" "{\"name\":\"$2\"}"; SAGLAM="$(json .ok)"; }
# geri <id> <alan adı> <arşiv> <parçalar JSON>: işi başlatır, bitmesini bekler; JOB iş kaydıdır
bekle() { local path="$1" id="$2"; is_done() { api GET "$path"; JOB="$(json -c ".jobs[] | select(.id == $id)")"; [[ "$(jq -r .status <<<"$JOB")" != running ]]; }; until_ok 180 is_done || die "iş bitmedi: $JOB"; STATUS="$(jq -r .status <<<"$JOB")"; }
geri() {
  api POST "/api/domains/$1/backups/restore-items" "{\"name\":\"$3\",\"confirm_domain\":\"$2\",\"items\":$4}"
  [[ "$CODE" == 202 ]] || { STATUS="$CODE"; JOB="$BODY"; return 0; }
  bekle "/api/domains/$1/backups/jobs" "$(json .job_id)"
}
tamam() { is "$1" ok "$STATUS"; [[ "$STATUS" == ok ]] || note "${JOB:0:700}"; }

new_domain ornek.test; D=$DOMAIN_ID
put_file "$D" public/index.php '<?php echo "surum-1";'
use_php "$D"
put_file "$D" public/ozel.php '<?php $d=__DIR__; file_put_contents("$d/ozel.dat","ozel"); chmod("$d/ozel.dat",0600); mkdir("$d/salt"); file_put_contents("$d/salt/s.txt","salt"); chmod("$d/salt",0555); file_put_contents("$d/buyuk.bin", random_bytes(3000000)); for($i=0;$i<40;$i++) file_put_contents("$d/f$i.txt","dosya $i"); mkdir("$d/[tuhaf] ad"); file_put_contents("$d/[tuhaf] ad/ş*.txt","tuhaf"); symlink("index.php","$d/bag.php"); echo "ok";'
is 'site dosyalarını kendisi oluşturdu' ok "$(site ornek.test /ozel.php)"
must POST "/api/domains/$D/databases" '{"engine":"mysql","dbName":"ornekdb","dbUser":"ornekdb"}'; DBPW="$(json .password)"
my() { px env MYSQL_PWD="$DBPW" mariadb -h 127.0.0.1 -u ornekdb "${2:-ornekdb}" -N -e "$1" 2>&1; }
my "create table t(a varchar(20)); insert into t values ('kayit-1')" >/dev/null
must POST "/api/domains/$D/mail" "{\"localPart\":\"bilgi\",\"password\":\"$TEST_PASSWORD\"}"
gonder() { printf 'From: bilgi@ornek.test\r\nTo: bilgi@ornek.test\r\nSubject: %s\r\n\r\ngovde\r\n' "$1" > "$WORK/m.eml"; curl -sSk -m 30 --ssl-reqd --mail-from bilgi@ornek.test --mail-rcpt bilgi@ornek.test -T "$WORK/m.eml" "smtp://$IP:587" --user "bilgi@ornek.test:$TEST_PASSWORD"; }
var() { curl -sSk -m 20 "imaps://$IP/${2:-INBOX}" --user "bilgi@ornek.test:$TEST_PASSWORD" -X "SEARCH SUBJECT $1" 2>/dev/null | grep -qE 'SEARCH [0-9]'; }
gonder ilk; ok 'ilk ileti kutuda' until_ok 40 var ilk
must POST "/api/domains/$D/dns" '{"record_type":"A","name":"ozel.ornek.test","content":"203.0.113.77"}'; must POST "/api/domains/$D/dns/local-apply"

echo '» Artımlı zincir'
yedek "$D" incremental; is 'dayanağı olmayan ilk yedek tam alınır' full "$MODE"; A1=$ARCHIVE
yaz "$D" public/index.php '<?php echo "surum-2";'; must DELETE "/api/domains/$D/files?path=public/f1.txt"
put_file "$D" public/yeni.txt yeni; my "update t set a='kayit-2'" >/dev/null
sleep 1; yedek "$D" incremental; is 'ikinci yedek artımlı' incremental "$MODE"; A2=$ARCHIVE
is 'yalnız değişen birkaç dosya girdi' true "$(json '.changed_files > 0 and .changed_files < 25')"; note "değişen: $(json .changed_files)"
S1="$(sudo stat -c %s "$BACKUPS/ornek.test/$A1")"; S2="$(sudo stat -c %s "$BACKUPS/ornek.test/$A2")"; (( S2 * 5 < S1 )) && pass "artımlı arşiv küçük ($S1 → $S2 bayt)" || fail "artımlı arşiv küçük değil ($S1 → $S2)"
yaz "$D" public/index.php '<?php echo "surum-3";'; sleep 1; yedek "$D" incremental; A3=$ARCHIVE
dogrula "$D" "$A3"; is 'zincir gerçekten açılıp yüklenerek doğrulandı' true "$SAGLAM"; [[ "$(json .ok)" == true ]] || note "$BODY"
is 'doğrulama zinciri ve süreyi ölçer' '3 true' "$(json '"\(.detail.archives // 0) \(.detail.duration_ms > 0)"')"
api DELETE "/api/domains/$D/backups?name=$A1"; is 'zincirin dayandığı yedek silinemez' 409 "$CODE"; has 'nedeni söylenir' '2 artımlı yedek' "$BODY"
curl -sS -b "$JAR" "http://$IP/api/domains/$D/backups/download?name=$A3" -o "$WORK/z.tar.gz"; list="$(tar -tzf "$WORK/z.tar.gz")"
has 'indirilen artımlı yedek tek başına tamdır' ornek.test/public/buyuk.bin "$list"; hasnt 'silinen dosya geri gelmez' public/f1.txt "$list"
is 'indirilen arşivde son sürüm var' '<?php echo "surum-3";' "$(tar -xzOf "$WORK/z.tar.gz" ornek.test/public/index.php)"
is 'hazırlık klasörleri temizlenir' 0 "$(sudo sh -c "ls -A '$BACKUPS/.restore' '$BACKUPS/.staging' 2>/dev/null | grep -c '^[a-z]'")"

echo '» Zincir bozulursa'
sudo cp -a "$BACKUPS/ornek.test/$A2" "$WORK/a2"; sudo mv "$BACKUPS/ornek.test/${A2%.inc.tgz}.manifest.json" "$WORK/a2.m"; sudo rm "$BACKUPS/ornek.test/$A2"
dogrula "$D" "$A3"; is 'ortası eksik zincir sağlam sayılmaz' false "$SAGLAM"; has 'neyin eksik olduğu söylenir' 'zinciri kopuk' "$BODY"
sudo cp -a "$WORK/a2" "$BACKUPS/ornek.test/$A2"; sudo mv "$WORK/a2.m" "$BACKUPS/ornek.test/${A2%.inc.tgz}.manifest.json"

echo '» Yedeğin içi ve önizleme'
api GET "/api/domains/$D/backups/contents?name=$A2&path=public"; is 'klasör içi listelenir' '200 true' "$CODE $(json '[.entries[].name] | (index("yeni.txt") != null and index("f1.txt") == null and index("salt") != null)')"
is 'veritabanı ve posta kutusu görünür' 'ornekdb bilgi true' "$(json '"\(.databases[0].name) \(.mailboxes[0].local_part) \(.mailboxes[0].messages >= 1)"')"
api GET "/api/domains/$D/backups/contents?name=$A2&path=../.."; is 'dışarı çıkan yol' 404 "$CODE"
I='[{"kind":"files","paths":["public"]}]'
api POST "/api/domains/$D/backups/preview" "{\"name\":\"$A1\",\"items\":$I}"
is 'önizleme: 1 eksik, 1 değişmiş' '1 1' "$(json '"\(.items[0].added) \(.items[0].changed)"')"; [[ "$CODE" == 200 ]] || note "$BODY"
is 'önizleme dokunmaz' surum-3 "$(site ornek.test)"

echo '» Dosya geri yükleme'
geri "$D" ornek.test "$A1" "$I"; tamam 'klasör geri yüklendi'
is 'eski sürüm döndü, sonradan eklenen dosya durur' 'surum-1 yeni' "$(site ornek.test) $(site ornek.test /yeni.txt)"
is 'silinen dosya döndü' 'dosya 1' "$(site ornek.test /f1.txt)"
kept="$(jq -r '.steps[0].notes[0]' <<<"$JOB" | grep -o 'geri-yukleme-oncesi-[^/]*')"
is 'önceki hâl kenarda' '<?php echo "surum-3";' "$(px cat "/var/www/vhosts/ornek.test/$kept/public/index.php")"
U="$(px cat /var/lib/panel-state/site-users/ornek.test)"; is 'dosyalar sitenin kullanıcısına ait' "$U $U" "$(px stat -c '%u %g' /var/www/vhosts/ornek.test/public/index.php)"
is 'kimsenin okuyamadığı dosya ve salt okunur klasör izniyle durur' '600 555' "$(px stat -c %a /var/www/vhosts/ornek.test/public/ozel.dat /var/www/vhosts/ornek.test/public/salt | tr '\n' ' ' | sed 's/ $//')"
geri "$D" ornek.test "$A3" '[{"kind":"files","paths":["public/index.php"],"conflict":"both"}]'; tamam 'iki sürüm yan yana'
is 'bugünkü dosya değişmedi' 'surum-1 1' "$(site ornek.test) $(px sh -c 'ls /var/www/vhosts/ornek.test/public/index.yedek-*.php | wc -l')"
geri "$D" ornek.test "$A3" '[{"kind":"files","paths":["public/index.php"],"conflict":"skip"}]'; is 'atla: dosyaya dokunulmaz' 'ok surum-1' "$STATUS $(site ornek.test)"
geri "$D" ornek.test "$A2" '[{"kind":"files","paths":["public/[tuhaf] ad","public/index.php"],"dest":"inceleme"}]'; tamam 'başka klasöre açma'
is 'desen karakterli ad ve eski sürüm' 'tuhaf <?php echo "surum-2";' "$(px cat '/var/www/vhosts/ornek.test/inceleme/public/[tuhaf] ad/ş*.txt') $(px cat /var/www/vhosts/ornek.test/inceleme/public/index.php)"
geri "$D" ornek.test "$A2" '[{"kind":"files","paths":["public/hic-olmadi.txt"]}]'; is 'yedekte olmayan dosya' 409 "$STATUS"
geri "$D" ornek.test "$A2" '[{"kind":"files","paths":["../komsu"]}]'; is 'dışarı çıkan yol reddedilir' 400 "$STATUS"
geri "$D" ornek.test "$A2" '[{"kind":"files","paths":["mail/bilgi"]}]'; is 'posta klasörü dosya sayılmaz' 400 "$STATUS"
geri "$D" yanlis.test "$A2" "$I"; is 'alan adı yanlış yazılınca başlamaz' 400 "$STATUS"
px setpriv --reuid="$U" --regid="$U" --clear-groups sh -c 'cd /var/www/vhosts/ornek.test && mkdir tuzak && rm -rf inceleme && ln -s /var/www/vhosts/ornek.test/../ inceleme'
geri "$D" ornek.test "$A2" '[{"kind":"files","paths":["public/index.php"],"dest":"inceleme"}]'; [[ "$STATUS" != ok ]] && pass "bağ üzerinden dışarı yazılmaz ($STATUS)" || fail 'bağ izlendi'
is 'dışarıda klasör oluşmadı' yok "$(px sh -c 'test -e /var/www/vhosts/public && echo var || echo yok')"
px rm /var/www/vhosts/ornek.test/inceleme

echo '» Veritabanı'
my "update t set a='bugun'" >/dev/null
geri "$D" ornek.test "$A1" '[{"kind":"database","engine":"mysql","name":"ornekdb","as":"eskihali","password":"Deneme-parola-1"}]'; tamam 'yeni adla açma'
is 'canlı veritabanı değişmedi, eski hâl yanında' 'bugun kayit-1' "$(my 'select a from t') $(px env MYSQL_PWD=Deneme-parola-1 mariadb -h 127.0.0.1 -u eskihali eskihali -N -e 'select a from t' 2>&1)"
hasnt 'parola iş kaydına yazılmaz' Deneme-parola "$(sql 'SELECT steps::text FROM backup_jobs')"
geri "$D" ornek.test "$A1" '[{"kind":"database","engine":"mysql","name":"ornekdb"}]'; tamam 'yerine geri yükleme'
is 'yedekteki kayıt' kayit-1 "$(my 'select a from t')"; SAFE="$(jq -r .safety_archive <<<"$JOB")"
geri "$D" ornek.test "$SAFE" '[{"kind":"database","engine":"mysql","name":"ornekdb"}]'; is 'güvenlik yedeğiyle geri dönülür' 'ok bugun' "$STATUS $(my 'select a from t')"

echo '» Posta kutusu'
BOX=/var/www/vhosts/ornek.test/mail/bilgi
curl -sSk -m 20 "imaps://$IP/INBOX" --user "bilgi@ornek.test:$TEST_PASSWORD" -X 'STORE 1 +FLAGS (\Deleted)' >/dev/null; curl -sSk -m 20 "imaps://$IP/INBOX" --user "bilgi@ornek.test:$TEST_PASSWORD" -X EXPUNGE >/dev/null
gonder sonraki; ok 'yeni ileti geldi, eskisi silindi' until_ok 40 var sonraki; var ilk && fail 'ileti silinmedi'
geri "$D" ornek.test "$A2" '[{"kind":"mailbox","local_part":"bilgi"}]'; tamam 'kutu birleştirildi'
ok 'silinen ileti döndü' until_ok 20 var ilk; ok 'yeni ileti duruyor' var sonraki
geri "$D" ornek.test "$A2" '[{"kind":"mailbox","local_part":"bilgi"}]'; has 'ikinci kez yüklemek çoğaltmaz' ': 0 ileti' "$JOB"
geri "$D" ornek.test "$A2" '[{"kind":"mailbox","local_part":"bilgi","mode":"folder"}]'; tamam 'ayrı klasöre'
F="$(curl -sSk -m 20 "imaps://$IP/" --user "bilgi@ornek.test:$TEST_PASSWORD" -X 'LSUB "" "*"' | grep -o 'Yedek-[0-9TZ-]*' | head -1)"; [[ -n "$F" ]] && ok 'klasör abone listesinde ve iletisi okunuyor' var ilk "$F" || { fail 'klasör görünmüyor'; note "$(px ls -la $BOX)"; }

echo '» DNS ve ayarlar'
api GET "/api/domains/$D/dns"; must DELETE "/api/domains/$D/dns/$(json '.records[] | select(.content == "203.0.113.77") | .id')"
must POST "/api/domains/$D/dns" '{"record_type":"A","name":"sonra.ornek.test","content":"203.0.113.88"}'; must POST "/api/domains/$D/dns/local-apply"
dns() { dig +short +time=3 @"$IP" "$@"; }
geri "$D" ornek.test "$A2" '[{"kind":"dns"}]'; is 'eksik kayıt eklendi, yenisi durdu' 'ok 203.0.113.77 203.0.113.88' "$STATUS $(dns ozel.ornek.test A) $(dns sonra.ornek.test A)"
geri "$D" ornek.test "$A2" '[{"kind":"dns","mode":"replace"}]'; is 'yedekteki bölge birebir' 'ok 203.0.113.77 ' "$STATUS $(dns ozel.ornek.test A) $(dns sonra.ornek.test A)"
must PUT "/api/domains/$D/web" '{"php":{"memory_mb":192},"noindex":true}'; must POST "/api/domains/$D/aliases" '{"name":"ek.test","kind":"alias"}'
sleep 1; yedek "$D" incremental; A5=$ARCHIVE
must PUT "/api/domains/$D/web" '{"php":{"memory_mb":128},"noindex":false}'; api GET "/api/domains/$D/web"; must DELETE "/api/domains/$D/aliases/$(json '.aliases[] | select(.name == "ek.test") | .id')"
yaz "$D" public/index.php '<?php echo ini_get("memory_limit");'
geri "$D" ornek.test "$A5" '[{"kind":"settings","parts":["site"]}]'; tamam 'site ayarı'
is 'PHP ayarı ve ek ad döndü' '192M 192M' "$(site ornek.test) $(site ek.test)"
is 'yalnız istenen parça değişti: arama motoru başlığı' noindex "$(curl -sI -H 'Host: ornek.test' "http://$IP/" | tr -d '\r' | sed -n 's/^[Xx]-[Rr]obots-[Tt]ag: \(noindex\).*/\1/p')"

echo '» v2 yedeği (dosya listesi olmayan)'
sudo mkdir "$WORK/v2"; sudo tar -xzpf "$BACKUPS/ornek.test/$A1" -C "$WORK/v2"; sudo rm "$WORK/v2/_studio-panel/files.jsonl"
OLD=2026-01-02T03-04-05Z; sudo sh -c "cd '$WORK/v2' && jq '.parts |= map(select(.path | endswith(\"files.jsonl\") | not))' _studio-panel/manifest.json > m && mv m _studio-panel/manifest.json && cp _studio-panel/manifest.json '$BACKUPS/ornek.test/$OLD.manifest.json' && tar -czpf '$BACKUPS/ornek.test/$OLD.tar.gz' ornek.test _studio-panel && chown --reference='$BACKUPS/ornek.test/$A1' '$BACKUPS/ornek.test/$OLD'*"
dogrula "$D" "$OLD.tar.gz"; is 'eski biçimli yedek doğrulanır' true "$SAGLAM"
api GET "/api/domains/$D/backups/contents?name=$OLD.tar.gz&path=public"; is 'eski yedeğin içi listelenir' true "$(json '[.entries[].name] | index("f1.txt") != null')"
geri "$D" ornek.test "$OLD.tar.gz" '[{"kind":"files","paths":["public/index.php"]}]'; is 'eski yedekten tek dosya' 'ok surum-1' "$STATUS $(site ornek.test)"

echo '» Yetki'
new_domain komsu.test; K=$DOMAIN_ID; yedek "$K" full; AK=$ARCHIVE
must POST "/api/domains/$D/customer-account" "{\"username\":\"musteri\",\"email\":\"musteri@example.com\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/m.jar" musteri@example.com "$TEST_PASSWORD"; as() { api_as "$WORK/m.jar" "$@"; }
codes=''; as GET "/api/domains/$K/backups/contents?name=$AK"; codes+="$CODE "; as POST "/api/domains/$K/backups/preview" "{\"name\":\"$AK\",\"items\":$I}"; codes+="$CODE "; as POST "/api/domains/$K/backups/restore-items" "{\"name\":\"$AK\",\"confirm_domain\":\"komsu.test\",\"items\":$I}"; codes+="$CODE "; as GET "/api/domains/$K/backups/jobs"; codes+="$CODE"
is 'başkasının yedeği' '404 404 404 404' "$codes"
as POST "/api/domains/$D/backups/preview" "{\"name\":\"$AK\",\"items\":$I}"; is 'komşunun arşivi kendi sitesinden açılmaz' 404 "$CODE"
codes=''; for item in '{"kind":"dns"}' '{"kind":"settings","parts":["ssl"]}'; do as POST "/api/domains/$D/backups/restore-items" "{\"name\":\"$A2\",\"confirm_domain\":\"ornek.test\",\"items\":[$item]}"; codes+="$CODE "; done; as GET /api/backups/overview; codes+="$CODE "; as PUT "/api/domains/$D/backups/policy" '{"policy":null}'; codes+="$CODE "; as POST /api/backups/accounts/1/backup; codes+="$CODE"
is 'DNS, SSL, plan ve hesap yedeği yöneticinin' '403 403 403 403 403' "$codes"
as POST "/api/domains/$D/backups/restore-items" "{\"name\":\"$A2\",\"confirm_domain\":\"ornek.test\",\"items\":[{\"kind\":\"files\",\"paths\":[\"public/index.php\"]}]}"; is 'müşteri kendi dosyasını geri yükler' 202 "$CODE"
bekle "/api/domains/$D/backups/jobs" "$(json .job_id)"; is 'müşterinin dosyası döndü' 'ok surum-2' "$STATUS $(site ornek.test)"
is 'işlem kaydında' true "$(api GET '/api/audit?limit=100'; json '[.events[] | select(.label == "Yedekten seçilen parçalar geri yüklendi")] | length > 5')"

echo '» Plan, sürüm sınırı ve zamanlama'
H="$(px date -u +%-H)"
must PUT "/api/domains/$D/backups/policy" "{\"policy\":{\"mode\":\"incremental\",\"full_every\":3,\"keep\":2,\"frequency\":\"daily\",\"hour\":$H}}"; is 'sitenin kendi planı' 'false 2' "$(json '"\(.inherited) \(.keep)"')"
modes=''; for _ in 1 2 3 4; do sleep 1; api POST "/api/domains/$D/backups"; modes+="$(json .mode) "; done
has 'üç yedekte bir tam alınır' full "$modes"; has 'arası artımlıdır' incremental "$modes"
api GET "/api/domains/$D/backups"; n="$(json '.backups | length')"; (( n >= 2 && n <= 6 )) && pass "sınır zinciri koparmadan uygulanır ($n arşiv)" || fail "sürüm sayısı: $n"
broken=0; for name in $(json '.backups[].name'); do dogrula "$D" "$name"; [[ "$SAGLAM" == true ]] || { broken=$((broken + 1)); note "$name: $(json .error)"; }; done; is 'kalan her sürüm açılıyor' 0 "$broken"
must PUT /api/backups/schedule "{\"enabled\":true,\"policy\":{\"mode\":\"full\",\"full_every\":7,\"keep\":null,\"frequency\":\"daily\",\"hour\":$(( (H + 12) % 24 ))}}"
sql "UPDATE backup_runs SET started_at = started_at - interval '2 days'"; due="$(px su - "$PANEL_USER" -c "cd $PANEL && node ops/scripts/backup-cli.mjs due")"
if (( $(px date -u +%-M) >= 40 )); then is 'yalnız zamanı gelen site' ornek.test "$due"; else is 'saat gelmeden kimse' '' "$due"; fi
api GET /api/backups/overview; is 'genel durum: alan, tahmin, ölçülmüş süre' 'true true true' "$(json '"\(.disk.free_bytes > 0) \(.disk.next_run_bytes > 0) \(.scopes[] | select(.scope == "ornek.test") | .verify_ms > 0)"')"

echo '» Tam hesap'
M="$(sql "SELECT id FROM users WHERE email = 'musteri@example.com'")"
sql "UPDATE domains SET user_id = $M WHERE id = $K" >/dev/null
api POST "/api/backups/accounts/$M/backup"; bekle /api/backups/jobs "$(json .job_id)"; is 'hesabın iki sitesi yedeklendi' 'ok 2' "$STATUS $(jq '.steps | length' <<<"$JOB")"
must DELETE "/api/domains/$K" '{"confirm":"komsu.test"}'
yaz "$D" public/index.php '<?php echo "bozuk";'
api POST "/api/backups/accounts/$M/plan"; is 'silinen site de yedekteki sahibinden bulunur' 'komsu.test ornek.test' "$(json '[.sites[].domain_name] | sort | join(" ")')"
api POST "/api/backups/accounts/$M/restore" '{"confirm_email":"baska@example.com"}'; is 'yanlış e-posta' 400 "$CODE"
api POST "/api/backups/accounts/$M/restore" '{"confirm_email":"musteri@example.com"}'; bekle /api/backups/jobs "$(json .job_id)"; tamam 'hesap geri yüklendi'
is 'site döndü' surum-2 "$(site ornek.test)"; login "$WORK/m.jar" musteri@example.com "$TEST_PASSWORD"; as GET /api/domains; is 'silinen site aynı müşteriye açıldı' 'komsu.test ornek.test' "$(json '[.domains[].domain_name] | sort | join(" ")')"

echo '» Kurtarma tatbikatı: boş sunucu'
openssl req -x509 -newkey rsa:2048 -nodes -days 90 -subj /CN=ornek.test -addext basicConstraints=critical,CA:FALSE -addext subjectAltName=DNS:ornek.test,DNS:www.ornek.test -keyout "$WORK/k.pem" -out "$WORK/c.pem" 2>/dev/null
api GET "/api/domains/$D"; api POST "/api/domains/$D/ssl/custom" "$(jq -nc --rawfile c "$WORK/c.pem" --rawfile k "$WORK/k.pem" '{certificate:$c,privateKey:$k}')"; is 'özel sertifika kuruldu' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "${BODY:0:300}"
cert() { openssl s_client -connect "$IP:443" -servername ornek.test </dev/null 2>/dev/null | openssl x509 -noout -fingerprint 2>/dev/null; }
api GET "/api/dns-server/zones/$D"; for _ in 1 2 3 4 5; do api POST "/api/dns-server/zones/$D/dnssec" "{\"password\":\"$ADMIN_PASSWORD\",\"action\":\"enable\"}"; [[ "$CODE" == 429 ]] || break; sleep 20; done; is 'bölge imzalandı' 200 "$CODE"
key() { px dig +time=2 @127.0.0.1 ornek.test DNSKEY +noall +answer | awk '$5==257' | sort | tail -1 | tr -s ' \t' ' '; }
for _ in 1 2 3 4 5; do api POST /api/backups/recovery-key "{\"password\":\"$ADMIN_PASSWORD\"}"; [[ "$CODE" == 429 ]] || break; sleep 20; done; RK="$(json .key)"
sleep 1; yedek "$D" full; LAST=$ARCHIVE; TAKEN="$(date +%s)"; must POST /api/backups/panel; must GET /api/backups/panel; STATE="$(json '.backups[0].name')"
ozet() { # içerik, kayıt, ileti, erişim, sertifika ve DNSSEC anahtarı
  px sh -c 'cd /var/www/vhosts/ornek.test && find public -type f -exec sha256sum {} + | sort | sha256sum | cut -c1-16'
  my 'select a from t'; var ilk && echo ileti; cert; key
  login "$WORK/m2.jar" musteri@example.com "$TEST_PASSWORD"; echo "giriş $CODE"
}
BEFORE="$(ozet)"; my "insert into t values ('yedekten-sonra')" >/dev/null; LOST="$(date +%s)"
move_to_new_server; START="$(date +%s)"
api POST /api/backups/recover "{\"domain_name\":\"ornek.test\",\"name\":\"$LAST\"}"; is 'site açıldı' '201 0 0' "$CODE $(json '.databases_failed|length') $(json '.settings.failed|length')"; [[ "$CODE" == 201 ]] && note "$(json -c .settings)" || note "${BODY:0:500}"
D="$(json .domain_id)"; api POST /api/backups/panel/restore "{\"name\":\"$STATE\"}"; is 'hesaplar' 200 "$CODE"
for _ in 1 2 3 4 5; do api POST /api/backups/panel/restore-security "$(jq -nc --arg n "$STATE" --arg k "$RK" --arg p "$ADMIN_PASSWORD" '{name:$n,key:$k,password:$p}')"; [[ "$CODE" == 429 ]] || break; sleep 20; done; is 'DNSSEC anahtarları' '200 0' "$CODE $(json '.failed|length')"
until_ok 60 var ilk; END="$(date +%s)"; until_ok 30 key >/dev/null
AFTER="$(ozet)"; [[ "$BEFORE" == "$AFTER" ]] && pass 'içerik, veritabanı, ileti, müşteri girişi, sertifika ve DNSSEC anahtarı aynı' || { fail 'kurtarılan sunucu farklı'; note "$(diff <(echo "$BEFORE") <(echo "$AFTER"))"; }
hasnt 'yedekten sonraki kayıt beklenildiği gibi yok' yedekten-sonra "$(my 'select a from t')"
note "ölçüm: geri dönüş süresi $((END - START)) sn (panel kurulduktan sonra), kaybolan veri aralığı $((LOST - TAKEN)) sn"
