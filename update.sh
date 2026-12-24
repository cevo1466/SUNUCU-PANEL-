#!/usr/bin/env bash
# Update an installed panel without replacing its database, domains or secrets.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
say() { printf '\n» %s\n' "$*"; }

[[ $EUID -eq 0 ]] || err "Güncelleme root ile çalışmalı: sudo bash update.sh"
[[ -f .env && -d data/vhosts/studio-panel ]] || err "Kurulu panel bulunamadı."
container_name=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' .env | head -1)
[[ "$container_name" =~ ^[a-z][a-z0-9_-]{1,49}$ ]] || err "Konteyner adı kurulum ayarlarında geçersiz."
image="$container_name:local"
previous_image=$(docker image inspect "$image" --format '{{.Id}}') \
  || err "Mevcut panel imajı bulunamadı: $image"
# İmaj, sürüm değişince sistem paketlerini de yeniden kurar (Dockerfile).
PANEL_RELEASE=$(git describe --tags --exact-match --match 'v[0-9]*' HEAD 2>/dev/null \
  || git rev-parse --short HEAD 2>/dev/null || date -u +%Y%m%d)
export PANEL_RELEASE
docker compose --env-file .env config -q

panel_data="$ROOT/data/vhosts/studio-panel"
pgdata="$panel_data/packages/db/.pgdata"
[[ -d "$pgdata" ]] || err "Panel veritabanı dizini bulunamadı: $pgdata"
# Yeni imaj ve veritabanı yedekleri sığmazsa hiçbir şeye başlamadan dur.
data_kib=$(du -skc "$pgdata" "$ROOT/data/state/mysql" 2>/dev/null | tail -1 | cut -f1)
needed_kib=$(( data_kib * 2 + 5 * 1024 * 1024 ))
free_kib=$(df -Pk "$ROOT" | awk 'NR == 2 {print $4}')
(( free_kib >= needed_kib )) \
  || err "Boş disk yetersiz: $(( needed_kib / 1048576 + 1 )) GB gerekli, $(( free_kib / 1048576 )) GB var."

# Docker'ın containerd imaj deposu, etiketi yeni imaja geçen eskisini siler.
# Geri dönüş için eski imaj derlemeden ÖNCE ikinci bir etiketle korunur.
older_image=$(docker image inspect "$container_name:previous" --format '{{.Id}}' 2>/dev/null || true)
docker tag "$previous_image" "$container_name:previous"

say "Yeni panel imajı oluşturuluyor; mevcut panel bu sırada çalışmaya devam eder"
docker compose --env-file .env build

upgrades="$ROOT/data/upgrade-backups"
backup_dir="$upgrades/$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$backup_dir"
chmod 0700 "$upgrades" "$backup_dir"

# in_panel_files <betik>: veri dizinlerini yeni imajın içinden yönetir.
in_panel_files() {
  docker run --rm --entrypoint /bin/bash \
    -v "$ROOT/data/vhosts:/var/www/vhosts" -v "$backup_dir:/upgrade-backup" \
    "$image" -Eeuo pipefail -c "cd /var/www/vhosts/studio-panel; $1"
}

