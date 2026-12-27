#!/usr/bin/env bash
# ops/scripts/ssl-backup.sh <export|restore> <domain>
#
# Bir domainin sertifikalarını yedeğe verir ve yedekten geri kurar.
#   export   stdout: ###<küme>.<parça>### başlıklı PEM bölümleri
#   restore  stdin : aynı bölümler; stdout'un son satırı SSL_RESULT ...
#
# Kümeler: custom (panelden yüklenen), live (Let's Encrypt), webmail (webmail.<domain>).
#
# Girdi PANELDEN gelir ve root bu dosyaları kullanır: bu yüzden arşiv açılmaz,
# yalnız bilinen adlı PEM bölümleri okunur ve certbot'un yenileme ayarı (içinde
# root olarak çalışan komut taşıyabilir) yedekten ALINMAZ, burada yazılır.
# Vhost'a dokunmaz; HTTPS bloğunu panel kendi şablonundan yayınlar.
set -euo pipefail
umask 077

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$#" -eq 2 ] || fail "Kullanım: $0 <export|restore> <domain>"
CMD="$1"; DOMAIN="$2"
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] \
  || fail "Geçersiz domain adı: $DOMAIN"
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LE=/etc/letsencrypt
CUSTOM_DIR="$LE/custom/$DOMAIN"

emit() { # <küme.parça> <dosya>
  [ -f "$2" ] || return 0
  printf '###%s###\n' "$1"; cat -- "$2"; printf '\n'
}

if [ "$CMD" = export ]; then
  emit custom.fullchain "$CUSTOM_DIR/fullchain.pem"
  emit custom.privkey "$CUSTOM_DIR/privkey.pem"
  emit custom.pending-key "$CUSTOM_DIR/pending.key"
  emit custom.pending-csr "$CUSTOM_DIR/pending.csr"
  emit live.fullchain "$LE/live/$DOMAIN/fullchain.pem"
  emit live.privkey "$LE/live/$DOMAIN/privkey.pem"
  emit webmail.fullchain "$LE/live/webmail.$DOMAIN/fullchain.pem"
  emit webmail.privkey "$LE/live/webmail.$DOMAIN/privkey.pem"
  exit 0
fi
[ "$CMD" = restore ] || fail "Bilinmeyen komut: $CMD"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
awk -v dir="$WORK" '
  /^###(custom|live|webmail)\.(fullchain|privkey)###$/ || /^###custom\.pending-(key|csr)###$/ {
    out = dir "/" substr($0, 4, length($0) - 6); next
  }
  /^###/ { out = "" }
  out != "" { print > out }
'

expiry() { openssl x509 -enddate -noout -dateopt iso_8601 -in "$1" 2>/dev/null | cut -d= -f2 | tr ' ' 'T'; }
public_key() { openssl pkey -in "$1" -passin pass: -pubout 2>/dev/null; }

# Bölümü denetler ve $WORK/<küme>/ altına certbot'un dosya adlarıyla yazar.
prepare() { # <küme> <ad>
  local from="$WORK/$1" to="$WORK/$1.d"
  [ -s "$from.fullchain" ] && [ -s "$from.privkey" ] || return 1
  mkdir -p "$to"
  awk '/-----BEGIN CERTIFICATE-----/{p=1} p{print} /-----END CERTIFICATE-----/{p=0}' "$from.fullchain" > "$to/fullchain.pem"
  awk '/-----BEGIN CERTIFICATE-----/{n++} n==1' "$to/fullchain.pem" > "$to/cert.pem"
  awk '/-----BEGIN CERTIFICATE-----/{n++} n>=2' "$to/fullchain.pem" > "$to/chain.pem"
  awk '/-----BEGIN [A-Z ]*PRIVATE KEY-----/{p=1} p{print} /-----END [A-Z ]*PRIVATE KEY-----/{p=0}' "$from.privkey" > "$to/privkey.pem"
  if ! openssl x509 -in "$to/cert.pem" -noout -checkend 0 >/dev/null 2>&1; then
    echo "» $2: yedekteki sertifikanın süresi dolmuş veya sertifika okunamıyor; atlandı."; return 1
  fi
  openssl x509 -in "$to/cert.pem" -noout -checkhost "$2" 2>/dev/null | grep -q 'does match' \
    || { echo "» $2: yedekteki sertifika bu adı kapsamıyor; atlandı."; return 1; }
  [ -n "$(public_key "$to/privkey.pem")" ] \
    && [ "$(public_key "$to/privkey.pem")" = "$(openssl x509 -in "$to/cert.pem" -noout -pubkey 2>/dev/null)" ] \
    || { echo "» $2: yedekteki özel anahtar sertifikayla eşleşmiyor; atlandı."; return 1; }
}

