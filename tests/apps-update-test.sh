#!/usr/bin/env bash
# Uygulamalar modülü açıkken panel güncellemesi: önce açılmayan bir sürümden
# geri dönüş, sonra gerçek güncelleme. Çalışan uygulama ikisinden de etkilenmemeli.
#
#   sudo IMAGE=clean-panel:test REPO=sahip/depo COMMIT=<sha> BRANCH=<dal> tests/apps-update-test.sh
SUITE=guncelleme
# shellcheck source=tests/apps-panel-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-panel-lib.sh"
: "${REPO:?}" "${COMMIT:?}" "${BRANCH:?}"

place() { # git pull gibi: veriye ve .env'e dokunmadan kaynağı koyar
  rsync -a --delete --exclude=/data --exclude='/.env*' --exclude=/.git --exclude=node_modules \
    --exclude=.next --exclude=dist --exclude=.pgdata --exclude=.pg-runtime "$SRC/" "$ROOT/"
  sed -i 's/"443:443\/tcp"/"127.0.0.1:443:443\/tcp"/' "$ROOT/compose.yaml"
}
# Güncelleme düğmesinin sunucu servisleri bu makineye kurulmasın.
mkdir -p "$WORK/bin"; printf '#!/bin/sh\nexit 0\n' > "$WORK/bin/systemctl"; chmod +x "$WORK/bin/systemctl"
update() { PATH="$WORK/bin:$PATH" bash "$ROOT/update.sh" > "$WORK/guncelleme.log" 2>&1; }
image_of() { docker inspect -f '{{.Image}}' "$1"; }
app_state() { apps_docker inspect -f '{{.Id}} {{.State.StartedAt}} {{.RestartCount}} {{.State.Running}}' "$APPNAME"; }
watch_sites() { # watch_sites <ad>: güncelleme bitene kadar iki siteyi yoklar
  rm -f "$WORK/dur"; : > "$WORK/$1-statik"; : > "$WORK/$1-uygulama"
  ( while [[ ! -e "$WORK/dur" ]] && kill -0 $$ 2>/dev/null; do
      [[ "$(curl -s -m 2 -H 'Host: statik.test' "http://$IP/")" == statik-site ]] || date +%s >> "$WORK/$1-statik"
      [[ "$(curl -s -m 2 -H 'Host: uygulama.test' "http://$IP/")" == docker-g1 ]] || date +%s >> "$WORK/$1-uygulama"
      sleep 0.5
    done ) &
  WATCHER=$!
}
outage() { awk 'NR == 1 {a = $1} {b = $1} END {print NR ? b - a + 1 : 0}' "$1"; }
stop_watch() { touch "$WORK/dur"; wait "$WATCHER"; note "$1: statik site $(outage "$WORK/$2-statik") sn, uygulama $(outage "$WORK/$2-uygulama") sn erişilemedi"; }

place
start_with_admin
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }

echo '» Çalışan uygulama'
new_domain statik.test; put_file "$DOMAIN_ID" public/index.html statik-site; publish "$DOMAIN_ID"
new_domain uygulama.test; publish "$DOMAIN_ID"
settings() { # settings <sürüm> [ek json]
  jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg v "$1" --argjson extra "${2:-{\}}" \
    '{repo:$repo,branch:$branch,root_dir:"tests/fixtures/apps/docker",data_path:"/veri",memory_mb:128,env:{SURUM:$v}} + $extra'
}
must POST /api/apps "$(settings g1 "{\"name\":\"kalici\",\"domain_id\":$DOMAIN_ID}")"; APP="$(json .id)"
expect 'uygulama yayında' live "$APP"; APPNAME="sp-kalici-$RELEASE"
apps_docker exec -u 0 "$APPNAME" sh -c 'echo onemli > /veri/kayit'
is 'alan adı uygulamayı gösteriyor' docker-g1 "$(site uygulama.test)"
BEFORE="$(app_state)" OLD="$(image_of "$NAME")"
is 'panel ve uygulama servisi aynı sürümde' "$OLD" "$(image_of "$NAME-apps")"

echo '» Açılmayan sürüm'
printf '#!/bin/sh\nexit 1\n' > "$ROOT/ops/scripts/boot.sh"
watch_sites bozuk; rc=0; update || rc=$?; stop_watch 'başarısız güncelleme' bozuk
is 'eski sürüme dönüldü' 1 "$rc"; [[ "$rc" == 1 ]] || tail -n 40 "$WORK/guncelleme.log"
is 'panel ve uygulama servisi eski sürümde' "$OLD $OLD" "$(image_of "$NAME") $(image_of "$NAME-apps")"
is 'uygulama hiç yeniden başlamadı' "$BEFORE" "$(app_state)"
until_ok 60 curl -fsS "http://$IP/api/health"
until_ok 60 sh -c "curl -s -m 5 -H 'Host: uygulama.test' http://$IP/ | grep -qx docker-g1"; is 'uygulama geri dönüşten sonra açık' docker-g1 "$(site uygulama.test)"
must GET /api/docker/status; is 'modül açık kaldı' true "$(json .enabled)"

echo '» Gerçek güncelleme'
place
watch_sites gercek; rc=0; update || rc=$?; stop_watch 'başarılı güncelleme' gercek
is 'güncelleme tamamlandı' 0 "$rc"; [[ "$rc" == 0 ]] || tail -n 60 "$WORK/guncelleme.log"
NEW="$(image_of "$NAME")"
[[ "$NEW" != "$OLD" ]] && pass 'panel yeni sürümde' || fail 'panel yeni sürümde'
is 'uygulama servisi de yeni sürümde' "$NEW" "$(image_of "$NAME-apps")"
is 'uygulama güncellemede de yeniden başlamadı' "$BEFORE" "$(app_state)"
until_ok 60 curl -fsS "http://$IP/api/health"
until_ok 60 sh -c "curl -s -m 5 -H 'Host: uygulama.test' http://$IP/ | grep -qx docker-g1"; is 'uygulama güncellemeden sonra açık' docker-g1 "$(site uygulama.test)"
is 'statik site açık' statik-site "$(site statik.test)"
must PUT "/api/apps/$APP" "$(settings g2)"
must POST "/api/apps/$APP/deploy"; expect 'güncellenen panelden yeni yayın' live "$APP"
is 'yeni sürüm yayında' docker-g2 "$(site uygulama.test)"
is 'uygulamanın verisi duruyor' onemli "$(apps_docker exec "sp-kalici-$RELEASE" cat /veri/kayit)"
