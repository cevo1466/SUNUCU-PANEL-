#!/usr/bin/env bash
set -euo pipefail
# Studio Panel — Uzak Düğüm Agent Kurulum Betiği
# /etc/studio-panel-agent/{ca.crt,agent.crt,agent.key,agent.env} dosyaları
# hazır olduğunda rootless sp-apps kullanıcısı altında systemd servisi olarak
# studio-panel-node-agent'ı kurar ve başlatır.

if [ "$(id -u)" -ne 0 ]; then
  echo "Hata: root olarak çalıştırın." >&2
  exit 1
fi

CONF_DIR="${STUDIO_AGENT_CONF_DIR:-/etc/studio-panel-agent}"
APP_DIR="${STUDIO_AGENT_APP_DIR:-/opt/studio-panel}"
AGENT_USER="${STUDIO_AGENT_USER:-sp-apps}"

for req in ca.crt agent.crt agent.key agent.env; do
  if [ ! -f "$CONF_DIR/$req" ]; then
    echo "Hata: $CONF_DIR/$req bulunamadı. Önce paneldeki kurulum betiğini çalıştırın." >&2
    exit 1
  fi
done

if ! id "$AGENT_USER" >/dev/null 2>&1; then
  useradd --system --create-home --shell /usr/sbin/nologin "$AGENT_USER"
fi

chown -R "$AGENT_USER:$AGENT_USER" "$CONF_DIR"
chmod 700 "$CONF_DIR"
chmod 600 "$CONF_DIR/ca.crt" "$CONF_DIR/agent.crt" "$CONF_DIR/agent.key" "$CONF_DIR/agent.env"

AGENT_UID="$(id -u "$AGENT_USER")"
mkdir -p "/var/lib/studio-panel-agent/work" "/var/lib/studio-panel-agent/sockets"
chown -R "$AGENT_USER:$AGENT_USER" /var/lib/studio-panel-agent
chmod 750 /var/lib/studio-panel-agent /var/lib/studio-panel-agent/work /var/lib/studio-panel-agent/sockets

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "Hata: node ikili dosyası bulunamadı (Node.js 20+ gerekli)." >&2
  exit 1
fi

cat > /etc/systemd/system/studio-panel-node-agent.service <<EOF
[Unit]
Description=Studio Panel Remote Node Agent (mTLS)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${AGENT_USER}
Group=${AGENT_USER}
EnvironmentFile=${CONF_DIR}/agent.env
Environment=AGENT_DOCKER_SOCKET=/run/user/${AGENT_UID}/docker.sock
Environment=AGENT_WORK_DIR=/var/lib/studio-panel-agent/work
Environment=AGENT_RELAY_DIR=/var/lib/studio-panel-agent/sockets
ExecStart=${NODE_BIN} ${APP_DIR}/apps/api/dist/agent/main.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=read-only
ReadWritePaths=/var/lib/studio-panel-agent /run/user/${AGENT_UID}

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now studio-panel-node-agent.service
systemctl is-active --quiet studio-panel-node-agent.service
echo "✓ studio-panel-node-agent çalışıyor."
