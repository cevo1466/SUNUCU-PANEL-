#!/usr/bin/env bash
# Zamanlanmış görevler: site kullanıcısıyla çalışma, sınırlar, geçmiş, yedek.
source "$(dirname "$0")/lib.sh"
start_panel

CTL=/opt/panel-template/ops/scripts/site-user.sh
new_domain gorev.test; A=$DOMAIN_ID
new_domain komsu.test; B=$DOMAIN_ID
new_domain duz.test; STATIC=$DOMAIN_ID; publish "$STATIC"
put_file "$A" public/index.php '<?php echo "gorev-site";'
put_file "$A" public/gorev.php '<?php file_put_contents(__DIR__."/sayac.txt", "x", FILE_APPEND); echo "php calisti ".getmyuid();'
put_file "$B" public/index.php '<?php echo "komsu";'; put_file "$B" public/gizli.txt komsu-gizli
use_php "$A"; use_php "$B"

# add <ad> <zamanlama> <komut>: id'yi JOB'a yazar
add() { must POST "/api/domains/$A/cron" "$(jq -nc --arg n "$1" --arg s "$2" --arg c "$3" '{name:$n,schedule:$s,command:$c}')"; JOB="$(json .job.id)"; }
run_done() { must GET "/api/domains/$A/cron/$1/runs"; [[ "$(json '.runs[0].finished_at // ""')" != '' ]]; }
# run_now <id>: çalıştırır, bitince OUT ve EXIT'i doldurur
run_now() {
  must POST "/api/domains/$A/cron/$1/run"
  until_ok 40 run_done "$1" || die "görev bitmedi: $BODY"
  OUT="$(json '.runs[0].output')"; EXIT="$(json '.runs[0].exit_code')"
}

echo '» Elle çalıştırma'
YEARLY='0 0 1 1 *'
add php "$YEARLY" 'php public/gorev.php'; PHP_JOB=$JOB
run_now "$PHP_JOB"; is 'PHP görevi başarılı' 0 "$EXIT"; has 'çıktı geçmişte' 'php calisti' "$OUT"
is 'dosyayı site gördü' x "$(site gorev.test /sayac.txt)"
add hata "$YEARLY" 'echo sorun >&2; exit 7'; run_now "$JOB"
is 'hata kodu saklanıyor' 7 "$EXIT"; has 'hata çıktısı saklanıyor' sorun "$OUT"

echo '» Yetki sınırı'
add sinir "$YEARLY" "id -u; pwd; sudo -n true && echo ELDE; cat $PANEL/.env.loopkit && echo ELDE; cat /var/www/vhosts/komsu.test/public/gizli.txt && echo ELDE; ls /var/www/vhosts/gorev.test/mail && echo ELDE; touch /opt/panel-template/x && echo ELDE; env"
run_now "$JOB"
has 'site kendi kullanıcısıyla çalışıyor' "$((20000 + A))" "$OUT"; has 'domain klasöründe başlıyor' /var/www/vhosts/gorev.test "$OUT"
hasnt 'root, panel sırları, komşu site ve posta kapalı' ELDE "$OUT"
hasnt 'panel ortam değişkenleri görünmüyor' DATABASE_URL "$OUT"

