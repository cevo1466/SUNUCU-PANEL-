#!/usr/bin/env bash
# Update an installed panel without replacing its database, domains or secrets.
#
#   update.sh            bu kaynaktaki sürümü kurar
#   update.sh --recover  yarıda kesilmiş güncellemeyi toparlar
#
# Çıkış kodu: 0 = bu sürüm çalışıyor, 1 = eski sürüm çalışıyor,
# 3 = eski sürüm de sağlıklı açılmadı.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
say() { printf '\n» %s\n' "$*"; }

mode="${1:-}"
[[ -z "$mode" || "$mode" == --recover ]] || err "Kullanım: update.sh [--recover]"
[[ $EUID -eq 0 ]] || err "Güncelleme root ile çalışmalı: sudo bash update.sh"
[[ -f .env && -d data/vhosts/studio-panel ]] || err "Kurulu panel bulunamadı."
container_name=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' .env | head -1)
[[ "$container_name" =~ ^[a-z][a-z0-9_-]{1,49}$ ]] || err "Konteyner adı kurulum ayarlarında geçersiz."
image="$container_name:local"
# İmaj, sürüm değişince sistem paketlerini de yeniden kurar (Dockerfile).
PANEL_RELEASE=$(git describe --tags --exact-match --match 'v[0-9]*' HEAD 2>/dev/null \
  || git rev-parse --short HEAD 2>/dev/null || date -u +%Y%m%d)
export PANEL_RELEASE
docker compose --env-file .env config -q

pgdata="$ROOT/data/vhosts/studio-panel/packages/db/.pgdata"
upgrades="$ROOT/data/upgrade-backups"
progress="$upgrades/progress"
mkdir -p "$upgrades"
chmod 0700 "$upgrades"
exec 8> "$upgrades/.lock"
if [[ "$mode" == --recover ]]; then flock 8; else flock -n 8 || err "Başka bir güncelleme sürüyor."; fi

# Güncellemenin hangi adımda olduğu diske yazılır. Sunucu o sırada kapanırsa
# sonraki çalıştırma neyin geri alınacağını buradan bilir.
#   building    imaj derleniyor; çalışan panele dokunulmadı
#   switching   panel durduruldu; dosyalar değişiyor veya geri alınıyor
#   starting    dosyalar tamam, yeni sürüm açılıyor
#   restored    eski dosyalar yerinde, eski sürüm açılıyor
#   done        yeni sürüm sağlıklı açıldı
#   rolled-back eski sürüme dönüldü
phase="" phase_release="" backup_dir="" older_image=""
mark() {
  phase="$1"
  printf '%s\n' "$phase" "$PANEL_RELEASE" "${backup_dir##*/}" > "$progress.new" \
    && sync "$progress.new" && mv -f "$progress.new" "$progress" && sync "$upgrades"
}
read_progress() {
  local name=""
  [[ -f "$progress" ]] || return 0
  { read -r phase; read -r phase_release; read -r name; } < "$progress" || true
  if [[ "$name" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9]+$ ]]; then backup_dir="$upgrades/$name"; fi
}

unfinished() { [[ "$phase" =~ ^(building|switching|starting|restored)$ ]]; }

# in_panel_files <betik>: veri dizinlerini panel imajının içinden yönetir.
in_panel_files() {
  docker run --rm --entrypoint /bin/bash \
    -v "$ROOT/data/vhosts:/var/www/vhosts" -v "$backup_dir:/upgrade-backup" \
    "$image" -Eeuo pipefail -c "cd /var/www/vhosts/studio-panel; $1"
}

panel_running() { [[ "$(docker inspect -f '{{.State.Running}}' "$container_name" 2>/dev/null)" == true ]]; }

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
    # Panel açılamadığını kendisi bildirdiyse süre dolana kadar beklenmez.
    if docker exec "$container_name" test -e /run/panel-boot-failed 2>/dev/null; then return 1; fi
    sleep 2
  done
  return 1
}

