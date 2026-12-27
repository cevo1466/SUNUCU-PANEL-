#!/usr/bin/env bash
# Uygulama yayınlama: kaynak GitHub'dan gelir, gerçek derleme ve gerçek trafik.
# Örnek uygulamalar tests/fixtures/apps içindedir; COMMIT GitHub'da olmalı.
#
#   sudo IMAGE=clean-panel:test REPO=sahip/depo COMMIT=<sha> BRANCH=<dal> tests/apps-deploy-test.sh
SUITE=yayin
# shellcheck source=tests/apps-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-lib.sh"
: "${REPO:?}" "${COMMIT:?}" "${BRANCH:?}"

SOCKETS="$ROOT/data/vhosts/_apps"
body() { curl -s -m 10 --unix-socket "$SOCKETS/$1.sock" "http://ornek.test${2:-/}" 2>&1; }
release() { # release <id> <uygulama> <örnek klasörü> <env json> [ek json]
  agent POST /releases "$(jq -nc --argjson id "$1" --arg app "$2" --arg root "tests/fixtures/apps/$3" --argjson env "$4" --argjson extra "${5:-{\}}" \
    --arg repo "$REPO" --arg branch "$BRANCH" --arg commit "$COMMIT" \
    '{id:$id,app:$app,repo:$repo,branch:$branch,commit:$commit,root:$root,env:$env,memory_mb:384,cpus:1} + $extra')"
  [[ "$CODE" == 202 ]] || fail "yayınlama $1 kabul edilmedi: $CODE $BODY"
}
STATUS='' ERROR=''
wait_release() { # wait_release <id>: bitene kadar bekler
  local end=$((SECONDS + 600))
  while (( SECONDS < end )); do
    agent GET "/releases/$1"; STATUS="$(jq -r .status <<< "$BODY")" ERROR="$(jq -r '.error // ""' <<< "$BODY")"
    [[ "$STATUS" != live && "$STATUS" != failed ]] || return 0
    sleep 1
  done
}
expect() { # expect <ad> <durum> <id>
  wait_release "$3"
  if [[ "$STATUS" == "$2" ]]; then pass "$1"; else
    fail "$1 — beklenen $2, gelen $STATUS: $ERROR"; agent GET "/releases/$3/logs"; jq -r '.lines[-40:][]' <<< "$BODY" | sed 's/^/    /'
  fi
}
logs() { agent GET "/releases/$1/logs"; jq -r '.lines[]' <<< "$BODY"; }

start_panel
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }

echo '» Kaynağı tanıma'
look() { agent POST /detect "$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg root "$1" '{repo:$repo,branch:$branch,root:$root}')"; }
look tests/fixtures/apps/next; is 'Next.js tanınıyor' next "$(jq -r .kind <<< "$BODY")"
look tests/fixtures/apps/statik; is 'statik site tanınıyor' static "$(jq -r .kind <<< "$BODY")"
look tests/fixtures/apps/docker; is 'Dockerfile ve portu tanınıyor' 'dockerfile 8080' "$(jq -r '"\(.kind) \(.port)"' <<< "$BODY")"
look yok/klasor; is 'olmayan klasör' 422 "$CODE"
agent POST /detect '{"repo":"ornek-firma-yok-12345/ozel-depo","branch":"main"}'; has 'erişilemeyen depo anlaşılır hata veriyor' 'Depoya erişilemedi' "$BODY"

echo '» İlk yayın (Next.js)'
begin=$SECONDS
release 1 magaza next '{"SURUM":"bir","NEXT_PUBLIC_ETIKET":"acik","PAROLA":"ci-only-cok-gizli"}' '{"health_path":"/saglik","build_command":"echo deger=$PAROLA && npm run build"}'
expect 'yayında' live 1
note "ilk Next.js yayını (derleyici indirme dahil): $((SECONDS - begin)) sn"
has 'uygulama açılıyor, derleme değişkeni yerinde' next-bir-acik "$(body magaza)"
is 'commit doğru' "$COMMIT" "$(agent GET /releases/1; jq -r .commit <<< "$BODY")"
text="$(logs 1)"
has 'derleme günlüğü var' 'Derleme başladı' "$text"
has 'gizli değer günlükte maskeli' 'deger=***' "$text"
[[ "$text" != *ci-only-cok-gizli* ]] && pass 'gizli değer günlükte yok' || fail 'gizli değer günlüğe yazıldı'
[[ "$(apps_docker history --no-trunc sp-app/magaza:1)" != *ci-only-cok-gizli* ]] && pass 'gizli değer imaj geçmişinde yok' || fail 'gizli değer imaj geçmişinde'
is 'derleyici boşta bellek tutmuyor' '' "$(apps_docker ps --format '{{.Names}}' | grep buildx || true)"
is 'derleyici sınırlı' true "$(apps_docker inspect buildx_buildkit_sp-builder0 | jq '.[0].HostConfig | .Memory > 0 and .Memory <= 4294967296 and .CpuQuota > 0')"
is 'uygulama portu yalnız sunucunun kendisine açık' '127.0.0.1 true' "$(apps_docker inspect sp-magaza-1 | jq -r '[.[0].HostConfig.PortBindings[][]] | .[0] | "\(.HostIp) \((.HostPort | tonumber) < 32768)"')"
is 'uygulama sınırı uygulanıyor' 402653184 "$(apps_docker exec sp-magaza-1 cat /sys/fs/cgroup/memory.max)"
is 'Nginx kullanıcısı sokete ulaşıyor' 200 "$(px docker exec -u nginx proxy-server curl -s -o /dev/null -w '%{http_code}' --unix-socket /var/www/vhosts/_apps/magaza.sock http://ornek.test/)"
is 'site kullanıcısı sokete ulaşamıyor' 7 "$(docker exec -u 20001 "$NAME" curl -s -o /dev/null --unix-socket /var/www/vhosts/_apps/magaza.sock http://ornek.test/; echo $?)"

