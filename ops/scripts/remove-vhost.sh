#!/usr/bin/env bash
# ops/scripts/remove-vhost.sh <domain>
#
# deploy-vhost.sh'in tersi: domain silinirken /etc/nginx/conf.d/<domain>.conf
# (ve varsa .bak.* yedekleri) kaldırır. Olmadan domain silme, canlı nginx'te
# yetim bir server bloğu bırakıyordu (bkz. apps/api/src/routes/domains.ts
# DELETE /api/domains/:id). Gerçek nginx `proxy-server` container'ında
# çalıştığı için (bkz. deploy-vhost.sh notu) silme sonrası orada da reload
# tetiklenir. Domainin webmail HTTPS ayarı ve BIND bölgesi de kaldırılır.
set -euo pipefail

fail() { echo "HATA: $*" >&2; exit 1; }

[ "$#" -eq 1 ] || fail "Kullanım: $0 <domain>"
DOMAIN="$1"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] \
  || fail "Geçersiz domain adı: $DOMAIN"

rm -f "/etc/nginx/conf.d/${DOMAIN}.conf" "/etc/nginx/conf.d/${DOMAIN}.conf".bak.* "/etc/nginx/conf.d/${DOMAIN}.conf.paused" \
  "/etc/nginx/conf.d/webmail-ssl.${DOMAIN}.conf" "/etc/nginx/conf.d/.htpasswd-${DOMAIN}"

# DNS: bölge kalırsa sunucu silinen domain için yanıt vermeyi sürdürür.
NAMED_CONF_LOCAL=/etc/bind/named.conf.local
if grep -qsF "zone \"${DOMAIN}\" {" "$NAMED_CONF_LOCAL"; then
  sed -i "/^zone \"${DOMAIN//./\\.}\" {\$/,/^};\$/d" "$NAMED_CONF_LOCAL"
  rm -f "/etc/bind/zones/${DOMAIN}.zone" "/etc/bind/zones/${DOMAIN}.zone".bak.*
  # DNSSEC anahtarları kalır: alan adı geri eklenirse üst bölgedeki DS geçerliliğini korur.
  rm -f "/etc/bind/signed/${DOMAIN}.zone"*
  # BIND kapalıysa bir sonraki açılışında bölge zaten okunmaz.
  rndc reconfig || echo "UYARI: BIND yenilenemedi" >&2
  "$SCRIPT_DIR/zone-ctl.py" sync || echo "UYARI: ikincil DNS listesi yenilenemedi" >&2
fi

"$SCRIPT_DIR/waf-ctl.py" forget "$DOMAIN" >/dev/null || echo "UYARI: WAF ayarı kaldırılamadı" >&2
"$SCRIPT_DIR/access-ctl.py" forget "$DOMAIN" >/dev/null || echo "UYARI: erişim kuralı kaldırılamadı" >&2
"$SCRIPT_DIR/nginx-reload.sh"
# Aynı adı sonradan ekleyen başka bir müşteri eski ziyaretçi kaydını görmesin.
docker exec proxy-server sh -c 'rm -f "/var/log/nginx/$1.access.log"* "/var/log/nginx/$1.error.log"*' sh "$DOMAIN"
echo "✓ /etc/nginx/conf.d/${DOMAIN}.conf, webmail ayarı ve DNS bölgesi kaldırıldı (varsa), proxy-server reload edildi."
