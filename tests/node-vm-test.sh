#!/usr/bin/env bash
# Uzak sunucuda yayın, uçtan uca. İki ayrı sunucu:
#   A  tam panel (konteyner), kendi DNS'iyle
#   B  kendi çekirdeği ve systemd'si olan temiz bir Ubuntu sanal makinesi;
#      panelin verdiği kurulum betiği dışında hiçbir şey kurulmaz
# Sertifikaları yerel bir ACME sunucusu (Pebble) verir. Ziyaretçi üçüncü bir
# makinedir ve adresleri panelin DNS'inden öğrenir.
#
# Sınırı: iki sunucu da aynı fiziksel makinededir. Gerçek ağ gecikmesi, gerçek
# Let's Encrypt, gerçek GitHub bildirimi ve sağlayıcı güvenlik duvarı sınanmaz.
#
#   IMAGE=clean-panel:test REPO=sahip/depo BRANCH=<dal> COMMIT=<sha> tests/node-vm-test.sh
IP="${IP:-172.30.7.10}"; SUBNET="${SUBNET:-172.30.7.0/24}"; NET="${NET:-sp-node-vm}"; NAME="${NAME:-panel-node-vm}"
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/regression/lib.sh"
: "${REPO:?}" "${BRANCH:?}" "${COMMIT:?}"
NODE_IP="$LAN.30" ACME_IP="$LAN.20" VM="$NAME-b"
stop_all() {
  local status=$?
  if (( status != 0 || FAIL > 0 )); then vm journalctl --no-pager -n 40 -u studio-panel-node-agent -u studio-panel-node-web 2>&1 | tail -50; docker logs --tail 15 "$VM" 2>&1; fi
  touch "$WORK/dur"
  docker rm -f "$VM" >/dev/null 2>&1 || true
  (exit "$status"); finish
}
trap stop_all EXIT
vm() { docker exec -i "$VM" ssh -p 2222 -i /b/key -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR root@127.0.0.1 "$@"; }
apps_docker() { vm runuser -u sp-apps -- docker -H unix:///var/lib/sp-apps/run/docker.sock "$@"; }

echo '» İki sunucu açılıyor'
B="$WORK/b"; mkdir -p "$B"; chmod 755 "$WORK"
if [[ -z "${NODE_IMAGE:-}" ]]; then NODE_IMAGE=sp-node-vm:test; docker build -q -t "$NODE_IMAGE" "$HERE/fixtures/node-vm" >/dev/null || die 'sanal makine imajı kurulamadı'; fi
# Vekil arkasındaki geliştirme makinesinde ağ ayarı NODE_VM_ENV ile verilir; CI'da yoktur.
[[ -z "${NODE_VM_ENV:-}" ]] || cp "$NODE_VM_ENV" "$B/ortam.sh"
# İmajın kökü olduğu gibi sanal diske kopyalanır.
docker run --rm --privileged -v "$B:/b" -e NODE_IP="$NODE_IP" --entrypoint sh "$NODE_IMAGE" -ec '
  ssh-keygen -q -t ed25519 -N "" -f /b/key
  mount --bind / /mnt; cd /mnt
  # Kalırsa systemd kendini konteynerde sanır ve AppArmor profillerini yüklemez.
  rm -f .dockerenv
  install -d -m 700 root/.ssh; install -m 600 /b/key.pub root/.ssh/authorized_keys
  echo "nameserver 192.168.77.3" > etc/resolv.conf; echo uzak-b > etc/hostname
  printf "127.0.0.1 localhost uzak-b\n%s www.uzak.test\n%s www.soket.test\n" "$NODE_IP" "$NODE_IP" > etc/hosts
  [ ! -f /b/ortam.sh ] || sh /b/ortam.sh /mnt
  cp -L boot/vmlinuz boot/initrd.img /b/; chmod 644 /b/vmlinuz /b/initrd.img
  truncate -s 24G /b/disk.img
  mke2fs -q -t ext4 -d /mnt /b/disk.img' || die 'sanal disk hazırlanamadı'
printf 'FROM %s\nRUN apk add -q qemu-system-x86_64 openssh-client\n' "$IMAGE" | docker build -q -t sp-qemu:test - >/dev/null || die 'QEMU imajı kurulamadı'
kvm=(); [[ ! -e /dev/kvm ]] || kvm=(--device /dev/kvm)

# İlk sertifikayı panel alır; betiği adın çözüldüğünü makinenin DNS'inden denetler.
for host in uzak.test www.uzak.test webmail.uzak.test; do PANEL_RUN_ARGS+=(--add-host "$host:$IP"); done
start_panel
docker run -d --name "$VM" --network "$NET" --ip "$NODE_IP" "${kvm[@]}" --entrypoint sh -v "$B:/b" sp-qemu:test -c '
  accel="tcg,thread=multi"; [ ! -e /dev/kvm ] || accel=kvm
  chown 0:0 /b/key; chmod 600 /b/key
  forward="hostfwd=tcp::2222-:22"; for port in 80 443 9443 9444; do forward="$forward,hostfwd=tcp::$port-:$port"; done
  exec qemu-system-x86_64 -accel "$accel" -cpu max -smp 4 -m 4096 -nographic -kernel /b/vmlinuz -initrd /b/initrd.img \
    -append "root=/dev/vda rw console=ttyS0 quiet panic=5" -drive file=/b/disk.img,if=virtio,format=raw,cache=unsafe \
    -nic "user,model=virtio-net-pci,net=192.168.77.0/24,dns=192.168.77.3,$forward"' >/dev/null || die 'B sunucusu başlatılamadı'
until_ok 400 vm true || die 'B sunucusu açılmadı'
note "B: $(vm 'uname -r; . /etc/os-release; echo "$PRETTY_NAME"' | xargs)"

cat > "$WORK/pebble.json" <<'JSON'
{"pebble":{"listenAddress":"0.0.0.0:14000","managementListenAddress":"0.0.0.0:15000",
"certificate":"test/certs/localhost/cert.pem","privateKey":"test/certs/localhost/key.pem",
"httpPort":80,"tlsPort":443,"ocspResponderURL":"","externalAccountBindingRequired":false,
"profiles":{"default":{"description":"ci","validityPeriod":7776000}}}}
JSON
chmod 644 "$WORK/pebble.json"
docker run -d --name "$NAME-pebble" --network "$NET" --ip "$ACME_IP" -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 \
  -v "$WORK/pebble.json:/ci/pebble.json:ro" ghcr.io/letsencrypt/pebble:2.10.3 -config /ci/pebble.json -dnsserver "$IP:53" >/dev/null || die 'Pebble açılmadı'
until_ok 30 curl -sk "https://$ACME_IP:14000/dir" || die 'Pebble yanıt vermiyor'
printf 'server = https://%s:14000/dir\nno-verify-ssl = true\nno-random-sleep-on-renew = true\n' "$ACME_IP" > "$WORK/cli.ini"
docker exec -i "$NAME" sh -c 'cat > /etc/letsencrypt/cli.ini' < "$WORK/cli.ini"
vm 'mkdir -p /etc/letsencrypt; cat > /etc/letsencrypt/cli.ini' < "$WORK/cli.ini"
curl -sk "https://$ACME_IP:15000/roots/0" > "$WORK/kok.pem"

# Ziyaretçi: adresi panelin DNS'inden sorar, sertifikayı doğrular.
address() { dig +short +time=3 +tries=1 "@$IP" "$1" A | head -1; }
# Test adları laboratuvarın kendi ağındadır; varsa makinenin dışarı vekiline sorulmaz.
export no_proxy="${no_proxy:+$no_proxy,}.test" NO_PROXY="${NO_PROXY:+$NO_PROXY,}.test"
visit() { local to; to="$(address "$1")"; curl -sS -m "${T:-30}" --cacert "$WORK/kok.pem" --resolve "$1:443:$to" --resolve "$1:80:$to" "${@:3}" "https://$1${2:-/}" 2>&1; }
served() { openssl s_client -connect "$1:443" -servername "$2" </dev/null 2>/dev/null | openssl x509 -noout "${@:3}" 2>/dev/null; }
WS=(--http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==')
STATUS='' ERROR='' RELEASE=''
wait_release() {
  local end=$((SECONDS + 1500))
  while (( SECONDS < end )); do
    api GET "/api/apps/$1"; STATUS="$(json '.releases[0].status')" ERROR="$(json '.releases[0].error // ""')" RELEASE="$(json '.releases[0].id')"
    [[ "$STATUS" != live && "$STATUS" != failed ]] || return 0
    sleep 3
  done
}
expect() { wait_release "$3"; if [[ "$STATUS" == "$2" ]]; then pass "$1"; else fail "$1 — beklenen $2, gelen $STATUS: $ERROR"; api GET "/api/apps/$3/releases/$RELEASE/logs"; json '.lines[-25:][]' | sed 's/^/    /'; fi; }

echo '» 1-2. Sunucu ekleme, temiz makineye kurulum, agent bağlantısı'
must POST /api/servers "$(jq -nc --arg host "$NODE_IP" '{name:"Uzak B",slug:"uzak-b",host:$host,port:9443}')"; SRV="$(json .server.id)"
must GET "/api/servers/$SRV/install-script"; json .script > "$WORK/kur.sh"
note "kurulum betiği: $(wc -c < "$WORK/kur.sh") bayt"
vm 'cat > /root/kur.sh' < "$WORK/kur.sh"
begin=$SECONDS
if vm "${NODE_VM_SHELL:-bash} /root/kur.sh" > "$WORK/kur.log" 2>&1; then pass 'kurulum betiği temiz makinede tamamlandı'; else tail -40 "$WORK/kur.log"; die 'kurulum betiği başarısız'; fi
note "kurulum süresi: $((SECONDS - begin)) sn"
linked() { api POST "/api/servers/$SRV/test"; [[ "$CODE" == 200 && "$(json .ok)" == true ]]; }
until_ok 90 linked && pass 'agent karşılıklı TLS ile bağlandı' || die "agent bağlanamadı: $BODY"
has "uygulamaların Docker'ı rootless" rootless "$(apps_docker info -f '{{.SecurityOptions}}')"
is 'web sunucusu root değil' sp-apps "$(vm 'ps -o user= -p $(systemctl show -p MainPID --value studio-panel-node-web)' | xargs)"
is 'dışarıya yalnız beklenen portlar açık (Docker API yok)' '22 80 443 9443 9444' \
  "$(vm 'ss -Hltn' | awk '{print $4}' | grep -vE '^127\.|^\[::1\]' | sed 's/.*://' | sort -un | xargs)"
curl -sk -m 10 "https://$NODE_IP:9443/v1/info" >/dev/null 2>&1 && fail 'agent istemci sertifikasız bağlantıyı reddetmeliydi' || pass 'agent istemci sertifikasız bağlantıyı reddediyor'
is 'aktarma kapısı istemci sertifikasız kapalı' 400 "$(curl -sk -m 10 -o /dev/null -w '%{http_code}' "https://$NODE_IP:9444/")"
is 'tanınmayan alan adı sunulmuyor' 404 "$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H 'Host: baska.test' "http://$NODE_IP/")"

echo '» 3-6. Next.js yayını, alan adı, sertifika'
new_domain uzak.test; D=$DOMAIN_ID
put_file "$D" public/index.html eski-statik; publish "$D"
must POST "/api/domains/$D/ssl/request"
has 'bağlanmadan önce site panelde açık' eski-statik "$(visit uzak.test)"
app="$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" '{repo:$repo,branch:$branch}')"
next="$(jq -c '. + {root_dir:"tests/fixtures/apps/next",health_path:"/saglik",memory_mb:512}' <<< "$app")"
socket="$(jq -c '. + {root_dir:"tests/fixtures/apps/docker",data_path:"/veri",memory_mb:128}' <<< "$app")"
must POST /api/apps/detect "$(jq -c --argjson s "$SRV" '. + {root_dir:"tests/fixtures/apps/next",server_id:$s}' <<< "$app")"; is 'kaynak uzak sunucuda okunuyor' next "$(json .kind)"
begin=$SECONDS
must POST /api/apps "$(jq -c --argjson d "$D" --argjson s "$SRV" '. + {name:"magaza",domain_id:$d,server_id:$s,env:{SURUM:"bir"}}' <<< "$next")"; APP="$(json .id)"
expect 'Next.js uzak sunucuda yayında' live "$APP"
[[ "$STATUS" == live ]] || die 'uygulama yayınlanamadı'
note "ilk Next.js yayını: $((SECONDS - begin)) sn"
is 'DNS henüz panelin sunucusunda' "$IP" "$(address uzak.test)"
has 'ziyaretçi panel üzerinden uygulamayı görüyor (HTTPS)' next-bir "$(visit uzak.test)"
api PUT "/api/domains/$D/runtime" '{"runtime_type":"static"}'; is 'uzak uygulamaya bağlı ad çalışma ayarından koparılamıyor' 409 "$CODE"
must GET "/api/domains/$D/node-dns"
is 'uzak sunucuda sertifika hazır' panel "$(json .preview.site.https.source)"
is 'önizleme değişecek kayıtları gösteriyor' "uzak.test $IP $NODE_IP" "$(json '.preview.changes[0] | "\(.name) \(.from) \(.to)"')"
is 'önizleme hiçbir şeyi değiştirmedi' "$IP" "$(address uzak.test)"

# Bundan sonra site sürekli yoklanır: tek hatalı yanıt bile sayılır.
PROBE="$WORK/yoklama"; : > "$PROBE"
( while [[ ! -e "$WORK/dur" ]]; do printf '%s %s\n' "$(date +%s)" "$(T=10 visit uzak.test /saglik -o /dev/null -w '%{http_code}' | tail -c 3)" >> "$PROBE"; sleep 0.5; done ) &
bad() { grep -vc ' 200$' "$PROBE" || true; }

echo '» 5, 7. DNS geçişi ve doğrudan erişim'
must POST "/api/domains/$D/node-dns" '{"action":"switch"}'
is 'DNS uzak sunucuyu gösteriyor' "$NODE_IP" "$(address uzak.test)"
is 'www de uzak sunucuda' "$NODE_IP" "$(address www.uzak.test)"
is 'posta kaydı değişmedi' "$IP" "$(address mail.uzak.test)"
has 'ziyaretçi doğrudan uzak sunucudan alıyor' next-bir "$(visit uzak.test)"
is 'HTTP güvenli adrese yönleniyor' '301 https://uzak.test/' "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Host: uzak.test' "http://$NODE_IP/")"
sleep 5; is 'DNS geçişinde hatalı yanıt yok' 0 "$(bad)"

echo '» 6, 8. Sertifikasız alan adı: sertifikayı uzak sunucu alır; WebSocket'
new_domain soket.test; D2=$DOMAIN_ID; put_file "$D2" public/index.html x; publish "$D2"
must POST /api/apps "$(jq -c --argjson d "$D2" --argjson s "$SRV" '. + {name:"soket",domain_id:$d,server_id:$s,env:{SURUM:"s1"}}' <<< "$socket")"; APP2="$(json .id)"
expect 'ikinci uygulama yayında' live "$APP2"; FIRST="$RELEASE"
is 'WebSocket (panel üzerinden)' 101 "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "${WS[@]}" -H 'Host: soket.test' "http://$IP/")"
must POST "/api/domains/$D2/node-dns" '{"action":"switch"}'
api POST "/api/domains/$D2/node-certificate"; is 'sertifikayı uzak sunucu aldı' '200 acme' "$CODE $(json .preview.site.https.source)"
[[ "$CODE" == 200 ]] || note "$BODY"
has 'yeni alan adı HTTPS ile açılıyor' docker-s1 "$(visit soket.test)"
is 'WebSocket (HTTPS, doğrudan)' 101 "$(T=5 visit soket.test / -o /dev/null -w '%{http_code}' "${WS[@]}" | tail -c 3)"

echo '» 9-11. Otomatik yayın, bozuk yayın, geri dönüş'
must PUT "/api/apps/$APP2" "$(jq -c '. + {env:{SURUM:"s2"}}' <<< "$socket")"
must POST "/api/apps/$APP2/webhook"; path="$(json .path)" secret="$(json .secret)"
push="$(jq -nc --arg ref "refs/heads/$BRANCH" --arg after "$COMMIT" '{ref:$ref,after:$after}')"
hook() { curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -H 'X-GitHub-Event: push' -H "X-GitHub-Delivery: ci-$1" -H "X-Hub-Signature-256: sha256=$2" --data-binary "$push" "http://$IP$path"; }
is 'yanlış imza reddediliyor' 401 "$(hook 1 "$(printf '0%.0s' {1..64})")"
is 'imzalı bildirim yayını başlatıyor' 202 "$(hook 2 "$(printf %s "$push" | openssl dgst -sha256 -hmac "$secret" | sed 's/.* //')")"
expect 'otomatik yayın tamamlandı' live "$APP2"; has 'yeni sürüm açık' docker-s2 "$(visit soket.test)"
must PUT "/api/apps/$APP" "$(jq -c '. + {env:{SURUM:"iki"},build_command:"echo bozuk && exit 3"}' <<< "$next")"
must POST "/api/apps/$APP/deploy"; expect 'bozuk derleme reddedildi' failed "$APP"; has 'eski sürüm yayında' next-bir "$(visit uzak.test)"
must PUT "/api/apps/$APP2" "$(jq -c '. + {env:{SURUM:"s3",COK:"1"}}' <<< "$socket")"
must POST "/api/apps/$APP2/deploy"; expect 'çöken sürüm reddedildi' failed "$APP2"; has 'çalışan sürüm yayında' docker-s2 "$(visit soket.test)"
must POST "/api/apps/$APP2/rollback" "{\"release_id\":$FIRST}"; expect 'önceki sürüme dönüş' live "$APP2"; has 'önceki sürüm açık' docker-s1 "$(visit soket.test)"

echo '» 16. Yedek ve geri yükleme'
running() { vm "runuser -u sp-apps -- docker -H unix:///var/lib/sp-apps/run/docker.sock ps --format '{{.Names}}'" | grep '^sp-soket-' | head -1; }
write() { vm "runuser -u sp-apps -- docker -H unix:///var/lib/sp-apps/run/docker.sock exec -u 0 $(running) sh -c 'echo $1 > /veri/kayit'"; }
data() { apps_docker exec "$(running)" cat /veri/kayit 2>&1; }
write onemli
api POST "/api/backups/apps/$APP2"; is 'panel arşivi alındı' 201 "$CODE"; ARCHIVE="$(json .name)"; [[ "$CODE" == 201 ]] || note "$BODY"
has 'panel arşivinde uygulamanın verisi var' app-data.tar.gz "$(px tar -tzf "$PANEL/ops/backups/_app-soket/$ARCHIVE" 2>&1)"
write bozuldu
must DELETE "/api/apps/$APP2" '{"confirm":"soket","delete_data":true}'
is 'uzak sunucuda uygulamadan iz kalmadı' '' "$(apps_docker ps -a --format '{{.Names}}' | grep '^sp-soket-'; apps_docker volume ls -q | grep '^sp-soket')"
api POST /api/backups/apps/recover "{\"app\":\"soket\",\"name\":\"$ARCHIVE\"}"; is 'arşivden yeniden açılıyor' 201 "$CODE"; [[ "$CODE" == 201 ]] || die "$BODY"
APP2="$(json .id)"; expect 'arşivden açılan uygulama aynı uzak sunucuda yayında' live "$APP2"
is 'veri yerinde' onemli "$(data)"
has 'alan adı yeniden uygulamada, çalışan sürümün ayarıyla' docker-s1 "$(curl -s -m 20 -H 'Host: soket.test' "http://$IP/")"
must POST "/api/domains/$D2/node-dns" '{"action":"switch"}'; must POST "/api/domains/$D2/node-certificate"
has 'HTTPS yeniden uzak sunucuda' docker-s1 "$(visit soket.test)"

echo '» 13. Agent kapalı'
vm systemctl stop studio-panel-node-agent
has 'agent kapalıyken site açık' next-bir "$(visit uzak.test)"
api POST "/api/servers/$SRV/test"; is 'panel kesintiyi gösteriyor' offline "$(json .status)"
vm systemctl start studio-panel-node-agent; until_ok 90 linked && pass 'agent geri geldi' || fail "agent geri gelmedi: $BODY"

echo '» Kurulum betiği yeniden çalıştırılınca (güncelleme) site kesilmiyor'
vm "${NODE_VM_SHELL:-bash} /root/kur.sh" > "$WORK/kur2.log" 2>&1 && pass 'betik yeniden çalıştırıldı' || { tail -20 "$WORK/kur2.log"; fail 'betik yeniden çalıştırılamadı'; }
until_ok 90 linked || fail 'güncellemeden sonra agent bağlanamadı'
sleep 3; is 'buraya kadar hiç hatalı yanıt yok' 0 "$(bad)"; note "yoklama: $(wc -l < "$PROBE") istek, $(bad) hatalı"
[[ "$(bad)" == 0 ]] || grep -v ' 200$' "$PROBE" | head
touch "$WORK/dur"; wait

echo '» 12, 14. Panel kapalı, uzak sunucu yeniden başlıyor'
docker stop -t 30 "$NAME" >/dev/null
direct() { curl -sS -m 20 --cacert "$WORK/kok.pem" --resolve "$1:443:$NODE_IP" "https://$1/" 2>&1; }
has 'panel kapalıyken site açık' next-bir "$(direct uzak.test)"
vm systemctl reboot 2>/dev/null; sleep 5
back() { [[ "$(direct uzak.test)" == *next-bir* && "$(direct soket.test)" == *docker-s1* ]]; }
begin=$SECONDS; until_ok 600 back && pass 'panel kapalıyken yeniden başlayan sunucu sitelerini kendisi açtı' || fail "yeniden başlatmadan sonra: $(direct uzak.test)"
is 'uygulamaların çekirdek modülü açılışta yükleniyor' '1 nf_tables' "$(vm 'grep -c "^nf_tables " /proc/modules; cat /etc/modules-load.d/studio-panel-apps.conf' | xargs)"
note "yeniden başlatmadan siteler açılana kadar: $((SECONDS - begin)) sn"
is 'kalıcı veri duruyor' onemli "$(data)"

echo '» 15. Sertifika yenileme'
docker start "$NAME" >/dev/null; until_ok 360 panel_ready || die 'panel yeniden açılmadı'
until_ok 90 linked && pass 'panel dönünce agent bağlandı' || fail "agent: $BODY"
old="$(served "$NODE_IP" uzak.test -serial)"
vm "date -s '+62 days' >/dev/null"
renewed() { local now; now="$(served "$NODE_IP" uzak.test -serial)"; [[ -n "$now" && "$now" != "$old" ]]; }
until_ok 240 renewed && pass 'süresi yaklaşan sertifika kendiliğinden yenilendi' || fail "yenilenmedi: $(vm cat /var/lib/studio-panel-agent/web/sites.json)"
vm "date -s '-62 days' >/dev/null"
has 'yenilemeden sonra site açık' next-bir "$(visit uzak.test)"

echo '» Alan adı uzak sunucudan ayrılıyor'
must DELETE "/api/apps/$APP" '{"confirm":"magaza","delete_data":true}'
is 'DNS kendiliğinden panele döndü' "$IP" "$(address uzak.test)"
has 'eski site geri geldi' eski-statik "$(visit uzak.test)"
is 'uzak sunucu artık bu adı sunmuyor' 404 "$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H 'Host: uzak.test' "http://$NODE_IP/")"

echo '» Müşteri uygulamaları: gerçek derleme ve çalışma yalıtımı'
tenant_plan() { jq -nc --argjson s "$SRV" --argjson o "${1:-{\}}" '{name:"Musteri",max_domains:null,disk_mb:1000,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null,
  max_apps:3,max_memory_mb:1024,max_cpus:3,apps_enabled:true,allow_github:true,app_servers:[$s],build_minutes:20} + $o'; }
must POST /api/plans "$(tenant_plan)"; PLAN="$(json .plan.id)"
for who in ali veli; do
  must POST /api/customers "{\"username\":\"$who\",\"email\":\"$who@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":$PLAN}"; declare "ID_$who=$(json .id)"
  login "$WORK/$who.jar" "$who@example.com" "$TEST_PASSWORD"; [[ "$CODE" == 200 ]] || die "$who girişi: $CODE $BODY"
