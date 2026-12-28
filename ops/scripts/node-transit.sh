#!/usr/bin/env bash
# ops/scripts/node-transit.sh <put|remove> <sunucu no>
#
# Nginx'in uzak sunucuya bağlanırken kullandığı istemci sertifikası. Uzak sunucu
# yalnız bu sertifikayı taşıyan bağlantıyı kabul eder. Dosyaları yalnız root okur
# (Nginx ana süreci); panel kullanıcısı geri okuyamaz.
#   put: stdin'den ###ca###, ###cert###, ###key### başlıklı PEM bölümleri
set -euo pipefail
umask 077

fail() { echo "HATA: $*" >&2; exit 1; }
[ "$#" -eq 2 ] || fail "Kullanım: $0 <put|remove> <sunucu no>"
[[ "$2" =~ ^[1-9][0-9]{0,8}$ ]] || fail "Geçersiz sunucu numarası."
[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir."
DIR="/etc/nginx/conf.d/.node-$2"

case "$1" in
  remove)
    # Hâlâ kullanan bir site varsa Nginx bir sonraki yenilemede açılmazdı.
    if grep -qsF "$DIR/" /etc/nginx/conf.d/*.conf; then fail "Sertifika hâlâ yayındaki bir sitede kullanılıyor."; fi
    rm -rf "$DIR"
    ;;
  put)
    WORK="$(mktemp -d /etc/nginx/conf.d/.node-new.XXXXXX)"
    trap 'rm -rf "$WORK"' EXIT
    awk -v dir="$WORK" '
      /^###ca###$/ { out = dir "/ca.crt"; next }
      /^###cert###$/ { out = dir "/client.crt"; next }
      /^###key###$/ { out = dir "/client.key"; next }
      /^###/ { out = "" }
      out != "" { print > out }
    '
    openssl x509 -in "$WORK/ca.crt" -noout 2>/dev/null || fail "CA sertifikası okunamadı."
    openssl verify -CAfile "$WORK/ca.crt" "$WORK/client.crt" >/dev/null 2>&1 || fail "İstemci sertifikası bu CA'ya ait değil."
    [ "$(openssl pkey -in "$WORK/client.key" -passin pass: -pubout 2>/dev/null)" = "$(openssl x509 -in "$WORK/client.crt" -noout -pubkey)" ] \
      || fail "Anahtar sertifikayla eşleşmiyor."
    mkdir -p "$DIR"
    for file in ca.crt client.crt client.key; do mv -f "$WORK/$file" "$DIR/$file"; done
    ;;
  *) fail "Bilinmeyen komut: $1" ;;
esac
