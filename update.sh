#!/usr/bin/env bash
# Update an installed panel without replacing its database, domains or secrets.
#
#   update.sh            bu kaynaktaki sürümü kurar
#   update.sh --infra    altyapıyı da yeniler (kısa kesinti; bakım saatinde)
#   update.sh --recover  yarıda kesilmiş güncellemeyi toparlar
#
# İki yol vardır:
#   Yönetim güncellemesi  Yalnız panelin kendisi (web + API) değişir. Konteyner
#                         durmaz; siteler, posta, FTP, DNS ve veritabanları
#                         çalışmaya devam eder (ops/scripts/panel-switch.sh).
#   Altyapı güncellemesi  Nginx, PHP, MariaDB gibi paketler de yenilenir; panel
#                         konteyneri yeniden kurulur ve siteler kısa süre kapanır.
# deploy/infra-level değişmedikçe birinci yol kullanılır.
#
# Müşteri veritabanları hiçbir geri dönüşte eski haline çevrilmez; yedekleri
# data/upgrade-backups altındadır.
#
# Çıkış kodu: 0 = bu sürüm çalışıyor, 1 = eski sürüm çalışıyor,
# 3 = eski sürüm de sağlıklı açılmadı.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
say() { printf '\n» %s\n' "$*"; }

mode="${1:-}"
[[ -z "$mode" || "$mode" == --recover || "$mode" == --infra ]] || err "Kullanım: update.sh [--infra|--recover]"
[[ $EUID -eq 0 ]] || err "Güncelleme root ile çalışmalı: sudo bash update.sh"
[[ -f .env && -d data/vhosts/studio-panel ]] || err "Kurulu panel bulunamadı."
container_name=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' .env | head -1)
[[ "$container_name" =~ ^[a-z][a-z0-9_-]{1,49}$ ]] || err "Konteyner adı kurulum ayarlarında geçersiz."
image="$container_name:local"
# İmaj, sürüm değişince sistem paketlerini de yeniden kurar (Dockerfile).
PANEL_RELEASE=$(git describe --tags --exact-match --match 'v[0-9]*' HEAD 2>/dev/null \
  || git rev-parse --short HEAD 2>/dev/null || date -u +%Y%m%d)
export PANEL_RELEASE
bash "$ROOT/host-network.sh" .env >/dev/null
docker compose --env-file .env config -q
# Paketler sürümle yenilenir; --infra aynı sürümde de günceli kurar.
BUILD_RELEASE="$PANEL_RELEASE"
[[ "$mode" != --infra ]] || BUILD_RELEASE="$PANEL_RELEASE-$(date -u +%Y%m%d)"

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
#   inplace     yönetim katmanı çalışan konteynerde değişiyor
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

unfinished() { [[ "$phase" =~ ^(building|inplace|switching|starting|restored)$ ]]; }

# in_panel_files <betik>: veri dizinlerini panel imajının içinden yönetir.
in_panel_files() {
  docker run --rm --entrypoint /bin/bash \
    -v "$ROOT/data/vhosts:/var/www/vhosts" -v "$backup_dir:/upgrade-backup" \
    "$image" -Eeuo pipefail -c "cd /var/www/vhosts/studio-panel; $1"
}

# Yeni sürümün dosyalarını panelin klasörüne koyar; veri ve ayar dizinlerine dokunmaz.
copy_files='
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
'

# Sürüm klasörleri v2.1.0 ile geldi; önceki imajlarda düzey 0'dır.
image_level() { docker run --rm --entrypoint sh "$1" -c 'head -n1 /etc/panel-infra-level 2>/dev/null || echo 0'; }
panel_exec() { docker exec "$container_name" "$@"; }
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

# v2.1.0 öncesinin konteyneri dururken veritabanlarını öldürür; sonraki açılış
# kurtarma yapmak zorunda kalır. O sürümlerde önce burada kapatılırlar.
stop_panel() {
  if panel_running && panel_exec test ! -e /etc/panel-infra-level 2>/dev/null; then
    panel_exec sh -c '
      kill $(pidof crond) 2>/dev/null # gözetmen yeniden açmasın
      mysqladmin -uroot shutdown &
      setpriv --reuid=1001 --regid=1001 --init-groups -- /usr/libexec/postgresql16/pg_ctl \
        -D /var/www/vhosts/studio-panel/packages/db/.pgdata -m fast -t 30 -w stop &
      wait' >/dev/null 2>&1 || true
  fi
  docker compose --env-file .env stop panel
}