# Bundan sonra uygulama saniyede ~5 kez yoklanır; tek hatalı yanıt bile sayılır.
PROBE="$WORK/yoklama"
( while [[ ! -e "$WORK/dur" ]]; do printf '%s\n' "$(curl -s -o /dev/null -m 5 -w '%{http_code}' --unix-socket "$SOCKETS/magaza.sock" http://ornek.test/saglik)" >> "$PROBE"; sleep 0.2; done ) &

echo '» Yeni sürüm, bozuk sürümler, geri dönüş'
begin=$SECONDS
release 2 magaza next '{"SURUM":"iki"}' '{"health_path":"/saglik"}'
agent POST /releases "$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" '{id:90,app:"magaza",repo:$repo,branch:$branch,memory_mb:384,cpus:1}')"; is 'aynı anda ikinci yayın reddediliyor' 409 "$CODE"
expect 'ikinci sürüm yayında' live 2; note "ikinci Next.js yayını: $((SECONDS - begin)) sn"
has 'yeni sürüm açılıyor' next-iki "$(body magaza)"
release 3 magaza next '{"SURUM":"uc"}' '{"build_command":"echo bozuk-derleme && exit 3"}'
expect 'bozuk derleme reddediliyor' failed 3; has 'nedeni yazıyor' 'Derleme başarısız' "$ERROR"
has 'eski sürüm yayında' next-iki "$(body magaza)"
release 4 magaza next '{"SURUM":"dort","BOZUK":"1"}' '{"health_path":"/saglik"}'
expect 'sağlıksız sürüm reddediliyor' failed 4; has 'hangi kontrolün kaldığı yazıyor' '/saglik: 500 yanıtı' "$ERROR"
has 'eski sürüm yine yayında' next-iki "$(body magaza)"
is 'başarısız sürüm iz bırakmıyor' '' "$(apps_docker ps -a --format '{{.Names}}' | grep -E 'magaza-[34]$' || true)$(apps_docker images -q sp-app/magaza:3)$(apps_docker images -q sp-app/magaza:4)"
agent POST /rollback '{"id":5,"app":"magaza","target":1}'; is 'geri dönüş kabul edildi' 202 "$CODE"
expect 'geri dönüş tamamlandı' live 5; has 'ilk sürüm yeniden açılıyor' next-bir "$(body magaza)"
touch "$WORK/dur"; wait
total="$(wc -l < "$PROBE")"; bad="$(grep -vc '^200$' "$PROBE" || true)"
is 'yayınlar ve geri dönüş sırasında hiç hatalı yanıt yok' 0 "$bad"; note "yoklama: $total istek, $bad hatalı"

echo '» Diğer türler ve yalıtım'
release 6 vitrin statik '{}'; release 9 paket pnpm '{}'; release 7 soket docker '{"SURUM":"d1"}' '{"volumes":[{"name":"soket","path":"/veri"}]}'
expect 'statik uygulama yayında' live 6; has 'statik içerik' statik-ornek "$(body vitrin)"
expect 'pnpm projesi yayında' live 9; has 'pnpm içeriği' pnpm-ornek "$(body paket)"
expect 'Dockerfile uygulaması yayında' live 7; has 'Dockerfile içeriği' docker-d1 "$(body soket)"
is 'WebSocket geçiyor' 101 "$(curl -s -o /dev/null -m 5 -w '%{http_code}' --http1.1 --unix-socket "$SOCKETS/soket.sock" -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' http://ornek.test/)"
other="$(apps_docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' sp-soket-7)"
connect() { apps_docker exec "$1" node -e "require('net').connect(${3},'${2}').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),4000)"; echo $?; }
is 'kontrol: uygulama kendi adresine bağlanıyor' 0 "$(connect sp-soket-7 "$other" 8080)"
is 'bir uygulama diğerine ulaşamıyor' 1 "$(connect sp-magaza-1 "$other" 8080)"
release 8 soket docker '{"COK":"1"}'; expect 'çöken uygulama reddediliyor' failed 8
has 'uygulamanın kendi hatası günlükte' 'bilerek çöktü' "$(logs 8)"; has 'eskisi yayında' docker-d1 "$(body soket)"
id="$(apps_docker ps -q --filter name=sp-soket-7)"; agent DELETE "/containers/$id"; is 'uygulama konteyneri Docker sayfasından silinemiyor' 409 "$CODE"

echo '» Servis yeniden başlayınca'
docker restart "$NAME-apps" >/dev/null
until_ok 30 sh -c "curl -fsS -m 3 --unix-socket '$SOCKETS/magaza.sock' http://ornek.test/" && pass 'uygulamalar agent açılınca geri geliyor' || fail 'agent açılınca uygulama gelmedi'
agent DELETE /apps/soket; is 'uygulama silindi' 200 "$CODE"
is 'konteyneri ve soketi kalmadı' '' "$(apps_docker ps -a --format '{{.Names}}' | grep soket || true)$(ls "$SOCKETS" | grep soket || true)"
has 'kalıcı verisi duruyor' sp-soket "$(apps_docker volume ls -q)"
has 'diğer uygulama etkilenmedi' next-bir "$(body magaza)"
is 'panel çalışıyor' 200 "$(px curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health)"
