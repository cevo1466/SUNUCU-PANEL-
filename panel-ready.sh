#!/usr/bin/env bash
# Sourced by the host installer. Never accept a marker left on the persistent volume.
panel_ready() {
  docker exec "$1" sh -ec '
    test "$1" = legacy || test -f /run/panel-boot-ready
    ok() { test "$(curl -sS --max-time 5 -o /dev/null -w "%{http_code}" "$@")" = 200; }
    ok http://127.0.0.1:3001/api/health
    ok http://127.0.0.1:3000/login
    if test -s /etc/nginx/conf.d/studio-panel-ssl.conf; then
      ok -k --resolve "$PANEL_HOSTNAME:443:127.0.0.1" "https://$PANEL_HOSTNAME/login"
    else
      ok http://127.0.0.1/login
    fi
  ' sh "${2:-current}" >/dev/null 2>&1
}

wait_for_panel() {
  local deadline=$((SECONDS + 360))
  while (( SECONDS < deadline )); do
    if panel_ready "$1" "${2:-current}"; then return 0; fi
    sleep 2
  done
  return 1
}