# Eski dosyaları ve eski imajı geri koyar. Kendisi de kesilebileceği için baştan
# yeniden çalıştırılabilir. Veritabanına DOKUNMAZ: panelin PostgreSQL'inde müşteri
# veritabanları da durur, eski kopyayı geri koymak güncelleme sırasında yazılan
# siparişleri silerdi. Şema yalnız genişlediği için eski panel onunla açılır.
restore_previous() {
  # Geri dönüş kararı önce diske yazılır: burada kesilirse, açılan eski sürüm
  # sonraki çalıştırmada başarıyla kurulmuş yeni sürüm sanılmamalı.
  # Disk doluysa kayıt yazılamaz; geri dönüş yine de sürer.
  mark switching || true
  stop_panel >/dev/null 2>&1 || true
  if in_panel_files '
    # "ready" yoksa yedek tamamlanmadan durulmuştur; dosyalara dokunulmadı.
    [ -f /upgrade-backup/ready ] || exit 0
    if [ -d /upgrade-backup/overwritten ]; then
      rsync -a --ignore-times --chown=1001:1001 /upgrade-backup/overwritten/ ./
    fi
    # Yeni sürümle gelen dosyalar eski panelde kalmaz.
    while IFS= read -r file; do
      case "/$file/" in */../*) continue ;; esac
      rm -f -- "./$file"
    done < /upgrade-backup/added
    sync
  '; then
    mark restored || true
  else
    printf 'Kaynakları otomatik geri yükleme başarısız: %s\n' "$backup_dir" >&2
  fi
  docker tag "$container_name:previous" "$image" || true
  docker compose --env-file .env up -d --no-build --force-recreate || true
}

# Yan yana güncellemeler imajı yeniler ama konteyneri yenilemez: önceki imajın
# paketleri bu sunucuda hiç çalışmamış olabilir. O da açılmazsa, güncellemeden
# hemen önce çalışan konteynerin kopyasına dönülür.
keep_container() {
  docker rmi "$container_name:infra-previous" >/dev/null 2>&1 || true
  [[ "$(docker inspect -f '{{.Image}}' "$container_name")" != "$(docker image inspect -f '{{.Id}}' "$container_name:previous")" ]] || return 0
  # Veriler konteynerin dışında durduğu için kopya, siteler durdurulmadan alınabilir.
  docker commit --pause=false "$container_name" "$container_name:infra-previous" >/dev/null || printf 'UYARI: Çalışan konteynerin kopyası alınamadı.\n' >&2
}
previous_healthy() {
  ! panel_healthy || return 0
  docker image inspect "$container_name:infra-previous" >/dev/null 2>&1 || return 1
  say "Önceki imaj açılmadı; güncellemeden önce çalışan konteynerin kopyasına dönülüyor"
  docker tag "$container_name:infra-previous" "$image"
  docker compose --env-file .env up -d --no-build --force-recreate || true
  panel_healthy
}

# --- Yönetim güncellemesi (konteyner durmadan) -------------------------------

# Konteynerdeki geçişin sonucu: 0 = yeni sürüm çalışıyor, 1 = eski sürüm.
switch_state() { panel_exec cat /var/lib/panel-state/panel-switch 2>/dev/null || true; }
# Önceki açılıştan kalan işaret sayılmaz: içinde o açılışın birinci süreci yazar.
boot_finished() { panel_exec sh -c '[ "$(cat /run/panel-boot-done 2>/dev/null)" = "$(awk "{print \$22}" /proc/1/stat)" ]' 2>/dev/null; }
recover_in_place() {
  local rc=0 state wanted="${backup_dir##*/}"
  panel_running || docker start "$container_name" >/dev/null 2>&1 || true
  # Sunucu yeniden başladıysa konteyner önce kendi açılışını bitirir (veritabanı
  # kurtarması uzun sürebilir); yarıda bakılsa sağlıklı sürüm bozuk sanılırdı.
  for _ in {1..300}; do ! boot_finished || break; sleep 2; done
  state="$(switch_state)"
  if [[ "$state" == *" $wanted "* ]]; then
    panel_exec /opt/panel-releases/"$wanted"/ops/scripts/panel-switch.sh revert || rc=$?
    if (( rc == 0 )); then return 0; fi
  fi
  docker tag "$container_name:previous" "$image" || true
  if (( rc != 3 )) && panel_healthy; then mark rolled-back || true; return 1; fi
  # Önce aynı konteyner yeniden açılır; altyapısı değişmez.
  docker restart -t 60 "$container_name" >/dev/null 2>&1 || true
  if panel_healthy; then mark rolled-back || true; return 1; fi
  # Konteynerin içinden toparlanamadı: eski sürümün imajıyla yeniden kurulur.
  docker run --rm --entrypoint rsync -v "$ROOT/data/vhosts:/var/www/vhosts" "$image" -a --ignore-times --chown=1001:1001 \
    --exclude=/.env.loopkit --exclude=/packages/db/.pgdata/ --exclude=/ops/generated/ --exclude=/ops/backups/ \
    --exclude=/ops/run/ '--exclude=*.log' /opt/panel-template/ /var/www/vhosts/studio-panel/ || true
  mark restored || true
  docker compose --env-file .env up -d --no-build --force-recreate || true
  return 1
}

