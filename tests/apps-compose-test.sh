#!/usr/bin/env bash
# Compose projesi panelden: birden çok servis, verinin korunması, bozuk sürümde
# hepsinin geri alınması, yedek ve yedekten yeniden açma.
#
#   sudo IMAGE=clean-panel:test REPO=sahip/depo COMMIT=<sha> BRANCH=<dal> tests/apps-compose-test.sh
SUITE=compose
# shellcheck source=tests/apps-panel-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-panel-lib.sh"
: "${REPO:?}" "${COMMIT:?}" "${BRANCH:?}"
settings() { # settings <env json> [ek alanlar]
  jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --argjson env "$1" --argjson more "${2:-{\}}" \
    '{repo:$repo,branch:$branch,root_dir:"tests/fixtures/apps/compose",memory_mb:256,cpus:1,env:$env} + $more'
}
side() { apps_docker ps --filter "label=studio-panel.app=depo" --filter "label=studio-panel.service=$1" --format '{{.ID}}'; }
started() { apps_docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$(side "$1")"; }
add() { curl -sS -m 20 -X POST -H 'Host: depo.test' "http://$IP/?ad=$1" 2>&1; }
shows() { [[ "$(site depo.test)" == "$1" ]]; }
redeploy() { must PUT "/api/apps/$APP" "$(settings "$1")"; must POST "/api/apps/$APP/deploy"; }

start_with_admin
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }
new_domain depo.test; DEPO=$DOMAIN_ID; put_file "$DEPO" public/index.html eski-site; publish "$DEPO"

echo '» İlk yayın'
api POST /api/apps/detect "{\"repo\":\"$REPO\",\"branch\":\"$BRANCH\",\"root_dir\":\"tests/fixtures/apps/compose\"}"
is 'birden çok servis port açınca hangisi olduğu soruluyor' 422 "$CODE"; has 'servislerin adı yazıyor' 'web, db' "$(json .error)"
must POST /api/apps "$(settings '{}' "{\"name\":\"depo\",\"compose_service\":\"web\",\"domain_id\":$DEPO}")"; APP="$(json .id)"
expect 'eksik değişkenle yayınlanmıyor' failed "$APP"; has 'eksik değişkenin adı yazıyor' DB_PAROLA "$ERROR"
is 'site eski içeriğinde kaldı' eski-site "$(site depo.test)"
begin=$SECONDS; redeploy '{"DB_PAROLA":"ci-only-db-parola"}'; expect 'Compose projesi yayında' live "$APP"; note "ilk yayın: $((SECONDS - begin)) sn"
is 'web veritabanına bağlı' compose-bir-bos "$(site depo.test)"
is 'kayıt eklendi' compose-bir-ilk "$(add ilk)"
api GET "/api/apps/$APP/releases/$RELEASE/logs"; has 'hazırlık işi çalıştı' 'tablo hazir' "$BODY"
[[ "$BODY" != *ci-only-db-parola* ]] && pass 'parola günlükte yok' || fail 'parola günlükte görünüyor'
is 'biten iş konteyner bırakmadı' '' "$(apps_docker ps -aq --filter label=studio-panel.service=hazirlik)"
is 'veritabanı sunucuda port açmıyor' '' "$(apps_docker port "$(side db)")"
is 'bellek sınırı her serviste var' '268435456 268435456' "$(apps_docker inspect -f '{{.HostConfig.Memory}}' "$(side db)" "$(side isci)" | paste -sd' ')"
must GET "/api/apps/$APP/logs?service=isci"; has 'yan servisin günlüğü okunuyor' 'isci calisiyor' "$BODY"
api GET "/api/apps/$APP/logs?service=yok"; is 'olmayan servis reddediliyor' 404 "$CODE"