# Sunucudaki sertifika en az yedekteki kadar yeniyse o kalır.
is_newer() { # <sunucudaki> <yedekteki>
  local here
  here="$(expiry "$1")"
  [ -n "$here" ] && [[ ! "$here" < "$(expiry "$2")" ]]
}

to_proxy() { # <dizin>
  docker exec proxy-server mkdir -p "$1"
  docker cp -L "$1/fullchain.pem" "proxy-server:$1/fullchain.pem"
  docker cp -L "$1/privkey.pem" "proxy-server:$1/privkey.pem"
}

restore_custom() {
  local f
  for f in key csr; do
    [ -s "$WORK/custom.pending-$f" ] && [ ! -e "$CUSTOM_DIR/pending.$f" ] || continue
    install -d -m 0700 "$LE/custom" "$CUSTOM_DIR"
    cat "$WORK/custom.pending-$f" > "$CUSTOM_DIR/pending.$f"
  done
  prepare custom "$DOMAIN" || return 1
  if ! is_newer "$CUSTOM_DIR/cert.pem" "$WORK/custom.d/cert.pem"; then
    install -d -m 0700 "$LE/custom" "$CUSTOM_DIR"
    for f in cert chain fullchain privkey; do cat "$WORK/custom.d/$f.pem" > "$CUSTOM_DIR/$f.pem"; done
  fi
  to_proxy "$CUSTOM_DIR"
}

# certbot'un kendi düzeni: archive/<ad>/<parça>N.pem ve live/<ad> altındaki bağlar.
restore_lineage() { # <küme> <ad>
  local live="$LE/live/$2" archive="$LE/archive/$2" renewal="$LE/renewal/$2.conf" n f
  prepare "$1" "$2" || return 1
  if ! is_newer "$live/cert.pem" "$WORK/$1.d/cert.pem"; then
    install -d -m 0700 "$LE/live" "$LE/archive"
    install -d -m 0755 "$LE/renewal" "$live" "$archive"
    n="$(find "$archive" -name 'cert*.pem' | sed -nE 's/.*cert([0-9]+)\.pem$/\1/p' | sort -n | tail -n 1)"
    n=$((${n:-0} + 1))
    for f in cert chain fullchain privkey; do
      cat "$WORK/$1.d/$f.pem" > "$archive/$f$n.pem"
      ln -sfn "../../archive/$2/$f$n.pem" "$live/$f.pem"
    done
  fi
  if [ ! -f "$renewal" ]; then
    {
      echo "archive_dir = $archive"
      for f in cert privkey chain fullchain; do echo "$f = $live/$f.pem"; done
      echo '[renewalparams]'
      echo 'authenticator = webroot'
      echo 'webroot_path = /var/www/vhosts/_acme,'
    } > "$renewal"
    chmod 644 "$renewal"
  fi
  to_proxy "$live"
}

CUSTOM='' LIVE='' WEBMAIL=0
if restore_custom; then CUSTOM="$(expiry "$CUSTOM_DIR/cert.pem")"; fi
if restore_lineage live "$DOMAIN"; then LIVE="$(expiry "$LE/live/$DOMAIN/cert.pem")"; fi
if restore_lineage webmail "webmail.$DOMAIN"; then
  if "$SCRIPT_DIR/webmail-ssl.sh" "$DOMAIN" --existing; then WEBMAIL=1; fi
fi
echo "SSL_RESULT domain=$DOMAIN custom=$CUSTOM live=$LIVE webmail=$WEBMAIL"
