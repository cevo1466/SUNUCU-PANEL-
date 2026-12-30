#!/usr/bin/env bash
# Studio Panel v3.4.0 — Self-Service Hosting & Customer Management regresyon testi.
# Yönetici, bayi, müşteri, ekip üyesi, paket yetkileri, eşzamanlı kota, alan adı gaspı,
# müşteri bazlı Cloudflare izolasyonu, DNS TXT doğrulaması ve askıya alma senaryoları.
source "$(dirname "$0")/lib.sh"
start_panel

plan() { # plan <ad> [ek alanlar]
  jq -nc --arg n "$1" --argjson o "${2:-{\}}" '{name:$n,max_domains:null,disk_mb:500,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null} + $o'
}
account() { # account <ad> <paket id|null> [role] [jar]
  local jar="${4:-$JAR}"
  api_as "$jar" POST /api/customers "$(jq -nc --arg n "$1" --argjson p "$2" --arg r "${3:-customer}" --arg w "$TEST_PASSWORD" '{username:$n,email:"\($n)@example.com",password:$w,plan_id:$p,role:$r}')"
  [[ "$CODE" == 2* ]] || die "$1 hesabı açılamadı: $CODE $BODY"
  ACCOUNT_ID="$(json .id)"
  login "$WORK/$1.jar" "$1@example.com" "$TEST_PASSWORD"; [[ "$CODE" == 200 ]] || die "$1 girişi: $CODE $BODY"
}

echo '» Geriye dönük uyumluluk ve paket yetkileri'
must POST /api/plans "$(plan EskiTarz '{"max_domains":2}')"; LEGACY_PLAN="$(json .plan.id)"
is 'eski paket biçiminde alan adı ekleme varsayılan kapalı' false "$(json .plan.allow_domain_create)"
is 'eski paket biçiminde DNS varsayılan açık' true "$(json .plan.allow_dns)"
must POST /api/plans "$(plan SelfService '{"max_domains":2,"max_subdomains":1,"max_aliases":1,"max_databases":2,"allow_domain_create":true,"allow_domain_delete":true,"allow_dns":true,"allow_ssl":true,"allow_mail":true,"allow_ftp":true,"allow_databases":true,"allow_wordpress":true,"allow_backups":true,"allow_linux_hosting":true}')"; SS_PLAN="$(json .plan.id)"
must POST /api/plans "$(plan Kisitli '{"max_domains":2,"allow_domain_create":true,"allow_domain_delete":false,"allow_subdomains":false,"allow_aliases":false,"allow_dns":false,"allow_ssl":false,"allow_mail":false,"allow_ftp":false,"allow_databases":false,"allow_wordpress":false,"allow_backups":false,"allow_windows_hosting":false}')"; LOCKED_PLAN="$(json .plan.id)"

account eski "$LEGACY_PLAN"; ESKI=$ACCOUNT_ID E="$WORK/eski.jar"
account can "$SS_PLAN"; CAN=$ACCOUNT_ID C="$WORK/can.jar"
account deniz "$SS_PLAN"; DENIZ=$ACCOUNT_ID D="$WORK/deniz.jar"
account kisitli "$LOCKED_PLAN"; KISIT=$ACCOUNT_ID K="$WORK/kisitli.jar"

api_as "$E" POST /api/domains '{"domain_name":"eski-yeni.test","dns_provider":"none"}'; is 'alan adı ekleme izni kapalı müşteri açamıyor' 403 "$CODE"
api_as "$C" GET /api/domains; is 'yeni müşteri 0 alan adı ile başlıyor' 0 "$(json '.domains|length')"
api_as "$C" GET /api/auth/me; is 'yetkiler oturumda dönüyor' 'true true' "$(json '"\(.user.rights.domain_create) \(.user.rights.domain_delete)"')"

echo '» Eşzamanlı kota yarışı (max_domains=2)'
for i in 1 2 3 4; do
  curl -s -o /dev/null -w '%{http_code}\n' -m 60 -b "$C" -H 'Content-Type: application/json' \
    -d "{\"domain_name\":\"can-$i.test\",\"dns_provider\":\"none\"}" "http://$IP/api/domains" > "$WORK/dom$i" &
done
wait
is 'aynı anda gelen 4 istekten yalnız 2 tanesi başarılı' '2 201,2 409' "$(sort "$WORK"/dom? | uniq -c | awk '{print $1" "$2}' | paste -sd,)"

api_as "$C" GET /api/domains
D1_ID="$(json '.domains[0].id')"; D1_NAME="$(json '.domains[0].domain_name')"
D2_ID="$(json '.domains[1].id')"; D2_NAME="$(json '.domains[1].domain_name')"

