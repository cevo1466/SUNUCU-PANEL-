#!/usr/bin/env bash
# v3.2.0 ASP.NET Core (Linux) gercek kabul testi:
# - Dockerfile icermeyen .NET 10 LTS projesini sifirdan derle, alan adina bagla, gercek HTTPS istegi yap
# - Data Protection anahtarlariyla yeniden baslatma ve geri donus boyunca oturum devamliligi
# - Kalici dosya yukleme ve geri donuste ezilmemesi
# - Cok projeli .sln tespiti ve proje secimiyle derleme
# - Yanlis hedef sistem (klasik ASP.NET Framework / Web Forms) acik uyarisi
# - Hatali derleme ve basarisiz saglik kontrolunde son saglikli surumun korunmasi
# - Hazir ZIP paketi yukleme ve yayinlama (kaynak ZIP + hazir publish ZIP)
# - Ayni sunucuda PHP sitesi kesintisiz calismaya devam eder, Windows modulu kurulu degildir
#
#   sudo IMAGE=clean-panel:test REPO=sahip/depo COMMIT=<sha> BRANCH=<dal> tests/apps-dotnet-test.sh
SUITE=dotnet
# shellcheck source=tests/apps-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/apps-lib.sh"
: "${REPO:?}" "${COMMIT:?}" "${BRANCH:?}"

SOCKETS="$ROOT/data/vhosts/_apps"
body() { curl -s -m 10 --unix-socket "$SOCKETS/$1.sock" -H "X-Forwarded-Proto: https" "http://dotnet.test${2:-/}" 2>&1; }
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' --unix-socket "$SOCKETS/$1.sock" "http://dotnet.test$2"; }

wait_release() {
  local id="$1" label="$2" expect="${3:-live}" begin=$SECONDS status='' error=''
  while (( SECONDS - begin < 900 )); do
    agent GET "/releases/$id"
    status="$(jq -r .status <<< "$BODY")"
    error="$(jq -r '.error // ""' <<< "$BODY")"
    [[ "$status" != live && "$status" != failed ]] || break
    sleep 2
  done
  if [[ "$status" == "$expect" ]]; then
    pass "$label ($status, $((SECONDS - begin)) sn)"
  else
    fail "$label — beklenen $expect, gelen $status: $error"
    agent GET "/releases/$id/logs"
    jq -r '.lines[-40:][]' <<< "$BODY" | cut -c1-300 | sed 's/^/    /'
  fi
}

fixture() {
  jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg commit "$COMMIT" --arg root "tests/fixtures/apps/$1" \
    '{repo:$repo,branch:$branch,commit:$commit,root:$root}'
}

start_panel

echo '» 0) Windows modülü kurulu değilken temiz başlangıç'
! systemctl list-unit-files 2>/dev/null | grep -qiE 'windows|iis|mssql' \
  && pass 'Linux sunucuda Windows servisi yok' || fail 'beklenmeyen Windows servisi bulundu'

out="$(module enable 2>&1)" || { printf '%s\n' "$out"; exit 1; }

echo '» 1) Aynı sunucuda PHP sitesi yayında (kesintisiz birlikte çalışma kanıtı)'
agent POST /releases "$(jq -nc --argjson src "$(fixture php)" '{id:1,app:"phpbirlikte",env:{SURUM:"p1"},memory_mb:256,cpus:1} + $src')"
[[ "$CODE" == 202 ]] && wait_release 1 "PHP sitesi yayında" live || fail "PHP yayını kabul edilmedi: $CODE $BODY"

echo '» 2) ASP.NET Core algılama: .NET 10 LTS, çok projeli .sln, Windows-only reddi'
agent POST /detect "$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg root "tests/fixtures/apps/dotnet10" '{repo:$repo,branch:$branch,root:$root}')"
is '.NET 10 LTS algılandı (package.json Node sanılmadı)' 'dotnet 10.0 8080' "$(jq -r '"\(.kind) \(.runtime_version) \(.port)"' <<< "$BODY")"

