#!/usr/bin/env bash
# ops/scripts/service-ctl.sh ensure | restart <servis>
#
# ensure : günlük toplayıcı, DNS, posta, FTP ve Redis'i ayakta tutar (dakikada bir).
#          Yalnız gerçekten bir şey başlattığında yazar.
# restart: tek bir sistem servisini yeniden başlatır. Veritabanları bilerek
#          yoktur; panel servisleri (api, web, adminer) service.sh'indir.
set -euo pipefail

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."
HERE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
LOG_DIR=/var/lib/panel-state/log

# Gözetmen, yeniden başlatmanın durdurduğu servisi aynı anda açmaya kalkmasın.
exec 9> /run/panel-service-ctl.lock

ensure_syslog() {
  pidof syslogd >/dev/null && return 0
  install -d -m 700 "$LOG_DIR"
  # 5 MB'lık en çok üç dosya: günlükler diski dolduramaz.
  (umask 077; syslogd -O "$LOG_DIR/system.log" -s 5120 -b 2 9>&-)
  # Site kullanıcıları günlüğe uydurma satır yazıp başkasının adresini Fail2ban'a
  # engelletemesin: günlüğü yalnız root ve servis hesapları kullanır.
  local tries=0
  until [ -S /dev/log ] && [ "$(stat -c %a /dev/log)" = 666 ]; do
    tries=$((tries + 1)); [ "$tries" -le 30 ] || { echo "! günlük soketi açılmadı" >&2; return 0; }
    sleep 0.1
  done
  chmod 0600 /dev/log
  setfacl -m u:postfix:rw,u:dovecot:rw,u:dovenull:rw,u:opendkim:rw,u:named:rw /dev/log
}

case "${1:-}" in
  ensure)
    # Açılışta cron ile boot.sh aynı anda çağırabilir; atlamak yerine sırasını bekler.
    flock -w 50 9 || exit 0
    code=0
    ensure_syslog || { echo "günlük toplayıcı başlatılamadı"; code=1; }
    for ctl in dns mail ftp redis; do "$HERE/$ctl-ctl.sh" ensure 9>&- || code=1; done
    "$HERE/site-user.sh" php-ensure 9>&- || code=1
    exit "$code"
    ;;
  restart)
    flock -w 60 9 || fail "Başka bir servis işlemi sürüyor."
    case "${2:-}" in
      nginx)
        docker exec proxy-server nginx -t 2>&1 || fail "Nginx ayarı hatalı; çalışan ayar korunuyor."
        "$HERE/nginx-reload.sh"
        ;;
      php-fpm)
        "$HERE/site-user.sh" reload 9>&-
        ;;
      postfix|dovecot|opendkim) "$HERE/mail-ctl.sh" restart "$2" 9>&- ;;
      named) "$HERE/dns-ctl.sh" restart 9>&- ;;
      pure-ftpd) "$HERE/ftp-ctl.sh" reload 9>&- ;;
      *) fail "Bu servis panelden yeniden başlatılamaz: ${2:-(boş)}" ;;
    esac
    ;;
  *) echo "Kullanım: $0 ensure | restart <servis>" >&2; exit 2 ;;
esac
