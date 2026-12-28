#!/usr/bin/env bash
# Kaynağı indirir ve install.sh'ı açar; seçenekler olduğu gibi iletilir:
#   curl -fsSL …/bootstrap.sh | sudo bash -s -- --cli
set -Eeuo pipefail

if [[ $EUID -ne 0 ]]; then
  # Dosyadan çalıştırıldıysa kendini yükseltir (bilgisayardaki başlatıcı böyle çağırır).
  # Soru satır sonuyla biter; başlatıcı çıktıyı satır satır okur.
  if [[ -f "$0" ]] && command -v sudo >/dev/null 2>&1; then exec sudo -p $'Sunucudaki sudo parolanız:\n' bash "$0" "$@"; fi
  echo 'root olarak çalıştır: sudo bash bootstrap.sh' >&2
  exit 1
fi
if ! command -v git >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq ca-certificates curl git
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y ca-certificates curl git
  else
    echo 'HATA: git için apt-get veya dnf gerekli.' >&2
    exit 1
  fi
fi
target=/opt/studio-panel-installer
state=/var/lib/studio-panel-install/state.json
# Yeni müşteri de testten geçip yayınlanmış sürümü alır. Henüz yayın yoksa main kurulur.
use_latest_release() {
  local tag
  tag=$(curl -fsSL --max-time 20 https://api.github.com/repos/cevo1466/SUNUCU-PANEL-/releases/latest 2>/dev/null \
    | sed -nE 's/^ *"tag_name": *"(v[0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' | head -1) || true
  if [[ -z "$tag" ]]; then echo 'Yayınlanmış sürüm bulunamadı; main dalı kuruluyor.' >&2; return 0; fi
  git -C "$target" fetch --quiet --depth 1 --no-tags origin "refs/tags/$tag:refs/tags/$tag"
  git -C "$target" -c advice.detachedHead=false checkout --quiet --detach "refs/tags/$tag"
  echo "Kurulacak sürüm: $tag"
}
open_installer() {
  # v2.2.0'dan eski yayınların kurulumu seçenek almaz, terminalden sorar.
  [[ -d "$target/installer" ]] || exec bash "$target/install.sh"
  # "curl … | bash" ile gelindiyse giriş boru hattıdır; terminal soruları klavyeden okunmalı.
  if [[ ! -t 0 ]] && { : < /dev/tty; } 2>/dev/null; then exec bash "$target/install.sh" "$@" < /dev/tty; fi
  exec bash "$target/install.sh" "$@"
}
if [[ -d "$target/.git" ]]; then
  [[ "$(git -C "$target" config --get remote.origin.url)" == https://github.com/cevo1466/SUNUCU-PANEL-.git ]] \
    || { echo "$target farklı bir depoya bağlı; otomatik güncelleme durduruldu." >&2; exit 1; }
  # Kurulu veya kurulumu başlamış panelin kaynağı burada değişmez: sürümü update.sh yükseltir.
  if [[ -f "$target/.env" || -f "$state" ]]; then
    [[ -d "$target/installer" ]] \
      || { echo "$target içinde kurulum ayarları var; mevcut kurulum korunuyor. Güncellemek için: sudo bash $target/panel-updater.sh update" >&2; exit 1; }
    open_installer "$@"
  fi
  # Yarım kalan ilk deneme kaynağı yayın etiketinde bırakmış olabilir.
  git -C "$target" checkout --quiet main
  git -C "$target" pull --quiet --ff-only origin main
  use_latest_release
  open_installer "$@"
fi
[[ ! -e "$target" ]] || { echo "$target zaten var ama Git deposu değil; mevcut dosyalar korunuyor." >&2; exit 1; }
git clone --quiet --depth 1 --branch main https://github.com/cevo1466/SUNUCU-PANEL-.git "$target"
use_latest_release
open_installer "$@"