# Eski dosyaları, gerekirse eski veritabanını ve eski imajı geri koyar. Kendisi
# de kesilebileceği için baştan yeniden çalıştırılabilir.
restore_previous() {
  # Geri dönüş kararı önce diske yazılır: burada kesilirse, açılan eski sürüm
  # sonraki çalıştırmada başarıyla kurulmuş yeni sürüm sanılmamalı.
  # Disk doluysa kayıt yazılamaz; geri dönüş yine de sürer.
  mark switching || true
  docker compose --env-file .env stop panel >/dev/null 2>&1 || true
  if in_panel_files '
    # "ready" yoksa yedek tamamlanmadan durulmuştur; dosyalara dokunulmadı.
    [ -f /upgrade-backup/ready ] || exit 0
    if [ -d /upgrade-backup/overwritten ]; then
      rsync -a --ignore-times --chown=1001:1001 /upgrade-backup/overwritten/ ./
    fi
    # Yeni sürümle gelen dosyalar kalırsa eski panel yeni şemayı da uygular.
    while IFS= read -r file; do
      case "/$file/" in */../*) continue ;; esac
      rm -f -- "./$file"
    done < /upgrade-backup/added
    # Şema değiştiyse eski panel açılamaz; güncelleme öncesi kopyaya dön.
    if grep -q "^packages/db/migrations/" /upgrade-backup/added; then
      cd packages/db
      rm -rf .pgdata.restoring
      cp -a /upgrade-backup/pgdata .pgdata.restoring
      sync
      if [ ! -e .pgdata.failed ]; then mv .pgdata .pgdata.failed; fi
      rm -rf .pgdata
      mv .pgdata.restoring .pgdata
      rm -rf /upgrade-backup/pgdata-failed
      mv .pgdata.failed /upgrade-backup/pgdata-failed
    fi
    sync
  '; then
    mark restored || true
  else
    printf 'Kaynakları otomatik geri yükleme başarısız: %s\n' "$backup_dir" >&2
  fi
  docker tag "$container_name:previous" "$image" || true
  docker compose --env-file .env up -d --no-build --force-recreate || true
}

# Yeni sürüm sağlıklı açıldıktan sonraki işler.
complete() {
  mark done || true
  # Disk dolmasın: son üç güncelleme yedeği ve yalnız bir önceki imaj kalır.
  find "$upgrades" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended \
    -regex '.*/[0-9]{8}T[0-9]{6}Z-[0-9]+' | sort -r | tail -n +4 | xargs -r -d '\n' rm -rf --
  if [[ -n "$older_image" && "$older_image" != "$(docker image inspect "$container_name:previous" --format '{{.Id}}' 2>/dev/null)" ]]; then
    docker rmi "$older_image" >/dev/null 2>&1 || true
  fi
  docker builder prune -f --filter until=336h >/dev/null 2>&1 || true

  # Paneldeki Güncelle butonunun sunucu tarafı.
  # shellcheck disable=SC1091
  if ! { source "$ROOT/host-packages.sh" && detect_host_os && install_updater_tools && bash "$ROOT/panel-updater.sh" install; }; then
    printf 'UYARI: Paneldeki güncelleme servisi kurulamadı; güncelleme elle yapılabilir.\n' >&2
  fi
  say "Panel güncellendi. Önceki kaynak dosyaları ve veritabanı yedekleri: $backup_dir"
}

# Yarıda kalmış güncellemeyi toparlar; dönüş değeri betiğin çıkış kodudur.
recover() {
  read_progress
  case "$phase" in
    starting)
      say "Yarıda kalan güncellemenin yeni sürümü denetleniyor"
      panel_running || docker compose --env-file .env up -d --no-build || true
      # Yeni sürüm çalışıyorsa geri dönmek, o arada yazılan veriyi silerdi.
      if panel_healthy; then
        PANEL_RELEASE="$phase_release"
        complete
        return 0
      fi
      ;;&
    starting|switching)
      say "Yarıda kalan güncelleme geri alınıyor"
      restore_previous
      ;;
    restored)
      docker tag "$container_name:previous" "$image" || true
      docker compose --env-file .env up -d --no-build || true
      ;;
    building)
      docker tag "$container_name:previous" "$image" || true
      ;;
    done)
      if [[ "$phase_release" == "$PANEL_RELEASE" ]]; then complete; return 0; fi
      ;;
  esac
  panel_running || docker compose --env-file .env up -d --no-build || true
  panel_healthy || return 3
  if unfinished; then mark rolled-back || true; fi
  return 1
}

if [[ "$mode" == --recover ]]; then
  rc=0
  recover || rc=$?
  exit "$rc"
fi

read_progress
if unfinished; then
  # Toparlanmadan başlansa yarım kalan sürüm "önceki sürüm" sanılırdı.
  rc=0
  recover || rc=$?
  (( rc != 3 )) || { printf 'HATA: Yarıda kalan güncelleme toparlanamadı: %s\n' "$backup_dir" >&2; exit 3; }
