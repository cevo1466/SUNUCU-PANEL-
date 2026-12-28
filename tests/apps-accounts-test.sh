#!/usr/bin/env bash
# Müşteriye ayrı uygulama ortamı: gerçek kullanıcılar, gerçek rootless Docker,
# gerçek çekirdek kotası. İki müşteriden birinin ortamı proje kotalı bir ext4
# diskindedir, öbürününki değildir.
#
#   sudo CI=true IMAGE=clean-panel:test REPO=sahip/depo COMMIT=<sha> BRANCH=<dal> tests/apps-accounts-test.sh
SUITE=hesap-ortami
# Kota servisi PrivateTmp ile çalışır ve /tmp altını görmez; panel gerçek kurulumdaki gibi /opt altında durur.
export TMPDIR=/opt
# shellcheck source=tests/apps-panel-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-panel-lib.sh"
unset TMPDIR
: "${REPO:?}" "${COMMIT:?}" "${BRANCH:?}"
mkdir -p "$ROOT/ops/scripts"
cp "$SRC/apps-accounts.sh" "$ROOT/"; cp "$SRC"/ops/scripts/{apps-quota,quota-ctl}.py "$ROOT/ops/scripts/"
accounts() { bash "$ROOT/apps-accounts.sh" "$@"; }
home() { echo "/var/lib/sp-apps-h$1"; }
account_docker() { local id="$1"; shift; docker -H "unix://$(home "$id")/run/docker.sock" "$@"; }
runtime() { api GET /api/apps/runtimes; json ".accounts[] | select(.id == $1) | $2"; }
app() { api GET "/api/apps/$1"; json "$2"; }
settings() { # settings <ad> <alan adı id> <env json> [ek json]
  jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg name "$1" --argjson domain "$2" --argjson env "$3" --argjson extra "${4:-{\}}" \
    '{name:$name,domain_id:$domain,repo:$repo,branch:$branch,root_dir:"tests/fixtures/apps/docker",memory_mb:128,cpus:0.5,env:$env} + $extra'
}
container_of() { "${@:2}" ps -q --filter "name=^sp-$1-"; }

start_with_admin
module enable >/dev/null 2>&1 || { module enable; exit 1; }
plan() { jq -nc --argjson disk "$1" '{name:"Uygulama",max_domains:null,disk_mb:$disk,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null,
  max_apps:5,max_memory_mb:1024,max_cpus:3,apps_enabled:true,allow_github:true,app_servers:[0],build_minutes:20}'; }
must POST /api/plans "$(plan 3000)"; PLAN="$(json .plan.id)"
for who in ali veli; do
  must POST /api/customers "{\"username\":\"$who\",\"email\":\"$who@example.com\",\"password\":\"$PW\",\"plan_id\":$PLAN}"; declare "$who=$(json .id)"
  request "$WORK/$who.jar" POST /api/auth/login "{\"email\":\"$who@example.com\",\"password\":\"$PW\"}"
done
new_domain defter.test; must POST "/api/customers/$ali/domains" "{\"domain_id\":$DOMAIN_ID}"; DEFTER_DOMAIN=$DOMAIN_ID

echo '» Ortak ortamda uygulama'
must POST /api/apps "$(settings defter null '{"SURUM":"bir","GIZLI":"ci-only-ali-gizlisi"}' '{"data_path":"/veri"}')"; DEFTER="$(json .id)"
expect 'uygulama ortak ortamda yayında' live "$DEFTER"
must PUT "/api/apps/$DEFTER/owner" "{\"user_id\":$ali}"
must PUT "/api/apps/$DEFTER/domain" "{\"domain_id\":$DEFTER_DOMAIN}"
has 'alan adı uygulamayı gösteriyor' docker-bir "$(site defter.test)"
apps_docker exec -u 0 "$(container_of defter apps_docker)" sh -c 'echo ali-kaydi > /veri/kayit.txt'
is 'ortam kapalı görünüyor' off "$(runtime "$ali" .state)"
api POST "/api/apps/$DEFTER/move" '{"to":"account"}'; is 'ortam açılmadan taşınamıyor' 409 "$CODE"

