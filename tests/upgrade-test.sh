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
[[ $EUID -eq 0 ]] || { echo 'root gerekli' >&2; exit 1; }
WORK="$(mktemp -d)"
ROOT="$WORK/panel"
NAME=panel-upgrade
# Gerçek VDS'teki servisler değişmesin diye systemctl yakalanır.
mkdir -p "$WORK/bin" "$ROOT"
printf '#!/bin/sh\necho "$@" >> "%s/systemctl.log"\n' "$WORK" > "$WORK/bin/systemctl"
chmod +x "$WORK/bin/systemctl"
# Sunucunun güncelleme ortasında kapanması: dosyalar kopyalanınca update.sh ölür.
cat > "$WORK/bin/docker" <<EOF
#!/usr/bin/env bash
"$(command -v docker)" "\$@"
status=\$?
if [[ -e "$WORK/crash" && "\$*" == *'/opt/panel-template/ ./'* ]]; then rm "$WORK/crash"; kill -9 0; fi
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

echo '» Gerçek güncelleme'
place "$NEW"
bash update.sh || fail 'güncelleme başarısız'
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
