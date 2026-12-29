#!/usr/bin/env bash
# Eski sürümden gerçek yükseltme: önce BİLEREK bozuk bir sürümle geri dönüşü,
# sonra yeni kaynakla başarılı güncellemeyi sınar. Yalnız sahte veri kullanır.
#
#   sudo tests/upgrade-test.sh <eski kaynak dizini> [yeni kaynak dizini]
#
# Yeni kaynak verilmezse bu depo kullanılır. Hangi geçişlerin deneneceğini
# tests/release-versions.sh seçer.
#
# Boş bir test makinesi ister: 21, 25, 53, 80, 443 ve posta portlarını kullanır.
set -Eeuo pipefail

OLD="$(cd "$1" && pwd)"
NEW="$(cd "${2:-$(dirname "${BASH_SOURCE[0]}")/..}" && pwd)"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UPGRADE_REPORT="${UPGRADE_REPORT:-}"
[[ $EUID -eq 0 ]] || { echo 'root gerekli' >&2; exit 1; }
WORK="$(mktemp -d)"
ROOT="$WORK/panel"
UPSTREAM="$WORK/upstream"
NAME=panel-upgrade
TEST_PW='Ci-only-Pass-2026'
export GIT_CONFIG_GLOBAL="$WORK/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name test
git config --global user.email test@example.invalid
git config --global init.defaultBranch main
git config --global advice.detachedHead false
git config --global commit.gpgsign false
# Gerçek VDS'teki servisler değişmesin diye systemctl yakalanır.
mkdir -p "$WORK/bin" "$ROOT"
printf '#!/bin/sh\necho "$@" >> "%s/systemctl.log"\n' "$WORK" > "$WORK/bin/systemctl"
chmod +x "$WORK/bin/systemctl"
REAL_CURL="$(command -v curl)"
# Yalnız GitHub Releases API isteğini yerel sahte yayına çevirir; site ve panel istekleri gerçek curl ile gider.
cat > "$WORK/bin/curl" <<EOF
#!/usr/bin/env bash
if [[ -f "$WORK/release.json" && "\$*" == *api.github.com*releases/latest* ]]; then
  cat "$WORK/release.json"
  exit 0
fi
exec "$REAL_CURL" "\$@"
EOF
chmod +x "$WORK/bin/curl"
# Sunucunun güncelleme ortasında kapanması: dosyalar kopyalanınca update.sh ölür.
cat > "$WORK/bin/docker" <<EOF
#!/usr/bin/env bash
"$(command -v docker)" "\$@"
status=\$?
if [[ -e "$WORK/crash" && "\$*" == *\$'\n  copy\n  sync'* ]]; then rm "$WORK/crash"; kill -9 0; fi
exit "\$status"
EOF
chmod +x "$WORK/bin/docker"
export PATH="$WORK/bin:$PATH"