drop_slot() { panel_exec rm -rf "/opt/panel-releases/${1:?}" || true; }
update_in_place() {
  local slot="${backup_dir##*/}" rc=0
  say "Yeni sürüm çalışan panelin yanına konuyor; siteler ve panel açık"
  docker run --rm --entrypoint tar "$image" -C /opt/panel-releases/image -cf - . \
    | docker exec -i "$container_name" sh -c "mkdir -p /opt/panel-releases/$slot && tar -C /opt/panel-releases/$slot -xpf -" \
    || { drop_slot "$slot"; err "Yeni sürüm panelin yanına kopyalanamadı; çalışan panele dokunulmadı."; }
  say "Yeni sürüm, verilerin kopyasıyla deneniyor"
  if ! panel_exec "/opt/panel-releases/$slot/ops/scripts/panel-switch.sh" check "$slot"; then
    drop_slot "$slot"
    err "Yeni sürüm denemeyi geçemedi; çalışan panele dokunulmadı."
  fi
  mark inplace
  say "Panel yeni sürüme geçiyor; siteler, posta ve veritabanları çalışmaya devam ediyor"
  panel_exec "/opt/panel-releases/$slot/ops/scripts/panel-switch.sh" apply "$slot" || rc=$?
  # Komut hata dönse de geçiş tamamlanmış olabilir; hangi sürümün çalıştığını konteyner söyler.
  if (( rc != 0 )) && ! recover_in_place; then
    docker tag "$container_name:previous" "$image" || true
    trap - EXIT
    if panel_healthy; then mark rolled-back || true; drop_slot "$slot"; printf 'HATA: Yeni sürüm açılamadı; panel eski sürümle çalışıyor.\n' >&2; exit 1; fi
    exit 3
  fi
  trap - EXIT
  mark done || true
  update_agent || printf 'UYARI: Uygulama servisi yenilenemedi; eskisi çalışıyor. "sudo bash apps-module.sh enable" ile yenileyin.\n' >&2
}

