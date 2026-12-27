#!/usr/bin/env bash
# Uygulama testlerinin ortak kısmı: geçici makinede panel, yardımcılar, sonuç kaydı.
# Çağıran betik SUITE değerini vermiş olmalı.
set -Euo pipefail
[[ $EUID -eq 0 ]] || { echo 'root gerekli' >&2; exit 2; }
[[ "${CI:-}" == true ]] || { echo 'Yalnız geçici test makinesinde çalışır.' >&2; exit 2; }

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)" ROOT="" NAME=panel-apps
ROOT="$WORK/panel"
RESULTS="${RESULTS:-$WORK/results.tsv}"; : > "$RESULTS"
APP_IMAGE="$(sed -n 's/^FROM //p' "$SRC/deploy/proxy/Dockerfile")"
PASS=0 FAIL=0
pass() { PASS=$((PASS + 1)); printf '✓ %s\n' "$*"; printf '%s\tgecti\t%s\n' "$SUITE" "$*" >> "$RESULTS"; }
fail() { FAIL=$((FAIL + 1)); printf '✗ %s\n' "$*" >&2; printf '%s\tkaldi\t%s\n' "$SUITE" "$*" >> "$RESULTS"; }
note() { printf '  %s\n' "$*"; printf '%s\tolcum\t%s\n' "$SUITE" "$*" >> "$RESULTS"; }
is() { if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1 — beklenen '$2', gelen '${3:0:300}'"; fi; }
has() { if [[ "$3" == *"$2"* ]]; then pass "$1"; else fail "$1 — '$2' yok: '${3:0:400}'"; fi; }
until_ok() { local end=$((SECONDS + $1)); shift; until "$@" >/dev/null 2>&1; do (( SECONDS < end )) || return 1; sleep 1; done; }
finish() {
  local status=$?
  if (( FAIL > 0 || status != 0 )); then
    docker logs --tail 40 "$NAME-apps" 2>&1 || true
    journalctl --no-pager -n 40 -o cat "_UID=$(id -u sp-apps 2>/dev/null || echo 0)" 2>/dev/null | grep -v 'loading plugin' || true
  fi
  printf '\n%s: %d geçti, %d kaldı\n' "$SUITE" "$PASS" "$FAIL"
  (( status == 0 && FAIL == 0 )) || exit 1
}
trap finish EXIT

px() { docker exec "$NAME" "$@"; }
module() { bash "$ROOT/apps-module.sh" "$@"; }
CODE='' BODY=''
agent() { # agent <METOT> <yol> [json]: panel kullanıcısı olarak agent'a istek
  local out args=(-sS -m 200 -X "$1" -w '\n%{http_code}' --unix-socket /var/lib/panel-state/apps/agent.sock)
  (( $# < 3 )) || args+=(-H 'Content-Type: application/json' --data-binary "$3")
  out="$(docker exec -u 1001 "$NAME" curl "${args[@]}" "http://agent/v1$2" 2>&1)"
  CODE="${out##*$'\n'}" BODY="${out%$'\n'*}"
}
apps_docker() { docker -H unix:///var/lib/sp-apps/run/docker.sock "$@"; }

mkdir -p "$ROOT/data"/{docker,vhosts,state}
cp "$SRC"/{compose.yaml,apps-module.sh,host-packages.sh} "$ROOT/"
# GitHub makinelerinin bir kısmında 127.0.0.2:443'ü GitHub'ın kendi vekili tutar.
sed -i 's/"443:443\/tcp"/"127.0.0.1:443:443\/tcp"/' "$ROOT/compose.yaml"
grep -q '"127.0.0.1:443:443/tcp"' "$ROOT/compose.yaml" || { echo 'compose.yaml içinde 443 satırı bulunamadı' >&2; exit 1; }
chmod 0700 "$ROOT/data"; chmod 0755 "$WORK"
cat > "$ROOT/.env" <<EOF
PANEL_DISPLAY_NAME=Deneme Paneli
PANEL_CONTAINER_NAME=$NAME
PANEL_SHELL_USER=panelops
PANEL_HOSTNAME=panel.invalid
MAIL_HOSTNAME=mail.panel.invalid
PANEL_DOMAIN_PENDING=1
DNS_PRIMARY_NS=ns1.panel.invalid
DNS_SECONDARY_NS=
DNS_HOSTMASTER_EMAIL=hostmaster@example.com
SERVER_PUBLIC_IP=127.0.0.2
PANEL_OWNER_EMAIL=admin@example.com
STUDIO_PG_USER=studio
STUDIO_PG_PASSWORD=ci-only-pg-password
STUDIO_PG_DATABASE=studio_panel
MYSQL_ADMIN_USER=panel_admin
MYSQL_ADMIN_PASSWORD=ci-only-mysql-password
DATABASE_URL=postgres://studio:ci-only-pg-password@127.0.0.1:5433/studio_panel
SESSION_SECRET=ci-only-session-secret-long-enough-123456
EOF
docker tag "${IMAGE:-clean-panel:test}" "$NAME:local"

start_panel() {
  (cd "$ROOT" && docker compose --env-file .env up -d --no-build) || {
    echo 'Panel açılamadı; dinleyenler ve 443 kullanan bağlantılar:' >&2
    ss -Hltnp >&2; ss -Hatnp '( sport = :443 )' >&2; exit 1
  }
  until_ok 300 px curl -fsS http://127.0.0.1:3001/api/health || { docker logs --tail 60 "$NAME"; exit 1; }
}
