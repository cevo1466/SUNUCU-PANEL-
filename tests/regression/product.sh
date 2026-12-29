#!/usr/bin/env bash
# İlk kurulum adımları, hesap raporu ve isteğe bağlı lisans sağlayıcısı (yalnız sunucu içindeki test sağlayıcısı).
source "$(dirname "$0")/lib.sh"
start_panel
pg() { px su - "$PANEL_USER" -c "PGPASSWORD=ci-only-pg-password /usr/libexec/postgresql16/psql -h 127.0.0.1 -p 5433 -U studio -d studio_panel -qtAc \"$1\""; }
customer() { api POST /api/customers "{\"username\":\"$1\",\"email\":\"$1@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":null${2:+,\"role\":\"$2\"}}"; }
step() { must GET /api/onboarding; json ".steps[]|select(.key==\"$1\")|\"\(.done) \(.skipped)\""; }

echo '» İlk kurulum adımları'
is 'boş panelde site adımı bekliyor' 'false false' "$(step site)"
customer ali; is 'müşteri açılıyor' 201 "$CODE"; ALI="$(json .id)"; customer bayi reseller; BAYI="$(json .id)"
new_domain ali.test; put_file "$DOMAIN_ID" public/index.html merhaba; publish "$DOMAIN_ID"; must POST "/api/customers/$ALI/domains" "{\"domain_id\":$DOMAIN_ID}"
is 'site açılınca adım kendiliğinden tamam' 'true false' "$(step site)"; is 'müşteri adımı tamam' 'true false' "$(step customer)"
must PUT /api/onboarding/offsite '{"skipped":true}'; is 'adım atlanabiliyor' 'false true' "$(step offsite)"
must PUT /api/onboarding/offsite '{"skipped":false}'; is 'atlanan adım geri alınabiliyor' 'false false' "$(step offsite)"
api PUT /api/onboarding/uydurma '{"skipped":true}'; is 'olmayan adım reddediliyor' 400 "$CODE"

echo '» Hesap raporu'
must PUT "/api/customers/$ALI/subscription" "{\"renews_at\":\"$(date -d '+5 days' +%F)\",\"period_months\":1,\"grace_days\":3,\"notice_days\":10,\"on_expiry\":\"notify\",\"note\":\"\"}"
must GET "/api/customers/$ALI/usage?refresh=1"; must GET /api/reports/accounts
is 'yaklaşan yenileme sayılıyor' '2 1 0' "$(json '.summary|"\(.total) \(.renewing) \(.overdue)"')"
is 'kullanım raporda' true "$(json '.accounts[]|select(.username=="ali")|.usage.bytes > 0')"
pg "UPDATE users SET username='=HYPERLINK(1)' WHERE id=$BAYI" >/dev/null; api GET '/api/reports/accounts?format=csv'
has 'tablo dosyasında formül çalışmıyor' "\"'=HYPERLINK(1)\"" "$BODY"; has 'başlıklar Türkçe' '"Yenileme"' "$BODY"
login "$WORK/bayi.jar" bayi@example.com "$TEST_PASSWORD"; api_as "$WORK/bayi.jar" GET /api/reports/accounts; is 'bayi yalnız kendi müşterilerini görüyor' 0 "$(json .summary.total)"
login "$WORK/ali.jar" ali@example.com "$TEST_PASSWORD"; api_as "$WORK/ali.jar" GET /api/reports/accounts; is 'müşteriye kapalı' 403 "$CODE"

echo '» Lisans sağlayıcısı kapalıyken'
must GET /api/entitlements; is 'varsayılan kapalı, olay yok' 'none 0 null' "$(json '"\(.provider) \(.events|length) \(.problems.accounts)"')"
api_as "$WORK/ali.jar" GET /api/entitlements; is 'müşteriye kapalı' 403 "$CODE"
api POST /api/entitlements/test/events "{\"id\":\"x1\",\"kind\":\"invoice.paid\",\"user_id\":$ALI}"; is 'kapalıyken olay işlenmiyor' 409 "$CODE"

echo '» Yerel haklar yalnız yeni kaydı sınırlar'
must PUT /api/entitlements '{"provider":"local","entitlements":{"label":"Deneme","max_accounts":2,"max_domains":1,"valid_until":null}}'
customer fazla; is 'hak dolunca yeni hesap açılmıyor' 409 "$CODE"; has 'var olanların etkilenmediği yazıyor' 'etkilenmez' "$(json .error)"
api POST /api/domains '{"domain_name":"fazla.test","dns_provider":"local"}'; is 'hak dolunca yeni site açılmıyor' 409 "$CODE"
is 'var olan site çalışıyor' 200 "$(site_code ali.test)"
must PUT /api/entitlements '{"provider":"local","entitlements":{"valid_until":"2020-01-01"}}'; is 'hak süresi geçse de site çalışıyor' 200 "$(site_code ali.test)"
api_as "$WORK/ali.jar" POST "/api/domains/$DOMAIN_ID/files" '{"path":"public/a.txt","content":"a"}'; is 'hak süresi geçse de müşteri çalışabiliyor' 201 "$CODE"

echo '» Test sağlayıcısı ve olay akışı'
must PUT /api/entitlements '{"provider":"test"}'; must PUT /api/entitlements/test '{"remote":{"label":"Test","max_accounts":3},"down":false}'; is 'haklar sağlayıcıdan geliyor' 3 "$(json .entitlements.max_accounts)"
BEFORE="$(pg "SELECT renews_at FROM subscriptions WHERE user_id=$ALI")"
event() { api POST /api/entitlements/test/events "{\"id\":\"$1\",\"kind\":\"$2\",\"user_id\":$ALI,\"months\":1}"; }
event fatura-1 invoice.paid; is 'ödeme olayı işlendi' 'done false' "$(json '"\(.status) \(.duplicate)"')"
AFTER="$(pg "SELECT renews_at FROM subscriptions WHERE user_id=$ALI")"; is 'abonelik bir ay uzadı' "$(pg "SELECT (DATE '$BEFORE' + INTERVAL '1 month')::date")" "$AFTER"
event fatura-1 invoice.paid; is 'aynı olay ikinci kez uzatmıyor' "true $AFTER" "$(json .duplicate) $(pg "SELECT renews_at FROM subscriptions WHERE user_id=$ALI")"
event odeme-1 payment.failed; is 'ödeme hatası siteyi kapatmıyor' 200 "$(site_code ali.test)"
api_as "$WORK/ali.jar" GET /api/account/notices; is 'müşteriye bildirim yazıldı' 'Ödeme alınamadı' "$(json '.notices[0].title')"
must PUT /api/entitlements/test '{"remote":{"label":"Test","max_accounts":1},"down":true}'
is 'kesintide son bilinen hak geçerli' '3 true' "$(json '"\(.entitlements.max_accounts) \(.error != null)"')"
must POST "/api/customers/$ALI/subscription/renew" '{"months":1}'; is 'kesintide panel işlemi sürüyor' 200 "$CODE"
queued() { [[ "$(pg "SELECT COUNT(*) FROM billing_events WHERE direction='out' AND kind='subscription.renew' AND status='$1'")" -ge 1 ]]; }
must PUT "/api/customers/$ALI/plan" '{"plan_id":null}'; ok 'ulaşmayan olay kaybolmadı' until_ok 60 queued failed
must PUT /api/entitlements/test '{"remote":{"label":"Test","max_accounts":5},"down":false}'; must GET /api/entitlements; FAILED="$(json '[.events[]|select(.status=="failed")][0].id')"
must POST "/api/entitlements/events/$FAILED/retry"; is 'olay yeniden denenince ulaşıyor' done "$(json .status)"
is 'site bütün denemeler boyunca açık' 200 "$(site_code ali.test)"
must PUT /api/entitlements '{"provider":"none"}'; customer serbest; is 'kapatınca sınır da kalkıyor' 201 "$CODE"
