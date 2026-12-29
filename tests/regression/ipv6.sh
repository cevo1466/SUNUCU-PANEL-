#!/usr/bin/env bash
# IPv6 ziyaretçisi kendi adresiyle görünür: önce IPv6'sız açılmış panel, sonra aynı verilerle IPv6'lı ağ.
# İstemci ayrı bir ağ alanındadır (2001:db8:77::2); sunucuya yayınlanan porttan, gerçek ziyaretçi gibi ulaşır.
source "$(dirname "$0")/lib.sh"
[[ -e /proc/net/if_inet6 ]] || { note 'bu makinenin çekirdeğinde IPv6 yok; paket çalıştırılmadı'; [[ -z "${CI:-}" ]] || die 'CI makinesinde IPv6 bekleniyordu'; exit 0; }
NS="sp6-$$" H6=2001:db8:77::1 C6=2001:db8:77::2 H4=10.177.77.1 C4=10.177.77.2
sudo ip netns add "$NS"
sudo ip link add "v$$" type veth peer name "c$$" netns "$NS"
sudo ip addr add "$H6/64" dev "v$$" nodad; sudo ip addr add "$H4/24" dev "v$$"; sudo ip link set "v$$" up
sudo ip netns exec "$NS" sh -c "ip link set lo up; ip addr add $C6/64 dev c$$ nodad; ip addr add $C4/24 dev c$$; ip link set c$$ up; ip route add default via $H4; ip -6 route add default via $H6"
trap 'status=$?; sudo ip netns del "$NS"; sudo ip link del "v$$" 2>/dev/null; (exit $status); finish' EXIT
outside() { sudo ip netns exec "$NS" "$@"; }
visit() { outside curl -sS -g -m 20 -H "Host: $2" "http://$1:18080${3:-/}"; }
visit_code() { outside curl -s -g -m 20 -o /dev/null -w '%{http_code}' -H "Host: $2" "http://$1:18080${3:-/}"; }
V6="[$H6]" ACCESS=/opt/panel-template/ops/scripts/access-ctl.py
PANEL_RUN_ARGS=(-p 18080:80 -p 18143:993 -p 18587:587 -p 18021:21)

echo '» IPv6 bilmeyen ağ: adres kesin değildir'
start_panel
new_domain alti.test; D=$DOMAIN_ID; use_php "$D"; put_file "$D" public/index.php '<?php echo $_SERVER["REMOTE_ADDR"];'
is 'IPv4 ziyaretçisi kendi adresiyle görünür' "$C4" "$(visit "$H4" alti.test)"
GATEWAY="$(px ip route | awk '/^default/{print $3}')"
is 'IPv6 ziyaretçisi ağ geçidi gibi görünür' "$GATEWAY" "$(visit "$V6" alti.test)"
api GET /api/security/addresses; is 'panel adresin kesin olmadığını söyler' "false $GATEWAY" "$(json '"\(.ipv6_native) \(.relay_address)"')"

echo '» Aynı veriler IPv6 bilen ağda'
docker stop -t 60 "$NAME" >/dev/null; docker rm "$NAME" >/dev/null; docker network rm "$NET" >/dev/null
docker network create --ipv6 --subnet "$SUBNET" --subnet "fd00:5e::/64" "$NET" >/dev/null || die 'IPv6 ağı kurulamadı'
sudo rm -f "$DATA/vhosts/studio-panel/ops/run/.installer-ready"; run_container
is 'sitelerin ağı IPv6 kazandı' true "$(px docker network inspect -f '{{.EnableIPv6}}' routing-net)"
is 'Nginx aynı IPv4 adresinde' 172.19.0.2 "$(px docker inspect -f '{{(index .NetworkSettings.Networks "routing-net").IPAddress}}' proxy-server)"
is 'IPv4 ziyaretçisi değişmedi' "$C4" "$(visit "$H4" alti.test)"
is 'IPv6 ziyaretçisi kendi adresiyle görünür' "$C6" "$(visit "$V6" alti.test)"
api GET /api/security/addresses; is 'adres artık kesin' true "$(json .ipv6_native)"
has 'site günlüğünde gerçek adres' "$C6 - " "$(px docker exec proxy-server tail -n 5 /var/log/nginx/alti.test.access.log)"
is 'uydurma başlık adresi değiştirmez' "$C6" "$(outside curl -sS -g -m 20 -H 'Host: alti.test' -H 'X-Real-IP: 198.51.100.1' -H 'X-Forwarded-For: 198.51.100.1' "http://$V6:18080/")"

