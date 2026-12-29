#!/usr/bin/env bash
# Güncelleme sürerken müşteri servisleri kesiliyor mu? Gerçek update.sh ve gerçek
# Compose projesiyle; bütün servisler dışarıdan, sürekli ve veri yazarak yoklanır.
#
#   sudo IMAGE=clean-panel:test tests/live-update-test.sh             # yönetim güncellemesi
#   sudo IMAGE=clean-panel:test MODE=infra tests/live-update-test.sh  # altyapı güncellemesi (kesinti ölçülür)
#   sudo IMAGE=clean-panel:test OLD_IMAGE=panel:v2.0.0 MODE=infra ... # v2.0.0'dan ilk geçiş
#
# Yeni sürümler IMAGE'ın üstüne küçük bir değişiklikle kurulur: tam derleme bu
# testin konusu değildir (bkz. upgrade-test.sh). Uygulama katmanı rootless Docker
# ister ve apps-update-test.sh'da sınanır.
IP="${IP:-172.30.8.10}" SUBNET="${SUBNET:-172.30.8.0/24}" NET="${NET:-sp-live-update}" NAME="${NAME:-panel-live-update}"
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/regression/lib.sh"
export COMPOSE_PROJECT_NAME="$NAME" # yan yana koşan testler birbirinin konteynerini değiştirmesin
export no_proxy="${no_proxy:+$no_proxy,}$IP,.test"
SUITE="live-update-${MODE:=panel}"
SRC="$(dirname "$HERE")" ROOT="$WORK/kur" OLD_IMAGE="${OLD_IMAGE:-$IMAGE}"
DATA="$ROOT/data"; mkdir -p "$ROOT" "$WORK/bin"
printf '#!/bin/sh\nexit 0\n' > "$WORK/bin/systemctl"; chmod +x "$WORK/bin/systemctl"
stop_all() { local status=$?; touch "$WORK/dur"; docker rmi -f "$NAME:local" "$NAME:previous" "$NAME:infra-previous" "$NAME:taban" >/dev/null 2>&1; (exit "$status"); finish; }
trap stop_all EXIT
# update.sh iki sürüm öncesinin imajını siler; ikinci adı olan taban silinmez.
docker tag "$IMAGE" "$NAME:taban"
cp "$SRC"/{compose.yaml,update.sh,update-check.sh,host-network.sh,panel-updater.sh,host-packages.sh,apps-module.sh} "$ROOT/"
# Güncelleme öncesi denetim, yeni sürümün veritabanı değişikliklerini kaynak klasöründen okur.
mkdir -p "$ROOT/packages/db"; cp -r "$SRC/packages/db/migrations" "$ROOT/packages/db/"
# Makinenin portları yerine test ağındaki adres kullanılır; paketler yan yana koşabilir.
cat > "$ROOT/compose.override.yaml" <<Y
services:
  panel:
    ports: !reset []
    extra_hosts: ["panel.invalid:127.0.0.1"]
    networks: { test: { ipv4_address: "$IP" } }
