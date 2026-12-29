#!/usr/bin/env bash
# Panelin dış ağında IPv6 kullanılabilir mi? Sonucu .env içindeki PANEL_IPV6'ya yazar.
#
# Ağda IPv6 yokken Docker, IPv6 ziyaretçisini kendi vekil süreciyle IPv4'e çevirir ve
# panel herkesi ağ geçidinin adresiyle görür: günlük, engelleme ve ülke kuralı işlemez.
# Karar denenerek verilir; olmazsa kurulum IPv4 ile eskisi gibi sürer.
set -euo pipefail
file="${1:?Kullanım: host-network.sh <.env dosyası>}"
result=false
version=$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)
probe="sp-ipv6-deneme-$$"
# Yönetici .env içine PANEL_IPV6_KAPALI=1 yazarsa hiç açılmaz.
if ! grep -q '^PANEL_IPV6_KAPALI=1$' "$file" && [[ -e /proc/net/if_inet6 && "${version%%.*}" =~ ^[0-9]+$ ]] && (( ${version%%.*} >= 27 )); then
  # IPv6 alt ağını kendiliğinden seçen ve ip6tables'ı varsayılan kullanan ilk sürüm 27'dir.
  if docker network create --ipv6 "$probe" >/dev/null 2>&1; then
    result=true
    docker network rm "$probe" >/dev/null 2>&1 || true
  fi
fi
if grep -q '^PANEL_IPV6=' "$file"; then
  sed -i "s/^PANEL_IPV6=.*/PANEL_IPV6=$result/" "$file"
else
  [[ -z "$(tail -c1 "$file")" ]] || echo >> "$file"
  printf 'PANEL_IPV6=%s\n' "$result" >> "$file"
fi
# Panelin içindeki ağ 172.19.0.0/16'dır; dış ağ aynı aralığı alırsa panele ulaşılamaz.
docker network create --subnet 172.19.0.0/16 studio-panel-reserved >/dev/null 2>&1 || true
echo "$result"
