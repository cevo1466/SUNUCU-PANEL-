#!/usr/bin/env bash
# ops/scripts/root.sh <işlem> [argümanlar]
#
# Panel kullanıcısının root'a çıkabildiği TEK kapı. sudoers yalnız bu dosyanın
# imajdaki (root'a ait) kopyasına izin verir; panel dizinindeki kopyayı panel
# değiştirebileceği için o kopya sudo ile çalıştırılamaz.
#
# Buraya eklenen her işlem kendi girdisini doğrulamalı ve keyfi komut, yol ya da
# süreç numarası kabul etmemelidir.
set -euo pipefail

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."

HERE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
export PANEL_ROOT=/var/www/vhosts/studio-panel
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
CRONTAB=/etc/crontabs/devuser

ACTION="${1:-}"
[ "$#" -eq 0 ] || shift

# Yalnız panelin kendi süreçlerinin portları (bkz. service.sh port_of).
need_panel_port() { case "${1:-}" in 3000|3001|8098) ;; *) fail "Geçersiz port: ${1:-}" ;; esac; }
listeners() {
  netstat -tlnp 2>/dev/null \
    | awk -v p=":$1\$" '$4 ~ p {split($7,a,"/"); if (a[1] ~ /^[0-9]+$/) print a[1]}' | sort -u
}

case "$ACTION" in
  deploy-vhost.sh|remove-vhost.sh|pause-vhost.sh|deploy-zone.sh|\
  ssl-issue.sh|ssl-custom.sh|ssl-renew.sh|ssl-bootstrap.sh|ssl-backup.sh|\
  site-user.sh|php-ctl.py|redis-ctl.sh|mail-ctl.sh|ftp-ctl.sh|dns-ctl.sh|server-status.sh|\
  service-ctl.sh|server-log.sh|rotate-logs.sh|quota-ctl.py|limits-ctl.py|waf-ctl.py|scan-ctl.py|mail-queue.py|mail-limits.py|spam-ctl.py|zone-ctl.py|access-ctl.py|state-ctl.py|mail-rules.py|imap-import.py|wp-ctl.py|diagnose.py|site-files.py|node-transit.sh)
    exec "$HERE/$ACTION" "$@"
    ;;
  install-adminer.sh)
    [ "$#" -eq 0 ] || fail "install-adminer.sh argüman almaz."
    exec "$HERE/install-adminer.sh"
    ;;
  mariadb-start)
    exec /usr/bin/mysqld_safe --user=mysql --datadir=/var/lib/mysql \
      --bind-address=127.0.0.1 --skip-networking=0 --port=3306
    ;;
  php-fpm-start) exec /usr/sbin/php-fpm84 --fpm-config /etc/php84/php-fpm.conf ;;
  php-fpm-stop) pkill -QUIT -f '^php-fpm: master process \(/etc/php84/' || true ;;
  crond-start) exec /usr/sbin/crond -s ;;
  crontab-show) cat "$CRONTAB" 2>/dev/null || true ;;
  crontab-install)
    # Bu dosyanın satırlarını crond panel kullanıcısı olarak çalıştırır.
    tmp="$(mktemp)"
    trap 'rm -f "$tmp"' EXIT
    cat > "$tmp"
    install -m 600 -o root -g root "$tmp" "$CRONTAB"
    ;;
  port-pids)
    # 5433: service-self-test veritabanının yeniden başlamadığını buradan görür.
    [ "${1:-}" = 5433 ] || need_panel_port "${1:-}"
    listeners "$1"
    ;;
  port-kill)
    need_panel_port "${1:-}"
    for pid in $(listeners "$1"); do
      pgid="$(awk '{print $5}' "/proc/$pid/stat" 2>/dev/null || true)"
      if [[ "$pgid" =~ ^[0-9]+$ ]] && [ "$pgid" -gt 1 ]; then kill -KILL "-$pgid" 2>/dev/null || true; fi
      kill -KILL "$pid" 2>/dev/null || true
    done
    ;;
  system-containers)
    [ "$#" -eq 0 ] || fail "system-containers argüman almaz."
    if timeout 5 docker info >/dev/null 2>&1; then
      timeout 5 docker ps -a --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.CreatedAt}}' || true
    fi
    ;;
  *) fail "Bilinmeyen işlem: ${ACTION:-(boş)}" ;;
esac