agent POST /detect "$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg root "tests/fixtures/apps/dotnet10-multi" '{repo:$repo,branch:$branch,root:$root}')"
is 'çok projeli .sln seçim istiyor (422)' 422 "$CODE"
is 'iki web projesi aday olarak listelendi' 2 "$(jq -r '.plan.projects | length' <<< "$BODY")"

agent POST /detect "$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg root "tests/fixtures/apps/dotnet10-multi" '{repo:$repo,branch:$branch,root:$root,project_path:"WebOne/WebOne.csproj"}')"
is 'seçilen proje algılandı' 'dotnet WebOne/WebOne.csproj' "$(jq -r '"\(.kind) \(.project_file)"' <<< "$BODY")"

agent POST /detect "$(jq -nc --arg repo "$REPO" --arg branch "$BRANCH" --arg root "tests/fixtures/apps/dotnet-winonly" '{repo:$repo,branch:$branch,root:$root}')"
is 'klasik ASP.NET Framework reddedildi (422)' 422 "$CODE"
is 'Windows Hosting yönlendirmesi var' 'true' "$(jq -r '.plan.windows_only' <<< "$BODY")"

echo '» 3) Dockerfile içermeyen .NET 10 LTS yayını, HTTPS ve Data Protection oturumu'
agent POST /releases "$(jq -nc --argjson src "$(fixture dotnet10)" \
  '{id:10,app:"dotnetdemo",health_path:"/health",host:"dotnet.test",env:{APP_VERSION:"v1"},volumes:[{name:"dotnetdemo-veri",path:"/app/uploads"}],memory_mb:512,cpus:1} + $src')"
[[ "$CODE" == 202 ]] && wait_release 10 ".NET 10 LTS ilk sürüm (v1) yayında" live || fail "dotnet10 kabul edilmedi: $CODE $BODY"

resp="$(body dotnetdemo /)"
has '.NET 10 LTS v1 yanıt veriyor' 'dotnet10-v1|' "$resp"
has 'yetkisiz app kullanıcısı (uid 1654)' 'uid=1654' "$resp"
has 'ForwardedHeaders HTTPS şemasını koruyor' 'scheme=https' "$resp"
has 'Host başlığı korunuyor' 'host=dotnet.test' "$resp"

# Gerçek HTTPS testi (proxy-server uzerinden yerel kendinden imzali sertifika ile)
px sh -ec '
  mkdir -p /etc/letsencrypt/live/dotnet.test
  openssl req -x509 -nodes -newkey rsa:2048 -days 1 -subj /CN=dotnet.test \
    -keyout /etc/letsencrypt/live/dotnet.test/privkey.pem \
    -out /etc/letsencrypt/live/dotnet.test/fullchain.pem 2>/dev/null
  docker exec proxy-server mkdir -p /etc/letsencrypt/live/dotnet.test
  docker cp -L /etc/letsencrypt/live/dotnet.test/privkey.pem proxy-server:/etc/letsencrypt/live/dotnet.test/privkey.pem
  docker cp -L /etc/letsencrypt/live/dotnet.test/fullchain.pem proxy-server:/etc/letsencrypt/live/dotnet.test/fullchain.pem
  cat > /etc/nginx/conf.d/dotnet-test.conf <<EOF
server {
  listen 443 ssl;
  server_name dotnet.test;
  ssl_certificate /etc/letsencrypt/live/dotnet.test/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/dotnet.test/privkey.pem;
  location / {
    proxy_pass http://unix:/var/www/vhosts/_apps/dotnetdemo.sock;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-Host \$host;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
  }
}
EOF
  docker exec proxy-server nginx -t && docker exec proxy-server nginx -s reload
'
https_out=''
for _ in $(seq 1 25); do
  https_out="$(px curl -sk --resolve dotnet.test:443:127.0.0.1 https://dotnet.test/ 2>&1 || true)"
  [[ "$https_out" == *'dotnet10-v1|uid=1654|scheme=https|host=dotnet.test'* ]] && break
  sleep 0.25