echo '» Ortamların açılması'
if accounts enable 99999 >/dev/null 2>&1; then fail 'olmayan hesaba ortam açılmıyor'; else pass 'olmayan hesaba ortam açılmıyor'; fi
modprobe quota_v2 2>/dev/null || true
truncate -s 20G "$WORK/disk.img"; mkfs.ext4 -q -O quota,project -E quotatype=prjquota "$WORK/disk.img"
mkdir "$WORK/disk"; mount -o loop,prjquota "$WORK/disk.img" "$WORK/disk" || { fail 'proje kotalı disk bağlanamadı (linux-modules-extra kurulu mu?)'; exit 1; }
mkdir -p "$WORK/disk/ali" "$(home "$ali")"; mount --bind "$WORK/disk/ali" "$(home "$ali")"
for id in "$ali" "$veli"; do
  begin=$SECONDS; out="$(accounts enable "$id" 2>&1)" || { printf '%s\n' "$out"; fail "ortam açılamadı ($id)"; exit 1; }
  note "ortamın açılması ($id): $((SECONDS - begin)) sn"
done
is 'ali ortamı açık' on "$(runtime "$ali" .state)"; is 'veli ortamı açık' on "$(runtime "$veli" .state)"
for id in "$ali" "$veli"; do
  uid="$(id -u "sp-apps-h$id")"
  note "boş ortamın belleği ($id): Docker $(( $(systemctl show -p MemoryCurrent --value "user@$uid.service") / 1048576 )) MB, servis $(docker stats --no-stream --format '{{.MemUsage}}' "$NAME-apps-h$id")"
done
is 'hesapların kullanıcı aralıkları ayrı' 3 "$(grep '^sp-apps' /etc/subuid | cut -d: -f2 | sort -u | wc -l)"
if module disable >/dev/null 2>&1; then fail 'ayrı ortam açıkken modül kapanmıyor'; else pass 'ayrı ortam açıkken modül kapanmıyor'; fi

echo '» Yeni uygulama hesabın ortamında kuruluyor'
request "$WORK/veli.jar" POST /api/apps "$(settings gunluk null '{"SURUM":"veli","GIZLI":"ci-only-veli-gizlisi"}' '{"data_path":"/veri"}')"; is 'müşteri uygulama açıyor' 201 "$CODE"; GUNLUK="$(json .id)"
expect 'veli uygulaması yayında' live "$GUNLUK"
is 'kaydı velinin ortamında' "$veli" "$(app "$GUNLUK" .runtime)"; GUNLUK_NAME="$(app "$GUNLUK" .name)" # müşterinin uygulama adı ön ek alır
[[ -n "$(container_of "$GUNLUK_NAME" account_docker "$veli")" && -z "$(container_of "$GUNLUK_NAME" apps_docker)" ]] && pass 'yalnız velinin Dockerında çalışıyor' || fail 'yalnız velinin Dockerında çalışıyor'

echo '» Taşıma'
request "$WORK/ali.jar" POST "/api/apps/$DEFTER/move" '{"to":"account"}'; is 'müşteri kendisi taşıyamıyor' 403 "$CODE"
request "$WORK/ali.jar" GET /api/apps/runtimes; is 'müşteri ortam listesini göremiyor' 403 "$CODE"
begin=$SECONDS; must POST "/api/apps/$DEFTER/move" '{"to":"account"}'; expect 'uygulama alinin ortamında yayında' live "$DEFTER"; note "verili uygulamanın taşınması: $((SECONDS - begin)) sn"
is 'kayıt yeni ortamda, eskisi bekliyor' "$ali 0 false" "$(app "$DEFTER" '"\(.runtime) \(.moved_from) \(.move_pending)"')"
has 'alan adı yeni kopyayı gösteriyor' docker-bir "$(site defter.test)"
new="$(container_of defter account_docker "$ali")"
is 'verisi taşındı' ali-kaydi "$(account_docker "$ali" exec "$new" cat /veri/kayit.txt)"
is 'ortam değişkeni taşındı' ci-only-ali-gizlisi "$(account_docker "$ali" exec "$new" printenv GIZLI)"
is 'eski kopya çalışmıyor' '' "$(container_of defter apps_docker)"
has 'eski verisi duruyor' defter "$(apps_docker volume ls -q)"
api POST "/api/apps/$DEFTER/move" '{"to":"shared"}'; is 'eski kopya dururken yeniden taşınmıyor' 409 "$CODE"

