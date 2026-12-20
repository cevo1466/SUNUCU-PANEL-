#!/usr/bin/env bash
# Add a real panel/mail domain to a domainless installation without deleting data.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$ROOT/.env"
err() { printf 'HATA: %s\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || err "root gerekli: sudo bash $0"
[[ -r /dev/tty ]] || err "Etkileşimli terminal gerekli."
[[ -f "$ENV_FILE" ]] || err "Önce panel kurulmalı: $ENV_FILE yok."
grep -qx 'PANEL_DOMAIN_PENDING=1' "$ENV_FILE" || err "Bu kurulum alan adı bekleyen modda değil."

ask() {
  local __name="$1" prompt="$2" default="$3" answer
  read -r -p "$prompt [$default]: " answer </dev/tty || err "Giriş iptal edildi."
  printf -v "$__name" '%s' "${answer:-$default}"
}
ask_valid() {
  local __name="$1" prompt="$2" default="$3" validator="$4" message="$5"
  while :; do
    ask "$__name" "$prompt" "$default"
    if "$validator" "${!__name}"; then return 0; fi
    printf 'Geçersiz giriş: %s Tekrar dene.\n' "$message" >&2
  done
}
valid_domain() {
  [[ "$1" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}$ ]] || return 1
  case "${1,,}" in example.com|*.example.com|*.example|*.invalid|*.test|*.localhost) return 1;; esac
}
valid_optional_domain() { [[ -z "$1" ]] || valid_domain "$1"; }

ask_valid mail_domain 'Ana alan adı (panel.<alan-adı> açılacak)' '' valid_domain 'Sahip olduğun gerçek ana alan adını gir.'
panel_host="panel.$mail_domain"
printf 'Panel adresi: %s; posta adresi: mail.%s\n' "$panel_host" "$mail_domain"
ask_valid dns_primary_ns 'Yetkili DNS sunucu adı' "ns1.$mail_domain" valid_domain 'Geçerli bir DNS sunucu adı gir.'
ask_valid dns_secondary_ns 'İkinci DNS sunucu adı (yoksa boş bırak)' '' valid_optional_domain 'Geçerli bir DNS sunucu adı gir veya boş bırak.'

container_name=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' "$ENV_FILE" | head -1)
public_ip=$(sed -n 's/^SERVER_PUBLIC_IP=//p' "$ENV_FILE" | head -1)
[[ -n "$container_name" && -n "$public_ip" ]] || err "Mevcut kurulum ayarları eksik."

tmp=$(mktemp "$ROOT/.env.domain.XXXXXX")
source "$ROOT/panel-ready.sh"
recreate=0
cleanup() {
  local result=$?
  trap - EXIT
  rm -f "$tmp"
  if (( recreate )); then
    docker compose --env-file "$ENV_FILE" -f "$ROOT/compose.yaml" up -d --force-recreate ||
      printf 'Önceki ayarlar korundu fakat servisler başlatılamadı.\n' >&2
  fi
  exit "$result"
}
trap cleanup EXIT
cp "$ENV_FILE" "$tmp"
replace() { sed -i "s|^$1=.*|$1=$2|" "$tmp"; }
replace PANEL_HOSTNAME "$panel_host"
replace MAIL_HOSTNAME "mail.$mail_domain"
replace DNS_PRIMARY_NS "$dns_primary_ns"
replace DNS_SECONDARY_NS "$dns_secondary_ns"
replace DNS_HOSTMASTER_EMAIL "hostmaster@$mail_domain"
replace PANEL_DOMAIN_PENDING 0
docker compose --env-file "$tmp" -f "$ROOT/compose.yaml" config -q
chmod 0600 "$tmp"
recreate=1
docker compose --env-file "$tmp" -f "$ROOT/compose.yaml" up -d --force-recreate
wait_for_panel "$container_name" || err "Panel hazır değil. Alan adı ayarları kaydedilmedi."
mv "$tmp" "$ENV_FILE"
recreate=0
docker exec "$container_name" /var/www/vhosts/studio-panel/ops/scripts/ssl-bootstrap.sh \
  || printf 'SSL denemesi tamamlanmadı; A kayıtları ve 80 portu hazır olunca zamanlayıcı tekrar deneyecek.\n' >&2

printf 'Alan adları kaydedildi. Panel A kaydı: %s -> %s\n' "$panel_host" "$public_ip"
printf 'Posta A kaydı: mail.%s -> %s\n' "$mail_domain" "$public_ip"
if docker exec "$container_name" sh -c \
  'test -s "/etc/letsencrypt/live/$PANEL_HOSTNAME/fullchain.pem" && test -f /etc/nginx/conf.d/studio-panel-ip-redirect.conf' >/dev/null 2>&1; then
  printf 'Panel: https://%s (http://%s -> HTTPS 301)\n' "$panel_host" "$public_ip"
else
  printf 'DNS ve SSL hazır olana kadar panel IP üzerinden HTTP ile açılır: http://%s\n' "$public_ip"
fi