echo '» Sınırlar'
add bellek "$YEARLY" "php -d memory_limit=-1 -r 'echo strlen(str_repeat(\"a\", 1500000000));'"
run_now "$JOB"; [[ "$EXIT" != 0 ]] && pass 'bellek sınırı uygulanıyor' || fail "bellek sınırı uygulanıyor — $OUT"
add cikti "$YEARLY" 'yes satir | head -c 3000000'; run_now "$JOB"
(( ${#OUT} <= 33000 )) && pass "çıktı sınırlı (${#OUT} bayt)" || fail "çıktı sınırlı — ${#OUT}"
code=0; out="$(printf 'sleep 50 & sleep 60' | docker exec -i -e SITE_CRON_LIMIT=2 "$NAME" "$CTL" cron gorev.test 999 2>&1)" || code=$?
is 'süre dolunca görev durduruluyor' 124 "$code"; has 'süre sınırı açıklanıyor' 'Süre sınırı' "$out"
ok 'alt süreçler de kapanıyor' px sh -c '! pgrep -f "^sleep (50|60)$"'
add uzun "$YEARLY" 'sleep 6'; LONG=$JOB
must POST "/api/domains/$A/cron/$LONG/run"
api POST "/api/domains/$A/cron/$LONG/run"; is 'görev üst üste binmiyor' 409 "$CODE"

echo '» Zamanında çalışma'
add dakikada '* * * * *' 'echo dakika'; MINUTE=$JOB
must GET "/api/domains/$A/cron"; [[ "$(json ".jobs[]|select(.id==$MINUTE)|.next_run_at")" == 20* ]] && pass 'sonraki çalışma gösteriliyor' || fail 'sonraki çalışma gösteriliyor'
ok 'zamanı gelince kendiliğinden çalıştı' until_ok 90 run_done "$MINUTE"
must GET "/api/domains/$A/cron/$MINUTE/runs"; is 'ilk dakikada tek kez çalıştı' 1 "$(json '.runs|length')"
must PUT "/api/domains/$A/cron/$MINUTE" '{"name":"dakikada","schedule":"* * * * *","command":"echo dakika","enabled":false}'
must GET "/api/domains/$A/cron/$PHP_JOB/runs"; is 'zamanı gelmeyen görev çalışmadı' 1 "$(json '.runs|length')"

echo '» Geçersiz girişler'
bad() { api POST "/api/domains/$A/cron" "$2"; is "$1" 400 "$CODE"; }
bad 'geçersiz zamanlama' '{"name":"x","schedule":"61 * * * *","command":"ls"}'
bad 'hiç gelmeyecek tarih' '{"name":"x","schedule":"0 0 30 2 *","command":"ls"}'
bad 'çok satırlı komut' '{"name":"x","schedule":"* * * * *","command":"ls\nid"}'
api POST "/api/domains/$STATIC/cron" '{"name":"x","schedule":"* * * * *","command":"ls"}'; is 'izole olmayan sitede açılamıyor' 409 "$CODE"

echo '» Yeniden yayınlanmamış site'
must PUT "/api/domains/$STATIC/runtime" '{"runtime_type":"php","php_version":"8.4"}'
# Bağ denetimi eklenmeden önceki sürümün yayındaki ayarı.
px sed -i '/disable_symlinks/d' /etc/nginx/conf.d/duz.test.conf
must GET "/api/domains/$STATIC/cron"; is 'yeni ayar yayına alınmadan görev kapalı' unpublished "$(json .blocked)"
must POST "/api/domains/$STATIC/cron" "{\"name\":\"x\",\"schedule\":\"$YEARLY\",\"command\":\"echo x\"}"; WAITING="$(json .job.id)"
api POST "/api/domains/$STATIC/cron/$WAITING/run"; is 'yayınlanmadan görev başlamıyor' 409 "$CODE"
publish "$STATIC"
must GET "/api/domains/$STATIC/cron"; is 'yayınlanınca görevler açılıyor' null "$(json .blocked)"
api POST "/api/domains/$STATIC/cron/$WAITING/run"; is 'yayınlanınca görev başlıyor' 202 "$CODE"

echo '» Yetki'
must POST "/api/domains/$A/customer-account" "{\"username\":\"gorevci\",\"email\":\"gorevci@example.com\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/m.jar" gorevci@example.com "$TEST_PASSWORD"
api_as "$WORK/m.jar" GET "/api/domains/$A/cron"; is 'müşteri kendi görevlerini görüyor' 200 "$CODE"
api_as "$WORK/m.jar" GET "/api/domains/$B/cron"; is 'müşteri başka sitenin görevlerini göremiyor' 404 "$CODE"
api_as "$WORK/m.jar" POST "/api/domains/$B/cron" '{"name":"x","schedule":"* * * * *","command":"ls"}'; is 'müşteri başka siteye görev ekleyemiyor' 404 "$CODE"
api POST "/api/domains/$B/cron/$PHP_JOB/run"; is 'görev yalnız kendi domaini üzerinden çalışıyor' 404 "$CODE"
must GET /api/audit; has 'görev ekleme işlem geçmişinde' 'Zamanlanmış görev eklendi' "$BODY"

echo '» Yedekten dönüş'
ok 'uzun görev bitti' until_ok 30 run_done "$LONG"
must GET "/api/domains/$A/cron"; saved="$(json '[.jobs[]|[.name,.schedule,.command,.enabled]]|sort|tojson')"
must POST "/api/domains/$A/backups"
must GET "/api/domains/$A/backups"; ARCHIVE="$(json '.backups[0].name')"
must DELETE "/api/domains/$A/cron/$PHP_JOB"
must PUT "/api/domains/$A/cron/$LONG" '{"name":"degisti","schedule":"0 5 * * *","command":"true"}'
api POST "/api/domains/$A/backups/restore" "{\"name\":\"$ARCHIVE\",\"confirm_domain\":\"gorev.test\",\"restore_settings\":true}"
is 'yedek geri yüklendi' 200 "$CODE"
must GET "/api/domains/$A/cron"; is 'görevler yedekteki hâline döndü' "$saved" "$(json '[.jobs[]|[.name,.schedule,.command,.enabled]]|sort|tojson')"
JOB="$(json '.jobs[]|select(.name=="php")|.id')"; run_now "$JOB"; is 'geri yüklenen görev çalışıyor' 0 "$EXIT"

echo '» Durdurulan site'
must PUT "/api/domains/$A/cron/$JOB" '{"name":"php","schedule":"* * * * *","command":"echo x"}'
must POST "/api/domains/$A/publish/pause"
api POST "/api/domains/$A/cron/$JOB/run"; is 'durdurulan sitede görev başlatılamıyor' 409 "$CODE"
sleep 3; must GET "/api/domains/$A/cron/$JOB/runs"; before="$(json '.runs|length')"; sleep 62
must GET "/api/domains/$A/cron/$JOB/runs"; is 'durdurulan sitede görev kendiliğinden çalışmıyor' "$before" "$(json '.runs|length')"
must POST "/api/domains/$A/publish/resume"
is 'site yeniden açık' gorev-site "$(site gorev.test)"
must PUT "/api/domains/$A/cron/$JOB" "{\"name\":\"php\",\"schedule\":\"$YEARLY\",\"command\":\"echo x\"}"
must GET "/api/domains/$A/cron/$JOB/runs"; before="$(json '.runs|length')"
for n in 1 2 3 4; do add "dolu$n" "$YEARLY" 'sleep 8'; must POST "/api/domains/$A/cron/$JOB/run"; done
QUEUED="$(must GET "/api/domains/$A/cron"; json '.jobs[]|select(.name=="php")|.id')"
must POST "/api/domains/$A/cron/$QUEUED/run"
must POST "/api/domains/$A/publish/pause"; sleep 12
must GET "/api/domains/$A/cron/$QUEUED/runs"; is 'sırada beklerken durdurulan sitede görev çalışmıyor' "$before" "$(json '.runs|length')"
must POST "/api/domains/$A/publish/resume"