echo '» İki müşteri birbirine ulaşamıyor'
as_veli() { runuser -u "sp-apps-h$veli" -- "$@"; }
denied() { if "${@:2}" >/dev/null 2>&1; then fail "$1"; else pass "$1"; fi; }
is 'kontrol: veli kendi ortamını okuyor' 0 "$(as_veli ls "$(home "$veli")" >/dev/null 2>&1; echo $?)"
denied 'velinin kullanıcısı alinin dosyalarını okuyamıyor' as_veli ls "$(home "$ali")"
denied 'velinin kullanıcısı alinin Dockerına bağlanamıyor' as_veli curl -fsS -m 5 --unix-socket "$(home "$ali")/run/docker.sock" http://docker/version
denied 'velinin kullanıcısı ortak Dockera bağlanamıyor' as_veli curl -fsS -m 5 --unix-socket /var/lib/sp-apps/run/docker.sock http://docker/version
denied 'velinin kullanıcısı alinin uygulama kapısına bağlanamıyor' as_veli curl -fsS -m 5 --unix-socket "$ROOT/data/vhosts/_apps/h$ali/defter.sock" http://defter.test/
denied 'velinin kullanıcısı alinin uygulama servisine bağlanamıyor' as_veli curl -fsS -m 5 --unix-socket "$ROOT/data/state/apps/h$ali/agent.sock" http://agent/v1/info
theirs="$(container_of "$GUNLUK_NAME" account_docker "$veli")"
address="$(account_docker "$ali" inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$new")"
port="$(account_docker "$ali" inspect "$new" | jq -r '[.[0].HostConfig.PortBindings[][]][0].HostPort')"
# İki ortamın iç ağları aynı adres aralığını kullanabilir: aynı adreste velinin kendi konteyneri
# durabilir. Bu yüzden bağlantının açılmasına değil, kimin yanıt verdiğine bakılır.
ask() { account_docker "$1" exec "$2" node -e "fetch('http://$3:$4/',{signal:AbortSignal.timeout(8000)}).then(r=>r.text()).then(t=>console.log('yanit '+t)).catch(e=>console.log('ulasilamadi '+(e.cause?.code||e.name)))" 2>&1; }
closed() { case "$2" in *docker-bir*) fail "$1 — ${2:0:200}" ;; 'yanit '*|'ulasilamadi '*) pass "$1" ;; *) fail "$1 — deneme çalışmadı: ${2:0:200}" ;; esac; }
has 'kontrol: alinin uygulaması kendi adresinde yanıt veriyor' docker-bir "$(ask "$ali" "$new" "$address" 8080)"
has 'kontrol: velinin uygulaması istek atabiliyor' docker-veli "$(ask "$veli" "$theirs" 127.0.0.1 8080)"
ports() { account_docker "$1" ps -aq | xargs -r docker -H "unix://$(home "$1")/run/docker.sock" inspect | jq -r '[.[].HostConfig.PortBindings // {} | .[][].HostPort | tonumber] | "\(min) \(max)"'; }
range_ok() { local base=$((20000 + ($(id -u "sp-apps-h$1") - 64100) * 80)) low high; read -r low high < <(ports "$1"); (( low >= base && high < base + 80 )); }
range_ok "$ali" && range_ok "$veli" && pass 'her ortam kendi port aralığını kullanıyor' || fail "her ortam kendi port aralığını kullanıyor — $(ports "$ali") / $(ports "$veli")"
is 'kontrol: sunucudan alinin portu açık' 0 "$(curl -s -m 5 -o /dev/null "http://127.0.0.1:$port/"; echo $?)"
closed 'velinin uygulaması alinin ağına ulaşamıyor' "$(ask "$veli" "$theirs" "$address" 8080)"
closed 'velinin uygulaması alinin portuna sunucu üzerinden ulaşamıyor' "$(ask "$veli" "$theirs" 10.0.2.2 "$port")"
[[ "$(account_docker "$veli" ps -a; account_docker "$veli" volume ls; account_docker "$veli" images; account_docker "$veli" network ls)" != *defter* ]] && pass 'velinin Dockerında alinin izi yok' || fail 'velinin Dockerında alinin izi yok'
request "$WORK/veli.jar" GET "/api/apps/$DEFTER"; is 'veli panelden alinin uygulamasını göremiyor' 404 "$CODE"
is 'derleme önbellekleri ayrı' 1 "$(account_docker "$ali" ps -a --format '{{.Names}}' | grep -c buildx_buildkit)"

