#!/usr/bin/env bash
# Mağazanın diğer uygulamaları gerçek imajlarla: kurulum, ilk giriş, kapalı
# üyelik, güncellemede verinin taşınması ve kaldırma.
#
#   sudo IMAGE=clean-panel:test tests/apps-catalog-test.sh
SUITE=katalog
# shellcheck source=tests/apps-panel-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-panel-lib.sh"

start_with_admin
out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }
web() { # web <alan adı> <yol> [curl argümanları]
  local host="$1" path="$2"; shift 2
  curl -sS -m 30 --cacert "$WORK/ca.crt" --resolve "$host:443:$IP" "$@" "https://$host$path" 2>&1
}
status() { web "$@" -o /dev/null -w '%{http_code}'; }
install() { # install <mağaza adı>: APP, SECRET ve alan adını hazırlar
  local begin=$SECONDS
  new_domain "$1.test"; publish "$DOMAIN_ID"; certify "$DOMAIN_ID" "$1.test"
  must POST "/api/store/$1/install" "{\"name\":\"$1\",\"domain_id\":$DOMAIN_ID}"; APP="$(json .id)" SECRET="$(json '.secret.value // ""')"
  expect "$1 yayında" live "$APP"; note "$1 kurulum süresi: $((SECONDS - begin)) sn"
}
update() { must POST "/api/apps/$APP/deploy"; expect "$1 güncellendi" live "$APP"; }
closed() { # closed <mağaza adı>: gizli değer tarayıcıya ve günlüğe düşmez
  api GET "/api/apps/$APP"; local text="$BODY"; api GET "/api/apps/$APP/releases/$RELEASE/logs"
  [[ -n "$SECRET" && "$text$BODY" != *"$SECRET"* ]] && pass "$1 giriş bilgisi yeniden gösterilmiyor" || fail "$1 giriş bilgisi sızıyor"
}

echo '» Grafana'
install grafana; closed grafana
is 'üretilen parolayla giriliyor' 200 "$(status grafana.test /api/org -u "admin:$SECRET")"
is 'bilinen admin/admin parolası çalışmıyor' 401 "$(status grafana.test /api/org -u admin:admin)"
is 'pano kaydedildi' 200 "$(status grafana.test /api/dashboards/db -u "admin:$SECRET" -H 'Content-Type: application/json' -d '{"dashboard":{"uid":"deneme","title":"Deneme"}}')"
update grafana; is 'pano güncellemeden sonra duruyor' 200 "$(status grafana.test /api/dashboards/uid/deneme -u "admin:$SECRET")"

echo '» Vaultwarden'
install vaultwarden; closed vaultwarden
has 'kasa arayüzü açılıyor' Vaultwarden "$(web vaultwarden.test /)"
admin() { status vaultwarden.test /admin/ -L -c "$WORK/vw.jar" -b "$WORK/vw.jar" --data-urlencode "token=$1"; }
is 'yanlış anahtar yönetime giremiyor' 401 "$(admin yanlis)"
web vaultwarden.test /admin -c "$WORK/vw.jar" --data-urlencode "token=$SECRET" -o /dev/null
is 'üretilen anahtar yönetimi açıyor' 200 "$(status vaultwarden.test /admin/users/overview -b "$WORK/vw.jar")"
is 'kullanıcı davet edildi' 200 "$(status vaultwarden.test /admin/invite -b "$WORK/vw.jar" -H 'Content-Type: application/json' -d '{"email":"kasa@example.com"}')"
register() { web vaultwarden.test /identity/accounts/register/send-verification-email -H 'Content-Type: application/json' -d "{\"email\":\"$1\",\"name\":\"Deneme\"}" -w ' %{http_code}'; }
[[ "$(register yabanci@example.com)" == *' 400' ]] && pass 'davetsiz üyelik kapalı' || fail "davetsiz üyelik: $(register yabanci@example.com)"
[[ "$(register kasa@example.com)" == *' 200' ]] && pass 'davet edilen hesap açabiliyor' || fail "davetli üyelik: $(register kasa@example.com)"
update vaultwarden; web vaultwarden.test /admin -c "$WORK/vw.jar" --data-urlencode "token=$SECRET" -o /dev/null
has 'davet güncellemeden sonra duruyor' kasa@example.com "$(web vaultwarden.test /admin/users -b "$WORK/vw.jar")"

