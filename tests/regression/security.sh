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
  # Web terminalinin kabuğu burada ayrı birim yerine yetkisiz bir hesapla açılır; hesabın kendisi ve sınırlar sanal makinede denenir.
  mkdir -p "$WORK/guard/bin"
  printf '%s\n' '#!/bin/bash' 'exec setpriv --reuid=65534 --regid=65534 --clear-groups env -i HOME=/tmp TERM=xterm PATH=/usr/bin:/bin /bin/bash --norc' >"$WORK/guard/bin/systemd-run"
  printf '%s\n' '#!/bin/sh' 'exit 0' >"$WORK/guard/bin/systemctl"; chmod 755 "$WORK"/guard/bin/*
  sudo unshare -n -m bash -c '
    ip link set lo up; ip addr add 203.0.113.20/24 dev lo; mkdir -p "$1/f2b" "$1/lib"
    cp -an /etc/fail2ban/. "$1/f2b/"; rm -f "$1"/f2b/jail.d/*
    mount --bind "$1/f2b" /etc/fail2ban; mount --bind "$1/lib" /var/lib/fail2ban; mount -t tmpfs tmpfs /run; mkdir -p /run/fail2ban
    python3 -c "import socket,time; s=socket.create_server((\"0.0.0.0\",6390)); time.sleep(9999)" &
    fail2ban-server -xf start >"$1/f2b.log" 2>&1 &
    export PATH="$1/bin:$PATH"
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

echo '» Güvenlik duvarı kurallarının yedeği'
api GET $G/firewall; if [[ "$(json .enabled)" != true ]]; then apply '{"kind":"enable"}'; must POST $G/firewall/confirm "{\"token\":\"$(json .pending.token)\"}"; fi
apply '{"kind":"block_add","data":{"address":"203.0.113.77","note":"yedek"}}'; must POST /api/backups/panel; api GET /api/backups/panel; STATE="$(json '.backups[0].name')"
api GET $G/firewall; row="$(json '.blocks[]|select(.address=="203.0.113.77").id')"; apply "{\"kind\":\"block_remove\",\"data\":{\"id\":\"$row\"}}"
restore_rules() { local i; for i in 1 2 3 4 5; do api POST /api/backups/panel/restore-security "{\"name\":\"$STATE\",\"password\":\"$ADMIN_PASSWORD\"}"; [[ "$CODE" == 429 ]] || return 0; sleep 20; done; }
restore_rules; is 'kurallar geçici uygulanır, onay ister' '200 true' "$CODE $(json '.firewall_pending != null')"
must POST $G/firewall/rollback; api GET $G/firewall; is 'onaylanmazsa eski kurallar döner' 0 "$(json '[.blocks[]|select(.address=="203.0.113.77")]|length')"
restore_rules; must POST $G/firewall/confirm "{\"token\":\"$(json .firewall_pending.token)\"}"; api GET $G/firewall; is 'onaylanınca kural geri gelir' 1 "$(json '[.blocks[]|select(.address=="203.0.113.77")]|length')"

echo '» Web terminali'
T=$G/terminal
# curl, çerezi Host başlığına göre seçer; tünelden gelen istekte elle eklenir.
tunnel() { request /dev/null "$1" "$2" -H "Cookie: studio_session=$(awk '$6=="studio_session"{print $7}' "$JAR")" -H 'Host: localhost' -H 'Content-Type: application/json' --data-binary "$3"; }
start() { tunnel POST $T/start "{\"password\":\"$1\",\"code\":\"$2\",\"cols\":90,\"rows\":30}"; }
switch() { sudo python3 -c 'import json,sys; json.dump({"enabled":sys.argv[2]=="on"}, open(sys.argv[1],"w"))' "$WORK/guard/state/terminal.json" "$1"; }
api_as "$AJ" GET $T; is 'müşteri terminal sayfasını okuyamaz' 403 "$CODE"
api_as "$AJ" POST $T/start "{\"password\":\"$TEST_PASSWORD\",\"code\":\"123456\",\"cols\":90,\"rows\":30}"; is 'müşteri terminal açamaz' 403 "$CODE"
api GET $T; is 'kapalı gelir, iki adımlı doğrulama yok, bağlantı şifresiz' 'false false false' "$(json '"\(.enabled) \(.two_factor) \(.secure)"')"
sleep 60 # parola denemesi dakikada 8 ile sınırlı; önceki bölümün denemeleri düşsün
must POST /api/account/two-factor/setup "{\"password\":\"$ADMIN_PASSWORD\"}"; SECRET="$(json .secret)"
must POST /api/account/two-factor/enable "{\"code\":\"$(totp "$SECRET")\"}"; next_step
start "$ADMIN_PASSWORD" "$(totp "$SECRET")"; is 'kapalıyken doğru parola ve kodla da açılmaz' 409 "$CODE"
switch on; next_step
api POST $T/start "{\"password\":\"$ADMIN_PASSWORD\",\"code\":\"$(totp "$SECRET")\",\"cols\":90,\"rows\":30}"; is 'şifresiz bağlantıda açılmaz' 403 "$CODE"
start yanlis "$(totp "$SECRET")"; is 'yanlış parolayla açılmaz' 403 "$CODE"
start "$ADMIN_PASSWORD" 000000; is 'yanlış kodla açılmaz' 403 "$CODE"
CODE_NOW="$(totp "$SECRET")"; start "$ADMIN_PASSWORD" "$CODE_NOW"; is 'parola ve kodla açılır' 200 "$CODE"; ID="$(json .id)"
start "$ADMIN_PASSWORD" "$CODE_NOW"; is 'aynı kod ikinci kez kullanılamaz' 403 "$CODE"
AFTER=0 OUT=''
type_in() { api POST $T/input "{\"id\":\"$ID\",\"data\":\"$(printf '%s\n' "$1" | base64 -w0)\"}"; }
shows() { api GET "$T/output?id=$ID&after=$AFTER"; [[ "$CODE" == 200 ]] || return 1; AFTER="$(json .next)"; OUT+="$(json .data | base64 -d | tr -d '\0')"; [[ "$OUT" == *"$1"* ]]; }
type_in 'echo "kim=$(id -u) boyut=$(stty size)"'; is 'yazılan kabuğa gider' 200 "$CODE"
ok 'kabuk yetkisiz hesapla ve istenen boyutta açılır' until_ok 10 shows 'kim=65534 boyut=30 90'
api POST $T/resize "{\"id\":\"$ID\",\"cols\":120,\"rows\":40}"; type_in 'echo "yeni=$(stty size)"'; ok 'pencere boyutu değişir' until_ok 10 shows 'yeni=40 120'
type_in "printf 'türkçe-%s\\n' ğüşiöç"; ok 'Türkçe karakterler bozulmaz' until_ok 10 shows 'türkçe-ğüşiöç'
api GET "$T/output?id=$(printf '0%.0s' {1..32})&after=0"; is 'başka kimlikle okunamaz' 404 "$CODE"
api_as "$AJ" GET "$T/output?id=$ID&after=0"; is 'müşteri çıktıyı okuyamaz' 403 "$CODE"
next_step; start "$ADMIN_PASSWORD" "$(totp "$SECRET")"; is 'ikinci oturum açılamaz' 409 "$CODE"
type_in 'sleep 987654'; api POST $T/stop '{}'; is 'oturum kapatılır' 200 "$CODE"
stopped() { ! pgrep -f '[s]leep 987654' >/dev/null; }; ok 'kabuktaki süreç de kapanır' until_ok 10 stopped
api GET "$T/output?id=$ID&after=0"; is 'kapanan oturum okunamaz' 404 "$CODE"
next_step; start "$ADMIN_PASSWORD" "$(totp "$SECRET")"; ID="$(json .id)"; switch off
closed() { api GET "$T/output?id=$ID&after=0"; [[ "$CODE" == 404 ]]; }; ok 'sunucuda kapatılınca açık oturum da düşer' until_ok 15 closed
api GET "/api/audit?kind=change"; has 'açılış işlem geçmişinde' 'Web terminali açıldı' "$BODY"; hasnt 'yazılanlar geçmişe düşmez' 'terminal/input' "$BODY"
