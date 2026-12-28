#!/usr/bin/env bash
# Büyüyen günlükleri sınırlar (10 dakikada bir). Sınırı aşan dosya .1 olur, bir
# önceki .1 silinir. Sistem günlüğünün sınırını syslogd'nin kendisi uygular.
set -euo pipefail

[ "$(id -u)" = "0" ] || { echo "HATA: Bu script root gerektirir." >&2; exit 1; }
source "$(dirname "${BASH_SOURCE[0]}")/root-lib.sh"
STATE=/var/lib/panel-state

# Site günlükleri iç konteynerdedir; Nginx yeni dosyayı "reopen" ile açar.
docker exec proxy-server sh -c '
  moved=0
  for file in /var/log/nginx/*.log; do
    [ -f "$file" ] && [ ! -L "$file" ] || continue
    if [ "$(stat -c %s "$file")" -gt "$1" ]; then mv -f "$file" "$file.1"; moved=1; fi
  done
  [ "$moved" = 0 ] || nginx -s reopen
' sh "${SITE_LOG_MAX:-20971520}"

"$(dirname "${BASH_SOURCE[0]}")/waf-ctl.py" trim >/dev/null || true

# Bu dosyaları yazan süreçler açık tutar: taşınmaz, kopyalanıp boşaltılır.
for file in "$STATE/dockerd.log" "$STATE/mariadb-start.log" /var/log/php84/error.log; do
  if [ -f "$file" ] && [ "$(stat -c %s "$file")" -gt 10485760 ]; then
    cp "$file" "$file.1"
    : > "$file"
  fi
done

as_panel sh -c '
  for name in watchdog backup ssl-renew ssl-bootstrap mariadb adminer; do
    file="$1/ops/$name.log"
    if [ -f "$file" ] && [ "$(stat -c %s "$file")" -gt 10485760 ]; then cp "$file" "$file.1"; : > "$file"; fi
  done
' sh "$PROJECT_ROOT"
