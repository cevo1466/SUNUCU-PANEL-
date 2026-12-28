#!/usr/bin/env bash
# Müşteriye ayrı uygulama ortamı: hesabın kendi Linux kullanıcısı, kendi
# rootless Docker'ı ve kendi uygulama servisi. Varsayılan kapalıdır.
#
#   apps-accounts.sh enable <hesap no>   ortamı kurar ve açar (tekrar çalıştırılabilir)
#   apps-accounts.sh disable <hesap no>  boş ortamı kapatır; dosyaları silinmez
#   apps-accounts.sh refresh             servisleri yeni sürümün koduna geçirir (update.sh çağırır)
#   apps-accounts.sh status              ortamları yazar
#
# Hesap no panelde Uygulamalarım > Çalışma ortamları bölümünde yazar. Var olan
# uygulamalar taşınmaz: yönetici panelden tek tek taşır ve geri alabilir.
# Sunucuda root ile çalışır; paneli, siteleri ve ortak uygulamaları durdurmaz.
set -Eeuo pipefail

# shellcheck source=apps-module.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/apps-module.sh"
LIMITS=studio-panel-apps-limits

usage() { err 'Kullanım: apps-accounts.sh enable <hesap no> | disable <hesap no> | refresh | status'; }
accounts() { find /var/lib -maxdepth 1 -type d -name 'sp-apps-h*' -printf '%f\n' | sed -n 's/^sp-apps-h\([1-9][0-9]*\)$/\1/p' | sort -n; }

select_account() { # select_account <hesap no>: apps-module.sh işlevleri bu hesabın kullanıcısıyla çalışır
  account="$1"
  APPS_USER="sp-apps-h$account"
  APPS_HOME="/var/lib/$APPS_USER"
  APPS_UID=$(id -u "$APPS_USER" 2>/dev/null || true)
  APPS_GID=$(id -g "$APPS_USER" 2>/dev/null || true)
  agent="$container-apps-h$account"
  state="$ROOT/data/state/apps/h$account"
  sockets="$ROOT/data/vhosts/_apps/h$account"
}

# Numara aralığı kullanıcının numarasından türer; iki hesabın konteynerleri
# sunucuda aynı numarayı hiç taşımaz.
create_account_user() {
  if [[ -z "$APPS_UID" ]]; then
    for APPS_UID in {64100..64199}; do
      if ! getent passwd "$APPS_UID" >/dev/null && ! getent group "$APPS_UID" >/dev/null; then break; fi
    done
    ! getent passwd "$APPS_UID" >/dev/null || err 'Boş kullanıcı numarası kalmadı (en çok 99 ayrı ortam).'
    groupadd -g "$APPS_UID" "$APPS_USER"
    useradd -u "$APPS_UID" -g "$APPS_UID" -M -d "$APPS_HOME" -s /usr/sbin/nologin "$APPS_USER"
  fi
  APPS_SUBID=$((700000000 + (APPS_UID - 64099) * 65536))
  create_user
}

# compose.yaml'daki app-agent ile aynı sınırlar; klasörleri ve port aralığı
# (hesap başına 80, 20000-27999 içinde) bu hesabındır.
run_agent() { # run_agent <ad> [docker run seçenekleri]
  local name="$1"; shift
  docker run -d --name "$name" --entrypoint node --user "$APPS_UID:$APPS_GID" --network host --read-only \
    --cap-drop ALL --security-opt no-new-privileges:true --memory 512m --pids-limit 200 --init \
    --log-opt max-size=5m --log-opt max-file=2 --tmpfs /tmp:size=64m \
    -e AGENT_PORTS="$((20000 + (APPS_UID - 64100) * 80)) 80" \
    -v "$APPS_HOME/run:/run/apps-docker" -v "$state:/var/lib/apps" -v "$sockets:/var/lib/apps-sockets" -v "$APPS_HOME/agent:/work" \
    "$@" "$container:local" /opt/panel-template/apps/api/dist/agent/main.js >/dev/null
}
agent_api() { docker exec -u "$PANEL_GID" "$container" curl -fsS -m 10 --unix-socket "/var/lib/panel-state/apps/h$account/agent.sock" "http://agent/v1/$1"; }
start_account_agent() {
  docker rm -f "$agent" >/dev/null 2>&1 || true
  run_agent "$agent" --restart unless-stopped
  wait_for 60 agent_api info || { docker logs --tail 30 "$agent" >&2; err "Uygulama servisi yanıt vermiyor ($account)."; }
}

install_limits() {
  install -d -m 0755 "$ROOT/data/state/apps-accounts"
  install -d -m 0750 -o "$PANEL_GID" -g "$PANEL_GID" "$ROOT/data/state/apps-accounts/wanted"
  command -v python3 >/dev/null || { echo 'UYARI: python3 yok; ayrı ortamların diski yalnız ölçülecek.' >&2; return 0; }
  cat > "/etc/systemd/system/$LIMITS.service" <<EOF
[Unit]
Description=Studio Panel ayri uygulama ortamlarinin disk siniri

[Service]
Type=oneshot
ExecStart=/usr/bin/env python3 -IB $ROOT/ops/scripts/apps-quota.py $ROOT
PrivateTmp=yes
EOF
  cat > "/etc/systemd/system/$LIMITS.timer" <<EOF
[Unit]
Description=Studio Panel ayri uygulama ortamlarinin disk siniri

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now "$LIMITS.timer" >/dev/null 2>&1
  systemctl start "$LIMITS.service" || err "Disk sınırı konamadı: journalctl -u $LIMITS"
}

