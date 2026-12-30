#!/usr/bin/env bash
# Yayınlanan panel sürümlerini denetler ve yönetici isteyince kurar.
#
# Bu betik VDS'te (konteynerin dışında) root olarak çalışır. Panel konteyneri
# ona komut veremez; yalnız data/state/update/requests altına istek bırakır.
# İstek içeriği güvenilmez sayılır: kararlı sürüm veya sunucuda açıkça izin verilen
# gelistirme/katvo dalının doğrulanan son commit’i kurulabilir.
#
#   panel-updater.sh install   systemd birimlerini kurar
#   panel-updater.sh check     yeni sürüm var mı bakar, hiçbir şey kurmaz
#   panel-updater.sh update    yayınlanan son sürümü kurar
#   panel-updater.sh handle    panelden gelen istekleri işler (systemd çağırır)
#   panel-updater.sh recover   yarıda kalan güncellemeyi toparlar (açılışta çalışır)
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE="$ROOT/data/state/update"
REQUESTS="$BRIDGE/requests"
STATUS="$BRIDGE/status.json"
VERSION_PATTERN='^v[0-9]+\.[0-9]+\.[0-9]+$'
PANEL_UID=1001

err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
say() { printf '» %s\n' "$*"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# status <jq ifadesi> [jq argümanları]: durum dosyasını tek hamlede günceller.
status() {
  local filter="$1" next
  shift
  next=$(mktemp "$BRIDGE/.status.XXXXXX")
  jq "$@" "$filter" "$STATUS" > "$next"
  chmod 0644 "$next"
  mv -f "$next" "$STATUS"
}

prepare() {
  # Dizin root'undur; panel yalnız requests altına yazabilir, durumu değiştiremez.
  mkdir -p "$REQUESTS"
  chmod 0755 "$BRIDGE" "$REQUESTS"
  [[ -n "${PANEL_UPDATER_TEST:-}" ]] || chown "$PANEL_UID:$PANEL_UID" "$REQUESTS"
  if ! jq -e 'type == "object"' "$STATUS" >/dev/null 2>&1; then
    rm -f "$STATUS"
    printf '%s\n' '{"state":"idle","step":null,"current":null,"latest":null,"update_available":false,"checked_at":null,"check_error":null,"last_update":null,"checking":false}' > "$STATUS"
    chmod 0644 "$STATUS"
  fi
}

current_version() {
  git -C "$ROOT" describe --tags --exact-match --match 'v[0-9]*' HEAD 2>/dev/null || true
}

write_current() {
  local pending="$ROOT/data/upgrade-backups/infra-pending" packages=0
  # update.sh'ın yazdığı liste: Nginx, PHP, MariaDB gibi yenisi bekleyen paketler.
  if [[ -f "$pending" ]]; then packages=$(wc -l < "$pending"); fi
  status '.current = {version: (if $v == "" then null else $v end), commit: $c}
    | .infra = {packages: $n, command: $cmd}' \
    --arg v "$(current_version)" --arg c "$(git -C "$ROOT" rev-parse --short HEAD)" \
    --argjson n "$packages" --arg cmd "sudo bash $ROOT/update.sh --infra"
}

# Sürüm altyapıyı da değiştiriyorsa siteler kısa süre kapanır; yönetici baştan bilsin.
needs_maintenance() { # needs_maintenance <etiket>
  local running wanted
  local ref="refs/tags/$1"
  if [[ "$1" =~ ^dev-[0-9a-f]{40}$ ]]; then ref="${1#dev-}"; fi
  wanted=$(git -C "$ROOT" show "$ref:deploy/infra-level" 2>/dev/null | head -n1)
  running=$(docker exec "$(sed -n 's/^PANEL_CONTAINER_NAME=//p' "$ROOT/.env" 2>/dev/null)" head -n1 /etc/panel-infra-level 2>/dev/null || true)
  [[ -z "$wanted" || -z "$running" || "$wanted" != "$running" ]]
}

# Etiketi zorlamadan getirir: daha önce görülen etiket başka koda taşındıysa
# git reddeder ve sürüm kurulmaz.
fetch_tag() {
  local depth=()
  if [[ "$(git -C "$ROOT" rev-parse --is-shallow-repository)" == true ]]; then depth=(--depth 1); fi
  git -C "$ROOT" fetch --quiet --no-tags "${depth[@]}" origin "refs/tags/$1:refs/tags/$1"
}

is_newer() { # is_newer <etiket>
  local current tag_commit
  current=$(current_version)
  if [[ -n "$current" ]]; then
    [[ "$current" != "$1" && "$(printf '%s\n%s\n' "$current" "$1" | sort -V | tail -1)" == "$1" ]]
    return
  fi
  # Sürüm etiketi olmadan main'den kurulmuş panel: yalnız daha yeni kod önerilir.
  tag_commit=$(git -C "$ROOT" rev-parse "refs/tags/$1^{commit}")
  [[ "$tag_commit" != "$(git -C "$ROOT" rev-parse HEAD)" ]] \
    && (( $(git -C "$ROOT" show -s --format=%ct "$tag_commit") > $(git -C "$ROOT" show -s --format=%ct HEAD) ))
}

check_failed() {
  status '.check_error = $e | .checked_at = $t' --arg e "$1" --arg t "$(now)"
  printf 'HATA: %s\n' "$1" >&2
  return 1
}

# Yalnız kurulum sahibinin yerel Git ayarıyla açılır. İstekten dal/URL alınmaz.
check_development() {
  local head rev available=false maintenance=false ref=refs/remotes/origin/gelistirme/katvo
  status '.development = null | .development_error = null'
  [[ "$(git -C "$ROOT" config --local --bool katvo.developmentUpdates || true)" == true ]] || return 0
  if ! GIT_TERMINAL_PROMPT=0 git -C "$ROOT" fetch --quiet --no-tags origin "refs/heads/gelistirme/katvo:$ref"; then
    status '.development_error = "Geliştirme dalı GitHub üzerinden okunamadı."'
    return 1
  fi
  rev=$(git -C "$ROOT" rev-parse "$ref^{commit}") || return 1
  head=$(git -C "$ROOT" rev-parse HEAD) || return 1
  if [[ "$head" != "$rev" ]]; then
    if [[ "$(git -C "$ROOT" rev-parse --is-shallow-repository)" == true ]] && ! git -C "$ROOT" merge-base --is-ancestor "$head" "$rev"; then
      GIT_TERMINAL_PROMPT=0 git -C "$ROOT" fetch --quiet --no-tags --deepen=100 origin "$rev" || true
    fi
    if ! git -C "$ROOT" merge-base --is-ancestor "$head" "$rev"; then
      status '.development_error = "Geliştirme dalı kurulu kodun devamı değil. Otomatik geçiş engellendi."'
      return 1
    fi
    available=true
    if needs_maintenance "dev-$rev"; then maintenance=true; fi
  fi
  status '.development = {version: $v, available: $a, maintenance: $m, subject: $s}' \
    --arg v "dev-$rev" --argjson a "$available" --argjson m "$maintenance" \
    --arg s "$(git -C "$ROOT" log -1 --format=%s "$rev" | cut -c1-200)"
}

check() {
  check_development || true
  check_release
}

check_release() {
  local origin slug release tag available=false maintenance=false
  write_current
  origin=$(git -C "$ROOT" remote get-url origin)
  slug=$(sed -nE 's#^(https://github\.com/|git@github\.com:)([^/]+/[^/]+)$#\2#p' <<< "${origin%.git}")
  [[ -n "$slug" || -n "${PANEL_UPDATER_TEST:-}" ]] || { check_failed 'Kurulum GitHub deposuna bağlı değil.'; return 1; }
  release=$(curl -fsSL --max-time 20 -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/$slug/releases/latest") \
    || { check_failed 'GitHub sürüm bilgisi okunamadı. Ağ bağlantısını ve yayınlanmış bir sürüm olduğunu kontrol edin.'; return 1; }
  tag=$(jq -r '.tag_name // ""' <<< "$release" 2>/dev/null || true)
  [[ "$tag" =~ $VERSION_PATTERN ]] || { check_failed 'Yayınlanan sürümün adı geçersiz (v1.2.3 biçiminde olmalı).'; return 1; }
  fetch_tag "$tag" \
    || { check_failed "$tag indirilemedi veya yayından sonra değiştirilmiş; kurulmayacak."; return 1; }
  if is_newer "$tag"; then available=true; fi
  if [[ $available == true ]] && needs_maintenance "$tag"; then maintenance=true; fi
  status '.latest = {version: $tag, name: ($r.name // $tag), notes: (($r.body // "")[0:4000]),
      published_at: $r.published_at, url: $r.html_url}
    | .update_available = $a | .maintenance = $m | .checked_at = $t | .check_error = null' \
    --arg tag "$tag" --argjson r "$release" --argjson a "$available" --argjson m "$maintenance" --arg t "$(now)"
}

finish() { # finish <success|failed|broken|interrupted> <sürüm> <ileti>
  status '.state = "idle" | .step = null
    | .last_update = {status: $s, version: $v, message: $m, finished_at: $t}' \
    --arg s "$1" --arg v "$2" --arg m "$3" --arg t "$(now)"
  say "$3"
}

update() { # update [beklenen sürüm]
  local wanted="${1:-}" tag previous rc=0 ref available
  if [[ "$wanted" =~ ^dev-[0-9a-f]{40}$ ]]; then
    write_current
    if ! check_development || [[ "$(jq -r .development.version "$STATUS")" != "$wanted" ]]; then
      finish failed "$wanted" "Geliştirme sürümü değişti veya kanal kapalı. Yeniden denetleyin."
      return 1
    fi
    tag="$wanted"
    ref="${tag#dev-}"
    available=$(jq -r .development.available "$STATUS")
  elif ! check_release; then
    finish failed "$wanted" "Güncelleme başlamadı: $(jq -r .check_error "$STATUS")"
    return 1
  else
    tag=$(jq -r .latest.version "$STATUS")
    ref="refs/tags/$tag"
    available=$(jq -r .update_available "$STATUS")
  fi
  if [[ -n "$wanted" && "$wanted" != "$tag" ]]; then
    finish failed "" "Güncelleme başlamadı: istenen sürüm yayındaki son sürüm değil. Sayfayı yenileyip tekrar deneyin."
    return 1
  fi
  if [[ "$available" != true ]]; then
    say 'Panel zaten güncel.'
    return 0
  fi
  if [[ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]]; then
    finish failed "$tag" "Güncelleme başlamadı: $ROOT içinde elle değiştirilmiş dosyalar var. Dosyalar korunuyor."
    return 1
  fi

  previous=$(git -C "$ROOT" symbolic-ref -q --short HEAD || git -C "$ROOT" rev-parse HEAD)
  status '.state = "updating" | .checking = false | .step = "Yeni sürüm hazırlanıyor"
    | .started_at = $t | .previous_ref = $p | .target = $v' \
    --arg t "$(now)" --arg p "$previous" --arg v "$tag"
  if ! git -C "$ROOT" checkout --quiet --detach "$ref"; then
    finish failed "$tag" 'Güncelleme başlamadı: sürüm dosyaları açılamadı.'
    return 1
  fi

  (cd "$ROOT" && bash update.sh </dev/null 2>&1) | while IFS= read -r line; do
    printf '%s\n' "$line"
    if [[ "$line" == '» '* ]]; then status '.step = $s' --arg s "${line#» }" || true; fi
  done || rc=${PIPESTATUS[0]}

  if (( rc == 0 )); then
    write_current
    status '.update_available = false | .development = null'
    check_development || true
    finish success "$tag" "Panel $tag sürümüne güncellendi."
    return 0
  fi
  git -C "$ROOT" checkout --quiet "$previous" || true
  write_current
  if (( rc == 3 )); then
    finish broken "$tag" "$tag kurulamadı ve eski sürüm de sağlıklı açılmadı. Sunucuda kontrol gerekli: journalctl -u studio-panel-update"
  else
    finish failed "$tag" "$tag kurulamadı. Panel eski sürümle çalışmaya devam ediyor."
  fi
  return 1
}

# Güncelleme sırasında sunucu yeniden başladıysa durum "updating" kalır. İmajı ve
# dosyaları, güncellemeyi başlatan sürümün update.sh'ı toparlar;
# bu yüzden kaynak ancak ondan sonra eski sürüme döner.
recover() {
  local previous target rc=0
  if [[ "$(jq -r .checking "$STATUS")" == true ]]; then status '.checking = false'; fi
  [[ "$(jq -r .state "$STATUS")" == updating ]] || return 0
  previous=$(jq -r '.previous_ref // ""' "$STATUS")
  target=$(jq -r '.target // ""' "$STATUS")
  status '.step = "Yarıda kalan güncelleme toparlanıyor"'
  (cd "$ROOT" && bash update.sh --recover </dev/null) || rc=$?
  if (( rc == 0 )) && [[ -n "$target" && ( "$(current_version)" == "$target" || "dev-$(git -C "$ROOT" rev-parse HEAD)" == "$target" ) ]]; then
    write_current
    status '.update_available = false | .development = null'
    check_development || true
    finish success "$target" "Panel $target sürümüne güncellendi."
    return 0
  fi
  [[ -z "$previous" ]] || git -C "$ROOT" checkout --quiet "$previous" || true
  write_current
  if (( rc == 3 )); then
    finish broken "$target" 'Son güncelleme yarıda kesildi ve panel sağlıklı açılmadı. Sunucuda kontrol gerekli: journalctl -u studio-panel-update'
  else
    finish interrupted "$target" 'Son güncelleme yarıda kesildi; panel eski sürümle çalışıyor. Güncellemeyi yeniden başlatabilirsiniz.'
  fi
}

handle() {
  local request="$REQUESTS/update" wanted=""
  # İstek dosyası silinince panel beklemeyi bırakır; iş sürerken bunu görsün.
  status '.checking = true'
  trap "status '.checking = false'" EXIT
  rm -f "$REQUESTS/check"
  if [[ -e "$request" || -L "$request" ]]; then
    if [[ -f "$request" && ! -L "$request" ]]; then wanted=$(head -c 64 "$request" | tr -d '\0\n'); fi
    rm -rf "$request"
    if [[ ! "$wanted" =~ $VERSION_PATTERN && ! "$wanted" =~ ^dev-[0-9a-f]{40}$ ]]; then
      finish failed "" 'Güncelleme başlamadı: istek geçersiz.'
      return 1
    fi
    update "$wanted"
  else
    check
  fi
}

install_units() {
  prepare
  cat > /etc/systemd/system/studio-panel-update.service <<EOF
[Unit]
Description=Katvo surum denetimi ve guncelleme
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash "$ROOT/panel-updater.sh" handle
EOF
  # Zamanlayıcının rastgele gecikmesi toparlanmayı saatlerce bekletmesin diye ayrı.
  cat > /etc/systemd/system/studio-panel-recover.service <<EOF
[Unit]
Description=Yarida kalan Katvo guncellemesini acilista toparlar
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash "$ROOT/panel-updater.sh" recover

[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/systemd/system/studio-panel-update.path <<EOF
[Unit]
Description=Panelden gelen guncelleme isteklerini izler

[Path]
PathExists=$REQUESTS/update
PathExists=$REQUESTS/check

[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/systemd/system/studio-panel-update.timer <<EOF
[Unit]
Description=Yeni panel surumunu gunde bir denetler

[Timer]
OnBootSec=5min
OnCalendar=daily
RandomizedDelaySec=3h
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now studio-panel-update.path studio-panel-update.timer
  # Şimdi başlatılmaz: kurulum, süren bir güncellemenin içinden de çağrılır.
  systemctl enable studio-panel-recover.service
}

# Güncelleme bu dosyanın kendisini de değiştirir. Bash betiği parça parça
# okuduğundan tüm iş, okunması bitmiş bir fonksiyonun içinden yürür.
main() {
  [[ $EUID -eq 0 || -n "${PANEL_UPDATER_TEST:-}" ]] || err 'root ile çalıştırın: sudo bash panel-updater.sh <komut>'
  command -v jq >/dev/null || err 'jq gerekli.'
  local command="${1:-}"
  prepare
  case "$command" in
    prepare) return 0 ;;
    install) install_units; return 0 ;;
    check|update|handle|recover) ;;
    *) err 'Kullanım: panel-updater.sh install|check|update|handle|recover' ;;
  esac
  exec 9> "$BRIDGE/.lock"
  # Panelden gelen istek kaybolmasın diye bekler; elle çalıştırma hemen söyler.
  if [[ "$command" == handle || "$command" == recover ]]; then flock 9; else flock -n 9 || err 'Başka bir güncelleme işlemi sürüyor.'; fi
  recover
  [[ "$command" == recover ]] || "$command"
}
main "$@"; exit $?
