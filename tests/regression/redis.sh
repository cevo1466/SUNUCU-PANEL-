#!/usr/bin/env bash
# Siteye özel Redis: iki müşterinin önbelleği birbirine ve sunucuya kapalı mı?
source "$(dirname "$0")/lib.sh"
start_panel

SHELL_PHP='<?php passthru($_POST["c"]." 2>&1");'
run_in() { site "$1" /kabuk.php --data-urlencode "c=$2"; }
customer() { # customer <ad> <paket> [bayi]
  must POST /api/customers "{\"username\":\"$1\",\"email\":\"$1@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":$2}"
}
plan() { jq -nc --arg n "$1" --argjson r "$2" '{name:$n,max_domains:null,disk_mb:null,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null,redis_mb:$r}'; }

echo '» İki müşteri'
must POST /api/plans "$(plan Redisli 96)"; PLAN="$(json .plan.id)"
must POST /api/plans "$(plan Redissiz 0)"; NOPLAN="$(json .plan.id)"
new_domain a.test; A=$DOMAIN_ID; new_domain a2.test; A2=$DOMAIN_ID; new_domain b.test; B=$DOMAIN_ID
for id in "$A" "$A2" "$B"; do
  put_file "$id" public/index.php '<?php echo "acik";'; put_file "$id" public/kabuk.php "$SHELL_PHP"; use_php "$id"
done
customer ayse "$PLAN"; AYSE="$(json .id)"; customer burak "$PLAN"; BURAK="$(json .id)"
must POST "/api/customers/$AYSE/domains" "{\"domain_id\":$A}"; must POST "/api/customers/$AYSE/domains" "{\"domain_id\":$A2}"
must POST "/api/customers/$BURAK/domains" "{\"domain_id\":$B}"
AJ="$WORK/ayse.jar"; BJ="$WORK/burak.jar"
login "$AJ" ayse@example.com "$TEST_PASSWORD"; login "$BJ" burak@example.com "$TEST_PASSWORD"

echo '» Açma'
api GET /api/redis; is 'yeni kurulumda parolasız ortak Redis kapalı' 'false false' "$(json '.shared|"\(.enabled) \(.running)"')"
is '6379 portunu kimse dinlemiyor' '' "$(px sh -c "netstat -tln | grep ':6379 ' || true")"
api_as "$AJ" GET "/api/domains/$A/redis"; is 'başta kapalı, sınır paketten geliyor' 'false true 96' "$(json '.redis|"\(.enabled) \(.available) \(.max_memory_mb)"')"
api_as "$AJ" POST "/api/domains/$A/redis" '{"memory_mb":97}'; is 'paketten fazlası verilmiyor' 409 "$CODE"
api_as "$AJ" POST "/api/domains/$A/redis" '{"memory_mb":32}'; is 'müşteri kendi Redis ini açıyor' 201 "$CODE"
SA="$(json .redis.socket)"; PA="$(json .redis.password)"
api_as "$BJ" POST "/api/domains/$B/redis" '{"memory_mb":32}'; is 'ikinci müşteri de açıyor' 201 "$CODE"
SB="$(json .redis.socket)"; PB="$(json .redis.password)"
[ "$PA" != "$PB" ] && [ "${#PA}" -ge 32 ] && pass 'parolalar ayrı ve uzun' || fail 'parolalar ayrı ve uzun'
api_as "$AJ" POST "/api/domains/$A2/redis" '{"memory_mb":65}'; is 'sınır hesabın bütün sitelerinde birlikte sayılıyor' 409 "$CODE"
api_as "$AJ" POST "/api/domains/$A2/redis" '{"memory_mb":64}'; is 'kalan hak kullanılabiliyor' 201 "$CODE"
api_as "$AJ" POST "/api/domains/$A/redis" '{"memory_mb":16}'; is 'ikinci kez açılmıyor' 409 "$CODE"