cleanup() {
  local status=$?
  (( status == 0 )) || docker logs --tail 80 "$NAME" 2>&1 || true
  (cd "$ROOT" && docker compose --env-file .env down --timeout 5) >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/studio-panel-update.{service,path,timer} /etc/systemd/system/studio-panel-recover.service
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT
fail() { printf '✗ %s\n' "$*" >&2; exit 1; }
pass() { printf '✓ %s\n' "$*"; }
place() { # place <kaynak>: git pull gibi, veriye ve .env'e dokunmadan kaynağı değiştirir
  rsync -a --delete --exclude=/data --exclude=/.env --exclude=/.git --exclude=node_modules \
    --exclude=.next --exclude=dist --exclude=.pgdata --exclude=.pg-runtime "$1/" "$ROOT/"
  # GitHub makinelerinin bir kısmında 127.0.0.2:443'ü GitHub'ın kendi vekili tutar.
  sed -i 's/"443:443\/tcp"/"127.0.0.1:443:443\/tcp"/' "$ROOT/compose.yaml"
}
panel() { docker exec "$NAME" "$@"; }
pg() { panel su - panelops -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -tAc \"$1\""; }
my() { panel mariadb -uroot -N -e "$1"; }
# Bir sürümde açılan PHP sitesinin kullanıcısı: ilk sürüm bütün siteleri panelin
# ortak kullanıcısıyla (1001) çalıştırır; yalıtımı olan sürüm her siteye kendi
# kullanıcısını açar. Beklenti sürümün kodundan gelir, sitenin yanıtından değil.
isolates() { [[ -e "$1/ops/scripts/site-user.sh" ]]; }
new_site_uid() { if isolates "$1"; then echo $((20000 + $2)); else echo 1001; fi; } # <kaynak> <domain id>
# Site dosyalarının sahibi, izni ve ACL'i: yükseltme hiçbirini değiştirmemeli.
permissions() { (cd "$ROOT/data/vhosts/eski.test" && find . -printf '%p %U:%G %m\n' | sort && getfacl -Rpn . 2>/dev/null); }
# v2.1.0'dan itibaren geri dönüş veritabanına dokunmaz ve altyapı ayrı istenir.
keeps_data() { grep -q -- --infra "$1/update.sh"; }
full=(); if keeps_data "$NEW"; then full=(--infra); fi
panel_file() { [[ -e "$ROOT/data/vhosts/studio-panel/$1" ]]; }

place "$OLD"
cat > "$ROOT/.env" <<'EOF'
PANEL_DISPLAY_NAME=Deneme Paneli
PANEL_CONTAINER_NAME=panel-upgrade
PANEL_SHELL_USER=panelops
PANEL_HOSTNAME=panel.invalid
MAIL_HOSTNAME=mail.panel.invalid
PANEL_DOMAIN_PENDING=1
DNS_PRIMARY_NS=ns1.panel.invalid
DNS_SECONDARY_NS=
DNS_HOSTMASTER_EMAIL=hostmaster@example.com
SERVER_PUBLIC_IP=127.0.0.1
PANEL_OWNER_EMAIL=admin@example.com
STUDIO_PG_USER=studio
STUDIO_PG_PASSWORD=ci-only-pg-password
STUDIO_PG_DATABASE=studio_panel
MYSQL_ADMIN_USER=panel_admin
MYSQL_ADMIN_PASSWORD=ci-only-mysql-password
DATABASE_URL=postgres://studio:ci-only-pg-password@127.0.0.1:5433/studio_panel
SESSION_SECRET=ci-only-session-secret-long-enough-123456
EOF
mkdir -p "$ROOT"/data/{docker,vhosts,state}
cd "$ROOT"
echo '» Eski sürüm kuruluyor'
docker compose --env-file .env build -q
# Port doluysa kimin tuttuğu günlükte görünsün.
docker compose --env-file .env up -d || { ss -Hltnp; docker ps -a; fail 'eski sürüm başlatılamadı'; }
ready=0
for _ in {1..180}; do
  if panel_file ops/run/.installer-ready; then ready=1; break; fi
  sleep 2
done
(( ready )) || fail 'eski sürüm açılmadı'

pg "CREATE TABLE upgrade_marker (note text); INSERT INTO upgrade_marker VALUES ('korunan')" >/dev/null
pg "CREATE DATABASE siparisler" >/dev/null
orders() { panel su - panelops -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d siparisler -tAc \"$1\""; }
orders "CREATE TABLE siparis (no TEXT); INSERT INTO siparis VALUES ('eski')" >/dev/null
my "CREATE DATABASE musteri; CREATE TABLE musteri.t (a INT); INSERT INTO musteri.t VALUES (42)"
echo elle > data/vhosts/studio-panel/ops/generated/musteri-ayari
# Müşterinin panelden açılmış PHP sitesi: yükseltme ona dokunmamalı.
JAR="$WORK/jar"
api() { # api <METOT> <yol> [json]: yanıt gövdesini yazar, 2xx değilse durur
  local out code args=(); (( $# < 3 )) || args=(-H 'Content-Type: application/json' --data-binary "$3")
  out="$(curl -sS -m 180 -X "$1" -b "$JAR" -c "$JAR" -w $'\n%{http_code}' "${args[@]}" "http://127.0.0.1$2")"
  code="${out##*$'\n'}"
  [[ "$code" == 2* ]] || { printf '✗ %s %s: %s %s\n' "$1" "$2" "$code" "${out%$'\n'*}" >&2; return 1; }
  printf '%s' "${out%$'\n'*}"
}
php_site() { # php_site <alan adı> <gövde>: id'yi yazar
  local id
  id="$(api POST /api/domains "{\"domain_name\":\"$1\",\"dns_provider\":\"local\"}" | jq -r .domain.id)"
  api POST "/api/domains/$id/files" "$(jq -nc --arg c "$2" '{path:"public/index.php",content:$c}')" >/dev/null
  api PUT "/api/domains/$id/runtime" '{"runtime_type":"php","php_version":"8.4"}' >/dev/null
  api POST "/api/domains/$id/nginx-config" >/dev/null
  sleep 3
  printf '%s' "$id"
}
site() { curl -sS -m 30 -H "Host: $1" "http://127.0.0.1${2:-/}" 2>&1; }
site_is() { local got; got="$(site "$1")"; [[ "$got" == "$2" ]] || fail "$3 — beklenen '$2', gelen '${got:0:200}'"; }
printf 'ci-only-admin-password\n' | docker exec -i -w /var/www/vhosts/studio-panel "$NAME" node ops/scripts/seed-admin.mjs admin@example.com ci-admin >/dev/null
api POST /api/auth/login '{"email":"admin@example.com","password":"ci-only-admin-password"}' >/dev/null || fail 'yönetici girişi'
OLD_SITE="$(php_site eski.test '<?php file_put_contents(__DIR__."/sayac","x",FILE_APPEND); echo "eski-site ".posix_getuid_yedek(); function posix_getuid_yedek(){return trim(shell_exec("id -u"));}')"
OLD_UID="$(new_site_uid "$OLD" "$OLD_SITE")"
site_is eski.test "eski-site $OLD_UID" 'eski sürümde PHP sitesi açılmadı'

echo '» Dolu servis verisi hazırlanıyor (statik, HTTPS, DB, posta, DNS, FTP, vekil, cron, müşteri)'
api_try() { # api_try <METOT> <yol> [json]: 2xx ise gövdeyi yazar ve 0 döner, değilse 1 döner
  local out code args=(); (( $# < 3 )) || args=(-H 'Content-Type: application/json' --data-binary "$3")
  out="$(curl -sS -m 180 -X "$1" -b "$JAR" -c "$JAR" -w $'\n%{http_code}' "${args[@]}" "http://127.0.0.1$2")"
  code="${out##*$'\n'}"
  [[ "$code" == 2* ]] || return 1
  printf '%s' "${out%$'\n'*}"
}
# Statik + HTTPS
ST_ID="$(api POST /api/domains '{"domain_name":"statik.test","dns_provider":"local"}' | jq -r .domain.id)"
api POST "/api/domains/$ST_ID/files" '{"path":"public/index.html","content":"statik-site"}' >/dev/null
api POST "/api/domains/$ST_ID/nginx-config" >/dev/null
HAS_HTTPS=false
if api_try POST "/api/domains/$ST_ID/ssl/csr" '{"commonName":"statik.test","sans":["www.statik.test"],"organization":"CI","country":"TR"}' > "$WORK/csr.json"; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj '/CN=CI Kok' -keyout "$WORK/ca.key" -out "$WORK/ca.crt" 2>/dev/null
  docker cp "$WORK/ca.crt" "$NAME:/usr/local/share/ca-certificates/ci-kok.crt" >/dev/null
  panel update-ca-certificates >/dev/null 2>&1 || true
  jq -r .csr "$WORK/csr.json" > "$WORK/x.csr"
  openssl x509 -req -in "$WORK/x.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial -days 20 -copy_extensions copy -out "$WORK/x.crt" 2>/dev/null
  if api_try POST "/api/domains/$ST_ID/ssl/custom" "$(jq -nc --rawfile c "$WORK/x.crt" '{certificate:$c}')" >/dev/null; then HAS_HTTPS=true; fi
fi
# Düz HTTP statik site
DUZ_ID="$(api POST /api/domains '{"domain_name":"duz.test","dns_provider":"local"}' | jq -r .domain.id)"
api POST "/api/domains/$DUZ_ID/files" '{"path":"public/index.html","content":"statik-site"}' >/dev/null
api POST "/api/domains/$DUZ_ID/nginx-config" >/dev/null
# Canlı DB yoklama uçları (MariaDB + PostgreSQL)
HAS_PROBE_DB=false
if api_try POST "/api/domains/$OLD_SITE/databases" '{"engine":"mysql","dbName":"uyg_my","dbUser":"uyg_my"}' > "$WORK/my.json" \
  && api_try POST "/api/domains/$OLD_SITE/databases" '{"engine":"postgres","dbName":"uyg_pg","dbUser":"uyg_pg"}' > "$WORK/pg.json"; then
  MY_PW="$(jq -r .password "$WORK/my.json")"; PG_PW="$(jq -r .password "$WORK/pg.json")"
  for pair in "mariadb|mysql:host=127.0.0.1;dbname=uyg_my|uyg_my|$MY_PW" "postgresql|pgsql:host=127.0.0.1;port=5433;dbname=uyg_pg|uyg_pg|$PG_PW"; do
    IFS='|' read -r page dsn dbu dbp <<<"$pair"
    api POST "/api/domains/$OLD_SITE/files" "$(jq -nc --arg p "public/$page.php" --arg c "<?php \$db = new PDO('$dsn', '$dbu', '$dbp', [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 4]); \$db->exec('CREATE TABLE IF NOT EXISTS kayit (no VARCHAR(60) PRIMARY KEY)'); if (isset(\$_GET['liste'])) { foreach (\$db->query('SELECT no FROM kayit') as \$r) echo \$r[0], \"\\n\"; exit; } \$db->prepare('INSERT INTO kayit VALUES (?)')->execute([\$_GET['kayit']]); echo 'yazildi ', \$_GET['kayit'];" '{path:$p,content:$c}')" >/dev/null
  done
  if [[ "$(site eski.test '/mariadb.php?kayit=baslangic')" == 'yazildi baslangic' && "$(site eski.test '/postgresql.php?kayit=baslangic')" == 'yazildi baslangic' ]]; then
    HAS_PROBE_DB=true
  fi
fi
# Posta, FTP, vekil, DNS, cron, yedek
MAIL_ID="$(api POST /api/domains '{"domain_name":"posta.test","dns_provider":"local"}' | jq -r .domain.id)"
HAS_MAIL=false
if api_try POST "/api/domains/$MAIL_ID/mail" "{\"localPart\":\"ali\",\"password\":\"$TEST_PW\"}" >/dev/null \
  && api_try POST "/api/domains/$MAIL_ID/mail" "{\"localPart\":\"veli\",\"password\":\"$TEST_PW\"}" >/dev/null; then
  HAS_MAIL=true
fi
HAS_FTP=false
if api_try POST "/api/domains/$DUZ_ID/ftp" "{\"username\":\"probeftp\",\"password\":\"$TEST_PW\"}" >/dev/null; then
  api POST "/api/domains/$DUZ_ID/files" '{"path":"public/yuklenen/index.html","content":"ok"}' >/dev/null
  HAS_FTP=true
fi
WS_ID="$(api POST /api/domains '{"domain_name":"ws.test","dns_provider":"local"}' | jq -r .domain.id)"
api PUT "/api/domains/$WS_ID/runtime" '{"runtime_type":"proxy","proxy_port":8200}' >/dev/null
api POST "/api/domains/$WS_ID/nginx-config" >/dev/null
start_proxy_app() {
  docker exec -d -u 1001 "$NAME" node -e 'require("http").createServer((q,r)=>r.end("vekil-site")).listen(8200,"0.0.0.0")'
}
start_proxy_app
api_try POST "/api/domains/$ST_ID/dns" '{"record_type":"TXT","name":"dogrulama","content":"yukseltme-txt-korunur","ttl":300}' >/dev/null || true
api_try POST "/api/domains/$ST_ID/dns/local-apply" >/dev/null || true
api_try POST "/api/domains/$OLD_SITE/cron" '{"name":"Yukseltme gorevi","schedule":"0 4 * * *","command":"php public/index.php"}' >/dev/null || true
api_try POST "/api/domains/$ST_ID/backups" >/dev/null || true
# Müşteriler ve bayi (destekleyen sürümlerde)
HAS_ACCOUNTS=false
if api_try POST /api/plans '{"name":"Standart","max_domains":5,"disk_mb":2048,"max_databases":5,"max_mail_accounts":10,"max_ftp_accounts":5,"max_cron_jobs":5}' > "$WORK/plan.json"; then
  PLAN_ID="$(jq -r '.plan.id // .id' "$WORK/plan.json")"
  if api_try POST /api/customers "$(jq -nc --arg w "$TEST_PW" --argjson p "$PLAN_ID" '{username:"musteri1",email:"m1@example.com",password:$w,plan_id:$p}')" > "$WORK/m1.json" \
    && api_try POST /api/customers "$(jq -nc --arg w "$TEST_PW" --argjson p "$PLAN_ID" '{username:"musteri2",email:"m2@example.com",password:$w,plan_id:$p}')" > "$WORK/m2.json"; then
    M1_ID="$(jq -r '.customer.id // .id' "$WORK/m1.json")"
    M2_ID="$(jq -r '.customer.id // .id' "$WORK/m2.json")"
    api_try POST "/api/customers/$M1_ID/domains" "{\"domain_id\":$ST_ID}" >/dev/null || true
    api_try POST "/api/customers/$M2_ID/domains" "{\"domain_id\":$DUZ_ID}" >/dev/null || true
    api_try POST /api/customers "$(jq -nc --arg w "$TEST_PW" --argjson p "$PLAN_ID" '{username:"bayi1",email:"bayi1@example.com",password:$w,plan_id:$p,role:"reseller"}')" >/dev/null || true
    HAS_ACCOUNTS=true
  fi
fi
HASH_BEFORE="$(sha256sum "$ROOT/data/vhosts/eski.test/public/index.php" "$ROOT/data/vhosts/statik.test/public/index.html" "$ROOT/data/vhosts/duz.test/public/index.html" | awk '{print $1}' | tr '\n' ' ')"
permissions > "$WORK/izinler"
migrations_before=$(pg 'SELECT count(*) FROM pgmigrations')
image_before=$(docker image inspect "$NAME:local" --format '{{.Id}}')

echo '» Şemayı değiştirip açılışta çöken sürüm deneniyor'
place "$NEW"
cat > packages/db/migrations/9999000000000_bozuk-surum.sql <<'EOF'
-- Up Migration
CREATE TABLE bozuk_surum (id INT);
-- Down Migration
DROP TABLE bozuk_surum;
EOF
# Müşterinin sitesi bu sırada yazmayı sürdürür: yeni sürüm açılırken bir sipariş gelir.
cat > ops/scripts/boot.sh <<'EOF'
#!/bin/sh
PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d siparisler -c "INSERT INTO siparis VALUES ('guncellerken')"
exit 1
EOF
permissions_kept() {
  permissions | diff "$WORK/izinler" - >&2 || fail "$1 site dosyalarının sahibini veya iznini değiştirdi"
}
old_version_works() {
  [[ "$(docker image inspect "$NAME:local" --format '{{.Id}}')" == "$image_before" ]] || fail 'eski imaj geri gelmedi'
  [[ "$(pg 'SELECT note FROM upgrade_marker')" == korunan ]] || fail 'panel verisi kayboldu'
  if keeps_data "$NEW"; then
    # Şema geniş kalır; eski panel onunla çalışır ve hiçbir sipariş kaybolmaz.
    [[ "$(pg "SELECT to_regclass('bozuk_surum') IS NOT NULL")" == t ]] || fail 'veritabanı eski kopyayla değiştirilmiş'
    [[ "$(orders "SELECT count(*) FROM siparis WHERE no = 'guncellerken'")" -ge 1 ]] || fail 'güncelleme sırasında gelen sipariş kayboldu'
  else
    [[ "$(pg 'SELECT count(*) FROM pgmigrations')" == "$migrations_before" ]] || fail 'şema eski haline dönmedi'
    [[ "$(pg "SELECT to_regclass('bozuk_surum') IS NULL")" == t ]] || fail 'bozuk sürümün tablosu kaldı'
  fi
  [[ "$(orders "SELECT count(*) FROM siparis WHERE no = 'eski'")" == 1 ]] || fail 'eski sipariş kayboldu'
  api GET /api/domains | jq -e '.domains[] | select(.domain_name == "eski.test")' >/dev/null || fail 'eski panel siteleri okuyamıyor'
  api PUT "/api/domains/$OLD_SITE/runtime" '{"runtime_type":"php","php_version":"8.4"}' >/dev/null || fail 'eski panel ayar yazamıyor'
  ! panel_file packages/db/migrations/9999000000000_bozuk-surum.sql || fail 'bozuk sürümün dosyası kaldı'
  [[ "$(my 'SELECT a FROM musteri.t')" == 42 ]] || fail 'müşteri verisi kayboldu'
  site_is eski.test "eski-site $OLD_UID" 'geri dönüşten sonra PHP sitesi açılmıyor'
  permissions_kept 'geri dönüş'
}
rc=0
bash update.sh "${full[@]}" || rc=$?
[[ $rc == 1 ]] || fail "geri dönüş sağlıklı bitmeliydi (çıkış kodu $rc)"
old_version_works
pass 'bozuk sürüm geri alındı; panel eski sürümle ve bütün verilerle çalışıyor'

echo '» Dosyalar değişirken sunucu kapanıyor'
touch "$WORK/crash"
setsid --wait bash update.sh "${full[@]}" && fail 'güncelleme kesilmedi' || true
[[ ! -e "$WORK/crash" ]] || fail 'kesilme noktasına gelinmedi'
panel_file packages/db/migrations/9999000000000_bozuk-surum.sql || fail 'kesilme dosyalar değişmeden oldu'
rc=0
bash update.sh --recover || rc=$?
[[ $rc == 1 ]] || fail "toparlanma sağlıklı bitmeliydi (çıkış kodu $rc)"
old_version_works
pass 'yarıda kesilen güncelleme toparlandı; panel eski sürümle çalışıyor'

echo '» Gerçek güncelleme (servis bazlı kesinti ölçümü ile)'
# Eski sürümün kendi güncelleyicisini (panel-updater.sh) etiketsiz kurulumdan başlatmak için yerel git deposu.
SKIP_PROBES='["websocket","webmail"]'
[[ "$HAS_HTTPS" == true ]] || SKIP_PROBES="$(jq -c '. + ["https"]' <<<"$SKIP_PROBES")"
[[ "$HAS_PROBE_DB" == true ]] || SKIP_PROBES="$(jq -c '. + ["mariadb","postgresql"]' <<<"$SKIP_PROBES")"
[[ "$HAS_MAIL" == true ]] || SKIP_PROBES="$(jq -c '. + ["smtp","imap","pop3"]' <<<"$SKIP_PROBES")"
[[ "$HAS_FTP" == true ]] || SKIP_PROBES="$(jq -c '. + ["ftp"]' <<<"$SKIP_PROBES")"
dig +short +time=2 +tries=1 @127.0.0.1 statik.test A | grep -q . || SKIP_PROBES="$(jq -c '. + ["dns"]' <<<"$SKIP_PROBES")"
curl -sS -m 5 -H 'Host: ws.test' http://127.0.0.1/ | grep -qx vekil-site || SKIP_PROBES="$(jq -c '. + ["vekil"]' <<<"$SKIP_PROBES")"
curl -sS -m 5 -H 'Host: duz.test' http://127.0.0.1/ | grep -q statik-site || SKIP_PROBES="$(jq -c '. + ["statik"]' <<<"$SKIP_PROBES")"
curl -fsS -m 5 -H 'Host: panel.invalid' http://127.0.0.1/api/branding -o /dev/null 2>/dev/null || SKIP_PROBES="$(jq -c '. + ["panel-api"]' <<<"$SKIP_PROBES")"
jq -nc --arg p "$TEST_PW" --argjson skip "$SKIP_PROBES" \
  '{password:$p, wordpress:false, php_host:"eski.test", php_expect:"eski-site", ftp_user:"probeftp", skip:$skip}' > "$WORK/probe-cfg.json"

rm -f "$WORK/probe-stop" "$WORK/probe-out.json"
python3 "$HERE/fixtures/service-probe.py" 127.0.0.1 "$WORK/probe-cfg.json" "$WORK/probe-stop" "$WORK/probe-out.json" &
PROBER=$!
sleep 3

upgrade_begin=$SECONDS
if [[ "$OLD" != "$NEW" && -f "$OLD/panel-updater.sh" ]]; then
  echo '  güncelleme eski sürümün panel-updater.sh betiğiyle başlatılıyor (etiketsiz başlangıç)'
  rm -rf "$UPSTREAM"
  git init -q "$UPSTREAM"
  rsync -a --delete --exclude=/data --exclude=/.env --exclude=/.git --exclude=node_modules --exclude=.next --exclude=dist "$OLD/" "$UPSTREAM/"
  sed -i 's/"443:443\/tcp"/"127.0.0.1:443:443\/tcp"/' "$UPSTREAM/compose.yaml"
  printf 'data/\n.env\n' >> "$UPSTREAM/.gitignore"
  git -C "$UPSTREAM" add -A
  GIT_AUTHOR_DATE='@1800000100 +0000' GIT_COMMITTER_DATE='@1800000100 +0000' git -C "$UPSTREAM" commit -qm 'old-untagged'
  # Çalışan $ROOT dizinini veriye dokunmadan git deposuna bağla (etiketsiz).
  rm -rf "$ROOT/.git"
  git -C "$ROOT" init -q
  git -C "$ROOT" remote add origin "file://$UPSTREAM"
  git -C "$ROOT" fetch -q origin main
  git -C "$ROOT" reset -q --hard FETCH_HEAD
  git -C "$ROOT" clean -fdq
  # Yeni sürümü upstream'e v9.0.0 etiketiyle koy.
  rsync -a --delete --exclude=/.git --exclude=/data --exclude=/.env --exclude=node_modules --exclude=.next --exclude=dist "$NEW/" "$UPSTREAM/"
  sed -i 's/"443:443\/tcp"/"127.0.0.1:443:443\/tcp"/' "$UPSTREAM/compose.yaml"
  printf 'data/\n.env\n' >> "$UPSTREAM/.gitignore"
  git -C "$UPSTREAM" add -A
  GIT_AUTHOR_DATE='@1800000900 +0000' GIT_COMMITTER_DATE='@1800000900 +0000' git -C "$UPSTREAM" commit -qm 'v9.0.0' --allow-empty
  git -C "$UPSTREAM" tag v9.0.0
  jq -n '{tag_name:"v9.0.0",name:"v9.0.0",body:"Test yükseltmesi",published_at:"2026-12-29T00:00:00Z",html_url:"https://example.invalid"}' > "$WORK/release.json"
  PANEL_UPDATER_TEST=1 bash "$ROOT/panel-updater.sh" prepare
  PANEL_UPDATER_TEST=1 bash "$ROOT/panel-updater.sh" check
  printf 'v9.0.0' > "$ROOT/data/state/update/requests/update"
  PANEL_UPDATER_TEST=1 bash "$ROOT/panel-updater.sh" handle || fail 'eski güncelleyici yükseltmeyi tamamlayamadı'
  bash "$ROOT/panel-updater.sh" install
  rm -f "$WORK/release.json"
else
  place "$NEW"
  bash update.sh || fail 'güncelleme başarısız'
fi
upgrade_elapsed=$((SECONDS - upgrade_begin))
start_proxy_app
sleep 3
touch "$WORK/probe-stop"
wait "$PROBER" || fail 'servis yoklayıcı hata verdi'

echo "» Servis kesinti ölçümü (toplam yükseltme: ${upgrade_elapsed} sn)"
jq -r '.services | to_entries | sort_by(.key)[] | "  \(.key): \(.value.requests) istek, \(.value.failed) hata, \(.value.outage_count) kesinti, en uzun \(.value.outage) sn, toplam \(.value.total_outage) sn"' "$WORK/probe-out.json"

# Kabul edilen her yazma yükseltme sonrası yerinde olmalı (0 veri kaybı).
LOST_WRITES=0
if [[ "$HAS_PROBE_DB" == true ]]; then
  for kind in mariadb postgresql; do
    missing="$(comm -23 <(jq -r --arg k "$kind" '.written[$k] // [] | .[]' "$WORK/probe-out.json" | sort) <(site eski.test "/$kind.php?liste=1" | sort) | wc -l)"
    [[ "$missing" == 0 ]] || { LOST_WRITES=$((LOST_WRITES + missing)); fail "$kind yazma kaybı: $missing kayıt eksik"; }
  done
  pass "MariaDB ve PostgreSQL canlı yazmalarında kayıp yok"
fi
if [[ "$HAS_FTP" == true ]]; then
  missing="$(comm -23 <(jq -r '.written.ftp // [] | .[]' "$WORK/probe-out.json" | sort) <(panel ls /var/www/vhosts/duz.test/public/yuklenen | sort) | wc -l)"
  [[ "$missing" == 0 ]] || { LOST_WRITES=$((LOST_WRITES + missing)); fail "FTP yazma kaybı: $missing dosya eksik"; }
  pass "FTP canlı yüklemelerinde kayıp yok"
fi
if [[ "$HAS_MAIL" == true ]]; then
  sent_count="$(jq -r '.written.posta // [] | length' "$WORK/probe-out.json")"
  if (( sent_count > 0 )); then
    arrived=0
    for _ in $(seq 1 30); do
      missing="$(comm -23 <(jq -r '.written.posta // [] | .[]' "$WORK/probe-out.json" | sort) <(panel sh -c "grep -rhi '^Message-ID: <posta-' /var/www/vhosts/posta.test/mail 2>/dev/null" | sed -E 's/.*<(posta-[0-9]+)@.*/\1/' | sort -u) | wc -l)"
      if [[ "$missing" == 0 ]]; then arrived=1; break; fi
      sleep 2
    done
    (( arrived == 1 )) || { LOST_WRITES=$((LOST_WRITES + missing)); fail "SMTP kabul edilen $missing ileti kayıp"; }
    pass "SMTP canlı iletilerinde kayıp yok ($sent_count ileti)"
  fi
fi

if [[ -n "$UPGRADE_REPORT" ]]; then
  jq -n --arg from "${FROM:-old}" --arg to "${TO:-new}" --argjson elapsed "$upgrade_elapsed" --argjson lost "$LOST_WRITES" --slurpfile probe "$WORK/probe-out.json" \
    '{from:$from, to:$to, elapsed_seconds:$elapsed, lost_writes:$lost, services:$probe[0].services}' > "$UPGRADE_REPORT"
fi

HASH_AFTER="$(sha256sum "$ROOT/data/vhosts/eski.test/public/index.php" "$ROOT/data/vhosts/statik.test/public/index.html" "$ROOT/data/vhosts/duz.test/public/index.html" | awk '{print $1}' | tr '\n' ' ')"
[[ "$HASH_BEFORE" == "$HASH_AFTER" ]] || fail "site dosya özetleri değişti: $HASH_BEFORE != $HASH_AFTER"
pass 'site içerik özetleri (SHA256) korundu'

if [[ "$HAS_ACCOUNTS" == true ]]; then
  M1_JAR="$WORK/m1.jar"
  curl -fsS -c "$M1_JAR" -H 'Content-Type: application/json' -d "{\"email\":\"m1@example.com\",\"password\":\"$TEST_PW\"}" http://127.0.0.1/api/auth/login >/dev/null || fail 'yükseltme sonrası müşteri girişi başarısız'
  m1_domains="$(curl -fsS -b "$M1_JAR" http://127.0.0.1/api/domains | jq -r '[.domains[].domain_name] | sort | join(",")')"
  [[ "$m1_domains" == "statik.test" ]] || fail "yükseltme sonrası müşteri alan adı sahipliği bozuldu: $m1_domains"
  pass 'müşteri girişi, sahipliği ve yalıtımı yükseltme sonrası korundu'
fi
[[ "$(pg 'SELECT note FROM upgrade_marker')" == korunan ]] || fail 'panel verisi kayboldu'
[[ "$(my 'SELECT a FROM musteri.t')" == 42 ]] || fail 'müşteri verisi kayboldu'
[[ "$(cat data/vhosts/studio-panel/ops/generated/musteri-ayari)" == elle ]] || fail 'üretilmiş ayar ezildi'
expected_proxy=$(sed -n 's/^FROM //p' "$NEW/deploy/proxy/Dockerfile")
[[ "$(panel docker inspect -f '{{.Config.Image}}' proxy-server)" == "$expected_proxy" ]] || fail 'Nginx yenilenmedi'
panel curl -fsS http://127.0.0.1/login -o /dev/null || fail 'panel Nginx üzerinden açılmıyor'
newest=$(find data/upgrade-backups -mindepth 1 -maxdepth 1 -type d | sort | tail -1)
gzip -dc "$newest/mysql-all.sql.gz" > "$WORK/dump.sql"
grep -A1 'INSERT INTO `t`' "$WORK/dump.sql" | grep -c '(42)' >/dev/null || fail 'MariaDB yedeğinde müşteri verisi yok'
if keeps_data "$NEW"; then
  gzip -dc "$newest/postgres-all.sql.gz" > "$WORK/pg.sql"
  grep -qx eski "$WORK/pg.sql" && grep -q 'COPY public.upgrade_marker' "$WORK/pg.sql" || fail 'PostgreSQL yedeği eksik'
else [[ -f "$newest/pgdata/PG_VERSION" ]] || fail 'PostgreSQL yedeği yok'; fi
while read -r migration; do
  [[ "$(pg "SELECT count(*) FROM pgmigrations WHERE name = '$migration'")" == 1 ]] || fail "migration uygulanmadı: $migration"
done < <(cd "$NEW/packages/db/migrations" && ls ./*.sql | sed 's#^\./##; s#\.sql$##')
pass 'güncelleme tamamlandı; veriler, ayarlar ve yedekler yerinde'

site_is eski.test "eski-site $OLD_UID" 'güncelleme mevcut PHP sitesini bozdu'
permissions_kept 'güncelleme'
NEW_SITE="$(php_site yeni.test '<?php echo "yeni-site ".trim(shell_exec("id -u"));')"
site_is yeni.test "yeni-site $(new_site_uid "$NEW" "$NEW_SITE")" 'yeni PHP sitesi kendi kullanıcısıyla açılmadı'
site_is eski.test "eski-site $OLD_UID" 'yeni site mevcut PHP sitesini bozdu'
pass 'mevcut PHP sitesi güncellemeden etkilenmedi; yeni site açıldı'

isolation() { # isolation <true|false>: siteyi geçirir ve kullanıcısını denetler
  local uid=1001; [[ "$1" == false ]] || uid=$((20000 + OLD_SITE))
  api POST "/api/domains/$OLD_SITE/isolation" "{\"enabled\":$1}" >/dev/null || fail "yalıtım '$1' yapılamadı"
  site_is eski.test "eski-site $uid" "yalıtım '$1' olunca site açılmıyor"
}
if isolates "$NEW"; then
  status="$(api GET "/api/domains/$OLD_SITE/isolation" | jq -r '"\(.isolated) \(.shared_php)"')"
  if isolates "$OLD"; then
    [[ "$status" == 'true false' ]] || fail "izole site panelde izole görünmüyor: $status"
    isolation false; isolation true
  else
    [[ "$status" == 'false true' ]] || fail "eski site panelde işaretli değil: $status"
    isolation true; isolation false
  fi
  pass 'eski sitenin yalıtımı tek adımda değişti ve geri alındı'
fi

grep -q 'enable --now studio-panel-update.path' "$WORK/systemctl.log" || fail 'güncelleme servisi kurulmadı'
grep -qx 'enable studio-panel-recover.service' "$WORK/systemctl.log" || fail 'açılışta toparlanma servisi etkin değil'
if command -v systemd-analyze >/dev/null; then
  systemd-analyze verify /etc/systemd/system/studio-panel-{update,recover}.service \
    /etc/systemd/system/studio-panel-update.{path,timer} || fail 'systemd birimleri geçersiz'
fi
panel su - panelops -c 'printf v9.9.9 > /var/lib/panel-state/update/requests/update' || fail 'panel istek bırakamıyor'
! panel su - panelops -c 'printf x >> /var/lib/panel-state/update/status.json' 2>/dev/null || fail 'panel durum dosyasını değiştirebiliyor'
pass 'panel host servisine yalnız istek bırakabiliyor'
echo 'yükseltme testi geçti'
