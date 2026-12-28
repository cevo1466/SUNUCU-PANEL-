#!/usr/bin/env bash
# Kurulumun kapısı. Sorular, denetimler ve kurulum adımları installer/ altındadır;
# web sihirbazı ile terminal aynı kuralları ve aynı motoru kullanır.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'EOF'
Kullanım: sudo bash install.sh [seçenek]

  (seçeneksiz)          Tarayıcıdan kurulum: geçici servisi açar, bağlantı bilgisini yazar
  --cli                 Terminalden soru-cevapla kurulum
  --check               Sunucuyu denetler, hiçbir şeyi değiştirmez
  --resume              Yarım kalan kuruluma kaldığı adımdan devam eder
  --unattended <dosya>  Ayar dosyasından etkileşimsiz kurulum (docs/CLI_INSTALLER.md)
  --port <numara>       Tarayıcı kurulumunun yerel portu (varsayılan 8484)
  --attach              Bilgisayardaki başlatıcı için: servis kapanana kadar bağlı kalır
  --check-os            Yalnız işletim sistemi desteğini yazar
EOF
}

# shellcheck disable=SC1091
source "$ROOT/host-packages.sh"
command=web extra=()
while (( $# )); do
  case "$1" in
    --check-os)
      detect_host_os || exit 1
      printf '\n» Desteklenen sistem: %s (%s, Docker %s deposu)\n' "${PRETTY_NAME:-bilinmiyor}" "$PANEL_PACKAGE_MANAGER" "$PANEL_DOCKER_REPO"
      exit 0;;
    --cli|--check|--resume) command="${1#--}";;
    --unattended) [[ -n "${2:-}" ]] || err 'Ayar dosyasını yazın: --unattended <dosya>'; command=unattended; extra=("$2"); shift;;
    --port) [[ "${2:-}" =~ ^[0-9]{4,5}$ ]] || err 'Port 1024-65535 arasında olmalı.'; extra+=(--port "$2"); shift;;
    --attach) extra+=(--attach);;
    -h|--help) usage; exit 0;;
    *) usage >&2; exit 2;;
  esac
  shift
done

if [[ $command != check ]]; then
  [[ $EUID -eq 0 ]] || err "Kurulum root ile çalışmalı: sudo bash install.sh"
  detect_host_os || exit 1
fi
python_ok() { "$1" -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>/dev/null; }
find_python() {
  local candidate
  for candidate in python3 /usr/libexec/platform-python; do
    if command -v "$candidate" >/dev/null 2>&1 && python_ok "$candidate"; then printf '%s' "$candidate"; return 0; fi
  done
  return 1
}
if ! python=$(find_python); then
  [[ $command != check ]] || err 'Denetim için Python 3.9 veya üstü gerekli (apt-get install python3 / dnf install python3).'
  echo '» Kurulum için Python yükleniyor'
  if [[ $PANEL_PACKAGE_MANAGER == apt ]]; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq python3
  else
    dnf install -y -q python3
  fi
  python=$(find_python) || err 'Python 3.9 veya üstü kurulamadı.'
fi
# -I: çalışma dizini ve kullanıcı ayarları Python'un kod yoluna girmez.
exec "$python" -I "$ROOT/installer/run.py" "$command" "${extra[@]}"