enable_account() {
  local known
  grep -q '^COMPOSE_PROFILES=apps$' "$ROOT/.env" || err 'Önce Uygulamalar modülünü açın: sudo bash apps-module.sh enable'
  known=$(docker exec -u "$PANEL_GID" -w /var/www/vhosts/studio-panel "$container" sh -c \
    'set -a; . ./.env.loopkit; psql "$DATABASE_URL" -Atqc "SELECT username FROM users WHERE id = $1 AND role IN ('"'customer', 'reseller'"')"' sh "$account") \
    || err 'Panel veritabanı okunamadı.'
  [[ -n "$known" ]] || err "$account numaralı müşteri yok. Numara panelde Uygulamalarım sayfasında yazar."
  [[ -n "$APPS_UID" ]] || require_resources
  say "$known hesabı için ayrı kullanıcı hazırlanıyor"
  install_packages
  create_account_user
  # Sınır, Docker daha ilk dosyasını yazmadan konur.
  install_limits
  limit_user
  say 'Hesabın Docker ortamı açılıyor'
  if as_apps docker info >/dev/null 2>&1; then echo 'Zaten çalışıyor; uygulamalar durdurulmadı.'; else start_engine; fi
  say 'Hesabın uygulama servisi açılıyor'
  install -d -m 2750 -o "$APPS_UID" -g "$NGINX_GID" "$sockets"
  install -d -m 2750 -o "$APPS_UID" -g "$PANEL_GID" "$state"
  start_account_agent
  say "$known hesabının ayrı ortamı açık. Bu hesabın yeni uygulamaları burada kurulur; var olanları panelden taşıyın."
}

disable_account() {
  [[ -n "$APPS_UID" ]] || err "$account numaralı hesabın ayrı ortamı yok."
  if [[ -s "$APPS_HOME/agent/apps.json" && "$(tr -d '[:space:]' < "$APPS_HOME/agent/apps.json")" != '{}' ]]; then
    err 'Ortamda uygulama var. Önce panelden uygulamaları ortak ortama taşıyın veya silin.'
  fi
  docker rm -f "$agent" >/dev/null 2>&1 || true
  loginctl disable-linger "$APPS_USER" 2>/dev/null || true
  systemctl stop "user@$APPS_UID.service" 2>/dev/null || true
  rm -f "$state/agent.sock"
  say "Ayrı ortam kapatıldı. Dosyaları duruyor: $APPS_HOME"
}

# Güncellemeden sonra çağrılır. Uygulamalar durmaz: servis yenilenirken
# Nginx'in kapılarını geçici bir kopya açık tutar (update.sh update_agent ile aynı).
code_of() { docker run --rm --entrypoint sh "$1" -c 'node -v; sha256sum < /opt/panel-template/apps/api/dist/agent/bundle.mjs'; }
refresh() {
  local new bridge failed=0 _
  new=$(code_of "$container:local")
  for account in $(accounts); do
    select_account "$account"
    docker inspect "$agent" >/dev/null 2>&1 || continue
    [[ "$(code_of "$(docker inspect -f '{{.Image}}' "$agent")")" != "$new" ]] || continue
    say "$account numaralı hesabın uygulama servisi yenileniyor; uygulamaları açık"
    for _ in {1..240}; do [[ "$(agent_api info 2>/dev/null)" == *'"busy":true'* ]] || break; sleep 5; done
    bridge="$agent-gecis"
    docker rm -f "$bridge" >/dev/null 2>&1 || true
    run_agent "$bridge" -e AGENT_RELAY_ONLY=1 || { failed=1; continue; }
    for _ in {1..60}; do [[ "$(docker logs "$bridge" 2>&1)" != *'kapılar açık'* ]] || break; sleep 0.5; done
    (start_account_agent) || failed=1
    docker stop -t 15 "$bridge" >/dev/null 2>&1 || true
    docker rm -f "$bridge" >/dev/null 2>&1 || true
  done
  return "$failed"
}

account_status() {
  local found=0
  for account in $(accounts); do
    found=1
    select_account "$account"
    printf '%s: Docker %s, servis %s\n' "$account" \
      "$(as_apps docker info >/dev/null 2>&1 && echo çalışıyor || echo kapalı)" "$(docker inspect -f '{{.State.Status}}' "$agent" 2>/dev/null || echo yok)"
  done
  (( found )) || echo 'Ayrı ortamı olan hesap yok.'
}

command="${1:-}"
case "$command $#" in
  'enable 2'|'disable 2') [[ "$2" =~ ^[1-9][0-9]{0,7}$ ]] || usage ;;
  'refresh 1'|'status 1') ;;
  *) usage ;;
esac
require_panel
case "$command" in
  enable) select_account "$2"; enable_account ;;
  disable) select_account "$2"; disable_account ;;
  refresh) refresh ;;
  status) account_status ;;
esac