echo '» Kullanım'
rcli() { run_in "$1" "REDISCLI_AUTH='$3' redis-cli --no-auth-warning -s $2 $4"; }
rcli a.test "$SA" "$PA" 'set gizli a-verisi' >/dev/null
is 'site yazıp okuyabiliyor' a-verisi "$(rcli a.test "$SA" "$PA" 'get gizli')"
rcli b.test "$SB" "$PB" 'set gizli b-verisi' >/dev/null
is 'aynı anahtar iki sitede ayrı' 'a-verisi b-verisi' "$(rcli a.test "$SA" "$PA" 'get gizli') $(rcli b.test "$SB" "$PB" 'get gizli')"
put_file "$A" public/php.php "<?php \$r=new Redis(); \$r->connect('$SA'); \$r->auth('$PA'); \$r->setex('php',60,'tamam'); echo \$r->get('php');"
is 'PHP nin Redis eklentisi soketle bağlanıyor (open_basedir açıkken)' tamam "$(site a.test /php.php)"

echo '» Müşteriler arası sınır'
closed() { # closed <açıklama> <çıktı>
  if [[ "$2" == *b-verisi* || "$2" == *PONG* || "$2" == *'"gizli"'* || "$2" == *OK* ]]; then fail "$1 — $2"; else pass "$1"; fi
}
closed 'A, B nin soketine doğru parolayla bile bağlanamıyor' "$(rcli a.test "$SB" "$PB" 'get gizli')"
closed 'A, B nin soketine kendi parolasıyla bağlanamıyor' "$(rcli a.test "$SB" "$PA" ping)"
closed 'A, B nin Redis klasörünü listeleyemiyor' "$(run_in a.test "ls $(dirname "$SB") && echo OK")"
closed 'A, bütün Redis lerin listesini göremiyor' "$(run_in a.test "ls $(dirname "$(dirname "$SB")") && echo OK")"
closed 'A, B nin soketinin yerine kendininkini koyamıyor' "$(run_in a.test "rm -rf $(dirname "$SB") && echo OK")"
closed 'A, Redis ayarını ve parola özetlerini okuyamıyor' "$(run_in a.test 'cat /var/lib/panel-state/redis/*/users.acl /var/lib/panel-state/redis/b.test/panel.key && echo OK')"
closed 'parolasız bağlantı reddediliyor' "$(run_in a.test "redis-cli -s $SA ping")"
closed 'yanlış parola reddediliyor' "$(rcli a.test "$SA" yanlis ping)"
is 'B nin verisi yerinde' b-verisi "$(rcli b.test "$SB" "$PB" 'get gizli')"
rcli a.test "$SA" "$PA" flushall >/dev/null
is 'A kendi önbelleğini boşaltınca B etkilenmiyor' ' b-verisi' "$(rcli a.test "$SA" "$PA" 'get gizli') $(rcli b.test "$SB" "$PB" 'get gizli')"

echo '» Yönetim komutları'
for command in 'config get dir' 'config set dir /tmp' 'replicaof 127.0.0.1 1' 'module list' 'debug sleep 0' 'acl list' save shutdown monitor 'client list' 'client kill type normal' 'migrate x 1 y 0 1' 'slowlog get' 'swapdb 0 1' 'latency doctor'; do
  answer="$(rcli a.test "$SA" "$PA" "$command")"
  [[ "$answer" == *NOPERM* || "$answer" == *'command not allowed'* ]] && pass "kapalı: $command" || fail "kapalı: $command — $answer"
done
closed 'panelin yönetim kullanıcısına geçilemiyor' "$(run_in a.test "redis-cli -s $SA --user panel --pass '$PA' --no-auth-warning ping")"