done
has 'gerçek HTTPS isteği Nginx → Kestrel geçti' 'dotnet10-v1|uid=1654|scheme=https|host=dotnet.test' "$https_out"

# Oturum (Data Protection) token üret + kalıcı dosya yaz
dp_token="$(body dotnetdemo '/session/issue?user=melih')"
[[ -n "$dp_token" ]] && pass 'Data Protection oturum belirteci üretildi' || fail 'oturum belirteci boş'
is 'oturum doğrulanıyor' 'valid:user:melih' "$(body dotnetdemo "/session/verify?token=${dp_token}")"
is 'kalıcı dosya yazıldı' 'saved' "$(curl -s -X POST --unix-socket "$SOCKETS/dotnetdemo.sock" -d 'kalici-veri-123' http://dotnet.test/uploads)"
is 'kalıcı dosya okunuyor' 'kalici-veri-123' "$(body dotnetdemo /uploads)"

# Yeniden başlatma sonrası Data Protection oturumu ve kalıcı dosya devam etmeli
cid="$(apps_docker ps -q --filter 'label=studio-panel.app=dotnetdemo' | head -n1)"
apps_docker restart "$cid" >/dev/null
sleep 3
is 'yeniden başlatma sonrası Data Protection oturumu geçerli' 'valid:user:melih' "$(body dotnetdemo "/session/verify?token=${dp_token}")"
is 'yeniden başlatma sonrası kalıcı dosya korundu' 'kalici-veri-123' "$(body dotnetdemo /uploads)"

echo '» 4) Yeni sürüm (v2), başarısız sağlık kontrolü ve hatalı derleme koruması'
agent POST /releases "$(jq -nc --argjson src "$(fixture dotnet10)" \
  '{id:11,app:"dotnetdemo",health_path:"/health",host:"dotnet.test",env:{APP_VERSION:"v2"},volumes:[{name:"dotnetdemo-veri",path:"/app/uploads"}],memory_mb:512,cpus:1} + $src')"
[[ "$CODE" == 202 ]] && wait_release 11 ".NET 10 LTS v2 yayında" live || fail "v2 kabul edilmedi"
has 'v2 trafik alıyor' 'dotnet10-v2|' "$(body dotnetdemo /)"
is 'v2 sonrasında Data Protection oturumu hâlâ geçerli' 'valid:user:melih' "$(body dotnetdemo "/session/verify?token=${dp_token}")"
is 'v2 yeni kullanıcı dosyası yazıldı' 'saved' "$(curl -s -X POST --unix-socket "$SOCKETS/dotnetdemo.sock" -d 'v2-sonrasi-veri' http://dotnet.test/uploads)"

# Başarısız sağlık kontrolü (FAIL_HEALTH=1): v2 yayında kalmalı
agent POST /releases "$(jq -nc --argjson src "$(fixture dotnet10)" \
  '{id:12,app:"dotnetdemo",health_path:"/health",host:"dotnet.test",env:{APP_VERSION:"v3-bad",FAIL_HEALTH:"1"},volumes:[{name:"dotnetdemo-veri",path:"/app/uploads"}],memory_mb:512,cpus:1} + $src')"
[[ "$CODE" == 202 ]] && wait_release 12 "başarısız sağlık kontrolü reddedildi" failed || fail "v3-bad kabul edilmedi"
has 'sağlık hatasında son sağlıklı sürüm (v2) yayında kaldı' 'dotnet10-v2|' "$(body dotnetdemo /)"

# Hatalı derleme komutu: v2 yayında kalmalı
agent POST /releases "$(jq -nc --argjson src "$(fixture dotnet10)" \
  '{id:13,app:"dotnetdemo",build_command:"dotnet build olmayan.csproj",health_path:"/health",host:"dotnet.test",env:{APP_VERSION:"v4-err"},volumes:[{name:"dotnetdemo-veri",path:"/app/uploads"}],memory_mb:512,cpus:1} + $src')"