echo '» Çapraz müşteri izolasyonu ve alan adı gasp koruması'
api_as "$D" POST /api/domains "{\"domain_name\":\"alt.$D1_NAME\",\"dns_provider\":\"none\"}"; is 'başkasının alan adı altında domain açılamıyor' 409 "$CODE"
api_as "$D" GET "/api/domains/$D1_ID/delete-preview"; is 'başkasının silme önizlemesi kapalı' 404 "$CODE"
api_as "$D" DELETE "/api/domains/$D1_ID" "{\"confirm\":\"$D1_NAME\"}"; is 'başkasının alan adı silinemiyor' 403 "$CODE"

api_as "$C" GET "/api/domains/$D2_ID/delete-preview"; is 'silme önizlemesi okunuyor' 200 "$CODE"
api_as "$C" DELETE "/api/domains/$D2_ID" "{\"confirm\":\"$D2_NAME\"}"; is 'izinli müşteri kendi alan adını silebiliyor' 200 "$CODE"

echo '» Kapalı paket yetkileri API seviyesinde engellenir'
api_as "$K" POST /api/domains '{"domain_name":"kisitli.test","dns_provider":"none"}'; is 'kısıtlı müşteri domain ekliyor' 201 "$CODE"; KD="$(json .domain.id)"
api_as "$K" DELETE "/api/domains/$KD" '{"confirm":"kisitli.test"}'; is 'silme yetkisi kapalıyken silemiyor' 403 "$CODE"
api_as "$K" GET "/api/domains/$KD/dns"; is 'DNS yetkisi kapalı' 403 "$CODE"
api_as "$K" GET "/api/domains/$KD/ssl"; is 'SSL yetkisi kapalı' 403 "$CODE"
api_as "$K" GET "/api/domains/$KD/mail"; is 'posta yetkisi kapalı' 403 "$CODE"
api_as "$K" GET "/api/domains/$KD/ftp"; is 'FTP yetkisi kapalı' 403 "$CODE"
api_as "$K" GET "/api/domains/$KD/databases"; is 'veritabanı yetkisi kapalı' 403 "$CODE"
api_as "$K" GET "/api/domains/$KD/backups"; is 'yedekleme yetkisi kapalı' 403 "$CODE"
api_as "$K" GET /api/wordpress/sites; is 'WordPress yetkisi kapalı' 403 "$CODE"

echo '» Bayi ve paylaşılan üst limit'
must POST /api/plans "$(plan BayiSS '{"max_domains":2,"max_customers":5,"allow_domain_create":true,"allow_domain_delete":false,"allow_dns":true}')"; RPLAN="$(json .plan.id)"
account bayiss "$RPLAN" reseller; R="$WORK/bayiss.jar"
account altm "$SS_PLAN" customer "$R"; ALTM=$ACCOUNT_ID AM="$WORK/altm.jar"
api_as "$R" POST /api/domains '{"domain_name":"bayi-kendi.test","dns_provider":"none"}'; is 'bayi kendi alan adını ekliyor' 201 "$CODE"
api_as "$R" POST /api/domains "{\"domain_name\":\"bayi-musteri.test\",\"dns_provider\":\"none\",\"user_id\":$ALTM}"; is 'bayi müşterisi adına alan adı ekliyor' 201 "$CODE"; AMD="$(json .domain.id)"
api_as "$AM" POST /api/domains '{"domain_name":"bayi-asimi.test","dns_provider":"none"}'; is 'müşteri üst bayinin toplam domain sınırını aşamıyor' 409 "$CODE"
api_as "$AM" DELETE "/api/domains/$AMD" '{"confirm":"bayi-musteri.test"}'; is 'bayide kapalı silme yetkisi müşterisinde de kapalı' 403 "$CODE"

echo '» Müşteri bazlı Cloudflare izolasyonu ve DNS TXT doğrulaması'
api_as "$C" POST /api/domains '{"domain_name":"cf-yok.test","dns_provider":"cloudflare"}'; is 'kendi CF tokenı olmadan cloudflare seçilemiyor' 409 "$CODE"
must PUT /api/settings/domain-verification '{"required":true}'
api_as "$C" POST /api/domains '{"domain_name":"txt-bekliyor.test","dns_provider":"none"}'; is 'TXT doğrulaması zorunluyken 412 dönüyor' 412 "$CODE"
must PUT /api/settings/domain-verification '{"required":false}'

echo '» Askıdaki hesap alan adı ekleyemez'
must POST "/api/customers/$CAN/suspension" '{"note":"test"}'
api_as "$C" POST /api/domains '{"domain_name":"askida.test","dns_provider":"none"}'; is 'askıdaki müşteri alan adı ekleyemiyor' 403 "$CODE"
must DELETE "/api/customers/$CAN/suspension"