panel_healthy() {
  local _
  for _ in {1..120}; do
    # Açılış betiği sürekli çöküyorsa dört dakika beklemenin anlamı yok.
    if (( $(docker inspect -f '{{.RestartCount}}' "$container_name" 2>/dev/null || echo 0) >= 3 )); then return 1; fi
    if docker exec "$container_name" curl -fsS http://127.0.0.1:3001/api/health >/dev/null 2>&1 \
      && docker exec "$container_name" curl -fsS http://127.0.0.1:3000/login -o /dev/null >/dev/null 2>&1 \
      && docker exec "$container_name" docker exec proxy-server nginx -t >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

rollback_needed=0
# Çıkış kodu: 1 = eski sürüm çalışıyor, 3 = eski sürüm de sağlıklı açılmadı.
rollback() {
  local status=$?
  trap - EXIT
  if (( rollback_needed )); then
    printf '» Güncelleme tamamlanamadı; önceki sürüm geri yükleniyor\n' >&2
    docker logs --tail 60 "$container_name" >&2 2>&1 || true
    docker compose --env-file .env stop panel >/dev/null 2>&1 || true
    in_panel_files '
      if [ -d /upgrade-backup/overwritten ]; then
        rsync -a --chown=1001:1001 /upgrade-backup/overwritten/ ./
      fi
      # Yeni sürümle gelen dosyalar kalırsa eski panel yeni şemayı da uygular.
      if [ -f /upgrade-backup/added ]; then
        while IFS= read -r file; do
          case "/$file/" in */../*) continue ;; esac
          rm -f -- "./$file"
        done < /upgrade-backup/added
      fi
      # Şema değiştiyse eski panel açılamaz; güncelleme öncesi kopyaya dön.
      if grep -q "^packages/db/migrations/" /upgrade-backup/added 2>/dev/null; then
        mv packages/db/.pgdata /upgrade-backup/pgdata-failed
        cp -a /upgrade-backup/pgdata packages/db/.pgdata
      fi
    ' || printf 'Kaynakları otomatik geri yükleme başarısız: %s\n' "$backup_dir" >&2
    docker tag "$container_name:previous" "$image" || true
    docker compose --env-file .env up -d --no-build --force-recreate || true
    if panel_healthy; then status=1; else status=3; fi
  fi
  exit "$status"
}
trap rollback EXIT

say "Veritabanları yedekleniyor"
if [[ "$(docker inspect -f '{{.State.Running}}' "$container_name" 2>/dev/null)" == true ]]; then
  docker exec "$container_name" bash -o pipefail -c \
    'mariadb-dump -uroot --all-databases --single-transaction --quick --routines --events --triggers | gzip' \
    > "$backup_dir/mysql-all.sql.gz" || err "MariaDB yedeği alınamadı; güncelleme başlamadı."
else
  # Panel kapalıysa döküm alınamaz; durmuş veritabanının dosyaları kopyalanır.
  cp -a "$ROOT/data/state/mysql" "$backup_dir/mysql"
fi

say "Panel kısa süre durduruluyor; veri dizinleri korunarak kaynak kodu güncelleniyor"
rollback_needed=1
docker compose --env-file .env stop panel
in_panel_files '
  cp -a packages/db/.pgdata /upgrade-backup/pgdata
  rsync -a --chown=1001:1001 --backup --backup-dir=/upgrade-backup/overwritten \
    --out-format="%i %n" \
    --exclude=/.env.loopkit \
    --exclude=/packages/db/.pgdata/ \
    --exclude=/ops/generated/ \
    --exclude=/ops/backups/ \
    --exclude=/ops/run/ \
    --exclude="*.log" \
    /opt/panel-template/ ./ > /upgrade-backup/changes
  sed -nE "s/^[>c][fL]\\++ //p" /upgrade-backup/changes > /upgrade-backup/added
'
say "Yeni sürüm açılıyor ve sağlık kontrolü yapılıyor"
docker compose --env-file .env up -d --no-build --force-recreate
panel_healthy || err "Panel sağlık kontrolü başarısız; otomatik geri yükleme başlatılıyor."

rollback_needed=0
trap - EXIT

# Disk dolmasın: son üç güncelleme yedeği ve yalnız bir önceki imaj kalır.
find "$upgrades" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended \
  -regex '.*/[0-9]{8}T[0-9]{6}Z-[0-9]+' | sort -r | tail -n +4 | xargs -r -d '\n' rm -rf --
if [[ -n "$older_image" && "$older_image" != "$previous_image" ]]; then docker rmi "$older_image" >/dev/null 2>&1 || true; fi
docker builder prune -f --filter until=336h >/dev/null 2>&1 || true

# Paneldeki Güncelle butonunun sunucu tarafı.
# shellcheck disable=SC1091
if ! { source "$ROOT/host-packages.sh" && detect_host_os && install_updater_tools && bash "$ROOT/panel-updater.sh" install; }; then
  printf 'UYARI: Paneldeki güncelleme servisi kurulamadı; güncelleme elle yapılabilir.\n' >&2
fi
say "Panel güncellendi. Önceki kaynak dosyaları ve veritabanı yedekleri: $backup_dir"