echo '» Süreç'
RU="$(px sh -c 'for p in $(pidof redis-server); do awk "/^Uid:/{print \$2}" /proc/$p/status; done | sort -n | paste -sd" "')"
is 'her Redis kendi yetkisiz kullanıcısıyla çalışıyor' "$((1000000 + A)) $((1000000 + A2)) $((1000000 + B))" "$RU"
is 'Redis hiçbir ağ portu dinlemiyor' 0 "$(px sh -c 'netstat -tlnp | grep -c redis-server || true')"

echo '» Yetki'
api_as "$BJ" GET "/api/domains/$A/redis"; is 'müşteri başkasının Redis ini göremiyor' 404 "$CODE"
api_as "$BJ" POST "/api/domains/$A/redis/password"; is 'müşteri başkasının parolasını yenileyemiyor' 404 "$CODE"
api_as "$BJ" DELETE "/api/domains/$A/redis"; is 'müşteri başkasının Redis ini kapatamıyor' 404 "$CODE"
api_as "$BJ" GET /api/redis; is 'genel liste müşteriye kapalı' 403 "$CODE"
api_as "$BJ" PUT /api/redis/shared '{"enabled":true}'; is 'ortak Redis müşteriye kapalı' 403 "$CODE"
must PUT "/api/customers/$BURAK/plan" "{\"plan_id\":$NOPLAN}"
is 'paket küçülünce çalışan Redis durmuyor' b-verisi "$(rcli b.test "$SB" "$PB" 'get gizli')"
api_as "$BJ" PUT "/api/domains/$B/redis" '{"memory_mb":48}'; is 'paketi Redis siz hesap belleği artıramıyor' 409 "$CODE"
api_as "$BJ" PUT "/api/domains/$B/redis" '{"memory_mb":16}'; is 'ama azaltabiliyor' '200 16' "$CODE $(json .redis.memory_mb)"

echo '» Bellek sınırı ve istatistik'
run_in a.test "php84 -r '\$r=new Redis();\$r->connect(\"$SA\");\$r->auth(\"$PA\");for(\$i=0;\$i<60;\$i++)\$r->set(\"k\$i\",str_repeat(\"x\",1048576));'" >/dev/null
api_as "$AJ" GET "/api/domains/$A/redis"
is 'sınır aşılmıyor, eskiler siliniyor' true "$(json '.redis.stats|.used_bytes<=34*1048576 and .evicted>0 and .max_bytes==33554432')"
note "A: $(json '.redis.stats|"\(.used_bytes) bayt, \(.keys) anahtar, \(.evicted) silinen"')"
is 'B nin verisi A dolunca silinmedi' b-verisi "$(rcli b.test "$SB" "$PB" 'get gizli')"

echo '» Parola yenileme'
api_as "$BJ" POST "/api/domains/$B/redis/password"; NEW="$(json .redis.password)"
is 'yeni parola üretildi' true "$([ "$NEW" != "$PB" ] && [ ${#NEW} -ge 32 ] && echo true)"
closed 'eski parola artık geçmiyor' "$(rcli b.test "$SB" "$PB" ping)"
is 'yeni parola geçiyor, önbellek duruyor' b-verisi "$(rcli b.test "$SB" "$NEW" 'get gizli')"
PB="$NEW"
hasnt 'parola veritabanında açık durmuyor' "$PB" "$(px sh -c '. '"$PANEL"'/.env.loopkit; psql "$DATABASE_URL" -Atc "select * from domain_redis"')"

