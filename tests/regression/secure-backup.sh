#!/usr/bin/env bash
# Panel yedeğinin şifreli bölümü: DNSSEC anahtarı ve güvenlik ayarları kaybolan sunucudan geri gelir;
# yanlış anahtar, bozuk arşiv, anahtarsız eski yedek ve üst bölgede duran DS zinciri bozmaz.
source "$(dirname "$0")/lib.sh"
P="$LAN.21"
start_panel
docker run -d --init --name "$NAME-ns1" --network "$NET" --ip "$P" --entrypoint sleep "$IMAGE" infinity >/dev/null
docker exec -i "$NAME-ns1" sh -c 'mkdir -p /etc/bind /var/bind /var/run/named; cat > /etc/bind/named.conf' <<'CONF'
options { directory "/var/bind"; listen-on { any; }; listen-on-v6 { none; }; recursion no; pid-file "/var/run/named/named.pid"; };
zone "test" { type master; file "/etc/bind/test.zone"; };
CONF
parent() { # parent [DS satırı...]: üst bölgede ornek.test için duran DS kayıtları
  local ds; ds="$(printf 'ornek IN DS %s\n' "$@")"; (( $# )) || ds=''
  docker exec -i "$NAME-ns1" sh -c 'cat > /etc/bind/test.zone; pkill named; while pgrep named >/dev/null; do sleep 0.2; done; exec named -c /etc/bind/named.conf' <<ZONE
\$TTL 1
@ IN SOA ns.test. h.test. ( $(date +%s) 60 60 60 1 )
@ IN NS ns.test.
ns IN A $P
ns1.sunucu IN A $IP
ornek IN NS ns1.sunucu.test.
ikinci IN NS ns1.sunucu.test.
$ds
ZONE
  until_ok 10 dig +time=1 +tries=1 "@$P" test SOA
}
use_parent() { px sh -c "echo nameserver $P > /etc/resolv.conf"; }
parent; use_parent
PW="\"password\":\"$ADMIN_PASSWORD\""
guarded() { local i; for i in 1 2 3 4 5; do api "$@"; [[ "$CODE" == 429 ]] || return 0; sleep 20; done; } # parola soran uçların hız sınırı
ds_here() { px dig +time=2 @127.0.0.1 "$1" DNSKEY +noall +answer | awk '$5==257' | sort | tail -1; }
zone_of() { new_domain "$1"; must POST "/api/domains/$DOMAIN_ID/dns/local-apply"; }
sign() { guarded POST "/api/dns-server/zones/$1/dnssec" "{$PW,\"action\":\"enable\"}"; [[ "$CODE" == 200 ]] || die "DNSSEC açılamadı: $BODY"; }
chain() { api GET "/api/dns-server/zones/$1"; json .dnssec.chain; }
inspect() { api POST /api/backups/panel/inspect "$(jq -nc --arg n "$STATE" --arg k "${1:-}" '{name:$n} + (if $k == "" then {} else {key:$k} end)')"; }
restore() { guarded POST /api/backups/panel/restore-security "$(jq -nc --arg n "$STATE" --arg k "${1:-}" --arg p "$ADMIN_PASSWORD" '{name:$n,password:$p} + (if $k == "" then {} else {key:$k} end)')"; }
action() { json ".dns.zones[]|select(.domain==\"$1\").action"; }

echo '» Kaynak sunucu'
zone_of ornek.test; O=$DOMAIN_ID; sign "$O"
zone_of ikinci.test; sign "$DOMAIN_ID"
api GET "/api/dns-server/zones/$O"; DS="$(json '.dnssec.keys[0].ds')"; parent "$DS"; is 'kaynakta zincir tamam' complete "$(chain "$O")"
KEY1="$(ds_here ornek.test)"
px /opt/panel-template/ops/scripts/mail-limits.py save <<<'{}' >/dev/null 2>&1
docker exec -i "$NAME" /opt/panel-template/ops/scripts/mail-limits.py save <<<'{"enabled":true,"own_domain":false,"account":{"hour":77,"day":500},"domain":{"hour":300,"day":1500},"overrides":{}}' >/dev/null
docker exec -i "$NAME" /opt/panel-template/ops/scripts/mail-rules.py relay-restore <<<'{"host":"smtp.aktarim.test","port":587,"username":"aktarim@ornek.test","password":"relay-gizli-parola","domains":["ornek.test"]}' >/dev/null
docker exec -i "$NAME" /opt/panel-template/ops/scripts/access-ctl.py panel <<<'{"policy":{"countries":"any","codes":[],"allow":[],"deny":["198.51.100.0/24"]}}' >/dev/null
must POST /api/backups/panel; must GET /api/backups/panel; STATE="$(json '.backups[0].name')"
ok 'şifreli bölüm arşive girdi' sudo tar -tzf "$DATA/vhosts/studio-panel/ops/backups/$(sudo sh -c "cd '$DATA/vhosts/studio-panel/ops/backups' && find . -name '$STATE'")" _studio-panel/secure-state.age
ARCHIVE="$DATA/vhosts/studio-panel/ops/backups/$(sudo sh -c "cd '$DATA/vhosts/studio-panel/ops/backups' && find . -name '$STATE'")"
sudo tar -xzf "$ARCHIVE" -C "$WORK"; private="$(px sh -c 'sed -n "s/^PrivateKey: //p" /etc/bind/keys/Kornek.test.*.private' | head -1)"
[[ -n "$private" ]] && ! sudo grep -rqF "$private" "$WORK/_studio-panel" && pass 'özel anahtar arşivde açık durmuyor' || fail 'özel anahtar arşivde okunuyor'
! sudo grep -rqF 'relay-gizli-parola' "$WORK/_studio-panel" && pass 'SMTP aktarım parolası arşivde açık durmuyor' || fail 'SMTP aktarım parolası arşivde okunuyor'
! sudo grep -rq 'AGE-SECRET-KEY' "$WORK/_studio-panel" && pass 'kurtarma anahtarı arşivde yok' || fail 'kurtarma anahtarı arşivde'
is 'kurtarma anahtarını yalnız root okur' 'root 600' "$(px stat -c '%U %a' /var/lib/panel-state/recovery/identity)"

echo '» Kurtarma anahtarı ve yetki'
api GET /api/backups/recovery-key; is 'saklanmadığı bildirilir' 'true null' "$(json '"\(.exists) \(.saved_at)"')"
hasnt 'durum yanıtı anahtarı içermez' AGE-SECRET "$BODY"
api POST /api/backups/recovery-key '{"password":"yanlis"}'; is 'parola olmadan gösterilmez' 403 "$CODE"
guarded POST /api/backups/recovery-key "{$PW}"; RK="$(json .key)"; has 'anahtar gösterilir' AGE-SECRET-KEY-1 "$RK"
must POST /api/backups/recovery-key/saved; [[ "$(json .saved_at)" != null ]] && pass 'saklandı işareti' || fail 'işaret yazılmadı'
must POST "/api/domains/$O/customer-account" "{\"username\":\"musteri\",\"email\":\"musteri@example.com\",\"password\":\"$TEST_PASSWORD\"}"
login "$WORK/m.jar" musteri@example.com "$TEST_PASSWORD"; codes=''
for call in 'GET /api/backups/recovery-key' 'POST /api/backups/recovery-key' 'POST /api/backups/panel/inspect' 'POST /api/backups/panel/restore-security'; do api_as "$WORK/m.jar" $call; codes+="$CODE "; done
is 'müşteriye kapalı' '403 403 403 403 ' "$codes"
inspect; is 'aynı sunucuda anahtar sorulmaz, değişiklik gerekmez' '200 keep' "$CODE $(action ornek.test)"

echo '» Sunucu kaybı: boş makine'
move_to_new_server; use_parent
inspect; is 'anahtarsız açılmaz' 409 "$CODE"; has 'ne gerektiği söylenir' 'kurtarma anahtarı' "$(tr 'K' 'k' <<<"$BODY")"
WRONG="$(px age-keygen 2>/dev/null | grep ^AGE)"; inspect "$WRONG"; has 'yanlış anahtar ayırt edilir' 'bu yedeğe ait değil' "$BODY"
inspect 'AGE-bozuk'; is 'eksik yazılan anahtar' 409 "$CODE"
inspect "$RK"; is 'alan adı yokken beklenir' wait "$(action ornek.test)"
zone_of ornek.test; O=$DOMAIN_ID; is 'imzasız bölge DS ile çelişir' true "$(inspect "$RK"; json '.dns.zones|any(.action=="install")')"
restore "$RK"; is 'şifreli bölüm yüklendi' '200 0' "$CODE $(json '.failed|length')"; note "$(json 'tojson' | cut -c1-600)"
is 'aynı anahtarla imzalı' "${KEY1##*IN}" "$(ds_here ornek.test | sed 's/.*IN/IN/;s/^IN//')"
is 'DS değişmeden zincir tamam' complete "$(chain "$O")"
has 'henüz açılmamış alan adı bildirilir' ikinci.test "$(restore "$RK"; json '.notes|join(" ")')"
is 'posta limiti döndü' 77 "$(px /opt/panel-template/ops/scripts/mail-limits.py status | jq -r '.config.account.hour // .account.hour')"
is 'SMTP aktarım ayarı döndü' 'smtp.aktarim.test:587 aktarim@ornek.test true ornek.test' "$(px /opt/panel-template/ops/scripts/mail-rules.py relay-status | jq -r '.relay | "\(.host):\(.port) \(.username) \(.has_password) \(.domains|join(","))"')"
has 'SMTP aktarımı Postfixte etkin' 'panel-relay/senders' "$(px postconf -h sender_dependent_relayhost_maps)"
has 'panel giriş kuralı döndü' 198.51.100.0/24 "$(px cat /var/lib/panel-state/access/policies.json)"
api GET /api/auth/me; is 'yönetici kilitlenmedi' 200 "$CODE"
is 'girilen anahtar bu sunucunun anahtarı oldu' "$RK" "$(px cat /var/lib/panel-state/recovery/identity)"

echo '» Zinciri bozacak yükleme yapılmaz'
px sh -c 'rm -f /etc/bind/keys/Kornek* /etc/bind/signed/ornek*; rndc reload ornek.test' >/dev/null 2>&1
docker exec "$NAME" sh -c 'python3 - <<PY
import re
p="/etc/bind/named.conf.local"; t=open(p).read()
t=re.sub(r"zone \"ornek\.test\" \{.*?^\};\n","zone \"ornek.test\" {\n    type master;\n    file \"/etc/bind/zones/ornek.test.zone\";\n};\n",t,flags=re.S|re.M); open(p,"w").write(t)
PY
rndc reconfig'; sign "$O"; api GET "/api/dns-server/zones/$O"; NEW="$(json '.dnssec.keys[0].ds')"
[[ -n "$NEW" && "$NEW" != "$DS" ]] && pass 'sunucuda başka anahtar var' || fail "anahtar değişmedi: $NEW"
parent "$NEW"; inspect; is 'DS yeni anahtardaysa yedek uygulanmaz' keep "$(action ornek.test)"; restore; is 'yükleme sonrası zincir hâlâ tamam' complete "$(chain "$O")"
parent "12345 13 2 $(printf 'AB%.0s' {1..32})"; inspect; is 'DS hiçbir anahtara uymuyorsa el sürülmez' manual "$(action ornek.test)"; has 'erişilmez alan adı bildirilir' ornek.test "$(json '.dns.broken|join(",")')"
parent "$DS"; inspect; is 'DS yedekteki anahtardaysa yüklenir' install "$(action ornek.test)"; is 'önizleme değiştirmez' mismatch "$(chain "$O")"
restore; is 'yanlış anahtar yedektekiyle değişir' complete "$(chain "$O")"; ok 'eski anahtar kenarda saklanır' px sh -c 'ls /etc/bind/keys/degisen-*-ornek.test/*.private'

echo '» Bozuk ve eski yedek'
ARCHIVE="$DATA/vhosts/studio-panel/ops/backups/$(sudo sh -c "cd '$DATA/vhosts/studio-panel/ops/backups' && find . -name '$STATE'")"
repack() { sudo tar -czf "$WORK/yeni.tgz" -C "$WORK/ac" _studio-panel; sudo sh -c "cat '$WORK/yeni.tgz' > '$ARCHIVE'"; }
mkdir "$WORK/ac"; sudo cp "$ARCHIVE" "$WORK/asil.tgz"; sudo tar -xzf "$ARCHIVE" -C "$WORK/ac"
sudo python3 -I - "$WORK/ac/_studio-panel/secure-state.age" <<'PY'
import sys
p = sys.argv[1]; lines = open(p).read().splitlines(); i = len(lines) // 2; lines[i] = lines[i][::-1]; open(p, "w").write("\n".join(lines) + "\n")
PY
repack; inspect "$RK"; is 'oynanmış bölüm açılmaz' 409 "$CODE"; has 'nedeni söylenir' 'bozulmuş' "$BODY"
sudo rm "$WORK/ac/_studio-panel/secure-state.age"; repack
px sh -c 'sed -i "s/.*/&/" /etc/bind/named.conf.local'; inspect; is 'eski yedek şifreli bölüm içermez' '200 false' "$CODE $(json .encrypted)"
restore; is 'eski yedekten güvenlik yüklenmez' 409 "$CODE"; is 'eski yedek zincire dokunmaz' complete "$(chain "$O")"
sudo sh -c "cat '$WORK/asil.tgz' > '$ARCHIVE'"
