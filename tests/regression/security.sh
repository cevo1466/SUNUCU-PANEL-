#!/usr/bin/env bash
# Güvenlik Merkezi'nin panel tarafı: yetki, önizleme, onay, geri dönüş, hatalı girişler.
# Servis ayrı ağ alanında çalışır; bu makinenin güvenlik duvarına dokunmaz.
# Kuralların trafiği gerçekten kestiği tests/guard/kernel.py içinde sınanır.
# Gerekir: nftables, fail2ban
source "$(dirname "$0")/lib.sh"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
command -v nft >/dev/null && command -v fail2ban-server >/dev/null || die 'nftables ve fail2ban gerekli'
start_panel

guard_start() {
  sudo unshare -n -m bash -c '
    ip link set lo up; ip addr add 203.0.113.20/24 dev lo; mkdir -p "$1/f2b" "$1/lib"
    cp -an /etc/fail2ban/. "$1/f2b/"; rm -f "$1"/f2b/jail.d/*
    mount --bind "$1/f2b" /etc/fail2ban; mount --bind "$1/lib" /var/lib/fail2ban; mount -t tmpfs tmpfs /run; mkdir -p /run/fail2ban
    python3 -c "import socket,time; s=socket.create_server((\"0.0.0.0\",6390)); time.sleep(9999)" &
    fail2ban-server -xf start >"$1/f2b.log" 2>&1 &
    STUDIO_GUARD_STATE="$1/state" STUDIO_GUARD_PANEL_STATE="$2" exec python3 -IB "$3/guard/run.py" serve
  ' _ "$WORK/guard" "$DATA/state" "$ROOT" >"$WORK/guard.log" 2>&1 &
  until_ok 20 px test -S /var/lib/panel-state/guard/guard.sock
}
guard_stop() { sudo pkill -f "[g]uard/run.py serve" ; sudo pkill -f "[f]ail2ban-server -xf start"; sudo pkill -f '[,]6390'; }
trap 'status=$?; guard_stop; (exit $status); finish' EXIT
G=/api/security
apply() { api GET $G/firewall; api POST $G/firewall/apply "$(jq -nc --argjson c "$1" --argjson r "$(json .revision)" --arg p "${2:-}" '{change:$c,revision:$r} + (if $p == "" then {} else {password:$p} end)')"; }

echo '» Servis kurulu değilken'
api GET $G/overview; is 'panel çalışıyor, servis kurulu değil denir' 'false' "$(json .installed)"
api GET $G/firewall; is 'güvenlik duvarı ucu açıklamalı 503 döner' 503 "$CODE"
api POST /api/auth/login '{"email":"yok@example.com","password":"yanlis-parola"}'; is 'giriş akışı etkilenmez' 401 "$CODE"

guard_start || die "güvenlik servisi açılmadı: $(cat "$WORK/guard.log")"
echo '» Yetki'
must POST /api/plans '{"name":"Paket","max_domains":null,"disk_mb":null,"max_databases":null,"max_mail_accounts":null,"max_ftp_accounts":null,"max_cron_jobs":null}'; PLAN="$(json .plan.id)"
must POST /api/customers "{\"username\":\"ayse\",\"email\":\"ayse@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":$PLAN}"
AJ="$WORK/ayse.jar"; login "$AJ" ayse@example.com "$TEST_PASSWORD"
for path in overview firewall firewall/export fail2ban ssh; do api_as "$AJ" GET $G/$path; is "müşteri $path okuyamaz" 403 "$CODE"; done
api_as "$AJ" POST $G/firewall/apply '{"change":{"kind":"disable"},"revision":0}'; is 'müşteri kural değiştiremez' 403 "$CODE"
api_as "$AJ" POST $G/ssh/keys '{"user":"root","key":"ssh-ed25519 AAAAAAAAAAAAAAAAAAAA","password":"x"}'; is 'müşteri SSH anahtarı ekleyemez' 403 "$CODE"
must POST /api/account/api-keys "{\"name\":\"deneme\",\"read_only\":false,\"days\":1,\"password\":\"$ADMIN_PASSWORD\"}"; TOKEN="$(json .token)"
is 'API anahtarı Güvenlik Merkezine giremez' 403 "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "http://$IP$G/firewall")"
is 'soket yalnız root ve panel kullanıcısına açık' '660 0 1001' "$(px stat -c '%a %u %g' /var/lib/panel-state/guard/guard.sock)"

echo '» Güvenlik duvarı'
api POST $G/firewall/preview '{"change":{"kind":"enable"}}'; is 'önizleme onay gerektiğini söyler' 'true' "$(json .needs_confirm)"
api GET $G/firewall; is 'önizleme bir şey değiştirmez' 'false 0' "$(json '"\(.enabled) \(.revision)"')"
apply '{"kind":"enable"}'; is 'açma onay bekler' 200 "$CODE"; T="$(json .pending.token)"
api GET $G/firewall; is 'beklerken yeni kural çalışır' 'true true' "$(json '"\(.active) \(.pending != null)"')"
apply '{"kind":"block_add","data":{"address":"198.51.100.9"}}'; is 'onay beklerken ikinci değişiklik yapılamaz' 409 "$CODE"
api POST $G/firewall/confirm '{"token":"yanlis-anahtar"}'; is 'yanlış onay reddedilir' 409 "$CODE"
api POST $G/firewall/confirm "{\"token\":\"$T\"}"; is 'onaylanır' 200 "$CODE"
apply '{"kind":"block_add","data":{"address":"198.51.100.9","minutes":60,"note":"deneme"}}'; is 'adres engellenir' '198.51.100.9 engellendi (60 dakika)' "$(json .summary)"
apply '{"kind":"port_set","data":{"protocol":"tcp","port":"443","access":"closed"}}'; is 'panelin portu kapatılamaz' 400 "$CODE"
apply '{"kind":"port_set","data":{"protocol":"tcp","port":"22","access":"closed"}}'; is 'SSH portu kapatılamaz' 400 "$CODE"
apply '{"kind":"port_set","data":{"protocol":"tcp","port":"6390","access":"closed"}}'; api POST $G/firewall/rollback; is 'bekleyen değişiklik geri alınır' 200 "$CODE"
api GET $G/firewall; is 'geri alınan kural kalmaz, engel durur' '0 1' "$(json '"\(.ports|length) \(.blocks|length)"')"
api POST $G/firewall/apply '{"change":{"kind":"strict","data":{"on":true}},"revision":0}'; is 'eski sayfadan gelen değişiklik reddedilir' 409 "$CODE"
apply '{"kind":"disable"}'; is 'parolasız kapatılamaz' 403 "$CODE"
apply '{"kind":"disable"}' "$ADMIN_PASSWORD"; is 'parolayla kapatılır' 200 "$CODE"
api GET "/api/audit?kind=change"; has 'işlem geçmişinde ne değiştiği yazar' '198.51.100.9 engellendi' "$BODY"

echo '» Fail2ban'
if ! sudo python3 -c 'import systemd.journal' 2>/dev/null; then note 'python3-systemd yok: SSH koruması bu makinede kapalı denenir'
  sudo python3 -c 'import json,sys; json.dump({"managed":False,"jails":{"ssh":{"enabled":False,"maxretry":5,"findtime":600,"bantime":3600}}}, open(sys.argv[1],"w"))' "$WORK/guard/state/fail2ban.json"; fi
api POST $G/fail2ban/install '{}'; is 'korumalar açılır' 200 "$CODE"
running() { api GET $G/fail2ban; [[ "$(json '.managed and ([.jails[]|select(.name=="panel")][0].active)')" == true ]]; }
ok 'panel koruması çalışıyor' until_ok 30 running
api PUT $G/fail2ban/jails/panel '{"enabled":true,"maxretry":1,"findtime":600,"bantime":3600}'; is 'geçersiz eşik reddedilir' 400 "$CODE"
api PUT $G/fail2ban/jails/panel '{"enabled":true,"maxretry":3,"findtime":600,"bantime":7200}'; is 'eşik değişir' 200 "$CODE"
api POST $G/fail2ban/ban '{"name":"panel","address":"198.51.100.40"}'; is 'adres elle engellenir' 200 "$CODE"
enforced() { api GET $G/fail2ban; [[ "$(json '[.jails[]|select(.name=="panel")][0]|"\(.banned|length) \(.unenforced|length)"')" == '1 0' ]]; }
ok 'engel çekirdekte de var' until_ok 10 enforced
api POST $G/fail2ban/ban '{"name":"panel","address":"127.0.0.1"}'; is 'sunucunun kendi adresi engellenemez' 400 "$CODE"
api POST $G/fail2ban/unban '{"name":"panel","address":"198.51.100.40"}'; is 'engel kaldırılır' 200 "$CODE"
curl -s -o /dev/null -H 'content-type: application/json' -H 'X-Real-IP: 9.9.9.9' -d '{"email":"yok@example.com","password":"yanlis-parola"}' "http://$IP/api/auth/login"
seen() { api GET $G/overview; [[ "$(json '.logins[0].kind')" == panel ]]; }
ok 'hatalı panel girişi servise ulaşır' until_ok 10 seen
hasnt 'istemcinin yazdığı adrese güvenilmez' '9.9.9.9' "$(json '.logins')"

echo '» Günlüğe uydurma satır'
new_domain a.test; put_file "$DOMAIN_ID" public/index.php '<?php openlog("dovecot", 0, LOG_MAIL); var_dump(syslog(LOG_INFO, "uydurma-satir rip=198.51.100.77")); $s=@stream_socket_client("udg:///dev/log"); var_dump($s && fwrite($s, "<22>uydurma-satir"));'
use_php "$DOMAIN_ID"; has 'site PHP çalıştırır' 'bool(' "$(site a.test /)"
px sh -c 'kill "$(pidof syslogd)"'; px "$PANEL/ops/scripts/service-ctl.sh" ensure >/dev/null 2>&1; site a.test / >/dev/null
is 'site sunucu günlüğüne yazamaz' 0 "$(px grep -c uydurma-satir /var/lib/panel-state/log/system.log)"
mail_logged() { curl -sk -m 10 -u "yok@a.test:yanlis" "imaps://$IP/" >/dev/null; px sh -c 'tail -n 50 /var/lib/panel-state/log/system.log | grep -q "imap-login.*auth failed"'; }
ok 'posta hatası günlük yeniden açılınca da yazılır' until_ok 40 mail_logged

echo '» SSH'
api GET $G/ssh; is 'SSH bilgisi okunur' 200 "$CODE"
api POST $G/ssh/keys '{"user":"root","key":"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA","password":"yanlis"}'; is 'yanlış parolayla anahtar eklenemez' 403 "$CODE"
api POST $G/ssh/keys "{\"user\":\"daemon\",\"key\":\"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\",\"password\":\"$ADMIN_PASSWORD\"}"; is 'sistem hesabına anahtar eklenemez' 400 "$CODE"
