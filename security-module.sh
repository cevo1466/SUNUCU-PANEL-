#!/usr/bin/env bash
# Güvenlik Merkezi'nin sunucu tarafı: güvenlik duvarı, Fail2ban ve SSH bilgisi.
#
#   security-module.sh enable [--fail2ban]  servisi kurar ve açar
#   security-module.sh disable              kuralları ve servisi kaldırır; ayarlar kalır
#   security-module.sh refresh              kuruluysa yeni sürümün koduna geçirir
#   security-module.sh terminal on|off      web terminalini açar veya kapatır (kapalı gelir)
#   security-module.sh status               durumu yazar
#
# Sunucuda (konteynerin dışında) root ile çalışır ve tekrar çalıştırılabilir.
# Açılması hiçbir portu kapatmaz: güvenlik duvarı panelden ayrıca açılır.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
# Kod buradan çalışır: güncelleme geri alınıp kaynak eski sürüme dönse de
# bekleyen kural değişikliğini geri alacak zamanlayıcı kodunu bulur.
LIB=/usr/local/lib/studio-panel-guard
UNIT=studio-panel-guard
UNIT_FILE="/etc/systemd/system/$UNIT.service"

err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
say() { printf '\n» %s\n' "$*"; }
guard() { STUDIO_GUARD_PANEL_STATE="$ROOT/data/state" python3 -IB "$LIB/guard/run.py" "$@"; }
installed() { [[ -f "$UNIT_FILE" ]]; }

command="${1:-}" option="${2:-}"
[[ "$command $option" =~ ^(enable\ (--fail2ban)?|disable\ |refresh\ |status\ |terminal\ (on|off))$ ]] \
  || err 'Kullanım: security-module.sh enable [--fail2ban] | disable | refresh | terminal on|off | status'
[[ $EUID -eq 0 ]] || err "root ile çalıştırın: sudo bash security-module.sh $command"
[[ -f "$ROOT/.env" ]] || err 'Kurulu panel bulunamadı.'

copy_code() {
  rm -rf "$LIB.new"
  install -d -m 0755 "$LIB.new"
  cp -r "$ROOT/guard" "$ROOT/host-packages.sh" "$LIB.new/"
  find "$LIB.new" -name __pycache__ -type d -prune -exec rm -rf {} +
  chown -R root:root "$LIB.new"
  chmod -R u=rwX,go=rX "$LIB.new"
  rm -rf "$LIB"
  mv "$LIB.new" "$LIB"
}

write_unit() {
  cat > "$UNIT_FILE" <<EOF
[Unit]
Description=Studio Panel guvenlik servisi (guvenlik duvari, Fail2ban, SSH bilgisi)
# Bu servisler acilista kendi kurallarini yukler; panelinki onlardan sonra gelir.
After=local-fs.target nftables.service ufw.service firewalld.service
# Kayitli engeller, yayinlanan portlar acilmadan yerine konur.
Before=docker.service

[Service]
Type=notify
Environment=STUDIO_GUARD_PANEL_STATE=$ROOT/data/state
ExecStart=/usr/bin/python3 -IB $LIB/guard/run.py serve
Restart=always
RestartSec=5
TimeoutStartSec=30
UMask=0077
PrivateTmp=yes
LockPersonality=yes
RestrictRealtime=yes

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
}

case "$command" in
  enable)
    [[ -d /run/systemd/system ]] || err 'Bu modül systemd gerektirir.'
    # shellcheck disable=SC1091
    source "$ROOT/host-packages.sh"
    detect_host_os || exit 1
    if ! command -v nft >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
      say 'Gerekli paketler kuruluyor'
      install_security_package nftables
    fi
    say 'Güvenlik servisi kuruluyor'
    copy_code
    write_unit
    systemctl enable --quiet "$UNIT"
    systemctl restart "$UNIT" || err "Servis açılmadı. Günlük: journalctl -u $UNIT"
    if [[ -n "$option" ]]; then
      say 'Fail2ban kuruluyor'
      guard fail2ban || err 'Fail2ban açılamadı; Güvenlik Merkezi onsuz çalışıyor.'
    fi
    say 'Güvenlik Merkezi açık. Güvenlik duvarı kapalı durur; panelden açılır.'
    ;;
  refresh)
    installed || exit 0
    if ! diff -rq -x __pycache__ "$ROOT/guard" "$LIB/guard" >/dev/null 2>&1 || ! cmp -s "$ROOT/host-packages.sh" "$LIB/host-packages.sh"; then
      say 'Güvenlik servisi yeni sürüme geçiyor; kurallar yerinde kalıyor'
      copy_code
      write_unit
      systemctl restart "$UNIT"
    fi
    ;;
  disable)
    installed || { say 'Güvenlik servisi kurulu değil.'; exit 0; }
    systemctl disable --now --quiet "$UNIT"
    guard off
    rm -f "$UNIT_FILE" "$ROOT/data/state/guard/guard.sock"
    systemctl daemon-reload
    rm -rf "$LIB"
    say 'Kaldırıldı. Ayarlar /var/lib/studio-panel-guard altında duruyor.'
    ;;
  terminal)
    installed || err 'Önce güvenlik servisini açın: sudo bash security-module.sh enable'
    guard "terminal-$option"
    if [[ "$option" == on ]]; then
      say 'Web terminali açık. Panelde Sunucu > Web terminali sayfasından, parola ve iki adımlı doğrulama koduyla kullanılır.'
    else
      say 'Web terminali kapalı; açık oturum varsa birkaç saniyede kapanır.'
    fi
    ;;
  status)
    if installed; then systemctl is-active "$UNIT" || true; guard status; else echo 'kurulu değil'; fi
    ;;
esac
