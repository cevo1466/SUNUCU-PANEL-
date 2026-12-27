#!/usr/bin/env bash
# Kaynak izleme: panelin gösterdiği değerler test makinesinin kendi ölçümleriyle
# karşılaştırılır; yük bindirilip alarmın gerçekten düştüğü sınanır.
source "$(dirname "$0")/lib.sh"
start_panel

metrics() { must GET "/api/server/monitoring?range=$1"; }
# peak <alan>: son bir saatin en yüksek değeri, tam sayı
peak() { metrics 1h; json "[.samples[].$1 // 0] | max | floor"; }
over() { (( $(peak "$1") > $2 )); }

echo '» Değerler sunucuyla aynı'
metrics 1h
is 'toplam bellek' "$(awk '/^MemTotal/{print $2 * 1024}' /proc/meminfo)" "$(json .host.memory.totalBytes)"
is 'işlemci çekirdeği' "$(nproc --all)" "$(json .host.cpu.cores)"
is 'panel konteynerinin bellek sınırı' $((4 * 1024 * 1024 * 1024)) "$(json .panel.memory.limitBytes)"
is 'disk boyutu' "$(df --output=size -B1 "$DATA/vhosts" | tail -1 | tr -d ' ')" "$(json .panel.disk.totalBytes)"
is 'inode sayısı' "$(df --output=itotal "$DATA/vhosts" | tail -1 | tr -d ' ')" "$(json .host.inodes.total)"
used="$(json .host.memory.usedBytes)" real="$(awk '/^MemTotal/{t=$2} /^MemAvailable/{a=$2} END{print (t - a) * 1024}' /proc/meminfo)"
diff=$(( used > real ? used - real : real - used ))
(( diff < 500 * 1024 * 1024 )) && pass 'kullanılan bellek sunucuyla uyuşuyor' || fail "kullanılan bellek: panel $used, sunucu $real"
up="$(json .host.uptimeSeconds)" real="$(cut -d. -f1 /proc/uptime)"
(( real - up >= -5 && real - up < 30 )) && pass 'çalışma süresi' || fail "çalışma süresi: panel $up, sunucu $real"
api GET '/api/server/monitoring?range=1y'; is 'geçersiz aralık reddediliyor' 400 "$CODE"

echo '» Yük ölçülüyor'
new_domain yuk.test; publish "$DOMAIN_ID"
px sh -c 'dd if=/dev/urandom of=/var/www/vhosts/yuk.test/public/buyuk.bin bs=1M count=200 conv=fsync 2>/dev/null'
ok 'disk yazma hızı görünüyor' until_ok 40 over diskWrite 1000000
for _ in 1 2 3; do curl -sS -m 60 -o /dev/null -H 'Host: yuk.test' "http://$IP/buyuk.bin"; done
ok 'ağ trafiği görünüyor' until_ok 40 over netTx 1000000

echo '» Alarm'
api PUT /api/server/alerts '{"cpu":{"percent":20,"minutes":1},"memory":{"percent":92,"minutes":3},"disk":{"percent":90,"minutes":1}}'
is 'anlamsız eşik reddediliyor' 400 "$CODE"
must PUT /api/server/alerts '{"cpu":{"percent":50,"minutes":1},"memory":{"percent":99,"minutes":3},"disk":{"percent":99,"minutes":1}}'
must GET /api/server/alerts
is 'eşik kaydedildi' 50/1 "$(json '"\(.thresholds.cpu.percent)/\(.thresholds.cpu.minutes)"')"
is 'Telegram tanımlı değil' false "$(json .telegram)"
events() { must GET /api/server/alerts; json "[.events[]|select(.name==\"İşlemci\" and .kind==\"$1\")]|length"; }
is 'yük yokken alarm yok' 0 "$(events down)"
px sh -c 'for i in 1 2 3; do timeout 200 sh -c "while :; do :; done" & done' >/dev/null 2>&1 &
ok 'işlemci yükü görünüyor' until_ok 60 over panelCpu 50
fired() { [[ "$(events down)" == 1 ]]; }
ok 'süren yük Telegram olmadan da alarm kaydı düşürüyor' until_ok 240 fired
must GET /api/server/alerts; note "$(json '.events[0]|"\(.name): \(.detail)"')"
must GET /api/audit; has 'eşik değişikliği işlem geçmişinde' 'Alarm eşikleri değiştirildi' "$BODY"

echo '» Kalıcı geçmiş'
minutes() { metrics 24h; json '.samples|length'; }
recorded() { (( $(minutes) > 0 )); }
ok 'dakikalık özet yazılıyor' until_ok 90 recorded
recreate_panel
login "$JAR" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
(( $(minutes) > 0 )) && pass 'geçmiş yeniden kurulumdan sonra duruyor' || fail 'geçmiş yeniden kurulumdan sonra duruyor'
is 'eşikler yeniden kurulumdan sonra duruyor' 50 "$(must GET /api/server/alerts; json .thresholds.cpu.percent)"

echo '» Müşteriye kapalı'
must POST "/api/domains/$DOMAIN_ID/customer-account" "{\"username\":\"izlemusteri\",\"email\":\"izle@example.com\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/m.jar" izle@example.com "$TEST_PASSWORD"
for path in '/api/server/monitoring?range=1h' /api/server/alerts; do api_as "$WORK/m.jar" GET "$path"; is "müşteriye kapalı: $path" 403 "$CODE"; done
api_as "$WORK/m.jar" PUT /api/server/alerts '{}'; is 'müşteri eşik değiştiremiyor' 403 "$CODE"