[[ "$CODE" == 202 ]] && wait_release 13 "hatalı derleme reddedildi" failed || fail "v4-err kabul edilmedi"
has 'derleme hatasında son sağlıklı sürüm (v2) korundu' 'dotnet10-v2|' "$(body dotnetdemo /)"

echo '» 5) Geri dönüş (v2 → v1): kalıcı kullanıcı dosyası ezilmez, oturum geçerli'
agent POST /rollback '{"id":14,"app":"dotnetdemo","target":10}'
[[ "$CODE" == 202 ]] && wait_release 14 "v1 sürümüne geri dönüldü" live || fail "geri dönüş kabul edilmedi"
has 'v1 yeniden yayında' 'dotnet10-v1|' "$(body dotnetdemo /)"
is 'geri dönüşte yeni kullanıcı dosyası ezilmedi' 'v2-sonrasi-veri' "$(body dotnetdemo /uploads)"
is 'geri dönüşte Data Protection oturumu geçerli' 'valid:user:melih' "$(body dotnetdemo "/session/verify?token=${dp_token}")"

echo '» 6) Çok projeli .sln yayını (WebOne + SharedLib referansı)'
agent POST /releases "$(jq -nc --argjson src "$(fixture dotnet10-multi)" \
  '{id:20,app:"dotnetmulti",project_path:"WebOne/WebOne.csproj",host:"multi.test",env:{},memory_mb:512,cpus:1} + $src')"
[[ "$CODE" == 202 ]] && wait_release 20 "çok projeli çözüm WebOne yayında" live || fail "multi kabul edilmedi"
is 'SharedLib proje referansı çalışıyor' 'webone:multi-shared-ok' "$(body dotnetmulti /)"

echo '» 7) ZIP kaynak paketi yükleme ve yayınlama (GitHub olmadan)'
zip_tmp="$(mktemp /tmp/sp-dotnet-zip.XXXXXX.zip)"
(cd "$(dirname "${BASH_SOURCE[0]}")/fixtures/apps/dotnet10" && python3 -c '
import os, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as zf:
    for root, _, files in os.walk("."):
        for f in files:
            p = os.path.join(root, f)
            zf.write(p, os.path.relpath(p, "."))
' "$zip_tmp")
up_resp="$(curl -s -w '\n%{http_code}' --unix-socket "$ROOT/data/state/apps/agent.sock" -X POST \
  -H 'Content-Type: application/zip' --data-binary "@$zip_tmp" http://agent/v1/archives)"
rm -f "$zip_tmp"
up_code="${up_resp##*$'\n'}"
up_body="${up_resp%$'\n'*}"
is 'ZIP paketi agent tarafından kabul edildi' 201 "$up_code"
arch_id="$(jq -r '.archive_id' <<< "$up_body")"
is 'ZIP içinden .NET 10 algılandı' 'dotnet' "$(jq -r '.plan.kind' <<< "$up_body")"
agent POST /releases "$(jq -nc --arg aid "$arch_id" \
  '{id:30,app:"dotnetzip",source_type:"zip",archive_id:$aid,health_path:"/health",host:"zip.test",env:{APP_VERSION:"zip1"},memory_mb:512,cpus:1}')"
[[ "$CODE" == 202 ]] && wait_release 30 "ZIP paketinden ASP.NET Core yayında" live || fail "ZIP yayını kabul edilmedi"
has 'ZIP uygulaması yanıt veriyor' 'dotnet10-zip1|' "$(body dotnetzip /)"

echo '» 8) Aynı sunucuda PHP sitesi kesintisiz çalışıyor & Windows ayak izi hâlâ sıfır'
is 'PHP sitesi kesintisiz çalışıyor' 'php-p1-uid33-composer-eksik:' "$(body phpbirlikte /herhangi/adres)"
[[ "$(apps_docker images --format '{{.Repository}}:{{.Tag}}')" != *windows* ]] \
  && pass 'Windows imajı indirilmedi' || fail 'beklenmeyen Windows imajı bulundu'