echo '» Yeni sürüm'
DB="$(started db)" WORKER="$(started isci)" FIRST="$RELEASE"
( while [[ ! -e "$WORK/dur" ]]; do [[ "$(site depo.test)" == compose-* ]] && echo ok || echo hata; sleep 0.3; done > "$WORK/yoklama" ) & PROBE=$!
redeploy '{"DB_PAROLA":null,"SURUM":"iki"}'; expect 'ikinci sürüm yayında' live "$APP"; SECOND="$RELEASE"
touch "$WORK/dur"; wait "$PROBE"; note "yoklama: $(wc -l < "$WORK/yoklama") istek, $(grep -c hata "$WORK/yoklama") hatalı"
is 'yayın sırasında kesinti yok' 0 "$(grep -c hata "$WORK/yoklama")"
is 'veri korundu' compose-iki-ilk "$(site depo.test)"
is 'veritabanı yeniden başlamadı' "$DB" "$(started db)"; is 'işçi yeniden başlamadı' "$WORKER" "$(started isci)"

echo '» Bozuk sürüm ve değişen veritabanı'
redeploy '{"DB_PAROLA":null,"SURUM":"bozuk","DB_NOTU":"yeni"}'; expect 'bozuk sürüm yayına girmiyor' failed "$APP"
until_ok 30 shows compose-iki-ilk; is 'eski sürüm kendi verisiyle açık' compose-iki-ilk "$(site depo.test)"
is 'eski veritabanı geri geldi' "${DB%% *}" "$(started db | cut -d' ' -f1)"
is 'bozuk sürüm konteyner ve veri bırakmadı' '4 1' "$(apps_docker ps -aq --filter label=studio-panel.app=depo | wc -l) $(apps_docker volume ls -q | grep -c '^sp-depo_')"
is 'kayıt eklenebiliyor' compose-iki-ilk,ikinci "$(add ikinci)"
redeploy '{"DB_PAROLA":null,"SURUM":"uc","DB_NOTU":"yeni"}'; expect 'veritabanı ayarı değişen sürüm yayında' live "$APP"
is 'veri yeni veritabanı konteynerine taşındı' compose-uc-ilk,ikinci "$(site depo.test)"
[[ "$(started db)" != "$DB" ]] && pass 'veritabanı yeni ayarıyla açıldı' || fail 'veritabanı yenilenmedi'
is 'önceki verinin kopyası duruyor' 2 "$(apps_docker volume ls -q | grep -c '^sp-depo_')"
must POST "/api/apps/$APP/rollback" "{\"release_id\":$SECOND}"; expect 'geri dönüş' live "$APP"
is 'geri dönüşte kayıtlar silinmedi' compose-iki-ilk,ikinci "$(site depo.test)"

echo '» Yedek ve kaldırma'
must GET /api/backups/apps; is 'verisi olduğu biliniyor' true "$(json '.apps[]|select(.name=="depo").has_data')"
api POST "/api/backups/apps/$APP"; is 'bütün servisler yedeklendi' 201 "$CODE"; ARCHIVE="$(json .name)"; [[ "$CODE" == 201 ]] || note "$BODY"
until_ok 60 shows compose-iki-ilk,ikinci; is 'yedekten sonra yeniden açık' compose-iki-ilk,ikinci "$(site depo.test)"
is 'yedekten sonra kayıt eklendi' compose-iki-ilk,ikinci,sonra "$(add sonra)"
api DELETE "/api/apps/$APP" '{"confirm":"depo"}'; is 'uygulama silindi' 200 "$CODE"; is 'verinin durduğu söyleniyor' true "$(json .data_kept)"
is 'konteyner kalmadı' '' "$(apps_docker ps -aq --filter label=studio-panel.app=depo)"; is 'alan adı eski siteye döndü' eski-site "$(site depo.test)"
api POST /api/backups/apps/recover "{\"app\":\"depo\",\"name\":\"$ARCHIVE\"}"; is 'duran verinin üzerine yazılmıyor' 409 "$CODE"
for volume in $(apps_docker volume ls -q | grep '^sp-depo_'); do api DELETE "/api/docker/volumes/$volume"; done
must POST /api/backups/apps/recover "{\"app\":\"depo\",\"name\":\"$ARCHIVE\"}"; APP="$(json .id)"
expect 'yedekten yeniden yayınlandı' live "$APP"; is 'yedekteki veri geldi' compose-iki-ilk,ikinci "$(site depo.test)"
api DELETE "/api/apps/$APP" '{"confirm":"depo","delete_data":true}'; is 'verisiyle silindi' 200 "$CODE"
is 'veri alanı kalmadı' 0 "$(apps_docker volume ls -q | grep -c '^sp-depo_')"