done
tenant_app() { # tenant_app <hesap> <ad> [ek json]: id'yi TAPP'a yazar
  api_as "$WORK/$1.jar" POST /api/apps "$(jq -c --arg n "$2" --argjson s "$SRV" --argjson o "${3:-{\}}" '. + {root_dir:"tests/fixtures/apps/pnpm",memory_mb:128,cpus:0.5,name:$n,server_id:$s} + $o' <<< "$app")"
  [[ "$CODE" == 201 ]] || die "$1/$2 açılamadı: $CODE $BODY"; TAPP="$(json .id)"
}
tenant_deploy() { api_as "$WORK/$1.jar" POST "/api/apps/$2/deploy"; [[ "$CODE" == 202 ]] || fail "$1 yayını başlamadı: $CODE $BODY"; }
# Uzak sunucuda uygulama soketi yoktur (Nginx doğrudan porta gider); çalışan sürümün yayınladığı port yoklanır.
app_code() {
  local port; port="$(apps_docker ps --filter "name=^sp-$1-" --format '{{.Ports}}' | sed -n 's/^127\.0\.0\.1:\([0-9]*\)->.*/\1/p' | head -1)"
  [[ -n "$port" ]] || { echo yok; return; }
  vm "curl -s -m 15 -o /dev/null -w '%{http_code}' http://127.0.0.1:$port/"
}
tenant_app ali site; ALI=$TAPP; expect 'birinci müşterinin uygulaması yayında' live "$ALI"
tenant_app veli site; VELI=$TAPP; expect 'ikinci müşterinin aynı adlı uygulaması yayında' live "$VELI"
A_NAME="m$ID_ali-site" V_NAME="m$ID_veli-site"
is 'her müşterinin derleyicisi (ve önbelleği) ayrı' "sp-builder-m${ID_ali}0 sp-builder-m${ID_veli}0" "$(apps_docker ps -a --format '{{.Names}}' | sed -n 's/^buildx_buildkit_\(sp-builder-m.*\)/\1/p' | sort | xargs)"
v_box="$(apps_docker ps --format '{{.Names}}' | grep "^sp-$V_NAME-")" a_box="$(apps_docker ps --format '{{.Names}}' | grep "^sp-$A_NAME-")"
v_ip="$(vm "runuser -u sp-apps -- docker -H unix:///var/lib/sp-apps/run/docker.sock inspect $v_box" | jq -r '[.[0].NetworkSettings.Networks[].IPAddress][0]')"
v_port="$(vm "runuser -u sp-apps -- docker -H unix:///var/lib/sp-apps/run/docker.sock inspect $v_box" | jq -r '[.[0].NetworkSettings.Ports | keys[]][0] | split("/")[0]')"
dial() { vm "runuser -u sp-apps -- docker -H unix:///var/lib/sp-apps/run/docker.sock exec -i $1 node" <<< "require('net').connect($3,'$2').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),5000)" >/dev/null 2>&1; echo $?; }
is 'kontrol: uygulama kendi adresine bağlanıyor' 0 "$(dial "$v_box" "$v_ip" "$v_port")"
is 'bir müşterinin uygulaması ötekine ağdan ulaşamıyor' 1 "$(dial "$a_box" "$v_ip" "$v_port")"
is 'uygulama uzak sunucunun yönetim portuna ulaşamıyor' 1 "$(dial "$a_box" 192.168.77.2 9443)"
hasnt "konteynerin içinde Docker'a yol yok" docker.sock "$(vm "runuser -u sp-apps -- docker -H unix:///var/lib/sp-apps/run/docker.sock inspect $a_box" | jq -c '.[0] | [.Mounts, .HostConfig.Binds]')"
tenant_app ali yigin '{"root_dir":"tests/fixtures/apps/compose"}'; expect 'depodan Compose çıksa da agent reddediyor' failed "$TAPP"; has 'nedeni yazıyor' 'Compose projeleri kapalı' "$ERROR"
must PUT "/api/plans/$PLAN" "$(tenant_plan '{"build_minutes":1}')"
source_of() { jq -c --argjson o "$1" '. + {root_dir:"tests/fixtures/apps/pnpm",memory_mb:128,cpus:0.5} + $o' <<< "$app"; }
must PUT "/api/apps/$ALI" "$(source_of '{"build_command":"sleep 300"}')"
begin=$SECONDS; tenant_deploy ali "$ALI"; expect 'uzayan derleme paketin süresinde durduruluyor' failed "$ALI"; has 'nedeni yazıyor' 'Derleme 1 dakikada' "$ERROR"; note "durdurma: $((SECONDS - begin)) sn"
is 'çalışan sürüm açık kaldı' 200 "$(app_code "$A_NAME")"
must PUT "/api/plans/$PLAN" "$(tenant_plan)"
must PUT "/api/apps/$ALI" "$(source_of '{"data_path":"/veri","start_command":"head -c 1200M /dev/zero > /veri/dolu; node sunucu.js"}')"
tenant_deploy ali "$ALI"; expect 'diski dolduran sürüm açılıyor' live "$ALI"
halted() { api GET "/api/apps/$ALI"; [[ "$(json '.halted // ""')" == *'disk sınırını aştı'* ]]; }
until_ok 420 halted && pass 'disk sınırını aşan uygulama durduruldu' || fail "durdurulmadı: $(json .halted)"
is 'öteki müşterinin uygulaması açık' 200 "$(app_code "$V_NAME")"
has 'verisi silinmedi' "sp-$A_NAME" "$(apps_docker volume ls -q)"
api_as "$WORK/ali.jar" POST "/api/apps/$ALI/start"; is 'yer açılmadan yeniden başlatılamıyor' 409 "$CODE"
must PUT "/api/plans/$PLAN" "$(tenant_plan '{"disk_mb":5000}')"
api_as "$WORK/ali.jar" POST "/api/apps/$ALI/start"; is 'paket büyüyünce başlatılabiliyor' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
open_again() { [[ "$(app_code "$A_NAME")" == 200 ]]; }
until_ok 120 open_again && pass 'uygulama verisiyle yeniden açıldı' || fail 'uygulama açılmadı'
for id in "$VELI"; do api_as "$WORK/veli.jar" DELETE "/api/apps/$id" "{\"confirm\":\"$V_NAME\",\"delete_data\":true}"; is 'müşteri uygulamasını sildi' 200 "$CODE"; done
is 'son uygulamayla birlikte derleyicisi de silindi' '' "$(apps_docker ps -a --format '{{.Names}}' | grep "sp-builder-m${ID_veli}0" || true)"
