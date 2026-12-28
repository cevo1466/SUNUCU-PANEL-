#!/usr/bin/env bash
# Yük ve kaynak ölçümü. Eşikler gevşektir (makineden makineye değişir); asıl
# denetim yük altında hiçbir isteğin düşmemesidir. İki sürümü karşılaştırmak için
# aynı makinede sırayla çalıştırın: IMAGE=panel:v2.0.0 ... , IMAGE=panel:yeni ...
source "$(dirname "$0")/lib.sh"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
idle() { # idle <ad>: 30 saniyelik gerçek ortalama; anlık docker stats yanıltır
  local usage='cat /sys/fs/cgroup/cpu.stat 2>/dev/null || cat /sys/fs/cgroup/cpuacct/cpuacct.usage' a b
  cpu() { px sh -c "$usage" | awk '/^usage_usec/{print $2; done=1} NF==1&&!done{print int($1/1000)}' | head -1; }
  a="$(cpu)"; sleep 30; b="$(cpu)"
  note "$1 boşta: CPU %$(awk -v d=$((b - a)) 'BEGIN{printf "%.2f", d/300000}'), RAM $(docker stats --no-stream --format '{{.MemUsage}}' "$NAME" | cut -d/ -f1)"
}
note "imaj boyutu: $(( $(docker image inspect -f '{{.Size}}' "$IMAGE") / 1048576 )) MiB"
begin=$SECONDS; start_panel; note "boş veriyle ilk açılış: $((SECONDS - begin)) sn"
new_domain statik.test; put_file "$DOMAIN_ID" public/index.html statik-site; publish "$DOMAIN_ID"
new_domain php.test; P=$DOMAIN_ID; put_file "$P" public/index.php '<?php echo "php-site";'; use_php "$P"
must POST "/api/domains/$P/databases" '{"engine":"mysql","dbName":"yuk","dbUser":"yuk"}'
put_file "$P" public/db.php "<?php \$db = new PDO('mysql:host=127.0.0.1;dbname=yuk', 'yuk', '$(json .password)', [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]); echo \$db->query('SELECT 42')->fetchColumn();"
is 'PHP + veritabanı hazır' 42 "$(site php.test /db.php)"
sleep 20; idle 'iki siteli panel'

echo '» Yük'
load() { # load <ad> <eşzamanlı> <host> <yol> [çerez]
  local out; out="$(python3 "$HERE/fixtures/load.py" "$IP" "$2" "${LOAD_SECONDS:-10}" "$1" "$3" "$4" ${5:+"$5"})"
  note "$(jq -r '"\(.ad): \(.istek) istek, \(.sn)/sn, p50 \(.p50) ms, p95 \(.p95) ms, en uzun \(.max) ms"' <<< "$out")"
  is "$1: yük altında düşen istek yok" '0 []' "$(jq -r '"\(.hata) \(.ornek)"' <<< "$out")"
}
load 'statik site (50 bağlantı)' 50 statik.test /
load 'PHP (20 bağlantı)' 20 php.test /
load 'PHP + MariaDB (20 bağlantı)' 20 php.test /db.php
load 'panel giriş sayfası (10 bağlantı)' 10 "$IP" /login
load 'panel API, domain listesi (10 bağlantı)' 10 "$IP" /api/domains "$JAR"

echo '» Karışık yük: bir müşterinin trafiği diğer servisleri susturmuyor'
python3 "$HERE/fixtures/load.py" "$IP" 40 12 agir php.test /db.php > "$WORK/agir.json" & heavy=$!
sleep 2
is 'SMTP yanıt veriyor' 220 "$(exec 9<>"/dev/tcp/$IP/25"; read -rt 10 line <&9; echo "${line:0:3}")"
is 'statik site yanıt veriyor' statik-site "$(site statik.test)"
is 'panel API yanıt veriyor' 200 "$(site_code "$IP" /api/health)"
has 'DNS yanıt veriyor' "$IP" "$(px dig +short +time=3 +tries=1 @"$IP" statik.test A)"
wait "$heavy"; is 'ağır yükte düşen istek yok' 0 "$(jq .hata "$WORK/agir.json")"

begin=$SECONDS; recreate_panel; note "dolu veriyle yeniden açılış: $((SECONDS - begin)) sn"
is 'yeniden açılıştan sonra site açık' 42 "$(site php.test /db.php)"