# Uygulama servisi yalnız kendi kodu ya da Node.js değiştiyse yenilenir. Nginx'in
# uygulamalara giden kapılarını bu sırada geçici bir kopya açık tutar.
agent_of() { docker run --rm --entrypoint sh "$1" -c 'node -v; sha256sum < /opt/panel-template/apps/api/dist/agent/bundle.mjs'; }
agent_info() { panel_exec curl -fsS -m 10 --unix-socket /var/lib/panel-state/apps/agent.sock http://agent/v1/info; }
update_agent() {
  local agent="$container_name-apps" bridge="$container_name-apps-gecis" rc=0 _
  grep -q '^COMPOSE_PROFILES=apps$' .env || return 0
  [[ "$(agent_of "$(docker inspect -f '{{.Image}}' "$agent")")" != "$(agent_of "$image")" ]] || return 0
  say "Uygulama servisi yenileniyor; yayındaki uygulamalar açık"
  # Süren derleme yarıda kesilmesin; en çok 20 dakika beklenir.
  for _ in {1..240}; do [[ "$(agent_info 2>/dev/null)" == *'"busy":true'* ]] || break; sleep 5; done
  docker rm -f "$bridge" >/dev/null 2>&1 || true
  docker compose --env-file .env run -d --no-deps --name "$bridge" -e AGENT_RELAY_ONLY=1 app-agent >/dev/null || return 1
  for _ in {1..60}; do [[ "$(docker logs "$bridge" 2>&1)" != *'kapılar açık'* ]] || break; sleep 0.5; done
  docker compose --env-file .env up -d --no-deps --no-build app-agent || rc=1
  for _ in {1..60}; do agent_info >/dev/null 2>&1 && break; sleep 1; done
  agent_info >/dev/null 2>&1 || rc=1
  docker stop -t 15 "$bridge" >/dev/null 2>&1 || true
  docker rm -f "$bridge" >/dev/null 2>&1 || true
  return "$rc"
}

# Çalışan altyapı ile yeni imaj arasındaki paket farkı; panelde gösterilir.
note_infra() {
  local running wanted
  running="$(panel_exec apk info -v 2>/dev/null | sort)" || return 0
  wanted="$(docker run --rm --entrypoint apk "$image" info -v 2>/dev/null | sort)" || return 0
  comm -13 <(printf '%s\n' "$running") <(printf '%s\n' "$wanted") > "$upgrades/infra-pending"
  if [[ -s "$upgrades/infra-pending" ]]; then
    say "Altyapı güncellemesi bekliyor: $(wc -l < "$upgrades/infra-pending") paketin yenisi var"
    printf '  Siteleri kısa süre kapatır; bakım saatinde çalıştırın: sudo bash %s/update.sh --infra\n' "$ROOT"
  fi
}

# Yeni sürüm sağlıklı açıldıktan sonraki işler.
complete() {
  mark done || true
  docker rmi "$container_name:infra-previous" >/dev/null 2>&1 || true
  # Disk dolmasın: son üç güncelleme yedeği ve yalnız bir önceki imaj kalır.
  find "$upgrades" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended \
    -regex '.*/[0-9]{8}T[0-9]{6}Z-[0-9]+' | sort -r | tail -n +4 | xargs -r -d '\n' rm -rf --
  if [[ -n "$older_image" && "$older_image" != "$(docker image inspect "$container_name:previous" --format '{{.Id}}' 2>/dev/null)" ]]; then
    docker rmi "$older_image" >/dev/null 2>&1 || true
  fi
  # v2.3 öncesinin kullanılmayan varsayılan ağı kalmasın; içinde konteyner varsa Docker silmez.
  local project network
  project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$container_name" 2>/dev/null || true)
  if [[ -n "$project" ]] && docker inspect -f '{{json .NetworkSettings.Networks}}' "$container_name" | grep -q "\"${project}_edge\""; then
    for network in $(docker network ls -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.network=default); do docker network rm "$network" >/dev/null 2>&1 || true; done
  fi
  docker builder prune -f --filter until=336h >/dev/null 2>&1 || true
  note_infra || true

  # Paneldeki Güncelle butonunun sunucu tarafı.
  # shellcheck disable=SC1091
  if ! { source "$ROOT/host-packages.sh" && detect_host_os && install_updater_tools && bash "$ROOT/panel-updater.sh" install; }; then
    printf 'UYARI: Paneldeki güncelleme servisi kurulamadı; güncelleme elle yapılabilir.\n' >&2
  fi
  # Modül Merkezi'nin sunucu görev yürütücüsü (panel-updater.sh'tan ayrı güven sınırında).
  if [[ -f "$ROOT/module-runner.sh" ]]; then
    bash "$ROOT/module-runner.sh" install || printf 'UYARI: Modül görev yürütücüsü kurulamadı.\n' >&2
  fi
  # Güvenlik Merkezi açıksa servisi de bu sürüme geçer; açık değilse bir şey yapmaz.
  bash "$ROOT/security-module.sh" refresh || printf 'UYARI: Güvenlik servisi yenilenemedi; eskisi çalışıyor. "sudo bash security-module.sh enable" ile yenileyin.\n' >&2
  bash "$ROOT/apps-accounts.sh" refresh || printf 'UYARI: Ayrı uygulama ortamlarının servisi yenilenemedi; eskisi çalışıyor. "sudo bash apps-accounts.sh refresh" ile yeniden deneyin.\n' >&2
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
    inplace)
      say "Yarıda kalan güncelleme toparlanıyor"
      if recover_in_place; then
        PANEL_RELEASE="$phase_release"
        complete
        return 0
      fi
      ;;
    done)
      if [[ "$phase_release" == "$PANEL_RELEASE" ]]; then complete; return 0; fi
      ;;
  esac
  panel_running || docker compose --env-file .env up -d --no-build || true
  previous_healthy || return 3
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
# Sürüm, sistem, bellek, disk, şema ve altyapı uygun değilse hiçbir şeye başlamadan dur.
bash "$ROOT/update-check.sh" || exit 1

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
      if previous_healthy; then mark rolled-back || true; status=1; else status=3; fi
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
PANEL_RELEASE="$BUILD_RELEASE" docker compose --env-file .env build

backup_dir="$upgrades/$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$backup_dir"
chmod 0700 "$backup_dir"

