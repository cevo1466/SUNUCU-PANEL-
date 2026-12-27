#!/usr/bin/env bash
# Nginx'i yeniden yükler ve yeni ayar GERÇEKTEN devreye girene kadar bekler.
#
# `nginx -s reload` yalnız sinyal gönderip döner; eski işçiler kısa süre daha
# yeni bağlantı kabul eder. Beklenmezse panel "yayında" dediği anda ziyaretçi
# eski siteyi görür, geçiş denetimi de eski işçiye sorup bozuk siteyi sağlam sanar.
# Ayarın doğruluğu (nginx -t) çağıranın işidir.
set -euo pipefail

docker exec proxy-server sh -c '
  title() { cat "/proc/$1/cmdline" 2>/dev/null | tr -d "\000"; }
  old=""
  for dir in /proc/[0-9]*; do
    [ "$(title "${dir#/proc/}")" = "nginx: worker process" ] && old="$old ${dir#/proc/}"
  done
  nginx -s reload || exit 1
  i=0
  while [ "$i" -lt 80 ]; do
    busy=0
    # Kapanan işçinin adı "... is shutting down" olur; artık bağlantı almaz.
    for pid in $old; do [ "$(title "$pid")" = "nginx: worker process" ] && busy=1; done
    [ "$busy" = 0 ] && exit 0
    i=$((i + 1)); sleep 0.1
  done
  echo "UYARI: Nginx 8 saniyede yeni ayara geçmedi; günlüğüne bakın: docker logs proxy-server" >&2
'