networks: { test: { external: true, name: "$NET" } }
Y
# Konteyneri kurulumdaki gibi Compose açar.
run_container() {
  cp "$WORK/panel.env" "$ROOT/.env"; docker tag "$OLD_IMAGE" "$NAME:local"
  (cd "$ROOT" && docker compose --env-file .env up -d --no-build) >/dev/null 2>&1 || die 'panel başlatılamadı'
  until_ok 360 panel_ready || die 'panel açılmadı'
}
version() { # version <ad> [Dockerfile satırları]: sıradaki güncellemenin kuracağı sürüm
  printf 'FROM %s\nRUN echo %s > /opt/panel-template/surum\n%s\n' "$IMAGE" "$1" "${2:-}" > "$ROOT/Dockerfile"
}
update() { (cd "$ROOT" && PATH="$WORK/bin:$PATH" bash update.sh "$@") > "$WORK/guncelleme.log" 2>&1; }
running_version() { px cat /opt/panel-template/surum "$PANEL/surum" 2>/dev/null | xargs; }
container_started() { docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$NAME"; }

start_panel
echo '» Servisler hazırlanıyor'
new_domain statik.test; ST=$DOMAIN_ID; put_file "$ST" public/index.html statik-site; publish "$ST"
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj '/CN=CI Kok' -keyout "$WORK/ca.key" -out "$WORK/ca.crt" 2>/dev/null
docker cp "$WORK/ca.crt" "$NAME:/usr/local/share/ca-certificates/ci-kok.crt" >/dev/null; px update-ca-certificates >/dev/null 2>&1
must POST "/api/domains/$ST/ssl/csr" '{"commonName":"statik.test","sans":["www.statik.test"],"organization":"CI","country":"TR"}'; json .csr > "$WORK/x.csr"
openssl x509 -req -in "$WORK/x.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial -days 20 -copy_extensions copy -out "$WORK/x.crt" 2>/dev/null
must POST "/api/domains/$ST/ssl/custom" "$(jq -nc --rawfile c "$WORK/x.crt" '{certificate:$c}')"
# Sertifikadan sonra HTTP yönlendirir; düz HTTP yoklaması ayrı adla yapılır.
new_domain duz.test; put_file "$DOMAIN_ID" public/index.html statik-site; publish "$DOMAIN_ID"
new_domain php.test; PHP=$DOMAIN_ID; use_php "$PHP"; put_file "$PHP" public/index.php '<?php echo "php-site";'
for engine in mysql postgres; do
  must POST "/api/domains/$PHP/databases" "{\"engine\":\"$engine\",\"dbName\":\"kayit\",\"dbUser\":\"kayit\"}"
  if [[ $engine == mysql ]]; then dsn='mysql:host=127.0.0.1;dbname=kayit' page=mariadb; else dsn='pgsql:host=127.0.0.1;port=5433;dbname=kayit' page=postgresql; fi
  put_file "$PHP" "public/$page.php" "<?php \$db = new PDO('$dsn', 'kayit', '$(json .password)', [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 4]);
\$db->exec('CREATE TABLE IF NOT EXISTS kayit (no VARCHAR(60) PRIMARY KEY)');
if (isset(\$_GET['liste'])) { foreach (\$db->query('SELECT no FROM kayit') as \$r) echo \$r[0], \"\\n\"; exit; }
\$db->prepare('INSERT INTO kayit VALUES (?)')->execute([\$_GET['kayit']]); echo 'yazildi ', \$_GET['kayit'];"
  site php.test "/$page.php?liste=1" >/dev/null
done
must POST "/api/domains/$PHP/ftp" "{\"username\":\"probeftp\",\"password\":\"$TEST_PASSWORD\"}"
put_file "$PHP" public/yuklenen/index.html x
new_domain posta.test; MAIL=$DOMAIN_ID
for box in ali veli; do must POST "/api/domains/$MAIL/mail" "{\"localPart\":\"$box\",\"password\":\"$TEST_PASSWORD\"}"; done
new_domain ws.test; must PUT "/api/domains/$DOMAIN_ID/runtime" '{"runtime_type":"proxy","proxy_port":8200}'; publish "$DOMAIN_ID"
proxy_app() { docker exec -d -u 1001 "$NAME" node -e '
  const s = require("http").createServer((q, r) => r.end("vekil-site"));
  s.on("upgrade", (q, k) => { k.write("HTTP/1.1 101 x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + require("crypto").createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\r\n\r\n");
    k.on("data", (d) => { const n = d[1] & 127, m = d.subarray(2, 6), t = Buffer.from(d.subarray(6, 6 + n).map((b, i) => b ^ m[i % 4])); k.write(Buffer.concat([Buffer.from([0x81, n]), t])); }).on("error", () => {}); });
  s.listen(8200, "0.0.0.0")'; }
proxy_app
# WordPress resmi Docker imajından alınır.
WORDPRESS=false
new_domain wp.test; WP=$DOMAIN_ID
if install_wordpress "$WP" wp.test; then
  has 'WordPress kuruldu' ci-wordpress "$(site wp.test)"; WORDPRESS=true
else note 'WordPress imajı indirilemedi; bu servis yoklanmadı'; fi
is 'kontrol: PHP ve iki veritabanı yazıyor' 'yazildi 1 yazildi 1' "$(site php.test '/mariadb.php?kayit=1') $(site php.test '/postgresql.php?kayit=1')"
until_ok 30 curl -s "ftp://$IP/" --user "probeftp:$TEST_PASSWORD" || die 'FTP hesabı açılmadı'
# Yoklayıcının kendisi sağlam mı? Boşta hiçbir servis hata vermemeli.
jq -nc --arg p "$TEST_PASSWORD" --argjson w "$WORDPRESS" '{password:$p,wordpress:$w}' > "$WORK/ayar.json"

ALL=()
probe_start() { # probe_start <ad>
  rm -f "$WORK/dur"; ROUND="$1"; python3 "$HERE/fixtures/service-probe.py" "$IP" "$WORK/ayar.json" "$WORK/dur" "$WORK/$ROUND.json" & PROBER=$!; sleep 3
}
probe_stop() { sleep "${1:-3}"; touch "$WORK/dur"; wait "$PROBER" || fail 'yoklayıcı hata verdi'; ALL+=("$ROUND")
  jq -r '.services | to_entries | sort_by(.key)[] | "\(.key): \(.value.requests) deneme, \(.value.failed) hata, en uzun kesinti \(.value.outage) sn\(if .value.failed > 0 then " — " + (.value.errors | to_entries | map("\(.key) ×\(.value)") | join("; ")) else "" end)"' "$WORK/$ROUND.json" | while read -r line; do note "$line"; done; }
no_outage() { # no_outage <ad>: hiçbir serviste tek hatalı deneme yok
  is "$1: hiçbir serviste hatalı deneme yok" '' "$(jq -r '[.services | to_entries[] | select(.value.failed > 0).key] | join(" ")' "$WORK/$ROUND.json")"
}
# Sunucunun kabul ettiği her kayıt yerinde mi?
written() { local round; for round in "${ALL[@]}"; do jq -r --arg k "$1" '.written[$k] // [] | .[]' "$WORK/$round.json"; done | sort; }
data_kept() {
  local kind missing
  for kind in mariadb postgresql; do missing="$(comm -23 <(written $kind) <(site php.test "/$kind.php?liste=1" | sort) | wc -l)"; is "$1: $kind kayıtları tam ($(written $kind | wc -l) kayıt)" 0 "$missing"; done
  missing="$(comm -23 <(written ftp) <(px ls /var/www/vhosts/php.test/public/yuklenen | sort) | wc -l)"; is "$1: FTP ile yüklenen dosyalar tam ($(written ftp | wc -l) dosya)" 0 "$missing"
  mails() { px sh -c "grep -rhi '^Message-ID: <posta-' /var/www/vhosts/posta.test/mail 2>/dev/null" | sed -E 's/.*<(posta-[0-9]+)@.*/\1/' | sort -u; }
  arrived() { missing="$(comm -23 <(written posta) <(mails) | wc -l)"; [[ "$missing" == 0 ]]; }
  until_ok 60 arrived || true; is "$1: kabul edilen postalar teslim edildi ($(written posta | wc -l) ileti)" 0 "$missing"
}
probe_start bosta; probe_stop 5; no_outage 'kontrol, güncelleme yokken'
marker() { px su - "$PANEL_USER" -c "PGPASSWORD=ci-only-pg-password psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -tAc \"SELECT to_regclass('$1') IS NOT NULL\""; }
migration() { touch "$ROOT/packages/db/migrations/$1_${2//_/-}.sql"; printf 'RUN printf -- "-- Up Migration\\nCREATE TABLE %s (id INT);\\n-- Down Migration\\nDROP TABLE %s;\\n" > /opt/panel-template/packages/db/migrations/%s_%s.sql' "$2" "$2" "$1" "${2//_/-}"; }

if [[ "$MODE" == panel ]]; then
  STARTED="$(container_started)"
  echo '» Başarılı yönetim güncellemesi'
  version iki "$(migration 9000000000001 yeni_tablo)"
  probe_start basarili; begin=$SECONDS; rc=0; update || rc=$?; note "güncelleme süresi: $((SECONDS - begin)) sn"; probe_stop
  is 'güncelleme tamamlandı' 0 "$rc"; (( rc == 0 )) || tail -40 "$WORK/guncelleme.log"
  is 'yeni sürüm çalışıyor' 'iki iki' "$(running_version)"; is 'yeni şema yerinde' t "$(marker yeni_tablo)"
  is 'konteyner hiç yeniden başlamadı' "$STARTED" "$(container_started)"
  no_outage 'başarılı güncelleme'; data_kept 'başarılı güncelleme'
  is 'oturum korunuyor' 200 "$(api GET /api/domains; echo "$CODE")"
  is 'yan süreç ve yönlendirme kalmadı' '' "$(px sh -c 'netstat -tln | grep -E ":310[01] "; iptables -t nat -S | grep -E "310[01]"')"
  is 'yönetici panelden değişiklik yapabiliyor' 201 "$(api POST /api/domains '{"domain_name":"sonra.test","dns_provider":"local"}'; echo "$CODE")"
  api GET /api/domains; publish "$(json '.domains[] | select(.domain_name=="sonra.test").id')"; pass 'yeni panel Nginx ayarı uygulayabiliyor'

  echo '» Denemede açılmayan sürüm'
  version bozuk 'RUN echo "process.exit(1)" > /opt/panel-template/apps/api/dist/server.js'
  probe_start deneme; rc=0; update || rc=$?; probe_stop
  is 'güncelleme reddedildi' 1 "$rc"; has 'neden yazıyor' 'denemeyi geçemedi' "$(cat "$WORK/guncelleme.log")"
  is 'çalışan sürüm değişmedi' 'iki iki' "$(running_version)"; no_outage 'reddedilen sürüm'

  echo '» Verilere uymayan şema'
  version sema "RUN printf -- '-- Up Migration\\nALTER TABLE users ADD COLUMN x INT NOT NULL;\\n-- Down Migration\\nSELECT 1;\\n' > /opt/panel-template/packages/db/migrations/9000000000002_uymaz.sql"
  rc=0; update || rc=$?; is 'güncelleme reddedildi' 1 "$rc"; has 'neden yazıyor' 'şeması mevcut verilere uygulanamadı' "$(cat "$WORK/guncelleme.log")"
  is 'çalışan sürüm değişmedi' 'iki iki' "$(running_version)"

  echo '» Geçişte bozulan sürüm: otomatik geri dönüş'
  version gecici "$(migration 9000000000002 gecis_tablosu)
RUN sed -i '1i if (process.env.PANEL_STANDBY !== \"1\") process.exit(1);' /opt/panel-template/apps/api/dist/server.js && touch /opt/panel-template/yalniz-yeni"
  probe_start geridonus; begin=$SECONDS; rc=0; update || rc=$?; note "başarısız güncelleme ve geri dönüş: $((SECONDS - begin)) sn"; probe_stop
  is 'eski sürüme dönüldü' 1 "$rc"; (( rc == 1 )) || tail -40 "$WORK/guncelleme.log"
  is 'eski sürüm çalışıyor' 'iki iki' "$(running_version)"
  px test ! -e "$PANEL/yalniz-yeni" && pass 'yeni sürümün dosyası kalmadı' || fail 'yeni sürümün dosyası kaldı'
  no_outage 'geri dönüş'; data_kept 'geri dönüş'

  echo '» Geçişin ortasında yalnız update.sh ölüyor (kopan SSH), konteynerdeki geçiş sürüyor'
  version kopan "$(migration 9000000000003 kopan_tablo)"
  cat > "$WORK/bin/docker" <<D
#!/bin/bash
"$(command -v docker)" "\$@" <&0 & pid=\$!
if [[ "\$*" == *'panel-switch.sh apply'* && ! -e "$WORK/koptu" ]]; then
  until "$(command -v docker)" exec "$NAME" grep -q '^switching' /var/lib/panel-state/panel-switch 2>/dev/null; do sleep 0.1; done
  touch "$WORK/koptu"; kill -9 0
fi
wait \$pid
D
  chmod +x "$WORK/bin/docker"; probe_start kopan
  (cd "$ROOT" && PATH="$WORK/bin:$PATH" setsid --wait bash update.sh) > "$WORK/guncelleme.log" 2>&1 || true
  [[ -e "$WORK/koptu" ]] || fail 'kopma noktasına gelinmedi'
  rm "$WORK/bin/docker"; rc=0; update --recover || rc=$?; probe_stop
  # Geçiş bitmişse yeni, bitmemişse eski sürüm: ikisi de tam olmalı, karışık olmamalı.
  now="$rc $(running_version)"; [[ "$now" == '0 kopan kopan' || "$now" == '1 iki iki' ]] && pass "toparlanma tutarlı bitti ($now)" || { fail "toparlanma tutarsız: $now"; tail -40 "$WORK/guncelleme.log"; }
  is 'yan süreç ve yönlendirme kalmadı' '' "$(px sh -c 'netstat -tln | grep -E ":310[01] "; iptables -t nat -S | grep -E "310[01]"')"
  no_outage 'kopan güncelleme'; data_kept 'kopan güncelleme'
  CURRENT="$(running_version)"

  echo '» Geçişin ortasında sunucu kapanıyor'
  version uc "$(migration 9000000000004 son_tablo)"
  cat > "$WORK/bin/docker" <<D
#!/bin/bash
"$(command -v docker)" "\$@" <&0 & pid=\$! # <&0: arka plandaki komutun girdisi yoksa boşalır
if [[ "\$*" == *'panel-switch.sh apply'* && ! -e "$WORK/kesildi" ]]; then
  until "$(command -v docker)" exec "$NAME" grep -q '^switching' /var/lib/panel-state/panel-switch 2>/dev/null; do sleep 0.1; done
  touch "$WORK/kesildi"; "$(command -v docker)" restart -t 0 "$NAME" >/dev/null; kill -9 0
fi
wait \$pid
D
  chmod +x "$WORK/bin/docker"
  (cd "$ROOT" && PATH="$WORK/bin:$PATH" setsid --wait bash update.sh) > "$WORK/guncelleme.log" 2>&1 || true
  [[ -e "$WORK/kesildi" ]] || fail 'kesilme noktasına gelinmedi'
  rm "$WORK/bin/docker"; rc=0; update --recover || rc=$?
  is 'toparlanma eski sürümle bitti' 1 "$rc"; (( rc == 1 )) || tail -40 "$WORK/guncelleme.log"
  is 'eski sürüm çalışıyor' "$CURRENT" "$(running_version)"
  until_ok 90 panel_ready || fail 'panel toparlanmadan sonra açılmadı'
  until_ok 60 curl -sf "ftp://$IP/" --user "probeftp:$TEST_PASSWORD" || true; data_kept 'kesilen güncelleme'
  proxy_app; rc=0; update || rc=$?; is 'yarıda kalan güncelleme yeniden denenince tamamlanıyor' '0 uc uc' "$rc $(running_version)"; (( rc == 0 )) || tail -40 "$WORK/guncelleme.log"
fi

if [[ "$MODE" == infra ]]; then
  echo '» Altyapı güncellemesi (konteyner yeniden kurulur)'
  # Gerçek kullanım: önce yan yana güncelleme görmüş konteyner, sonra bütün dosyaları yeni olan bir sürüm.
  if [[ "$OLD_IMAGE" == "$IMAGE" ]]; then
    version once; rc=0; update || rc=$?; is 'altyapıdan önce yan yana güncelleme tamamlandı' '0 once once' "$rc $(running_version)"
  fi
  version alti 'RUN find /opt/panel-template /opt/panel-releases -type f -exec touch {} +'; probe_start altyapi; begin=$SECONDS; rc=0; update --infra || rc=$?; note "güncelleme süresi: $((SECONDS - begin)) sn"
  until_ok 60 curl -sf "ftp://$IP/" --user "probeftp:$TEST_PASSWORD"; proxy_app; probe_stop 8
  is 'altyapı güncellemesi tamamlandı' 0 "$rc"; (( rc == 0 )) || tail -40 "$WORK/guncelleme.log"
  is 'yeni sürüm çalışıyor' 'alti alti' "$(running_version)"; data_kept 'altyapı güncellemesi'
  hasnt 'PostgreSQL düzgün kapandı' 'not properly shut down' "$(px sh -c "tail -n 60 $PANEL/packages/db/.pgdata/*.log $PANEL/packages/db/*.log 2>/dev/null | tail -n 80")"
  newest="$(ls -d "$DATA"/upgrade-backups/2* 2>/dev/null | tail -1)"; [[ -n "$newest" ]] || newest="$(ls -d "$ROOT"/data/upgrade-backups/2* | tail -1)"
  has 'yedekte müşterinin PostgreSQL verisi var' 'CREATE DATABASE kayit' "$(gzip -dc "$newest/postgres-all.sql.gz")"

  echo '» Açılmayan altyapı sürümü: geri dönüş'
  version bozuk "$(migration 9000000000005 alti_tablo)
RUN printf '#!/bin/sh\\nexit 1\\n' > /opt/panel-template/ops/scripts/boot.sh"
  probe_start altyapi-geri; begin=$SECONDS; rc=0; update --infra || rc=$?; note "başarısız güncelleme ve geri dönüş: $((SECONDS - begin)) sn"
  until_ok 60 curl -sf "ftp://$IP/" --user "probeftp:$TEST_PASSWORD"; proxy_app; probe_stop 8
  is 'eski sürüme dönüldü' '1 alti alti' "$rc $(running_version)"; (( rc == 1 )) || tail -40 "$WORK/guncelleme.log"
  has 'bozuk sürüm gerçekten denendi' 'Yeni sürüm açılıyor' "$(cat "$WORK/guncelleme.log")"
  data_kept 'altyapı geri dönüşü'

  if [[ "$OLD_IMAGE" == "$IMAGE" ]]; then
    echo '» Yan yana güncellemeden sonra altyapı güncellemesi bozuluyor, önceki imaj da açılmıyor'
    version yan "RUN printf '#!/bin/sh\\nexit 1\\n' > /usr/local/sbin/panel-container-init"
    rc=0; update || rc=$?; is 'yan yana güncelleme altyapıya dokunmadan tamamlandı' '0 yan yan' "$rc $(running_version)"
    version bozuk2 "RUN printf '#!/bin/sh\\nexit 1\\n' > /opt/panel-template/ops/scripts/boot.sh"
    rc=0; update --infra || rc=$?; is 'güncellemeden önce çalışan konteynerin kopyasına dönüldü' '1 yan yan' "$rc $(running_version)"
    has 'neden yazıyor' 'Önceki imaj açılmadı' "$(cat "$WORK/guncelleme.log")"
    is 'kopya siteler açıkken alındı' 'acik' "$(awk '/yedekleniyor; siteler açık/ {a = NR} /Panel kısa süre durduruluyor/ {b = NR} END {print a && b && a < b ? "acik" : "kapali"}' "$WORK/guncelleme.log")"
    until_ok 90 panel_ready || fail 'panel geri dönüşten sonra açılmadı'; proxy_app; data_kept 'kopyaya dönüş'
  fi
fi