# Veri dosyaları daha yeni bir MariaDB ile açılmışsa eskisi onları okuyamaz; panel durmadan anlaşılsın.
engine_of() { sed -nE 's/.*Ver ([0-9]+\.[0-9]+).*/\1/p'; }
new_engine=$(docker run --rm --entrypoint mariadbd "$image" --version 2>/dev/null | engine_of || true)
running_engine=$(panel_exec mariadbd --version 2>/dev/null | engine_of || true)
if [[ -n "$new_engine" && -n "$running_engine" && "$new_engine" != "$running_engine" && "$(printf '%s\n' "$new_engine" "$running_engine" | sort -V | tail -1)" == "$running_engine" ]]; then
  err "Çalışan MariaDB $running_engine, bu sürümdeki $new_engine. Eskiye dönüş veri dosyalarını bozar; güncelleme başlamadı."
fi

# Yeni imaj aynı altyapı düzeyindeyse ve panel sağlıklıysa konteyner durdurulmaz.
new_level=$(image_level "$image") running_level=0
if panel_running; then running_level=$(panel_exec sh -c 'head -n1 /etc/panel-infra-level 2>/dev/null || echo 0'); fi
in_place=0
if [[ "$mode" != --infra && "$new_level" != 0 && "$new_level" == "$running_level" ]] \
  && panel_exec curl -fsS -m 5 http://127.0.0.1:3001/api/health >/dev/null 2>&1; then in_place=1; fi

say "Veritabanları yedekleniyor"
if panel_running; then
  docker exec "$container_name" bash -o pipefail -c \
    'mariadb-dump -uroot --all-databases --single-transaction --quick --routines --events --triggers | gzip' \
    > "$backup_dir/mysql-all.sql.gz" || err "MariaDB yedeği alınamadı; güncelleme başlamadı."
  # Panelin ve müşterilerin PostgreSQL'i; siteler çalışırken alınır.
  docker exec -u 1001 "$container_name" bash -o pipefail -c \
    'set -a; . /var/www/vhosts/studio-panel/.env.loopkit; set +a
     PGPASSWORD="$STUDIO_PG_PASSWORD" pg_dumpall -h 127.0.0.1 -p 5433 -U "$STUDIO_PG_USER" | gzip' \
    > "$backup_dir/postgres-all.sql.gz" || err "PostgreSQL yedeği alınamadı; güncelleme başlamadı."
  # Yazılan dosya gerçekten açılıyor mu? Dolan disk ya da bozuk aktarım yarım dosya bırakabilir.
  gzip -t "$backup_dir/mysql-all.sql.gz" "$backup_dir/postgres-all.sql.gz" || err "Veritabanı yedeği açılamıyor; güncelleme başlamadı."
else
  # Panel kapalıysa döküm alınamaz; durmuş veritabanının dosyaları kopyalanır.
  cp -a "$ROOT/data/state/mysql" "$backup_dir/mysql"
  cp -a "$pgdata" "$backup_dir/pgdata"
fi

if (( in_place )); then
  update_in_place
  complete
  exit 0
fi

(( new_level == running_level )) || say "Bu sürüm altyapıyı da değiştiriyor (düzey $running_level → $new_level); siteler kısa süre kapanacak"
# Uzun süren hazırlık siteler açıkken yapılır: çalışan konteynerin kopyası ve
# değişecek dosyaların yedeği. Yedek diske inince "ready" yazılır.
say "Geri dönüş için çalışan sürüm yedekleniyor; siteler açık"
keep_container
in_panel_files "$copy_files"'
  copy --dry-run --out-format="%i %n" > /upgrade-backup/changes
  sed -nE "s/^[>c][fL]\\++ //p" /upgrade-backup/changes > /upgrade-backup/added
  sed -nE "/^[>c][fL]\\++ /d; s/^[>c][fL][^ ]* //p" /upgrade-backup/changes > /upgrade-backup/changed
  mkdir -p /upgrade-backup/overwritten
  rsync -a --files-from=/upgrade-backup/changed ./ /upgrade-backup/overwritten/
  sync
  touch /upgrade-backup/ready
  sync
'
say "Panel kısa süre durduruluyor; veri dizinleri korunarak kaynak kodu güncelleniyor"
mark switching
stop_panel
in_panel_files "$copy_files"'
  copy
  sync
'
mark starting
say "Yeni sürüm açılıyor ve sağlık kontrolü yapılıyor"
docker compose --env-file .env up -d --no-build --force-recreate
panel_healthy || err "Panel sağlık kontrolü başarısız; otomatik geri yükleme başlatılıyor."

trap - EXIT
complete
