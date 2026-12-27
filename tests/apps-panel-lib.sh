#!/usr/bin/env bash
# Paneli gerçek API'siyle kullanan uygulama testlerinin ortak kısmı.
# shellcheck source=tests/apps-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-lib.sh"

IP=127.0.0.1 DNS_IP=127.0.0.2 JAR="$WORK/admin.jar" PW='Ci-only-Pass-2026'
request() { # request <çerez> <METOT> <yol> [json] [curl argümanları]
  local jar="$1" method="$2" path="$3" data="${4:-}" out; shift 3; shift || true
  out="$(curl -sS -m 200 -X "$method" -b "$jar" -c "$jar" -w '\n%{http_code}' ${data:+-H 'Content-Type: application/json' --data-binary "$data"} "$@" "http://$IP$path" 2>&1)"
  CODE="${out##*$'\n'}" BODY="${out%$'\n'*}"
}
api() { request "$JAR" "$@"; }
must() { api "$@"; [[ "$CODE" == 2* ]] || { fail "$1 $2: $CODE ${BODY:0:400}"; exit 1; }; }
json() { jq -r "$1" <<< "$BODY"; }
new_domain() { must POST /api/domains "{\"domain_name\":\"$1\",\"dns_provider\":\"local\"}"; DOMAIN_ID="$(json .domain.id)"; }
put_file() { must POST "/api/domains/$1/files" "$(jq -nc --arg p "$2" --arg c "$3" '{path:$p,content:$c}')"; }
publish() { must POST "/api/domains/$1/nginx-config"; [[ "$(json .applied)" == true ]] || { fail "Nginx ayarı uygulanmadı: $BODY"; exit 1; }; }
use_php() { must PUT "/api/domains/$1/runtime" '{"runtime_type":"php","php_version":"8.4"}'; publish "$1"; }
site() { curl -sS -m 20 -H "Host: $1" "http://$IP${2:-/}" 2>&1; }
https() { curl -sS -m 20 --cacert "$WORK/ca.crt" --resolve "$1:443:$IP" "https://$1${2:-/}" 2>&1; }
certify() { # certify <domain id> <alan adı>: test kökünden imzalı özel sertifika
  must POST "/api/domains/$1/ssl/csr" "{\"commonName\":\"$2\",\"sans\":[\"www.$2\"],\"organization\":\"CI\",\"country\":\"TR\"}"
  json .csr > "$WORK/$2.csr"
  openssl x509 -req -in "$WORK/$2.csr" -CA "$WORK/ca.crt" -CAkey "$WORK/ca.key" -CAcreateserial -days 20 -copy_extensions copy -out "$WORK/$2.crt" 2>/dev/null
  must POST "/api/domains/$1/ssl/custom" "$(jq -nc --rawfile c "$WORK/$2.crt" '{certificate:$c}')"
}
STATUS='' ERROR=''
wait_release() { # wait_release <uygulama id>: son yayın bitene kadar
  local end=$((SECONDS + 600))
  while (( SECONDS < end )); do
    api GET "/api/apps/$1"; STATUS="$(json '.releases[0].status')" ERROR="$(json '.releases[0].error // ""')" RELEASE="$(json '.releases[0].id')"
    [[ "$STATUS" != live && "$STATUS" != failed ]] || return 0
    sleep 2
  done
}
expect() { # expect <ad> <durum> <uygulama id>
  wait_release "$3"
  if [[ "$STATUS" == "$2" ]]; then pass "$1"; else
    fail "$1 — beklenen $2, gelen $STATUS: $ERROR"; api GET "/api/apps/$3/releases/$RELEASE/logs"; json '.lines[-30:][]' | sed 's/^/    /'
  fi
}
# Paneli açar, yönetici olarak girer, sertifikaları imzalayacak test kökünü kurar.
start_with_admin() {
  start_panel
  printf 'Ci-only-Admin-2026\n' | docker exec -i -w /var/www/vhosts/studio-panel "$NAME" node ops/scripts/seed-admin.mjs admin@example.com ci-admin >/dev/null
  until_ok 60 curl -fsS "http://$IP/api/health"
  must POST /api/auth/login '{"email":"admin@example.com","password":"Ci-only-Admin-2026"}'
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj '/CN=CI Kok' -keyout "$WORK/ca.key" -out "$WORK/ca.crt" 2>/dev/null
  docker cp "$WORK/ca.crt" "$NAME:/usr/local/share/ca-certificates/ci-kok.crt" >/dev/null; px update-ca-certificates >/dev/null 2>&1
}
