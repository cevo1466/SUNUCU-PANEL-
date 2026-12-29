#!/usr/bin/env bash
# Hesap başına CPU, bellek, süreç ve disk G/Ç sınırını çekirdeğin GERÇEKTEN uyguladığını ve bir müşterinin yükünün
# diğerini etkilemediğini ölçer. cgroup v2 ister; v1'de sınırın zorlanmadığının açıkça söylendiği sınanır.
source "$(dirname "$0")/lib.sh"
start_panel
pg() { px su - "$PANEL_USER" -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -qtAc \"$1\""; }
plan() { jq -nc --arg n "$1" --argjson o "${2:-{\}}" '{name:$n,max_domains:null,disk_mb:null,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null} + $o'; }
job() { must POST "/api/domains/$1/cron" "$(jq -nc --arg c "$2" '{name:"deneme",schedule:"0 5 1 1 *",command:$c}')"; JOB="$(json .job.id)"; }
run_job() { must POST "/api/domains/$1/cron/$JOB/run"; }
# Yanıt BODY'de kalsın diye alt kabukta çağrılmaz: status; json ...
status() { must GET /api/limits; }

must POST /api/plans "$(plan Sinirli '{"web_cpu_percent":30,"web_memory_mb":200,"web_processes":25,"web_io_mbps":5}')"; PLAN="$(json .plan.id)"
for u in ali veli; do
  must POST /api/customers "{\"username\":\"$u\",\"email\":\"$u@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":null}"; printf -v "U_$u" %s "$(json .id)"
  new_domain "$u.test"; printf -v "D_$u" %s "$DOMAIN_ID"
  put_file "$DOMAIN_ID" public/index.php '<?php echo "tamam";'
  put_file "$DOMAIN_ID" public/yuk.php '<?php $s = microtime(true); $n = 0; while (microtime(true) - $s < 6) { $n += strlen(md5((string)$n)); } echo "bitti";'
  put_file "$DOMAIN_ID" public/is.php '<?php $s = microtime(true); $x = ""; for ($i = 0; $i < 300000; $i++) $x = md5($x . $i); printf("%d", (microtime(true) - $s) * 1000);'
  use_php "$DOMAIN_ID"
  must POST "/api/customers/$( [[ $u == ali ]] && echo "$U_ali" || echo "$U_veli")/domains" "{\"domain_id\":$DOMAIN_ID}"
