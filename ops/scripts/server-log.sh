#!/usr/bin/env bash
# ops/scripts/server-log.sh <kaynak> [domain access|error]
#
# Panelin okuyamadığı (root'a ait) günlüklerin son satırlarını basar.
# Yalnız aşağıdaki kaynaklar okunur; yol kabul edilmez.
set -euo pipefail

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."
STATE=/var/lib/panel-state
LINES_MAX=500

system_log() { # <program adları, | ile ayrılmış>
  local file
  for file in "$STATE"/log/system.log.1 "$STATE"/log/system.log.0 "$STATE"/log/system.log; do
    if [ -f "$file" ]; then cat "$file"; fi
  done | { grep -aE " ($1)(/[a-z-]+)*(\[[0-9]+\])?:" || true; }
}
files() { local file; for file in "$@"; do if [ -f "$file" ]; then tail -n "$LINES_MAX" "$file"; fi; done; }

show() {
  case "${1:-}" in
    mail) system_log 'postfix|dovecot|opendkim' ;;
    dns) system_log named ;;
    ftp) system_log pure-ftpd ;;
    cron) system_log 'crond|CROND' ;;
    php) files /var/log/php84/error.log ;;
    mariadb) files "$STATE/mariadb-start.log" /var/lib/mysql/*.err ;;
    docker) files "$STATE/dockerd.log" ;;
    nginx) docker logs --tail "$LINES_MAX" proxy-server 2>&1 ;;
    site)
      [[ "${2:-}" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ && "$2" != *..* && "${#2}" -le 253 ]] || fail "Geçersiz domain."
      case "${3:-}" in access|error) ;; *) fail "Geçersiz günlük türü." ;; esac
      docker exec proxy-server sh -c 'cat "$1.1" "$1" 2>/dev/null; true' sh "/var/log/nginx/$2.$3.log"
      ;;
    *) fail "Bilinmeyen günlük: ${1:-(boş)}" ;;
  esac
}
show "$@" | tail -n "$LINES_MAX" | cut -c1-2000