echo '» Panel girişi, engelleme ve ülke kuralı'
has "sunucu adresi IPv6 ile de paneli açar" "Deneme Paneli" "$(outside curl -sSL -g -m 20 "http://$V6:18080/login")"
is "yanlış parola reddedilir" 401 "$(outside curl -s -g -m 20 -o /dev/null -w "%{http_code}" -H "Content-Type: application/json" -H "X-Real-IP: 198.51.100.1" -d "{\"email\":\"yok@example.com\",\"password\":\"yanlis-parola\"}" "http://$V6:18080/api/auth/login")"
api GET '/api/audit?limit=20'; has 'giriş denemesi gerçek IPv6 ile kayıtlı' "$C6" "$BODY"
rule() { must POST /api/security/access/site "{\"domain\":\"alti.test\",\"policy\":$1}"; }
rule "{\"countries\":\"any\",\"codes\":[],\"allow\":[],\"deny\":[\"2001:db8:77::/64\"]}"
is 'IPv6 aralığı engellenir' '403 200' "$(visit_code "$V6" alti.test) $(visit_code "$H4" alti.test)"
python3 - <<'PY' | gzip | docker exec -i "$NAME" "$ACCESS" import >/dev/null || die 'ülke verisi yüklenemedi'
print("10.177.77.0,10.177.77.255,DE\n2001:db8:77::,2001:db8:77:ffff:ffff:ffff:ffff:ffff,TR")
for i in range(1100): print(f"11.{i // 256}.{i % 256}.0,11.{i // 256}.{i % 256}.255,US\n2a00:{i:x}::,2a00:{i:x}:ffff:ffff:ffff:ffff:ffff:ffff,US")
PY
rule '{"countries":"only","codes":["TR"],"allow":[],"deny":[]}'
is 'ülke kuralı IPv6 adresine göre işler' '200 403' "$(visit_code "$V6" alti.test) $(visit_code "$H4" alti.test)"
rule '{"countries":"except","codes":["TR"],"allow":["2001:db8:77::2"],"deny":[]}'; is 'yazılı adres ülkeden önce gelir' 200 "$(visit_code "$V6" alti.test)"
rule null; is 'kural kalkınca açılır' 200 "$(visit_code "$V6" alti.test)"

echo '» Posta ve FTP'
must POST "/api/domains/$D/mail" "{\"localPart\":\"kutu\",\"password\":\"$TEST_PASSWORD\"}"
banner() { outside timeout 10 bash -c "exec 3<>/dev/tcp/$1/$2; head -c 3 <&3"; }
is 'SMTP IPv6 üzerinden yanıtlar' 220 "$(until_ok 20 banner "$H6" 18587; banner "$H6" 18587)"
is 'FTP IPv6 üzerinden yanıtlar' 220 "$(banner "$H6" 18021)"
imap() { outside curl -sk -g -m 15 "imaps://$V6:18143/" --user "kutu@alti.test:$1"; }
ok 'IMAP girişi' until_ok 30 imap "$TEST_PASSWORD"; imap yanlis >/dev/null
seen() { px grep -a "rip=$C6" /var/lib/panel-state/log/system.log; }; ok 'hatalı posta girişi gerçek adresle günlükte' until_ok 20 seen
is 'dışarı posta IPv4 kalır' ipv4 "$(px postconf -P smtp/unix/inet_protocols | sed 's/.*= *//')"
relay() { outside curl -s -g -m 20 -o /dev/null -w '%{response_code}' "smtp://$V6:18587" --mail-from a@b.test --mail-rcpt disari@example.org -T /dev/null; }
hasnt 'kimliksiz IPv6 istemcisi posta aktaramaz' 250 "$(relay)"
