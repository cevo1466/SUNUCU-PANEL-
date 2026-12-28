#!/usr/bin/env bash
# Şifreli dış yedek: gerçek bir S3 sunucusuna (Versity S3 Gateway) gönderme,
# doğrulama, kesinti ve sunucunun tamamen kaybolması.
source "$(dirname "$0")/lib.sh"
start_panel

BUCKET="$WORK/s3/yedekler"
mkdir -p "$BUCKET"
start_s3() {
  docker run -d --name "$NAME-s3" --network "$NET" --ip "$LAN".30 -v "$WORK/s3:/data" \
    ghcr.io/versity/versitygw:v1.12.0@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158 \
    --port :7070 --access ci-only-access --secret ci-only-s3-secret --region eu-central-1 posix /data >/dev/null || die 'S3 sunucusu açılmadı'
}
start_s3
settings() { # settings <gizli anahtar> [kurtarma anahtarı] [saklanan]
  jq -nc --arg lan "$LAN" --arg s "$1" --arg r "${2:-}" --argjson k "${3:-5}" '{endpoint:"http://\($lan).30:7070",region:"eu-central-1",bucket:"yedekler",prefix:"sunucu-1",access_key:"ci-only-access",secret_key:$s,keep:$k} + (if $r=="" then {} else {recovery_key:$r} end)'
}
backup_state() { api GET "/api/domains/$D/backups"; json '.backups[0].offsite_status'; }
state_is() { [[ "$(backup_state)" == "$1" ]]; }
cli() { px su - "$PANEL_USER" -c "cd $PANEL && ops/scripts/$*"; }

new_domain dis.test; D=$DOMAIN_ID
put_file "$D" public/index.html GIZLI-ICERIK-dis-site
publish "$D"
api POST "/api/domains/$D/databases" '{"engine":"mysql","dbName":"disdb","dbUser":"disdb"}'; is 'veritabanı' 201 "$CODE"

echo '» Bağlı değilken'
must GET /api/backups/offsite; is 'dış depo kapalı geliyor' false "$(json .connected)"
api POST "/api/domains/$D/backups"; is 'dış depo olmadan yedek alınıyor' '201 true' "$CODE $(json .complete)"
is 'dış kopya yok' null "$(backup_state)"
ok 'zamanlanmış yedekleme dış depo olmadan çalışıyor' cli backup-run.sh

echo '» Bağlama'
api PUT /api/backups/offsite "$(settings yanlis-gizli-anahtar)"; is 'yanlış gizli anahtar reddediliyor' 502 "$CODE"
has 'neden anlaşılır' 'Gizli anahtar' "$(json .error)"
api PUT /api/backups/offsite "$(settings ci-only-s3-secret | jq -c '.bucket="olmayan-depo"')"; is 'olmayan depo reddediliyor' 502 "$CODE"
api PUT /api/backups/offsite "$(settings ci-only-s3-secret | jq -c '.prefix="./sunucu"')"; is 'tek noktalı klasör adı reddediliyor' 400 "$CODE"
must GET /api/backups/offsite; is 'başarısız deneme kaydedilmiyor' false "$(json .connected)"
api PUT /api/backups/offsite "$(settings ci-only-s3-secret)"; is 'depo bağlandı' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
KEY="$(json .recovery_key)"
is 'kurtarma anahtarı üretildi' 64 "${#KEY}"
must GET /api/backups/offsite; hasnt 'gizli anahtar geri verilmiyor' ci-only-s3-secret "$BODY"; hasnt 'kurtarma anahtarı durumda görünmüyor' "$KEY" "$BODY"
api POST /api/backups/offsite/recovery-key '{"password":"yanlis"}'; is 'anahtar yanlış parolayla gösterilmiyor' 403 "$CODE"
api POST /api/backups/offsite/recovery-key "{\"password\":\"$ADMIN_PASSWORD\"}"; is 'anahtar parolayla gösteriliyor' "$KEY" "$(json .recovery_key)"
must POST "/api/domains/$D/customer-account" "{\"username\":\"dismusteri\",\"email\":\"dis@example.com\",\"password\":\"$TEST_PASSWORD\"}"
CJ="$WORK/customer.jar"; login "$CJ" dis@example.com "$TEST_PASSWORD"
denied=''
for path in GET:/api/backups/offsite PUT:/api/backups/offsite DELETE:/api/backups/offsite POST:/api/backups/offsite/sync GET:/api/backups/offsite/archives POST:/api/backups/offsite/fetch POST:/api/backups/offsite/recovery-key; do
  api_as "$CJ" "${path%%:*}" "${path#*:}"; denied+="$CODE "
done
is 'müşteri dış depoya erişemiyor' '403 403 403 403 403 403 403 ' "$denied"

