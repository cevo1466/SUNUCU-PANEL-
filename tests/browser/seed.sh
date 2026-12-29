# shellcheck shell=bash
# Arayüz denemesinin sahte verisi. lib.sh ve start_panel'den sonra "source" edilir.
# Her satır gerçek API ile açılır: ekranların gösterdiği sayı ve durum panelin kendi ürettiğidir.
# Alan adları RFC 6761 ile ayrılmış .test altındadır.
seed_plan() { must POST /api/plans "$(jq -nc --arg n "$1" --argjson o "$2" '{name:$n,max_domains:null,disk_mb:null,max_databases:null,max_mail_accounts:null,max_ftp_accounts:null,max_cron_jobs:null} + $o')"; PLAN_ID="$(json .plan.id)"; }
seed_account() { # <ad> <paket|null> [rol]
  must POST /api/customers "$(jq -nc --arg n "$1" --argjson p "$2" --arg r "${3:-customer}" --arg w "$TEST_PASSWORD" '{username:$n,email:"\($n)@example.com",password:$w,plan_id:$p,role:$r}')"; ACCOUNT_ID="$(json .id)"
}
seed_site() { # <alan adı> <müşteri> [php|statik]
  new_domain "$1"
  if [[ "${3:-php}" == php ]]; then put_file "$DOMAIN_ID" public/index.php "<!doctype html><html lang=\"tr\"><title>$1</title><h1>$1</h1><p><?php echo 'Merhaba'; ?></p>"; use_php "$DOMAIN_ID"
  else put_file "$DOMAIN_ID" public/index.html "<!doctype html><html lang=\"tr\"><title>$1</title><h1>$1</h1>"; publish "$DOMAIN_ID"; fi
  [[ "$2" == - ]] || must POST "/api/customers/$2/domains" "{\"domain_id\":$DOMAIN_ID}"
}

seed_plan 'Başlangıç' '{"max_domains":2,"disk_mb":2048,"max_databases":2,"max_mail_accounts":5,"max_ftp_accounts":2,"max_cron_jobs":2}'; PLAN_START=$PLAN_ID
seed_plan 'Kurumsal' '{"max_domains":10,"disk_mb":20480,"max_databases":20,"max_mail_accounts":50,"max_ftp_accounts":10,"max_cron_jobs":10}'; PLAN_BUSINESS=$PLAN_ID
seed_account atolye "$PLAN_START"; ATOLYE=$ACCOUNT_ID
seed_account denizkafe "$PLAN_BUSINESS"; DENIZ=$ACCOUNT_ID
seed_account bayi "$PLAN_BUSINESS" reseller; BAYI=$ACCOUNT_ID

seed_site atolyemavi.test "$ATOLYE"; D_ATOLYE=$DOMAIN_ID
seed_site denizkafe.test "$DENIZ"; D_DENIZ=$DOMAIN_ID
# En uzun etiket ve gerçek uzunlukta ad: tabloların ve başlıkların taşmadığı bununla görülür.
seed_site yesilbahce-mimarlik-ve-peyzaj-uygulamalari-tasarim-atolyesi.test "$DENIZ" statik; D_LONG=$DOMAIN_ID
# Hiç yayınlanmamış alan adı: "eksik kurulum" durumu.
new_domain kurulumbekleyen.test; D_PENDING=$DOMAIN_ID

for box in bilgi siparis 'uzun.isimli.bir.posta.kutusu.muhasebe.departmani'; do must POST "/api/domains/$D_ATOLYE/mail" "{\"localPart\":\"$box\",\"password\":\"$TEST_PASSWORD\"}"; done
must POST "/api/domains/$D_DENIZ/mail" "{\"localPart\":\"rezervasyon\",\"password\":\"$TEST_PASSWORD\"}"
must POST "/api/domains/$D_ATOLYE/mail/aliases" '{"local_part":"iletisim","targets":["bilgi@atolyemavi.test"]}'
must POST "/api/domains/$D_ATOLYE/databases" '{"engine":"mysql","dbName":"atolye","dbUser":"atolye"}'
must POST "/api/domains/$D_DENIZ/databases" '{"engine":"postgres","dbName":"denizkafe","dbUser":"denizkafe"}'
must POST "/api/domains/$D_ATOLYE/ftp" '{"username":"atolyeftp"}'
must POST "/api/domains/$D_ATOLYE/dns" "{\"record_type\":\"TXT\",\"name\":\"dogrulama\",\"content\":\"site-dogrulama=$(printf 'a1b2c3d4%.0s' {1..14})\",\"ttl\":3600}"
must POST "/api/domains/$D_ATOLYE/dns" '{"record_type":"AAAA","name":"v6","content":"2001:db8::10","ttl":300}'
must POST "/api/domains/$D_ATOLYE/dns/local-apply"
must POST "/api/domains/$D_ATOLYE/cron" '{"name":"Gece temizliği","schedule":"0 3 * * *","command":"php public/index.php"}'
for i in 1 2 3; do put_file "$D_ATOLYE" "public/belgeler/$i-rapor.txt" "rapor $i"; done
must POST "/api/domains/$D_ATOLYE/backups"
login "$WORK/atolye.jar" atolye@example.com "$TEST_PASSWORD"
api_as "$WORK/atolye.jar" POST /api/account/members "$(jq -nc --arg w "$TEST_PASSWORD" '{username:"atolye-destek",email:"destek@example.com",password:$w,confirm_password:$w,scope:{areas:{files:"write",mail:"read"},domains:null}}')"
[[ "$CODE" == 2* ]] || die "alt kullanıcı: $CODE $BODY"
must PUT "/api/customers/$ATOLYE/subscription" "$(jq -nc --arg d "$(date -u -d '+9 days' +%F)" '{renews_at:$d,period_months:12,grace_days:7,notice_days:14,on_expiry:"notify",note:"",overrides:{}}')"