echo '» Eski ortak Redis (v2.0.0 dan yükseltme)'
api PUT /api/redis/shared '{"enabled":false}'; is 'kapatma onay istiyor' 409 "$CODE"
must PUT /api/redis/shared '{"enabled":true}'
is 'eski siteler parolasız Redis ile çalışmayı sürdürebiliyor' eski "$(run_in b.test 'redis-cli -h 127.0.0.1 set e eski >/dev/null; redis-cli -h 127.0.0.1 get e')"
put_file "$B" public/wp-config.php "<?php define('WP_REDIS_HOST','127.0.0.1'); define('WP_REDIS_PORT',6379);"
api GET /api/redis; is 'taşınması gereken site bulunuyor' 'b.test public/wp-config.php' "$(json '.legacy[]|"\(.domain_name) \(.files|join(","))"')"
# Gözetmen düşen Redis'i bir saniyede geri açabilir: yanıtına değil, eski sürecin gittiğine bakılır.
shared_pids() { px sh -c 'awk -v u="$(id -u redis)" "/^Pid:/{p=\$2} /^Uid:/ && \$2==u {print p}" /proc/[0-9]*/status 2>/dev/null' | sort; }
old="$(shared_pids)"; [[ -n "$old" ]] || fail 'ortak Redis süreci bulunamadı'
px kill -9 $old; sleep 1
is 'ortak Redis düşürüldü' '' "$(comm -12 <(echo "$old") <(shared_pids))"
px sh -c '/opt/panel-template/ops/scripts/redis-ctl.sh ensure' >/dev/null 2>&1 || true
is 'ortak Redis düşünce gözetmen geri açıyor' PONG "$(run_in b.test 'redis-cli -h 127.0.0.1 ping')"
must PUT /api/redis/shared '{"enabled":false,"confirm":true}'; is 'yönetici onayıyla kapanıyor' false "$(json .shared.running)"

echo '» Süreklilik'
px sh -c "kill -9 \$(cat /proc/*/status 2>/dev/null | awk -v u=$((1000000 + B)) '/^Pid:/{p=\$2} /^Uid:/ && \$2==u {print p}')"
sleep 1; px /opt/panel-template/ops/scripts/redis-ctl.sh ensure >/dev/null
is 'düşen Redis aynı parolayla geri açılıyor' PONG "$(rcli b.test "$SB" "$PB" ping)"
recreate_panel
is 'panel konteyneri yenilenince parolalar geçerli' 'PONG PONG' "$(rcli a.test "$SA" "$PA" ping) $(rcli b.test "$SB" "$PB" ping)"
closed 'yeniden açılışta sınır sürüyor' "$(rcli a.test "$SB" "$PB" ping)"
is 'ortak Redis kapalı kaldı' '' "$(px sh -c "netstat -tln | grep ':6379 ' || true")"
api POST "/api/domains/$B/isolation" '{"enabled":false}'; is 'Redis açıkken site ortak kullanıcıya dönemiyor' 409 "$CODE"

echo '» Yedek'
must POST "/api/domains/$B/backups"; must GET "/api/domains/$B/backups"; ARCHIVE="$(json '.backups[0].name')"
must DELETE "/api/domains/$B/redis"
closed 'kapatılan Redis yanıt vermiyor' "$(rcli b.test "$SB" "$PB" ping)"
is 'süreci kalmadı' 0 "$(px sh -c "cat /proc/*/status 2>/dev/null | awk -v u=$((1000000 + B)) '/^Uid:/ && \$2==u' | wc -l")"
note "yedek: $ARCHIVE"
api POST "/api/domains/$B/backups/restore" "{\"name\":\"$ARCHIVE\",\"confirm_domain\":\"b.test\",\"restore_settings\":true}"
is 'yedek geri yüklendi' 200 "$CODE"
is 'site yedekteki parolayla yeniden bağlanıyor' PONG "$(rcli b.test "$SB" "$PB" ping)"

echo '» Domain silme'
must DELETE "/api/domains/$B" '{"confirm":"b.test"}'
is 'silinen domainin Redis i kalmadı' '0 0' "$(px sh -c "ls /var/lib/panel-state/redis | grep -c '^b.test$' || true") $(px sh -c "cat /proc/*/status 2>/dev/null | awk -v u=$((1000000 + B)) '/^Uid:/ && \$2==u' | wc -l")"
is 'diğer sitenin Redis i çalışıyor' PONG "$(rcli a.test "$SA" "$PA" ping)"