done
is 'sınır yokken hiçbir hesap için grup kurulmuyor' 0 "$(status; json '.limits|length')"
must PUT "/api/customers/$U_ali/plan" "{\"plan_id\":$PLAN}"
known() { must GET /api/limits; [[ "$(json ".limits[\"$U_ali\"].cpu")" == 30 && "$(json '.failed|length')" == 0 ]]; }
ok 'paketteki sınır sunucuya iletildi' until_ok 60 known
# PHP yeni gruba taşınırken bir saniyeden kısa bir ara olur; sonrasında site açık olmalı.
back() { [[ "$(site ali.test)" == tamam ]]; }; ok 'site yeni grupta çalışıyor' until_ok 15 back

status
if [[ "$(json .enforced)" != true ]]; then
  has 'zorlanmayan sınırın nedeni ve çözümü yazıyor' cgroup "$(json .reason)"; note "bu sunucu: $(json .reason)"
  is 'zorlanmıyorken site ortak PHP sürecinde kalıyor' 0 "$(json '.limited_sites|length')"
  # GitHub'ın makinesi cgroup v2 kullanır; orada bu yola düşmek hatadır.
  [[ "${CI:-}" != true ]] || fail 'CI makinesinde sınırlar zorlanmalıydı'
  exit 0
fi

GROUP="/sys/fs/cgroup/hesap/$U_ali"
root() { docker exec -u 0 "$NAME" "$@"; }
is 'sınırlar çekirdeğe yazıldı' '30000 100000 209715200 25' "$(root sh -c "cat $GROUP/cpu.max $GROUP/memory.max $GROUP/pids.max" | tr '\n' ' ' | sed 's/ $//')"
is 'sınırlı sitenin PHP süreci kendi grubunda' true "$(root sh -c "grep -q . $GROUP/cgroup.procs && echo true")"
is 'sınırsız hesabın grubu yok' false "$(root sh -c "[ -d /sys/fs/cgroup/hesap/$U_veli ] && echo true || echo false")"

echo '» İşlemci: sınırlı hesabın yükü diğerini yavaşlatmıyor'
median() { for _ in 1 2 3 4 5; do site "$1" /is.php; echo; done | sort -n | sed -n 3p; }
ALONE="$(median veli.test)"
used() { root awk '/^usage_usec/{print $2}' "$GROUP/cpu.stat"; }
U0="$(used)"; T0="$(date +%s%N)"
for _ in 1 2 3 4 5 6; do site ali.test /yuk.php >/dev/null & done; sleep 1
BUSY="$(median veli.test)"; wait
CPU=$(( ($(used) - U0) * 100000 / ($(date +%s%N) - T0) ))
note "komşunun aynı işi: boşta ${ALONE} ms, diğer hesap yük altındayken ${BUSY} ms; yüklü hesabın ortalaması %${CPU} çekirdek"
is 'yüklü hesap %30 çekirdekte tutuldu' true "$( (( CPU <= 36 )) && echo true || echo "%$CPU")"
is 'komşu en çok %60 yavaşladı' true "$( (( BUSY * 10 <= ALONE * 16 + 100 )) && echo true || echo "$ALONE → $BUSY ms")"
is 'kısılma ölçülüyor' true "$(status; json ".accounts[\"$U_ali\"].throttled > 0")"

echo '» Bellek'
job "$D_ali" 'awk "BEGIN{s=\"x\"; while (length(s) < 4e8) s = s s}"'; run_job "$D_ali"
killed() { status; [[ "$(json ".accounts[\"$U_ali\"].oom_kills")" -gt 0 ]]; }; ok 'sınırı aşan süreç sonlandırıldı' until_ok 40 killed
is 'zirve sınırı aşmadı' true "$(json ".accounts[\"$U_ali\"].memory_peak <= 210763776")"
ok 'aynı hesabın sitesi kendiliğinden çalışıyor' until_ok 70 back
is 'komşu etkilenmedi' tamam "$(site veli.test)"

echo '» Süreç sayısı'
job "$D_ali" 'for i in $(seq 1 50); do sleep 8 & done; wait'; run_job "$D_ali"
refused() { status; [[ "$(json ".accounts[\"$U_ali\"].refused_processes")" -gt 0 ]]; }; ok 'süreç sınırı aşılamıyor' until_ok 30 refused
is 'süreç sayısı sınırın altında' true "$(json ".accounts[\"$U_ali\"].processes <= 25")"; is 'komşu yeni süreç açabiliyor' tamam "$(site veli.test)"
sleep 9

echo '» Disk G/Ç'
status
if [[ "$(json .io_enforced)" == true ]]; then
  write_time() { # <domain id> <ad>: 40 MB yazıp diske işletir, süreyi site klasörüne bırakır
    job "$1" 's=$(date +%s); dd if=/dev/zero of=public/buyuk.bin bs=1M count=40 conv=fsync 2>/dev/null; echo $(( $(date +%s) - s )) > public/sure.txt; rm -f public/buyuk.bin'; run_job "$1"
    until_ok 60 px test -s "/var/www/vhosts/$2/public/sure.txt"; px cat "/var/www/vhosts/$2/public/sure.txt"; }
  SLOW="$(write_time "$D_ali" ali.test)"; FAST="$(write_time "$D_veli" veli.test)"
  note "40 MB yazma: sınırlı hesap (5 MB/sn) ${SLOW} sn, sınırsız hesap ${FAST} sn"
  is 'yazma hızı sınırlandı' true "$( (( SLOW >= 6 )) && echo true || echo "$SLOW sn")"; is 'komşunun yazması sınırlanmadı' true "$( (( FAST < SLOW )) && echo true || echo "$FAST sn")"
else note "disk G/Ç bu sunucuda zorlanmıyor: $(json .io_reason)"; is 'nedeni yazıyor' true "$(json '.io_reason|length > 20')"; fi

echo '» Yeniden başlatma ve sınırın kalkması'
recreate_panel; login "$JAR" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
is 'yeniden başlayınca sınır siteyle birlikte geri geldi' '30000 100000 true tamam' "$(root cat "$GROUP/cpu.max") $(root sh -c "grep -q . $GROUP/cgroup.procs && echo true") $(site ali.test)"
must PUT "/api/customers/$U_ali/plan" '{"plan_id":null}'
gone() { ! root test -d "$GROUP"; }; ok 'sınır kalkınca grup siliniyor' until_ok 60 gone
is 'panel açılır açılmaz kalkan sınırın kaydı da silindi' 0 "$(status; json '.limits|length')"
is 'site ortak PHP sürecinde çalışıyor' tamam "$(site ali.test)"
