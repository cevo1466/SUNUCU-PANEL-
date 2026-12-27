#!/usr/bin/env bash
# ops/scripts/cloudflare-edge.sh on | off | status | apply
#
# Panel adresi Cloudflare arkasındayken ziyaretçinin gerçek adresini tanır.
# Yoksa bütün girişler Cloudflare'in adresiyle görünür: giriş sınırı ortaklaşır,
# işlem geçmişindeki adresler işe yaramaz.
#
# Cloudflare'in adres aralığına güvenmek YETMEZ: aynı aralıktan başka bir
# Cloudflare müşterisi de sunucuya istediği CF-Connecting-IP ile bağlanabilir.
# Bu yüzden adres yalnız, sizin alanınızın eklediği gizli başlık doğruysa kabul
# edilir. Kurulum: docs/CLOUDFLARE.md
set -euo pipefail
umask 077

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."

SECRET_FILE=/var/lib/panel-state/cloudflare-edge
CONF_DIR=/etc/nginx/conf.d
MAP="$CONF_DIR/00-panel-edge.conf"
FILES=()
for file in "$CONF_DIR/studio-panel.conf" "$CONF_DIR/studio-panel-ssl.conf"; do
  if [ -f "$file" ]; then FILES+=("$file"); fi
done
[ "${#FILES[@]}" -gt 0 ] || fail "Panelin Nginx ayarı bulunamadı."

backup="$(mktemp -d)"
trap 'rm -rf "${backup:?}"' EXIT
cp -p "${FILES[@]}" "$backup/"
had_map=0
if [ -f "$MAP" ]; then cp -p "$MAP" "$backup/"; had_map=1; fi

commit() {
  if docker exec proxy-server nginx -t >/dev/null 2>&1; then
    "$(dirname "$(readlink -f "$0")")/nginx-reload.sh"
    return
  fi
  docker exec proxy-server nginx -t 2>&1 | tail -3 >&2 || true
  local file
  for file in "${FILES[@]}"; do cp -p "$backup/${file##*/}" "$file"; done
  if [ "$had_map" = 1 ]; then cp -p "$backup/${MAP##*/}" "$MAP"; else rm -f "$MAP"; fi
  fail "Nginx doğrulaması başarısız; eski ayara dönüldü."
}

apply() {
  local secret="$1"
  [[ "$secret" =~ ^[0-9a-f]{32}$ ]] || fail "Gizli başlık değeri bozuk: $SECRET_FILE"
  if [ -f "$MAP" ]; then chmod 0600 "$MAP"; fi
  cat > "$MAP" <<CONF
# ops/scripts/cloudflare-edge.sh üretir. Gizli değer içerir (0600).
map \$http_x_studio_edge \$panel_client_ip {
    default \$remote_addr;
    "$secret" \$http_cf_connecting_ip;
}
CONF
  # Gizli başlık panele iletilmez; uygulama günlüğüne düşemez.
  sed -i -E 's|^([[:space:]]*proxy_set_header X-Real-IP[[:space:]]+)\$remote_addr;|\1$panel_client_ip; proxy_set_header X-Studio-Edge "";|' "${FILES[@]}"
  commit
}

case "${1:-}" in
  on)
    if [ -f "$SECRET_FILE" ]; then secret="$(cat "$SECRET_FILE")"; else secret="$(openssl rand -hex 16)"; fi
    apply "$secret"
    echo "$secret" > "$SECRET_FILE"
    echo "✓ Açık. Cloudflare'de panel adresi için şu istek başlığını ekleyin:"
    echo "  X-Studio-Edge: $secret"
    ;;
  apply) if [ -f "$SECRET_FILE" ]; then apply "$(cat "$SECRET_FILE")"; fi ;;
  off)
    sed -i -E 's|\$panel_client_ip; proxy_set_header X-Studio-Edge "";|$remote_addr;|' "${FILES[@]}"
    rm -f "$MAP"
    commit
    rm -f "$SECRET_FILE"
    echo "✓ Kapalı. Cloudflare'deki başlık kuralını da silin."
    ;;
  status) if [ -f "$SECRET_FILE" ] && [ -f "$MAP" ]; then echo açık; else echo kapalı; fi ;;
  *) echo "Kullanım: $0 on|off|status|apply" >&2; exit 2 ;;
esac