echo '» Gitea'
install gitea
page="$(web gitea.test /)"; has 'kurulum ekranı açılıyor' admin_name "$page"
has 'kurulum ekranında adres hazır' 'value="https://gitea.test/"' "$page"
python3 -I "$(dirname "${BASH_SOURCE[0]}")/form-values.py" admin_name=yonetici admin_email=yonetici@example.com "admin_passwd=$PW" "admin_confirm_passwd=$PW" <<< "$page" > "$WORK/form"
page="$(web gitea.test / --data-binary "@$WORK/form")"; error="$(grep -A3 'flash-error' <<< "$page" | sed 's/<[^>]*>//g' | tr -s ' \n\t' ' ' | cut -c1-300)"
is 'kurulum formu kabul edildi' '' "$error"
git_api() { status gitea.test "/api/v1$1" -u "yonetici:$PW" "${@:2}"; }
signed_in() { [[ "$(git_api /user)" == 200 ]]; }
until_ok 60 signed_in && pass 'yönetici hesabıyla giriliyor' || fail "yönetici girişi: $(git_api /user)"
is 'depo açıldı' 201 "$(git_api /user/repos -H 'Content-Type: application/json' -d '{"name":"deneme","auto_init":true}')"
is 'yeni üyelik kapalı' 403 "$(status gitea.test /user/sign_up -X POST -d 'user_name=x')"
GIT="$WORK/klon"; git -c http.sslCAInfo="$WORK/ca.crt" -c http.curloptResolve="gitea.test:443:$IP" clone -q "https://yonetici:$PW@gitea.test/yonetici/deneme.git" "$GIT" 2>&1 && [[ -f "$GIT/README.md" ]] && pass 'depo HTTPS ile klonlanıyor' || fail 'depo klonlanamadı'
update gitea; until_ok 60 signed_in; is 'depo güncellemeden sonra duruyor' 200 "$(git_api /repos/yonetici/deneme)"
is 'kurulum ekranı yeniden açılmıyor' 0 "$(web gitea.test / | grep -c admin_name)"
api DELETE "/api/apps/$APP" '{"confirm":"gitea","delete_data":true}'; is 'Gitea verisiyle kaldırıldı' 200 "$CODE"
is 'verisi kalmadı' 0 "$(apps_docker volume ls -q | grep -c gitea)"

echo '» Prometheus'
install prometheus; closed prometheus
is 'oturumsuz erişim kapalı' 401 "$(status prometheus.test /-/ready)"
is 'yanlış parola reddediliyor' 401 "$(status prometheus.test /-/ready -u admin:yanlis)"
is 'üretilen parolayla açılıyor' 200 "$(status prometheus.test /api/v1/status/runtimeinfo -u "admin:$SECRET")"
has 'sürüm bilgisi dönüyor' '"status":"success"' "$(web prometheus.test /api/v1/status/runtimeinfo -u "admin:$SECRET")"
update prometheus
is 'güncellemeden sonra oturumsuz kapalı' 401 "$(status prometheus.test /-/ready)"
is 'güncellemeden sonra parolayla açık' 200 "$(status prometheus.test /api/v1/status/runtimeinfo -u "admin:$SECRET")"

sleep 15; note "boşta bellek: $(apps_docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | grep '^sp-' | awk '{print $1, $2}' | paste -sd, -)"
api DELETE "/api/apps/$APP" '{"confirm":"prometheus","delete_data":true}'; is 'Prometheus verisiyle kaldırıldı' 200 "$CODE"
is 'Prometheus parolası temizlendi' 1 "$(px test -e /etc/nginx/conf.d/.htpasswd-prometheus.test; echo $?)"
is 'Prometheus verisi kalmadı' 0 "$(apps_docker volume ls -q | grep -c prometheus)"
