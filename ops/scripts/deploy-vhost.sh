#!/usr/bin/env bash
# ops/scripts/deploy-vhost.sh <domain>
#
# Gerçek nginx bu container'da DEĞİL, ayrı bir Docker container'ında
# (`proxy-server`, nginx:alpine) çalışıyor — `docker ps` ile doğrulandı.
# `/etc/nginx/conf.d` iki container arasında bind-mount ile paylaşılıyor,
# bu yüzden dosyayı buraya kopyalamak yeterli; ama nginx'in bunu fark etmesi
# için o container İÇİNDE `nginx -s reload` çalıştırılmalı — bu container'daki
# `nginx` binary'si (varsa) proxy-server'ı etkilemez. Docker daemon'a erişim
# CLAUDE.md'nin varsayılan izolasyon kuralına istisna olarak kullanıcının
# açık onayıyla açıldı (bkz. Oturum notu, MEMORY.md 2026-08-27).
#
# guard.json'daki "Nginx vhost oluşturma/düzenleme" onay gerektiren işlemler
# listesindedir — BU YÜZDEN apps/api bu script'i SADECE sudoers'ta bu tek
# script'e (ve domain adı argümanına) tanımlanmış dar kapsamlı, şifresiz bir
# kural üzerinden çağırır (bkz. apps/api/src/routes/domains.ts
# `applyNginxConfig`, PROD-DEPLOYMENT.md). Script'in kendi domain-adı
# doğrulaması bu otomasyonun güvenlik sınırıdır — sudoers kuralı BAŞKA
# hiçbir komuta izin vermemelidir.
set -euo pipefail

fail() { echo "HATA: $*" >&2; exit 1; }

[ "$#" -eq 1 ] || fail "Kullanım: $0 <domain>"
DOMAIN="$1"

# Aynı hostname doğrulaması apps/api/src/lib/domain.ts ile birebir —
# path-traversal veya kabuk enjeksiyonuna izin vermez.
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] \
  || fail "Geçersiz domain adı: $DOMAIN"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/root-lib.sh"
SRC_CONF="$PROJECT_ROOT/ops/generated/${DOMAIN}.conf"
DEST_CONF="/etc/nginx/conf.d/${DOMAIN}.conf"
SRC_HTPASSWD="$PROJECT_ROOT/ops/generated/${DOMAIN}.htpasswd"
DEST_HTPASSWD="/etc/nginx/conf.d/.htpasswd-${DOMAIN}"

# Yayin durdurulmussa (bkz. pause-vhost.sh) bu script durdurma sayfasinin
# uzerine yazip siteyi sessizce yeniden yayina almasin.
[ ! -e "${DEST_CONF}.paused" ] || fail "$DOMAIN yayini durdurulmus; once panelden 'Yayini devam ettir' deyin."

panel_has "$SRC_CONF" || fail "Üretilmiş config bulunamadı: $SRC_CONF (önce POST /api/domains/:id/nginx-config çağrılmalı)"

echo "» $SRC_CONF -> $DEST_CONF kopyalanıyor (önce .bak yedeği alınıyor)..."
HAD_CONF=0
if [ -f "$DEST_CONF" ]; then
  cp "$DEST_CONF" "${DEST_CONF}.bak.$(date +%s)"
  HAD_CONF=1
fi
NEW_CONF="$(mktemp)"
HTPASSWD_BAK="$(mktemp)"
HAD_HTPASSWD=0
trap 'rm -f "$NEW_CONF" "$HTPASSWD_BAK"' EXIT
if [ -f "$DEST_HTPASSWD" ]; then
  cp -p "$DEST_HTPASSWD" "$HTPASSWD_BAK"
  HAD_HTPASSWD=1
fi
panel_read "$SRC_CONF" > "$NEW_CONF"
cat "$NEW_CONF" > "$DEST_CONF"
chmod 0644 "$DEST_CONF"
if panel_has "$SRC_HTPASSWD"; then
  panel_read "$SRC_HTPASSWD" > "$DEST_HTPASSWD"
  chown 0:101 "$DEST_HTPASSWD"
  chmod 0640 "$DEST_HTPASSWD"
else
  rm -f "$DEST_HTPASSWD"
fi

# Yeni ayar reddedilirse veya devreye alınamazsa dosyalar eski hâline döner;
# panel "uygulanamadı" derken Nginx'te yeni ayar kalmaz.
restore_previous() {
  local last_bak
  last_bak="$(ls -t "${DEST_CONF}".bak.* 2>/dev/null | head -1 || true)"
  if [ "$HAD_CONF" -eq 1 ] && [ -n "$last_bak" ]; then
    cp "$last_bak" "$DEST_CONF"
  else
    rm -f "$DEST_CONF"
  fi
  if [ "$HAD_HTPASSWD" -eq 1 ]; then
    cp -p "$HTPASSWD_BAK" "$DEST_HTPASSWD"
  else
    rm -f "$DEST_HTPASSWD"
  fi
}

echo "» proxy-server container'ında nginx -t doğrulanıyor..."
if ! docker exec proxy-server nginx -t 2>&1; then
  echo "✗ nginx -t BAŞARISIZ — $DEST_CONF geri alınıyor, reload YAPILMIYOR." >&2
  restore_previous
  exit 1
fi

echo "» proxy-server container'ında nginx -s reload..."
if ! "$SCRIPT_DIR/nginx-reload.sh"; then
  echo "✗ Nginx yeniden yüklenemedi — $DEST_CONF geri alınıyor." >&2
  restore_previous
  "$SCRIPT_DIR/nginx-reload.sh" || true
  exit 1
fi

echo "✓ $DOMAIN için vhost proxy-server'da devreye alındı."
