#!/usr/bin/env bash
# Eski sürümden gerçek yükseltme: önce BİLEREK bozuk bir sürümle geri dönüşü,
# sonra bu kaynakla başarılı güncellemeyi sınar. Yalnız sahte veri kullanır.
#
#   sudo tests/upgrade-test.sh <eski kaynak dizini>
#
# Boş bir test makinesi ister: 21, 25, 53, 80, 443 ve posta portlarını kullanır.
set -Eeuo pipefail

NEW="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OLD="$(cd "$1" && pwd)"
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
}
panel() { docker exec "$NAME" "$@"; }
pg() { panel su - panelops -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -tAc \"$1\""; }
my() { panel mariadb -uroot -N -e "$1"; }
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
docker compose --env-file .env up -d
ready=0
for _ in {1..180}; do
  if panel_file ops/run/.installer-ready; then ready=1; break; fi
  sleep 2
done
(( ready )) || fail 'eski sürüm açılmadı'

pg "CREATE TABLE upgrade_marker (note text); INSERT INTO upgrade_marker VALUES ('korunan')" >/dev/null
my "CREATE DATABASE musteri; CREATE TABLE musteri.t (a INT); INSERT INTO musteri.t VALUES (42)"
echo elle > data/vhosts/studio-panel/ops/generated/musteri-ayari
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
printf '#!/bin/sh\nexit 1\n' > ops/scripts/boot.sh
old_version_works() {
  [[ "$(docker image inspect "$NAME:local" --format '{{.Id}}')" == "$image_before" ]] || fail 'eski imaj geri gelmedi'
  [[ "$(pg 'SELECT note FROM upgrade_marker')" == korunan ]] || fail 'panel verisi kayboldu'
  [[ "$(pg 'SELECT count(*) FROM pgmigrations')" == "$migrations_before" ]] || fail 'şema eski haline dönmedi'
  [[ "$(pg "SELECT to_regclass('bozuk_surum') IS NULL")" == t ]] || fail 'bozuk sürümün tablosu kaldı'
  ! panel_file packages/db/migrations/9999000000000_bozuk-surum.sql || fail 'bozuk sürümün dosyası kaldı'
  [[ "$(my 'SELECT a FROM musteri.t')" == 42 ]] || fail 'müşteri verisi kayboldu'
}
rc=0
bash update.sh || rc=$?
[[ $rc == 1 ]] || fail "geri dönüş sağlıklı bitmeliydi (çıkış kodu $rc)"
old_version_works
pass 'bozuk sürüm geri alındı; panel eski sürüm ve eski şemayla çalışıyor'

echo '» Dosyalar değişirken sunucu kapanıyor'
touch "$WORK/crash"
setsid --wait bash update.sh && fail 'güncelleme kesilmedi' || true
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
[[ -f "$newest/pgdata/PG_VERSION" ]] || fail 'PostgreSQL yedeği yok'
pass 'güncelleme tamamlandı; veriler, ayarlar ve yedekler yerinde'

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
