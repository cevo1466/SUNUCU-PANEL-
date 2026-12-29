#!/usr/bin/env bash
# update.sh yarıda kesilirse (elektrik, yeniden başlatma) toparlanma testi.
# Gerçek Docker ve küçük bir sahte panel imajıyla her kesilme noktasını sınar.
# Gerçek panel imajıyla deneme: tests/upgrade-test.sh.
set -Eeuo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ $EUID -eq 0 ]] || { echo 'root gerekli' >&2; exit 1; }

# Parametresiz çağrı bütün durumları aynı anda, ayrı dizin ve konteynerde koşar.
if [[ $# -eq 0 ]]; then
  pids=() failed=0
  for scenario in $(sed -nE 's/^scenario_([a-z_]+)\(\).*/\1/p' "${BASH_SOURCE[0]}"); do
    bash "${BASH_SOURCE[0]}" "$scenario" & pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
  (( failed == 0 )) || { echo 'update.sh toparlanma testi başarısız' >&2; exit 1; }
  echo 'update.sh toparlanma testi geçti'
  exit 0
fi

WORK="$(mktemp -d)"
NAME="panel-recovery-${1//_/-}"
# Compose proje adı dizin adından gelir; durumlar birbirinin konteynerine dokunmasın.
ROOT="$WORK/$NAME"
APP="$ROOT/data/vhosts/studio-panel"
REAL_DOCKER="$(command -v docker)"
export REAL_DOCKER WORK

cleanup() {
  local status=$?
  (( status == 0 )) || tail -40 "$WORK/log" 2>/dev/null || true
  "$REAL_DOCKER" rm -f "$NAME" >/dev/null 2>&1 || true
  "$REAL_DOCKER" rmi -f "$NAME:local" "$NAME:previous" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT
fail() { printf '✗ %s\n' "$*" >&2; exit 1; }
pass() { printf '✓ %s\n' "$*"; }

# --- kesilme: docker çağrısı desene uyunca update.sh'ın tüm süreç grubu ölür --
mkdir -p "$WORK/bin" "$ROOT"
cat > "$WORK/bin/docker" <<'EOF'
#!/usr/bin/env bash
# "after:<desen>" ilk, "second:<desen>" ikinci eşleşen komut bitince keser.
crash=$(cat "$WORK/crash" 2>/dev/null || true)
"$REAL_DOCKER" "$@"
status=$?
if [[ -n "$crash" && "$*" == *"${crash#*:}"* ]]; then
  if [[ "$crash" == second:* ]]; then printf 'after:%s' "${crash#*:}" > "$WORK/crash"; else rm "$WORK/crash"; kill -9 0; fi
fi
exit "$status"
EOF
chmod +x "$WORK/bin/docker"
export PATH="$WORK/bin:$PATH"

# --- sahte panel -------------------------------------------------------------
cat > "$ROOT/Dockerfile" <<'EOF'
FROM alpine:3.22
RUN apk add --no-cache bash rsync
COPY template /opt/panel-template
COPY stubs /usr/local/bin
CMD ["bash", "/usr/local/bin/start-panel"]
EOF
# Durumlar aynı imajı paylaşırsa birinin temizliği (rmi -f), o sırada aynı imajı
# etiketleyen diğerinin etiketini de siler.
echo "LABEL scenario=$NAME" >> "$ROOT/Dockerfile"
cat > "$ROOT/compose.yaml" <<'EOF'
services:
  panel:
    image: ${PANEL_CONTAINER_NAME}:local
    build: .
    container_name: ${PANEL_CONTAINER_NAME}
    init: true
    restart: unless-stopped
    volumes: ["./data/vhosts:/var/www/vhosts"]
EOF
echo "PANEL_CONTAINER_NAME=$NAME" > "$ROOT/.env"
mkdir -p "$ROOT/stubs" "$ROOT/data/state/mysql"
cat > "$ROOT/stubs/start-panel" <<'EOF'
#!/bin/bash
cd /var/www/vhosts/studio-panel || exit 1
# Gerçek panel gibi: kendi göçlerini uygular; sonradan eklenmiş, tanımadığı göç
# açılmasına engel değildir (gerçek panelle kanıtı: upgrade-test.sh).
for file in packages/db/migrations/*; do touch "packages/db/.pgdata/applied-${file##*/}"; done
[ ! -e packages/db/migrations/v1.1.0 ] || echo siparis > packages/db/.pgdata/yeni-surumde-yazilan
[ ! -e bozuk ] || exit 1
[ "$(cat image-version)" = "$(cat /opt/panel-template/image-version)" ] || exit 1
touch /tmp/healthy
exec sleep infinity
EOF
printf '#!/bin/sh\ntest -e /tmp/healthy\n' > "$ROOT/stubs/curl"
printf '#!/bin/sh\nexit 0\n' > "$ROOT/stubs/docker"
printf '#!/bin/sh\necho dump\n' > "$ROOT/stubs/mariadb-dump"
printf '#!/bin/sh\necho dump\n' > "$ROOT/stubs/pg_dumpall"
chmod +x "$ROOT"/stubs/*
printf 'detect_host_os() { :; }\ninstall_updater_tools() { :; }\n' > "$ROOT/host-packages.sh"
printf 'exit 0\n' > "$ROOT/panel-updater.sh"
cp "$SOURCE"/{update.sh,update-check.sh,host-network.sh} "$ROOT/"
git -C "$ROOT" init -q
printf 'data/\n.env\n' > "$ROOT/.gitignore"

source_version() { # source_version <sürüm> [bozuk]
  rm -rf "$ROOT/template"
  mkdir -p "$ROOT/template/packages/db/migrations"
  echo "$1" > "$ROOT/template/image-version"
  echo "$1" > "$ROOT/template/code"
  touch "$ROOT/template/packages/db/migrations/001"
  if [[ "$1" != v1.0.0 ]]; then
    touch "$ROOT/template/packages/db/migrations/$1" "$ROOT/template/yeni [dosya] ğ"
  fi
  [[ -z "${2:-}" ]] || touch "$ROOT/template/bozuk"
  git -C "$ROOT" add -A
  git -C "$ROOT" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm "$1" --allow-empty
  git -C "$ROOT" tag -f "$1" >/dev/null
}
install_old() {
  rm -f "$WORK/crash"
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$ROOT/data/vhosts" "$ROOT/data/upgrade-backups"
  source_version v1.0.0
  mkdir -p "$APP/packages/db/.pgdata"
  cp -a "$ROOT/template/." "$APP/"
  : > "$APP/.env.loopkit"
  echo korunan > "$APP/packages/db/.pgdata/veri"
  chown -R 1001:1001 "$APP"
  (cd "$ROOT" && docker compose --env-file .env build -q && docker compose --env-file .env up -d) >> "$WORK/log" 2>&1
}
healthy() {
  local _
  for _ in {1..20}; do if docker exec "$NAME" curl >/dev/null 2>&1; then return 0; fi; sleep 0.5; done
  return 1
}
# Dosyaları gerçekten değiştiren komut; hazırlıktaki deneme kopyası (copy --dry-run) değil.
COPYING=$'after:\n  copy\n  sync'
crash_during_update() { # crash_during_update <kesilme noktası>
  printf '%s' "$1" > "$WORK/crash"
  (cd "$ROOT" && setsid --wait bash update.sh) >> "$WORK/log" 2>&1 && fail "güncelleme '$1' noktasında kesilmedi" || true
  [[ ! -e "$WORK/crash" ]] || fail "'$1' noktasına hiç gelinmedi"
}
recover() { (cd "$ROOT" && bash update.sh --recover) >> "$WORK/log" 2>&1; }
expect_version() { # expect_version <sürüm> <açıklama>
  healthy || fail "$2: panel açılmadı"
  [[ "$(cat "$APP/code")" == "$1" ]] || fail "$2: dosyalar $1 değil"
  [[ "$(docker exec "$NAME" cat /opt/panel-template/image-version)" == "$1" ]] || fail "$2: imaj $1 değil"
  [[ "$(docker run --rm "$NAME:local" cat /opt/panel-template/image-version)" == "$1" ]] || fail "$2: yerel imaj etiketi $1 değil"
  [[ "$(cat "$APP/packages/db/.pgdata/veri")" == korunan ]] || fail "$2: veri kayboldu"
  if [[ "$1" == v1.0.0 ]]; then
    [[ ! -e "$APP/yeni [dosya] ğ" ]] || fail "$2: yeni sürümün dosyası kaldı"
    # Yeni sürüm açıkken yazılan müşteri kaydı geri dönüşte silinmemeli.
    [[ ! -e "$APP/packages/db/.pgdata/applied-v1.1.0" || -e "$APP/packages/db/.pgdata/yeni-surumde-yazilan" ]] \
      || fail "$2: güncelleme sırasında yazılan veri silindi"
  fi
}
back_to_old() { # back_to_old <kesilme noktası> <açıklama>
  local rc=0
  install_old; source_version v1.1.0
  crash_during_update "$1"
  recover || rc=$?
  [[ $rc == 1 ]] || fail "$2: çıkış kodu 1 olmalı, $rc geldi"
  expect_version v1.0.0 "$2"
  pass "$2: eski sürüme dönüldü"
}

scenario_derleme() {
  back_to_old 'after:compose --env-file .env build' 'imaj derlendikten sonra kesilme'
}
scenario_hazirlik() {
  back_to_old 'after:/upgrade-backup/changes' 'yedek alındıktan sonra, panel durmadan kesilme'
}
scenario_durdurma() {
  back_to_old 'after:stop panel' 'panel durdurulduktan sonra kesilme'
}
scenario_kopya() {
  back_to_old "$COPYING" 'dosyalar kopyalandıktan sonra kesilme'
}
# Kopyanın ortası: yeni kod gelmiş, veritabanı ve kalan dosyalar eski.
scenario_yarim_kopya() {
  install_old; source_version v1.1.0
  crash_during_update "$COPYING"
  echo v1.0.0 > "$APP/image-version"
  rc=0; recover || rc=$?
  [[ $rc == 1 ]] || fail "yarım kopya: çıkış kodu $rc"
  expect_version v1.0.0 'yarım kopya'
  pass 'yarım kopyalanan dosyalar eski sürüme döndü'
}
# Toparlanmanın kendisi de kesilebilir.
scenario_kesilen_toparlanma() {
  install_old; source_version v1.1.0
  crash_during_update "$COPYING"
  printf 'after:overwritten/ ./' > "$WORK/crash"
  (cd "$ROOT" && setsid --wait bash update.sh --recover) >> "$WORK/log" 2>&1 && fail 'toparlanma kesilmedi' || true
  rc=0; recover || rc=$?
  [[ $rc == 1 ]] || fail "kesilen toparlanma: çıkış kodu $rc"
  expect_version v1.0.0 'kesilen toparlanma'
  pass 'toparlanma sırasında ikinci kesilme'
}
# Yeni sürüm açıldıysa veriyi geri almak yerine güncelleme tamamlanır.
scenario_yeni_surum_acik() {
  install_old; source_version v1.1.0
  crash_during_update 'after:up -d'
  healthy || fail 'yeni sürüm açılmadı'
  echo sonradan > "$APP/packages/db/.pgdata/sonradan"
  recover || fail 'çalışan yeni sürüm tamamlanmadı'
  expect_version v1.1.0 'yeni sürüm açıldıktan sonra kesilme'
  [[ -e "$APP/packages/db/.pgdata/sonradan" ]] || fail 'güncellemeden sonra yazılan veri geri alındı'
  recover || fail 'tamamlanmış güncelleme yeniden toparlanınca hata verdi'
  pass 'yeni sürüm açıldıktan sonra kesilme: güncelleme tamamlandı'
}
scenario_bozuk_surum() {
  install_old; source_version v1.1.0 bozuk
  crash_during_update 'after:up -d'
  rc=0; recover || rc=$?
  [[ $rc == 1 ]] || fail "bozuk sürüm: çıkış kodu $rc"
  expect_version v1.0.0 'bozuk sürüm açılırken kesilme'
  [[ -e "$APP/packages/db/.pgdata/yeni-surumde-yazilan" ]] || fail 'yeni sürüm açılırken yazılan veri silindi'
  pass 'bozuk sürüm açılırken kesilme: eski sürüme dönüldü'
}
# Geri dönüş biterken kesilme: çalışan eski sürüm, yeni sürüm sanılmamalı.
scenario_geri_donus() {
  install_old; source_version v1.1.0 bozuk
  crash_during_update 'second:up -d'
  healthy || fail 'geri dönüşte eski sürüm açılmadı'
  echo sonradan > "$APP/packages/db/.pgdata/sonradan"
  rc=0; recover || rc=$?
  [[ $rc == 1 ]] || fail "geri dönüşte kesilme: çıkış kodu $rc"
  expect_version v1.0.0 'geri dönüşte kesilme'
  [[ -e "$APP/packages/db/.pgdata/sonradan" ]] || fail 'eski sürüm açıldıktan sonra yazılan veri silindi'
  pass 'geri dönüş biterken kesilme: eski sürüm korunuyor'
}
# İlerleme kaydı yazılamasa da (disk dolu) eski sürüme dönülmeli.
scenario_kayit_yazilamiyor() {
  install_old; source_version v1.1.0 bozuk
  sed -i 's/^panel_healthy || err/mkdir "$progress.new"; panel_healthy || err/' "$ROOT/update.sh"
  rc=0; (cd "$ROOT" && bash update.sh) >> "$WORK/log" 2>&1 || rc=$?
  [[ $rc == 1 ]] || fail "kayıt yazılamayınca: çıkış kodu $rc"
  expect_version v1.0.0 'kayıt yazılamayınca'
  pass 'ilerleme kaydı yazılamasa da eski sürüme dönülüyor'
}
# Elle yeniden çalıştırma: önce toparlanır, sonra baştan günceller.
scenario_elle_yeniden() {
  install_old; source_version v1.1.0
  crash_during_update "$COPYING"
  (cd "$ROOT" && bash update.sh) >> "$WORK/log" 2>&1 || fail 'kesilen güncelleme yeniden çalıştırılamadı'
  expect_version v1.1.0 'elle yeniden çalıştırma'
  pass 'kesilen güncelleme elle yeniden çalıştırılabiliyor'
}
# Derlemeden sonra duran güncelleme, eski etiketi yeni imajda bırakmamalı.
scenario_yedek_yok() {
  install_old; source_version v1.1.0
  printf '#!/bin/sh\nexit 1\n' > "$WORK/dump"; docker cp "$WORK/dump" "$NAME:/usr/local/bin/mariadb-dump" >/dev/null
  docker exec "$NAME" chmod +x /usr/local/bin/mariadb-dump
  (cd "$ROOT" && bash update.sh) >> "$WORK/log" 2>&1 && fail 'yedek alınamadan güncelleme sürdü' || true
  expect_version v1.0.0 'yedek alınamayınca'
  pass 'yedek alınamazsa eski sürüm ve imaj etiketi yerinde'
}

# Uygun olmayan sunucuda derlemeye bile başlanmaz.
scenario_on_denetim() {
  install_old; source_version v1.1.0
  before=$(docker image inspect "$NAME:local" --format '{{.Id}}')
  printf 'MemAvailable: 200000 kB\nSwapFree: 0 kB\n' > "$WORK/meminfo"
  (cd "$ROOT" && PANEL_MEMINFO="$WORK/meminfo" bash update.sh) > "$WORK/out" 2>&1 && fail 'bellek yetmezken güncelleme sürdü' || true
  grep -q 'en az 700 MB' "$WORK/out" || fail "bellek nedeni yazılmadı: $(cat "$WORK/out")"
  (cd "$ROOT" && PANEL_IF_INET6="$WORK/yok" bash update.sh) > "$WORK/out" 2>&1 && fail 'IPv6 modülü yokken güncelleme sürdü' || true
  grep -q 'ipv6.disable=1' "$WORK/out" || fail 'IPv6 nedeni yazılmadı'
  # Sahte veritabanı kaydı: önce v1.0.0'dan eski, sonra bu sürümden yeni.
  : > "$APP/packages/db/migrations/9900000000000_gelecek.sql"
  for case in 'eski|1700000000000_ilk|v1.0.0.dan eski' "yeni|1788300000000_ssl-custom\n9900000000000_gelecek|bu sürümden yeni"; do
    IFS='|' read -r label rows text <<<"$case"
    printf '#!/bin/sh\nprintf "%s\\n"\n' "$rows" > "$WORK/psql"; docker cp "$WORK/psql" "$NAME:/usr/local/bin/psql" >/dev/null; docker exec "$NAME" chmod +x /usr/local/bin/psql
    (cd "$ROOT" && bash update.sh) > "$WORK/out" 2>&1 && fail "$label şemayla güncelleme sürdü" || true
    grep -q "$text" "$WORK/out" || fail "$label şema nedeni yazılmadı: $(cat "$WORK/out")"
  done
  # Aynı kayıt, denenip geri alınmış bir sürümden kalmaysa (dosyası çalışan panelde yok) engel değildir.
  rm "$APP/packages/db/migrations/9900000000000_gelecek.sql"
  (cd "$ROOT" && bash update-check.sh) > "$WORK/out" 2>&1 || true
  grep -q 'geri alınmış bir sürümden kalma' "$WORK/out" || fail "geri alınmış sürümün izi güncellemeyi engelledi: $(cat "$WORK/out")"
  [[ "$(docker image inspect "$NAME:local" --format '{{.Id}}')" == "$before" ]] || fail 'denetim geçmeden imaj değişti'
  [[ ! -e "$ROOT/data/upgrade-backups/progress" ]] || fail 'denetim geçmeden güncelleme kaydı açıldı'
  expect_version v1.0.0 'ön denetim'
  pass 'uygun olmayan sunucuda güncelleme hiçbir şeyi değiştirmeden durdu'
}

# Yetersiz disk, bozuk paket ve etiketsiz eski kurulum.
scenario_disk_ve_paket() {
  install_old; source_version v1.1.0
  before=$(docker image inspect "$NAME:local" --format '{{.Id}}')
  # 1) Yetersiz disk: df taklidi 100 MB boş gösterir, hiçbir şey değişmeden durur.
  cat > "$WORK/bin/df" <<'EOF'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 1000000 900000 102400 90%% /\n'
EOF
  chmod +x "$WORK/bin/df"
  (cd "$ROOT" && bash update.sh) > "$WORK/out" 2>&1 && fail 'disk yetersizken güncelleme sürdü' || true
  rm -f "$WORK/bin/df"
  grep -q 'Boş disk yetersiz' "$WORK/out" || fail "disk nedeni yazılmadı: $(cat "$WORK/out")"
  [[ "$(docker image inspect "$NAME:local" --format '{{.Id}}')" == "$before" ]] || fail 'disk yetersizken imaj değişti'
  expect_version v1.0.0 'yetersiz disk'

  # 2) Bozuk paket (geçersiz Dockerfile): derleme düşer, çalışan panel etkilenmez.
  cp "$ROOT/Dockerfile" "$WORK/Dockerfile.ok"
  printf 'FROM nonexistent.invalid/broken:tag\nBOZUK_SATIR\n' > "$ROOT/Dockerfile"
  (cd "$ROOT" && bash update.sh) > "$WORK/out" 2>&1 && fail 'bozuk paketle güncelleme sürdü' || true
  mv "$WORK/Dockerfile.ok" "$ROOT/Dockerfile"
  [[ "$(docker image inspect "$NAME:local" --format '{{.Id}}')" == "$before" ]] || fail 'bozuk paket imajı bozdu'
  expect_version v1.0.0 'bozuk paket'

  # 3) Etiketsiz eski kurulum (git tag yok): güncelleme sorunsuz tamamlanır.
  git -C "$ROOT" tag -d v1.0.0 v1.1.0 >/dev/null 2>&1 || true
  (cd "$ROOT" && bash update.sh) >> "$WORK/log" 2>&1 || fail 'etiketsiz kurulum güncellenemedi'
  expect_version v1.1.0 'etiketsiz eski kurulum'
  pass 'yetersiz disk, bozuk paket ve etiketsiz kurulum doğrulandı'
}

"scenario_$1"