echo '» Eski kopyaya dönüş ve silme'
account_docker "$ali" exec -u 0 "$new" sh -c 'echo yeni-kayit > /veri/kayit.txt'
must POST "/api/apps/$DEFTER/move/undo"; is 'eski kopya yayında' "null -$ali" "$(app "$DEFTER" '"\(.runtime) \(.moved_from)"')"
has 'alan adı eski kopyayı gösteriyor' docker-bir "$(site defter.test)"
is 'eski kopyanın verisi eski' ali-kaydi "$(apps_docker exec "$(container_of defter apps_docker)" cat /veri/kayit.txt)"
must POST "/api/apps/$DEFTER/move/undo"; is 'yeniden yeni kopyaya dönüldü' "$ali 0" "$(app "$DEFTER" '"\(.runtime) \(.moved_from)"')"
is 'yeni kopyanın verisi kaybolmadı' yeni-kayit "$(account_docker "$ali" exec "$(container_of defter account_docker "$ali")" cat /veri/kayit.txt)"
api DELETE "/api/apps/$DEFTER/move/old" '{"confirm":"yanlis"}'; is 'ad yazılmadan eski kopya silinmiyor' 400 "$CODE"
must DELETE "/api/apps/$DEFTER/move/old" '{"confirm":"defter"}'
is 'eski kopyadan iz kalmadı' '' "$(apps_docker ps -a --format '{{.Names}}' | grep defter; apps_docker volume ls -q | grep defter)"
has 'yayındaki uygulama etkilenmedi' docker-bir "$(site defter.test)"

echo '» Yeni ortamda açılmayan uygulama'
must PUT "/api/apps/$DEFTER" "$(settings defter null '{"SURUM":"iki","COK":"1"}' '{"data_path":"/veri"}' | jq -c 'del(.name,.domain_id)')"
must POST "/api/apps/$DEFTER/move" '{"to":"shared"}'; expect 'bozuk sürümle taşıma başarısız' failed "$DEFTER"
until_ok 60 sh -c "curl -fsS -m 5 -H 'Host: defter.test' http://$IP/" || true
is 'kayıt kendi ortamına döndü' "$ali null false" "$(app "$DEFTER" '"\(.runtime) \(.moved_from) \(.move_pending)"')"
has 'eski kopya kendiliğinden açıldı' docker-bir "$(site defter.test)"
is 'verisi yerinde' yeni-kayit "$(account_docker "$ali" exec "$(container_of defter account_docker "$ali")" cat /veri/kayit.txt)"
is 'yarım kopya temizlendi' '' "$(apps_docker ps -a --format '{{.Names}}' | grep defter; apps_docker volume ls -q | grep defter)"

echo '» Disk sınırı'
limit_is() { [[ "$(runtime "$ali" .disk.limit_mb)" == "$1" ]]; }
limits() { systemctl start studio-panel-apps-limits.service || { journalctl -u studio-panel-apps-limits -n 5 --no-pager; fail 'disk sınırı servisi çalışmadı'; exit 1; }; }
until_ok 180 sh -c "grep -q '\"$ali\"' '$ROOT/data/state/apps-accounts/wanted/limits.json'" || fail 'panel sınırları yazmadı'
limits; is 'proje kotalı diskte sınırı çekirdek uyguluyor' enforced "$(runtime "$ali" .disk.quota)"
is 'kotasız diskte yalnız ölçüldüğü yazıyor' off "$(runtime "$veli" .disk.quota)"
limit="$(runtime "$ali" .disk.limit_mb)"; (( limit > 7000 && limit <= 8120 )) && pass "sınır pakete göre konuyor ($limit MB)" || fail "sınır pakete göre konuyor — $limit"
used="$(runtime "$ali" .disk.bytes)"; (( used > 50000000 )) && pass "ortamın kullanımı ölçülüyor ($((used / 1048576)) MB)" || fail "ortamın kullanımı ölçülüyor — $used"
new="$(container_of defter account_docker "$ali")"
is 'sınırın altında yazılabiliyor' 0 "$(account_docker "$ali" exec -u 0 "$new" fallocate -l 1G /veri/dolu >/dev/null 2>&1; echo $?)"
denied 'sınırın üstünü çekirdek reddediyor' account_docker "$ali" exec -u 0 "$new" fallocate -l 12G /veri/dolu
denied 'uygulama katmanına yazarak da aşılamıyor' account_docker "$ali" exec -u 0 "$new" fallocate -l 12G /tmp/dolu
has 'dolu ortamda uygulama açık' docker-bir "$(site defter.test)"
account_docker "$ali" exec -u 0 "$new" rm -f /veri/dolu /tmp/dolu
must PUT "/api/plans/$PLAN" "$(plan 1000)"
for _ in {1..30}; do limits; (( $(runtime "$ali" .disk.limit_mb) <= 6120 )) && break; sleep 2; done
limit="$(runtime "$ali" .disk.limit_mb)"; (( limit <= 6120 )) && pass "paket küçülünce sınır küçülüyor ($limit MB)" || fail "paket küçülünce sınır küçülüyor — $limit"

