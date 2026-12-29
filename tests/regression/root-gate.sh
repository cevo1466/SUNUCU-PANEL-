#!/usr/bin/env bash
# Panel kullanıcısının root'a çıkabildiği tek kapı (ops/scripts/root.sh) kötü girdiyle zorlanır.
source "$(dirname "$0")/lib.sh"
start_panel

new_domain kapi.test; D=$DOMAIN_ID
put_file "$D" public/index.html kapi-site; publish "$D"
new_domain komsu.test
put_file "$DOMAIN_ID" public/index.html komsu-site; publish "$DOMAIN_ID"

panel_user() { docker exec -i -u "$PANEL_USER" "$NAME" "$@"; }
refused() { # refused <açıklama> <komut...>
  local out; if out="$(panel_user "${@:2}" 2>&1)"; then fail "$1 — ${out:0:160}"; else pass "$1"; fi
}

echo '» Kapının dışı'
refused 'başka komut root olarak çalışmıyor' sudo -n /bin/sh -c id
refused 'betik doğrudan root olarak çalışmıyor' sudo -n /opt/panel-template/ops/scripts/deploy-vhost.sh kapi.test
refused 'panel dizinindeki kopya root olarak çalışmıyor' sudo -n "$PANEL/ops/scripts/root.sh" dns-ctl.sh status
refused 'ortam değişkeni root a taşınmıyor' sudo -n PANEL_ROOT=/tmp /opt/panel-template/ops/scripts/root.sh dns-ctl.sh status
refused 'BASH_ENV root a taşınmıyor' sudo -n BASH_ENV=/tmp/x /opt/panel-template/ops/scripts/root.sh dns-ctl.sh status
refused 'başka kullanıcıya geçilemiyor' sudo -n -u postgres id
refused 'imajdaki betikler değiştirilemiyor' sh -c 'echo x >> /opt/panel-template/ops/scripts/root.sh'
refused 'sudo kuralı okunamıyor ve değiştirilemiyor' sh -c 'cat /etc/sudoers.d/* || echo x > /etc/sudoers.d/y'

echo '» Kötü niyetli girdiler'
# Yapılandırma, betikler, kayıt dosyaları ve sitelerin tamamı: yol, izin, sahip ve içerik.
snapshot() {
  docker exec "$NAME" sh -c '
    find /etc /root /opt/panel-template /var/www/vhosts/kapi.test /var/www/vhosts/komsu.test /var/lib/panel-state/site-users \
      -xdev \( -name "*.lock" -o -name "resolv.conf" -o -name ".bash_history" -o -name "__pycache__" \) -prune -o -type f -print0 | sort -z | xargs -0 stat -c "%n %a %u:%g"
    find /etc /root /opt/panel-template /var/www/vhosts/kapi.test /var/www/vhosts/komsu.test /var/lib/panel-state/site-users \
      -xdev \( -name "*.lock" -o -name "resolv.conf" -o -name ".bash_history" -o -name "__pycache__" \) -prune -o -type f -print0 | sort -z | xargs -0 sha256sum'
}
processes() { docker exec "$NAME" sh -c 'for p in mariadbd postgres named dovecot dockerd; do pidof "$p" >/dev/null && echo "$p"; done'; }
snapshot > "$WORK/once"; before="$(processes)"
result="$(panel_user python3 - kapi.test < "$(dirname "$0")/root-gate.py")"
note "$(jq -r .calls <<<"$result") çağrı yapıldı"
[ "$(jq -r .calls <<<"$result")" -gt 1000 ] && pass 'bütün işlemler denendi' || fail 'bütün işlemler denendi'
jq -r '.bad[]' <<<"$result" | head -40 >&2
is 'kötü girdinin tamamı reddedildi' 0 "$(jq '.bad | length' <<<"$result")"
is 'hiçbiri komut çalıştıramadı' '' "$(docker exec "$NAME" sh -c 'ls /tmp/kapi-izi* 2>/dev/null')"
snapshot > "$WORK/sonra"
is 'yapılandırma, betikler ve siteler değişmedi' '' "$(diff "$WORK/once" "$WORK/sonra" | head -20)"
is 'servislerin hiçbiri kapanmadı' "$before" "$(processes)"
is 'site açık' kapi-site "$(site kapi.test)"; is 'komşu site açık' komsu-site "$(site komsu.test)"
must GET /api/domains
