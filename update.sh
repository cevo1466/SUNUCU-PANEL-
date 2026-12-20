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
source "$ROOT/panel-ready.sh"
previous_image=$(docker inspect "$container_name" --format '{{.Image}}') \
  || err "Mevcut panel imajı bulunamadı: $image"
docker compose --env-file .env config -q

say "Yeni panel imajı oluşturuluyor; mevcut panel bu sırada çalışmaya devam eder"
docker compose --env-file .env build

backup_dir="$ROOT/data/upgrade-backups/$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$backup_dir"
chmod 0700 "$ROOT/data/upgrade-backups" "$backup_dir"
# Mirror only managed code. Do not delete runtime data, backups or logs.
sync_release() {
  docker run --rm --entrypoint /bin/sh \
    -v "$ROOT/data/vhosts:/var/www/vhosts" -v "$backup_dir:/upgrade-backup" \
    "$image" -ec '
      panel=/var/www/vhosts/studio-panel
      old=/upgrade-backup/release
      sync_code() {
        for item in apps packages node_modules ops/nginx ops/scripts ops/adminer; do
          mkdir -p "$2/$item"
          rsync -a --delete --chown=1001:1001 --exclude=/db/.pgdata/ --exclude=/db/.pg-runtime/ --exclude="*.log" "$1/$item/" "$2/$item/"
        done
        rsync -a --chown=1001:1001 "$1/package.json" "$1/package-lock.json" "$2/"
      }
      if [ "$1" = install ]; then
        sync_code "$panel" "$old"
        touch /upgrade-backup/snapshot-ready
        sync_code /opt/panel-template "$panel"
      else
        sync_code "$old" "$panel"
      fi
    ' sh "$1"
}
rollback() {
  local status=$?
  trap - EXIT
  printf 'Geri dönüş başlıyor. Kopya: %s\n' "$backup_dir" >&2
  docker compose --env-file .env stop panel || err "Panel durdurulamadı."
  if [[ -f "$backup_dir/snapshot-ready" ]]; then
    sync_release rollback || err "Kaynaklar geri yüklenemedi: $backup_dir"
  fi
  docker tag "$previous_image" "$image" || err "Önceki imaj bulunamadı"
  docker compose --env-file .env up -d --no-build --force-recreate || err "Eski sürüm başlatılamadı"
  wait_for_panel "$container_name" legacy || err "Geri yükleme sonrası servisler hazır değil. Kopya: $backup_dir"
  exit "$status"
}
trap rollback EXIT

say "Panel durduruluyor. Önceki sürüm arşivleniyor"
docker compose --env-file .env stop panel
sync_release install
docker compose --env-file .env up -d --no-build --force-recreate
wait_for_panel "$container_name" || err "Servis veya Nginx kontrolü başarısız"
trap - EXIT
say "Panel güncellendi. Önceki sürüm: $backup_dir"
