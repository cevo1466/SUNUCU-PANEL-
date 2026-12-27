#!/usr/bin/env bash
# Kimlik: iki adımlı giriş, kurtarma kodları, oturumlar, parola ve işlem kaydı.
source "$(dirname "$0")/lib.sh"
start_panel

# Kodu panelin kendi koduyla değil, bağımsız bir uygulamayla (openssl) üretir.
totp() { # totp <base32 anahtar> [dilim farkı]
  local key hash offset
  key="$(base32 -d <<<"$1" | od -An -tx1 | tr -d ' \n')"
  hash="$(printf '%016x' $(($(date +%s) / 30 + ${2:-0})) | xxd -r -p | openssl dgst -sha1 -mac HMAC -macopt "hexkey:$key" | awk '{print $NF}')"
  offset=$((16#${hash:39:1} * 2))
  printf '%06d' $(((16#${hash:offset:8} & 0x7fffffff) % 1000000))
}
next_step() { sleep $((31 - $(date +%s) % 30)); }
verify() { api_as "$1" POST /api/auth/login/verify "$(jq -nc --arg c "$2" --arg k "$3" '{challenge:$c,code:$k}')"; }
code_of() { api_as "$1" GET /api/auth/me; printf '%s' "$CODE"; }

echo '» Kurulum'
api POST /api/account/two-factor/setup '{"password":"yanlis"}'; is 'kurulum parola istiyor' 403 "$CODE"
login "$WORK/diger.jar" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
must POST /api/account/two-factor/setup "{\"password\":\"$ADMIN_PASSWORD\"}"; SECRET="$(json .secret)"
has 'karekod adresi hesabı taşıyor' admin%40example.com "$(json .uri)"
login "$WORK/ara.jar" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"; is 'onaylanmamış kurulum girişi değiştirmiyor' admin "$(json .user.role)"
api POST /api/account/two-factor/enable '{"code":"000000"}'; is 'yanlış kod kurulumu tamamlamıyor' 403 "$CODE"
KOD="$(totp "$SECRET")"
api POST /api/account/two-factor/enable "{\"code\":\"$KOD\"}"; is 'doğru kodla açılıyor' 200 "$CODE"
mapfile -t RECOVERY < <(json '.recovery_codes[]'); is 'kurtarma kodları geliyor' 10 "${#RECOVERY[@]}"
is 'açan cihazın oturumu sürüyor' 200 "$(code_of "$JAR")"
is 'diğer cihazların oturumu kapandı' 401 "$(code_of "$WORK/diger.jar")"
hasnt 'anahtar veritabanında açık durmuyor' "$SECRET" "$(px sh -c "set -a; . $PANEL/.env.loopkit; psql \"\$DATABASE_URL\" -Atc 'SELECT totp_secret_enc FROM users'")"
is 'şifreleme anahtarı yalnız panele açık' 600 "$(px stat -c %a "$PANEL/ops/generated/panel-secret.key")"

echo '» Giriş'
N="$WORK/yeni.jar"
login "$N" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"; CH="$(json .challenge)"
is 'parola tek başına yetmiyor' true "$(json .two_factor_required)"
is 'ikinci adımdan önce oturum yok' 401 "$(code_of "$N")"
verify "$N" "$CH" "$KOD"; is 'kullanılmış kod reddediliyor' 401 "$CODE"
next_step; KOD="$(totp "$SECRET")"
verify "$N" "$CH" "$KOD"; is 'yeni kodla giriş' 200 "$CODE"
is 'oturum açıldı' 200 "$(code_of "$N")"
verify "$WORK/tekrar.jar" "$CH" "$KOD"; is 'biten giriş isteği yeniden kullanılamıyor' 410 "$CODE"
login "$WORK/kurtarma.jar" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"; verify "$WORK/kurtarma.jar" "$(json .challenge)" "${RECOVERY[0]}"
is 'kurtarma koduyla giriş' 200 "$CODE"
login "$WORK/k2.jar" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"; CH="$(json .challenge)"
verify "$WORK/k2.jar" "$CH" "${RECOVERY[0]}"; is 'kurtarma kodu ikinci kez geçmiyor' 401 "$CODE"
for _ in 1 2 3 4; do verify "$WORK/k2.jar" "$CH" 000000; done
verify "$WORK/k2.jar" "$CH" "${RECOVERY[1]}"; is 'beş hatadan sonra parola yeniden isteniyor' 410 "$CODE"

echo '» Oturumlar'
api GET /api/account/security
is 'kalan kurtarma kodu sayısı' 9 "$(json .two_factor.recovery_codes_left)"
is 'açık oturumlar listeleniyor' 3 "$(json '.sessions|length')"
is 'bu cihaz işaretli' 1 "$(json '[.sessions[]|select(.current)]|length')"
hasnt 'oturum listesi çerez değerini vermiyor' "$(awk '/studio_session/{print $NF}' "$JAR")" "$BODY"
OTHER="$(json '[.sessions[]|select(.current|not)][0].id')"
api DELETE "/api/account/sessions/$OTHER"; is 'tek oturum kapatılıyor' 200 "$CODE"
api DELETE /api/account/sessions; is 'diğer oturumlar kapatılıyor' 1 "$(json .closed_sessions)"
is 'kapatılan cihaz giriş ister' 401 "$(code_of "$N")"
is 'bu cihaz açık kaldı' 200 "$(code_of "$JAR")"

echo '» Müşteri'
new_domain bir.test; ONE=$DOMAIN_ID
must POST "/api/domains/$ONE/customer-account" "{\"username\":\"musteri\",\"email\":\"musteri@example.com\",\"password\":\"$TEST_PASSWORD\"}"
M="$WORK/musteri.jar"; login "$M" musteri@example.com "$TEST_PASSWORD"
ADMIN_SESSION="$(api GET /api/account/security; json '.sessions[0].id')"
api_as "$M" DELETE "/api/account/sessions/$ADMIN_SESSION"; is 'müşteri başkasının oturumunu kapatamıyor' 404 "$CODE"
api_as "$M" GET /api/audit; is 'işlem geçmişi müşteriye kapalı' 403 "$CODE"
api_as "$M" POST /api/account/two-factor/setup "{\"password\":\"$TEST_PASSWORD\"}"; MS="$(json .secret)"
api_as "$M" POST /api/account/two-factor/enable "{\"code\":\"$(totp "$MS")\"}"; is 'müşteri kendi hesabında açabiliyor' 200 "$CODE"
api GET /api/domains; is 'yönetici müşterinin durumunu görüyor' true "$(json '.domains[0].customer_two_factor')"
api_as "$M" POST "/api/domains/$ONE/customer-account/reset-two-factor"; is 'sıfırlama müşteriye kapalı' 403 "$CODE"
api POST "/api/domains/$ONE/customer-account/reset-two-factor"; is 'yönetici sıfırlayabiliyor' 200 "$CODE"
is 'sıfırlama müşterinin oturumunu kapattı' 401 "$(code_of "$M")"
login "$M" musteri@example.com "$TEST_PASSWORD"; is 'müşteri parolasıyla girebiliyor' customer "$(json .user.role)"
api_as "$M" POST /api/account/password "{\"password\":\"$TEST_PASSWORD\",\"new_password\":\"kisa\"}"; is 'zayıf yeni parola reddediliyor' 400 "$CODE"
api_as "$M" POST /api/account/password "{\"password\":\"$TEST_PASSWORD\",\"new_password\":\"Ci-yeni-Pass-2026\"}"; is 'parola değişiyor' 200 "$CODE"
login "$WORK/eski.jar" musteri@example.com "$TEST_PASSWORD"; is 'eski parola geçmiyor' 401 "$CODE"
must POST "/api/domains/$ONE/customer-account" "{\"username\":\"musteri\",\"email\":\"musteri@example.com\",\"password\":\"$TEST_PASSWORD\"}"
is 'yönetici parolayı değiştirince eski oturum kapanıyor' 401 "$(code_of "$M")"

echo '» İşlem kaydı'
put_file "$ONE" public/index.html merhaba
api DELETE "/api/domains/$ONE" '{"confirm":"yanlis"}'
api GET '/api/audit?kind=change'
is 'dosya işlemi hedefiyle kayıtlı' 'bir.test ok' "$(json '[.events[]|select(.label=="Dosya veya klasör oluşturuldu")][0]|"\(.target) \(.outcome)"')"
is 'tamamlanmayan silme işlemi kayıtlı' error "$(json '[.events[]|select(.label=="Domain silindi")][0].outcome')"
is 'müşterinin reddedilen isteği kayıtlı' denied "$(json '[.events[]|select(.actor=="musteri@example.com")][0].outcome')"
is 'gerçek istemci adresi kayıtlı' 172.30.0.1 "$(json '.events[0].ip')"
api GET '/api/audit?kind=auth'
is 'hatalı girişler kayıtlı' true "$(json '[.events[]|select(.label=="Hatalı parola")]|length>0')"
LOGGED="$(px sh -c "set -a; . $PANEL/.env.loopkit; psql \"\$DATABASE_URL\" -Atc 'SELECT * FROM audit_events'")"
leaked=0
for secret in "$TEST_PASSWORD" "$ADMIN_PASSWORD" "$SECRET" "${RECOVERY[1]}"; do [[ "$LOGGED" == *"$secret"* ]] && leaked=1; done
is 'kayıtta parola veya kod yok' '0 dolu' "$leaked ${LOGGED:+dolu}"

echo '» Kurtarma ve kapatma'
recreate_panel # deneme sayaçları da sıfırlanır
next_step
login "$WORK/sonra.jar" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"; verify "$WORK/sonra.jar" "$(json .challenge)" "$(totp "$SECRET")"
is 'panel yenilenince iki adımlı giriş çalışıyor' 200 "$CODE"
api POST /api/account/two-factor/disable "{\"password\":\"$ADMIN_PASSWORD\",\"code\":\"000000\"}"; is 'kapatmak doğru kod istiyor' 403 "$CODE"
ok 'sunucudan kurtarma betiği' px su - "$PANEL_USER" -c "cd $PANEL && set -a && . ./.env.loopkit && node ops/scripts/reset-two-factor.mjs $ADMIN_EMAIL"
login "$WORK/son.jar" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"; is 'betikten sonra parolayla giriş' admin "$(json .user.role)"
