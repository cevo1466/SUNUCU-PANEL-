#!/usr/bin/env bash
# Sahte veriyle dolu bir panel açar ve AÇIK bırakır: arayüzü elle ya da shot.cjs ile gezmek içindir.
#   IMAGE=clean-panel:test tests/browser/open.sh
# Kapatmak: docker rm -f panel-ui; docker network rm sp-ui
export NAME="${NAME:-panel-ui}" NET="${NET:-sp-ui}" SUBNET="${SUBNET:-172.30.9.0/24}" IP="${IP:-172.30.9.10}"
source "$(dirname "$0")/../regression/lib.sh"
start_panel
source "$(dirname "$0")/seed.sh"
trap - EXIT
printf '\nPanel: http://%s\nHesaplar: %s ve atolye, denizkafe, bayi, destek @example.com (parolalar tests/regression/lib.sh içinde)\nVeri: %s\n' "$IP" "$ADMIN_EMAIL" "$WORK"