fi
phase="" backup_dir=""

[[ -d "$pgdata" ]] || err "Panel veritabanı dizini bulunamadı: $pgdata"
previous_image=$(docker image inspect "$image" --format '{{.Id}}') \
  || err "Mevcut panel imajı bulunamadı: $image"
# Yeni imaj ve veritabanı yedekleri sığmazsa hiçbir şeye başlamadan dur.
data_kib=$(du -skc "$pgdata" "$ROOT/data/state/mysql" 2>/dev/null | tail -1 | cut -f1)
needed_kib=$(( data_kib * 2 + 5 * 1024 * 1024 ))
free_kib=$(df -Pk "$ROOT" | awk 'NR == 2 {print $4}')
(( free_kib >= needed_kib )) \
  || err "Boş disk yetersiz: $(( needed_kib / 1048576 + 1 )) GB gerekli, $(( free_kib / 1048576 )) GB var."

# Başarısızlıkta eski sürüme döner.
rollback() {
  local status=$?
  trap - EXIT
  case "$phase" in
    building)
      # Çalışan panele dokunulmadı; yalnız etiket eski imaja döner.
      docker tag "$container_name:previous" "$image" || true
      mark rolled-back || true
      ;;
    switching|starting)
      printf '» Güncelleme tamamlanamadı; önceki sürüm geri yükleniyor\n' >&2
      docker logs --tail 60 "$container_name" >&2 2>&1 || true
      restore_previous
      if panel_healthy; then mark rolled-back || true; status=1; else status=3; fi
      ;;
  esac
  exit "$status"
}
trap rollback EXIT

# Docker'ın containerd imaj deposu, etiketi yeni imaja geçen eskisini siler.
# Geri dönüş için eski imaj derlemeden ÖNCE ikinci bir etiketle korunur.
older_image=$(docker image inspect "$container_name:previous" --format '{{.Id}}' 2>/dev/null || true)
docker tag "$previous_image" "$container_name:previous"
mark building

say "Yeni panel imajı oluşturuluyor; mevcut panel bu sırada çalışmaya devam eder"
docker compose --env-file .env build

backup_dir="$upgrades/$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$backup_dir"
chmod 0700 "$backup_dir"

say "Veritabanları yedekleniyor"
if panel_running; then
  docker exec "$container_name" bash -o pipefail -c \
    'mariadb-dump -uroot --all-databases --single-transaction --quick --routines --events --triggers | gzip' \
    > "$backup_dir/mysql-all.sql.gz" || err "MariaDB yedeği alınamadı; güncelleme başlamadı."
else
  # Panel kapalıysa döküm alınamaz; durmuş veritabanının dosyaları kopyalanır.
  cp -a "$ROOT/data/state/mysql" "$backup_dir/mysql"
fi

say "Panel kısa süre durduruluyor; veri dizinleri korunarak kaynak kodu güncelleniyor"
mark switching
docker compose --env-file .env stop panel
# Önce değişecek her şey yedeklenir ve diske iner ("ready"), sonra kopyalanır.
in_panel_files '
  copy() {
    rsync -a -8 --chown=1001:1001 \
      --exclude=/.env.loopkit \
      --exclude=/packages/db/.pgdata/ \
      --exclude=/ops/generated/ \
      --exclude=/ops/backups/ \
      --exclude=/ops/run/ \
      --exclude="*.log" \
      "$@" /opt/panel-template/ ./
  }
  cp -a packages/db/.pgdata /upgrade-backup/pgdata
  copy --dry-run --out-format="%i %n" > /upgrade-backup/changes
  sed -nE "s/^[>c][fL]\\++ //p" /upgrade-backup/changes > /upgrade-backup/added
  sed -nE "/^[>c][fL]\\++ /d; s/^[>c][fL][^ ]* //p" /upgrade-backup/changes > /upgrade-backup/changed
  mkdir -p /upgrade-backup/overwritten
  rsync -a --files-from=/upgrade-backup/changed ./ /upgrade-backup/overwritten/
  sync
  touch /upgrade-backup/ready
  sync
  copy
  sync
'
mark starting
say "Yeni sürüm açılıyor ve sağlık kontrolü yapılıyor"
docker compose --env-file .env up -d --no-build --force-recreate
panel_healthy || err "Panel sağlık kontrolü başarısız; otomatik geri yükleme başlatılıyor."

trap - EXIT
complete