echo '» Yeniden başlatma, güncelleme ve kapatma'
uid="$(id -u "sp-apps-h$ali")"; systemctl restart "user@$uid.service" || {
  systemctl status --no-pager -l "user@$uid.service" 2>&1 | head -60; systemctl list-jobs --no-pager
  journalctl --no-pager -b -n 120 -o short-precise -u "user@$uid.service" -u "user-runtime-dir@$uid.service" -u systemd-logind
  runuser -u "sp-apps-h$ali" -- env XDG_RUNTIME_DIR="/run/user/$uid" systemctl --user list-jobs --no-pager
}
docker restart "$NAME-apps-h$ali" >/dev/null
until_ok 120 sh -c "curl -fsS -m 5 -H 'Host: defter.test' http://$IP/ | grep docker-bir" && pass 'ortam yeniden başlayınca uygulama geri geliyor' || fail 'ortam yeniden başlayınca uygulama geri geliyor'
before="$(docker inspect -f '{{.Id}}' "$NAME-apps-h$ali")"; accounts refresh >/dev/null 2>&1
is 'aynı sürümde servis yenilenmiyor' "$before" "$(docker inspect -f '{{.Id}}' "$NAME-apps-h$ali")"
printf 'FROM %s\nUSER root\nRUN f=/opt/panel-template/apps/api/dist/agent/bundle.mjs; echo "// yeni" >> $f\n' "$NAME:local" | docker build -q -t "$NAME:local" - >/dev/null
( while [[ ! -e "$WORK/dur" ]]; do curl -s -o /dev/null -m 5 -w '%{http_code}\n' -H 'Host: defter.test' "http://$IP/" >> "$WORK/yoklama"; sleep 0.3; done ) &
accounts refresh >/dev/null 2>&1; is 'yenileme başarılı' 0 $?
touch "$WORK/dur"; wait
[[ "$before" != "$(docker inspect -f '{{.Id}}' "$NAME-apps-h$ali")" ]] && pass 'yeni sürümde servis yenileniyor' || fail 'yeni sürümde servis yenileniyor'
is 'yenileme sırasında hatalı yanıt yok' 0 "$(grep -vc '^200$' "$WORK/yoklama" || true)"; note "yoklama: $(wc -l < "$WORK/yoklama") istek"
denied 'uygulaması olan ortam kapanmıyor' accounts disable "$ali"
must DELETE "/api/apps/$GUNLUK" "{\"confirm\":\"$GUNLUK_NAME\",\"delete_data\":true}"
is 'silinen uygulamadan iz kalmadı' '' "$(account_docker "$veli" ps -a --format '{{.Names}}' | grep gunluk; account_docker "$veli" volume ls -q | grep gunluk)"
accounts disable "$veli" >/dev/null 2>&1; is 'boş ortam kapandı' off "$(runtime "$veli" .state)"
[[ -d "$(home "$veli")" ]] && pass 'dosyaları silinmedi' || fail 'dosyaları silinmedi'
has 'alinin uygulaması açık' docker-bir "$(site defter.test)"
is 'panel çalışıyor' 200 "$(px curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health)"
umount "$(home "$ali")" 2>/dev/null || true