echo '» Gönderme'
ok 'bağlanınca eldeki yedek gönderiliyor' until_ok 60 state_is ok
api POST "/api/domains/$D/backups"; is 'yeni yedek' 201 "$CODE"; NEWEST="$(json .name)"
ok 'yeni yedek kendiliğinden gönderiliyor' until_ok 60 state_is ok
REMOTE="$BUCKET/sunucu-1/dis.test/$NEWEST.enc"
is 'dosya depoda ve şifreli' SPBACKUP1 "$(sudo head -c 9 "$REMOTE")"
if sudo sh -c "zcat -f '$REMOTE' | grep -aq 'GIZLI-ICERIK\|CREATE TABLE\|_studio-panel'"; then fail 'depoda açık içerik yok'; else pass 'depoda açık içerik yok'; fi
out="$(cli backup-verify.sh 2>&1)"; code=$?; is 'haftalık doğrulama başarılı' 0 $code; (( code == 0 )) || note "${out//$'\n'/ · }"
has 'dış kopya çözülüp yerelle karşılaştırıldı' 'yerel yedekle ayni' "$out"

echo '» Bozulma ve kesinti'
sudo cp "$REMOTE" "$WORK/saglam.enc"
sudo sh -c "printf X | dd of='$REMOTE' bs=1 seek=2000 conv=notrunc status=none"
if cli backup-verify.sh >/dev/null 2>&1; then fail 'bozulan dış kopya yakalanıyor'; else pass 'bozulan dış kopya yakalanıyor'; fi
is 'bozulma panelde görünüyor' failed "$(backup_state)"
sudo cp "$WORK/saglam.enc" "$REMOTE"
docker rm -f "$NAME-s3" >/dev/null
api POST "/api/domains/$D/backups"; is 'dış depo kapalıyken yerel yedek alınıyor' '201 true' "$CODE $(json .complete)"
ok 'gönderilemeyen yedek işaretleniyor' until_ok 90 state_is failed
is 'site bu sırada açık' GIZLI-ICERIK-dis-site "$(site dis.test)"
start_s3; sleep 2
must POST /api/backups/offsite/sync
ok 'depo dönünce eksik kopya tamamlanıyor' until_ok 60 state_is ok
must GET "/api/domains/$D/backups"; LATEST="$(json '.backups[0].name')"

echo '» Eski dış kopyaların silinmesi'
api PUT /api/backups/offsite "$(settings ci-only-s3-secret '' 2)"; is 'ayar değişiyor, anahtar aynı kalıyor' '200 null' "$CODE $(json .recovery_key)"
two_left() { [[ "$(sudo ls "$BUCKET/sunucu-1/dis.test" | wc -l)" == 2 ]]; }
ok 'yalnız son iki sürüm kalıyor' until_ok 60 two_left
ok 'en yeni sürüm duruyor' sudo test -f "$BUCKET/sunucu-1/dis.test/$LATEST.enc"

echo '» Sunucu tamamen kaybolunca'
replace_server
api PUT /api/backups/offsite "$(settings ci-only-s3-secret)"; is 'dolu depo anahtarsız bağlanmıyor' 409 "$CODE"
has 'kurtarma anahtarı isteniyor' 'kurtarma anahtarını' "$(json .error)"
OTHER="$(tr 'A-Z0-9' 'B-Z0-9A' <<<"$KEY" | tr 'ILOU' 'JMPV')"
api PUT /api/backups/offsite "$(settings ci-only-s3-secret "$OTHER")"; is 'yanlış kurtarma anahtarı reddediliyor' 409 "$CODE"
api PUT /api/backups/offsite "$(settings ci-only-s3-secret "$KEY")"; is 'doğru anahtarla bağlanıyor' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
must GET /api/backups/offsite/archives
is 'dış kopyalar listeleniyor' "$LATEST false" "$(json '[.archives[]|select(.domain_name=="dis.test")][0]|"\(.name) \(.local)"')"
is 'panel ayarlarının kopyası da depoda' true "$(json '.archives|any(.domain_name=="_panel")')"
api POST /api/backups/offsite/fetch "{\"domain_name\":\"../dis.test\",\"name\":\"$LATEST\"}"; is 'geçersiz ad reddediliyor' 400 "$CODE"
api POST /api/backups/offsite/fetch "{\"domain_name\":\"dis.test\",\"name\":\"$LATEST\"}"; is 'yedek sunucuya alındı' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
api POST /api/backups/recover "{\"domain_name\":\"dis.test\",\"name\":\"$LATEST\"}"
is 'domain dış kopyadan açıldı' '201 0 0 mysql:disdb' "$CODE $(json '.databases_failed|length') $(json '.settings.failed|length') $(json '.databases_restored|join(",")')"; [[ "$CODE" == 201 ]] || note "${BODY:0:500}"
D="$(json .domain_id)"
is 'site açılıyor' GIZLI-ICERIK-dis-site "$(site dis.test)"

echo '» Bağlantıyı kesme'
must DELETE /api/backups/offsite
api POST "/api/domains/$D/backups"; is 'yedekleme eskisi gibi sürüyor' '201 true' "$CODE $(json .complete)"
sleep 3; is 'artık dışarı gönderilmiyor' null "$(backup_state)"
ok 'dış kopyalar silinmedi' sudo test -f "$BUCKET/sunucu-1/dis.test/$LATEST.enc"
