#!/usr/bin/env bash
# Python, PHP, Laravel ve Nuxt projeleri: tanıma, gerçek derleme ve gerçek yanıt.
#
#   sudo IMAGE=clean-panel:test REPO=sahip/depo COMMIT=<sha> BRANCH=<dal> tests/apps-stacks-test.sh
SUITE=diller
# shellcheck source=tests/apps-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-lib.sh"
: "${REPO:?}" "${COMMIT:?}" "${BRANCH:?}"

SOCKETS="$ROOT/data/vhosts/_apps"
body() { curl -s -m 10 --unix-socket "$SOCKETS/$1.sock" "http://ornek.test${2:-/}" 2>&1; }
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' --unix-socket "$SOCKETS/$1.sock" "http://ornek.test$2"; }
look() { agent POST /detect "$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg root "tests/fixtures/apps/$1" '{repo:$repo,branch:$branch,root:$root}')"; jq -r '"\(.kind) \(.port)"' <<< "$BODY"; }
deploy() { # deploy <id> <uygulama> <env json> <kaynak json>: yayınlar ve bitmesini bekler
  local begin=$SECONDS status='' error=''
  agent POST /releases "$(jq -nc --argjson id "$1" --arg app "$2" --argjson env "$3" --argjson source "$4" '{id:$id,app:$app,env:$env,memory_mb:512,cpus:1} + $source')"
  [[ "$CODE" == 202 ]] || { fail "$2 kabul edilmedi: $CODE $BODY"; return; }
  while (( SECONDS - begin < 900 )); do
    agent GET "/releases/$1"; status="$(jq -r .status <<< "$BODY")" error="$(jq -r '.error // ""' <<< "$BODY")"
    [[ "$status" != live && "$status" != failed ]] || break
    sleep 2
  done
  if [[ "$status" == live ]]; then pass "$2 yayında"; note "$2: $((SECONDS - begin)) sn"; else
    fail "$2 yayında — gelen $status: $error"; agent GET "/releases/$1/logs"; jq -r '.lines[-50:][]' <<< "$BODY" | cut -c1-300 | sed 's/^/    /'
  fi
}
fixture() { jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg commit "$COMMIT" --arg root "tests/fixtures/apps/$1" '{repo:$repo,branch:$branch,commit:$commit,root:$root}'; }

start_panel
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }

echo '» Tanıma'
is 'Django' 'django 8000' "$(look django)"; is 'FastAPI' 'fastapi 8000' "$(look fastapi)"
is 'PHP' 'php 8080' "$(look php)"; is 'Nuxt' 'nuxt 3000' "$(look nuxt)"

echo '» Python'
deploy 1 django '{"SURUM":"d1","SECRET_KEY":"ci-only-django-key"}' "$(fixture django)"
is 'Django yetkisiz kullanıcıyla yanıt veriyor' django-d1-uid1000 "$(body django)"
has 'Django statik dosyaları toplandı' teal "$(body django /static/stil.css)"
[[ "$(apps_docker history --no-trunc sp-app/django:1)" != *ci-only-django-key* ]] && pass 'gizli anahtar imaj geçmişinde yok' || fail 'gizli anahtar imaj geçmişinde'
deploy 2 fastapi '{"SURUM":"f1"}' "$(fixture fastapi)"
is 'FastAPI yanıt veriyor' '{"ornek":"fastapi-f1"}' "$(body fastapi)"

echo '» PHP ve Laravel'
deploy 3 php '{"SURUM":"p1"}' "$(fixture php)"
is 'PHP yetkisiz kullanıcıyla, eklentileri ve paketleriyle çalışıyor' 'php-p1-uid33-composer-eksik:' "$(body php /herhangi/adres)"
is 'ön yüz derlendi' derlendi "$(body php /on-yuz.js)"
is 'gizli dosyalar kapalı' 403 "$(code php /.htaccess)"
KEY="base64:$(head -c 32 /dev/urandom | base64)"
deploy 4 laravel "$(jq -nc --arg key "$KEY" '{APP_KEY:$key,APP_ENV:"production"}')" \
  '{"repo":"laravel/laravel","branch":"13.x","health_path":"/up","start_command":"touch database/database.sqlite && php artisan migrate --force && exec apache2-foreground"}'
is 'Laravel ana sayfası açılıyor' 200 "$(code laravel /)"
has 'Laravel ön yüzü derlenmiş' /build/assets/ "$(body laravel)"

echo '» Nuxt'
deploy 5 nuxt '{"NUXT_SURUM":"n1"}' "$(fixture nuxt)"
has 'Nuxt yanıt veriyor' nuxt-n1 "$(body nuxt | sed 's/<!--[^>]*-->//g')"
note "uygulama başına bellek: $(apps_docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | grep '^sp-' | awk '{print $1, $2}' | paste -sd, -)"
