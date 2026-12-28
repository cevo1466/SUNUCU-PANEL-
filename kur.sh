#!/usr/bin/env bash
# Studio Panel'i kendi bilgisayarınızdan kurar (Linux masaüstü, macOS).
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/kur.sh)
#   … kur.sh) root@203.0.113.10 [-p 22] [-i anahtar]
#
# Sunucuya standart ssh ile bağlanır, geçici kurulum servisini başlatır, tüneli
# açar ve sihirbazı varsayılan tarayıcıda gösterir. SSH parolanızı yalnız ssh
# sorar; bu betik görmez, saklamaz. Sunucu anahtarını yine ssh doğrular.
set -Eeuo pipefail

BOOTSTRAP_URL="${STUDIO_PANEL_BOOTSTRAP_URL:-https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/bootstrap.sh}"
err() { printf '\nHATA: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }

target='' port='' key='' remote_port=8484
while (( $# )); do
  case "$1" in
    -p) port="${2:-}"; shift;;
    -i) key="${2:-}"; shift;;
    --port) remote_port="${2:-}"; shift;;
    -h|--help) sed -n '2,9s/^# \{0,1\}//p' "$0"; exit 0;;
    -*) err "Bilinmeyen seçenek: $1";;
    *) target="$1";;
  esac
  shift
done
command -v ssh >/dev/null 2>&1 || err 'ssh bulunamadı. Ubuntu/Mint: sudo apt install openssh-client'

ask() { # ask <soru> <varsayılan>
  local answer
  read -r -p "$1${2:+ [$2]}: " answer < /dev/tty || exit 1
  printf '%s' "${answer:-$2}"
}
user=root
if [[ -z "$target" ]]; then
  say 'Studio Panel kurulumu'
  say 'Panelin kurulacağı sunucunun SSH bilgilerini girin. Parola gerekirse ssh ayrıca sorar.'
  say ''
  target=$(ask 'Sunucu IP adresi' '')
  [[ "$target" == *@* ]] || user=$(ask 'SSH kullanıcısı' root)
  [[ -n "$port" ]] || port=$(ask 'SSH portu' 22)
fi
if [[ "$target" == *@* ]]; then user="${target%@*}"; target="${target##*@}"; fi
port="${port:-22}"
[[ "$target" =~ ^[A-Za-z0-9][A-Za-z0-9.:-]*$ ]] || err 'Sunucu adresi geçersiz.'
[[ "$user" =~ ^[A-Za-z_][A-Za-z0-9_.-]*$ ]] || err 'SSH kullanıcı adı geçersiz.'
[[ "$port" =~ ^[0-9]{1,5}$ && "$remote_port" =~ ^[0-9]{4,5}$ ]] || err 'Port geçersiz.'
[[ -z "$key" || -f "$key" ]] || err "Anahtar dosyası yok: $key"
[[ "$BOOTSTRAP_URL" =~ ^https?://[A-Za-z0-9./_:-]+$ ]] || err 'Kurulum adresi geçersiz.'

# Bilgisayarda bu portları başka program kullanıyorsa sıradaki boş port seçilir.
busy() { (exec 3<> "/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
free_port() { local candidate=$1; while busy "$candidate"; do candidate=$((candidate + 2)); done; printf '%s' "$candidate"; }
web=$(free_port 8484)
panel=$(free_port 8485)

open_browser() {
  if [[ "$(uname -s)" == Darwin ]]; then open "$1"; return; fi
  if [[ -n "${WSL_DISTRO_NAME:-}" ]] && command -v wslview >/dev/null 2>&1; then wslview "$1"; return; fi
  [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] || return 1
  local opener
  for opener in xdg-open 'gio open' sensible-browser; do
    command -v "${opener%% *}" >/dev/null 2>&1 || continue
    # Ayrı oturum: bu pencerede Ctrl+C tarayıcıyı kapatmasın.
    # shellcheck disable=SC2086
    setsid $opener "$1" >/dev/null 2>&1 < /dev/null &
    return 0
  done
  return 1
}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'printf "\nBağlantı kapatıldı. Başlamış bir kurulum sunucuda sürer; izlemek için aynı komutu yeniden çalıştırın.\n"; exit 130' INT

# Sunucuda çalışan komut. İçinde kullanıcıdan gelen değer yoktur; sudo gerekiyorsa bootstrap.sh kendisi ister.
fetch="if command -v curl >/dev/null; then curl -fsSL $BOOTSTRAP_URL -o \$f; else wget -qO \$f $BOOTSTRAP_URL; fi"
command="exec sh -c 'f=\$(mktemp) && $fetch && bash \$f --attach --port $remote_port; s=\$?; rm -f \$f; exit \$s'"
options=(-p "$port" -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o ConnectTimeout=20 -o ExitOnForwardFailure=yes
  -L "127.0.0.1:$web:127.0.0.1:$remote_port" -L "127.0.0.1:$panel:127.0.0.1:80")
[[ -z "$key" ]] || options+=(-i "$key")
# root dışındaki kullanıcıda sudo parola sorabilir; bunun için terminal gerekir.
if [[ "$user" == root ]]; then options+=(-T); else options+=(-tt); fi

connect() {
  rm -f "$work/ready" "$work/closed"
  ssh "${options[@]}" "$user@$target" "$command" | while IFS= read -r line; do
    line="${line%$'\r'}"
    if [[ "$line" =~ ^STUDIO-PANEL-READY\ port=([0-9]+)\ code=([A-Z0-9-]+)$ ]]; then
      : > "$work/ready"
      if [[ "${BASH_REMATCH[1]}" != "$remote_port" ]]; then
        say "Kurulum servisi sunucuda ${BASH_REMATCH[1]} portunda açık. Yeniden çalıştırın: kur.sh $user@$target -p $port --port ${BASH_REMATCH[1]}"
        break
      fi
      say ''
      if open_browser "http://127.0.0.1:$web/#k=${BASH_REMATCH[2]}&p=$panel"; then
        say 'Sihirbaz tarayıcınızda açıldı. Açılmadıysa:'
      else
        say 'Tarayıcı kendiliğinden açılamadı. Elle açın:'
      fi
      say "  Adres: http://127.0.0.1:$web"
      say "  Kod:   ${BASH_REMATCH[2]}"
      say ''
      say 'Kurulum bitene kadar bu pencereyi açık tutun.'
    elif [[ "$line" == STUDIO-PANEL-CLOSED ]]; then
      : > "$work/closed"
      say 'Kurulum servisi kapandı.'
    else
      say "$line"
    fi
  done
  return "${PIPESTATUS[0]}"
}

say "Bağlanılıyor: $user@$target"
while true; do
  status=0
  connect || status=$?
  [[ ! -f "$work/closed" ]] || exit 0
  # 255: ssh'ın kendi hatası. Servis hiç açılmadıysa yinelemenin anlamı yok; neden yukarıda yazıyor.
  [[ -f "$work/ready" ]] || err "Kurulum servisi başlatılamadı (çıkış $status). Yukarıdaki iletiye bakın."
  (( status == 255 )) || exit "$status"
  say ''
  say 'Bağlantı koptu. Başlamış kurulum sunucuda sürüyor.'
  [[ "$(ask 'Yeniden bağlanılsın mı? (e/h)' e)" == [eEyY]* ]] || exit 1
done
