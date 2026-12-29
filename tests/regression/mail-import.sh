#!/usr/bin/env bash
# İki ayrı posta sistemi arasında gerçek teslimat, IMAP ile taşıma ve kimlik doğrulamalı SMTP aktarımı.
source "$(dirname "$0")/lib.sh"

# İkinci sistem: aynı imajın ayrı ağ adresi ve ayrı verisi olan ikinci kopyası.
OTHER="$NAME-kaynak"; OTHER_IP="${IP%.*}.20"
trap 'docker rm -f "$OTHER" >/dev/null 2>&1; finish' EXIT
start_panel
MAIN_NAME="$NAME" MAIN_IP="$IP" MAIN_DATA="$DATA" MAIN_JAR="$JAR"
on_other() { NAME="$OTHER" IP="$OTHER_IP" DATA="$WORK/kaynak" JAR="$WORK/kaynak.jar"; }
on_main() { NAME="$MAIN_NAME" IP="$MAIN_IP" DATA="$MAIN_DATA" JAR="$MAIN_JAR"; }

on_other; touch "$JAR"; first_boot
new_domain kaynak.test; K=$DOMAIN_ID
must POST "/api/domains/$K/mail" "{\"localPart\":\"eski\",\"password\":\"$TEST_PASSWORD\",\"quotaMb\":null}"
# Gerçekte her sunucunun adı ayrıdır; aynı olsaydı Postfix kendine döndüğünü sanırdı.
px postconf -e 'myhostname = mail.kaynak.test'; px postfix reload >/dev/null 2>&1
on_main
new_domain hedef.test; H=$DOMAIN_ID
must POST "/api/domains/$H/mail" "{\"localPart\":\"yeni\",\"password\":\"$TEST_PASSWORD\",\"quotaMb\":null}"; ACCOUNT="$(json .account.id)"

append() { # append <klasör (IMAP adı)> <konu> <gün> <bayrak> [ek boyutu KB]
  local body=""; (( ${5:-0} == 0 )) || body="$(head -c "$(($5 * 1024))" /dev/urandom | base64 -w 76)"
  { printf 'From: =?UTF-8?B?w4dhxJ9sYQ==?= <cagla@dis.test>\r\nTo: eski@kaynak.test\r\nSubject: %s\r\nDate: %s 10:00:00 +0300\r\n' "$2" "$3"
    [[ "$2" == kimliksiz* ]] || printf 'Message-ID: <%s@kaynak.test>\r\n' "$2"
    printf 'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=s\r\n\r\n--s\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nİçerik %s ğüşiöç\r\n--s\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="ek.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n%s\r\n--s--\r\n' "$2" "$body"
  } > "$WORK/ileti.eml"
  docker exec -i "$OTHER" doveadm save -u eski@kaynak.test -m "$1" -r "$(date -d "$3 10:00 UTC" '+%d-%b-%Y %H:%M:%S +0000')" < "$WORK/ileti.eml" || die 'kaynağa ileti yazılamadı'
  [[ -z "$4" ]] || docker exec "$OTHER" doveadm flags add -u eski@kaynak.test "$4" mailbox "$1" subject "$2"
}
docker exec "$OTHER" doveadm mailbox create -u eski@kaynak.test 'Müşteri İşleri' 'Müşteri İşleri/2025 Şubat' 'Gönderilmiş Öğeler'
append INBOX birinci '5 Jan 2025' '\Seen'; append INBOX ikinci '6 Feb 2025' '\Flagged' 300; append INBOX kimliksiz1 '7 Mar 2025' ''
append 'Müşteri İşleri/2025 Şubat' fatura '8 Apr 2025' '\Seen \Answered'; append 'Gönderilmiş Öğeler' giden '9 May 2025' '\Seen'
digest() { # digest <konteyner> <hesap> <klasör>: konu, bayrak, tarih ve gövde özeti
  docker exec "$1" sh -c "doveadm -f flow fetch -u '$2' 'uid flags date.received' mailbox '$3' ALL | sed 's/^uid=[0-9]* //;s/\\\\Recent//g;s/  */ /g;s/= /=/' | sort; doveadm fetch -u '$2' text mailbox '$3' ALL | tr -d '\r' | md5sum"
}
SOURCE_BEFORE="$(digest "$OTHER" eski@kaynak.test INBOX)"

echo '» Denetim'
conn() { printf '"host":"%s","port":993,"security":"tls","verify":%s,"username":"eski@kaynak.test","password":"%s"' "$1" "${3:-false}" "${2:-$TEST_PASSWORD}"; }
api POST "/api/domains/$H/mail/imports/check" "{$(conn "$OTHER_IP")}"; is 'iç ağ adresine bağlanılmıyor' 409 "$CODE"; has 'nedeni yazıyor' 'iç ağ' "$BODY"
# Test ağı iç ağdır; gerçek kullanımda bu ayar kapalı kalır.
px sh -c "echo MAIL_IMPORT_PRIVATE=true >> $PANEL/.env.loopkit"; docker exec -u 1001:1001 "$NAME" "$PANEL/ops/scripts/service.sh" restart api >/dev/null
until_ok 60 panel_ready || die 'API yeniden açılmadı'
api POST "/api/domains/$H/mail/imports/check" "{$(conn "$OTHER_IP" '' true)}"; is 'sertifikası doğrulanmayan kaynak reddediliyor' 409 "$CODE"; has 'nedeni sertifika' 'sertifika' "$BODY"
api POST "/api/domains/$H/mail/imports/check" "{$(conn "$OTHER_IP" yanlis-parola)}"; is 'yanlış parola' 409 "$CODE"; hasnt 'parola yanıtta yok' yanlis-parola "$BODY"
must POST "/api/domains/$H/mail/imports/check" "{$(conn "$OTHER_IP")}"
is 'Türkçe klasör adı okunuyor' 1 "$(json '[.folders[]|select(.source=="Müşteri İşleri/2025 Şubat" and .messages==1)]|length')"
is 'gönderilenler buradaki Sent ile eşleniyor' Sent "$(json '.folders[]|select(.source=="Gönderilmiş Öğeler").target')"
FOLDERS="$(json '[.folders[]|{source,target}]' | jq -c .)"

echo '» Taşıma'
status() { must GET "/api/domains/$H/mail/imports"; json ".imports[]|select(.id==\"$JOB\").status.$1"; }
finished() { [[ "$(status state)" != running ]]; }
must POST "/api/domains/$H/mail/imports" "{$(conn "$OTHER_IP"),\"account_id\":$ACCOUNT,\"folders\":$FOLDERS}"; JOB="$(json .id)"
until_ok 60 finished; is 'taşıma bitti' done "$(status state)"; is 'bütün iletiler geldi' '5 0' "$(status copied) $(status failed)"
digest "$MAIN_NAME" yeni@hedef.test INBOX > "$WORK/hedef"
is 'tarih, bayrak ve içerik (ekler dahil) aynı' "$SOURCE_BEFORE" "$(cat "$WORK/hedef")"
is 'Türkçe adlı alt klasör aynı içerikle geldi' "$(digest "$OTHER" eski@kaynak.test 'Müşteri İşleri/2025 Şubat')" "$(digest "$MAIN_NAME" yeni@hedef.test 'Müşteri İşleri/2025 Şubat')"
is 'kaynak kutu hiç değişmedi' "$SOURCE_BEFORE" "$(digest "$OTHER" eski@kaynak.test INBOX)"

echo '» Yeniden çalıştırma, son fark, kesinti'
resume() { must POST "/api/domains/$H/mail/imports/$JOB/resume" "{\"password\":\"$TEST_PASSWORD\"}"; until_ok 60 finished; }
total() { px doveadm search -u yeni@hedef.test ALL | wc -l; }
resume; is 'yeniden çalıştırınca ileti çoğalmıyor' '5 0' "$(total) $(status copied)"
append INBOX sonradan '10 Jun 2025' ''; resume; is 'yalnız yeni ileti geldi' '6 1' "$(total) $(status copied)"
# Kayıt defteri kaybolsa bile (yarıda kesilme) kutudaki iletiler tanınır.
px sh -c "rm -f /var/lib/panel-state/mail-import/$JOB/done.sqlite"; resume
is 'kayıt kaybolunca da çoğalmıyor' '6 6' "$(total) $(status skipped)"
docker exec -u 1001 "$OTHER" sh -c 'd=/var/www/vhosts/kaynak.test/mail/eski/cur; for i in $(seq 1 4000); do printf "From: a@dis.test\r\nSubject: toplu$i\r\nMessage-ID: <t$i@kaynak.test>\r\n\r\ngovde $i\r\n" > "$d/1700000000.t$i.kaynak:2,S"; done'
must POST "/api/domains/$H/mail/imports/$JOB/resume" "{\"password\":\"$TEST_PASSWORD\"}"
moving() { (( $(status copied) > 20 )); }; until_ok 40 moving
must POST "/api/domains/$H/mail/imports/$JOB/stop"; until_ok 30 finished; is 'iş durduruldu' stopped "$(status state)"; note "durdurulduğunda aktarılan: $(status copied)"
must POST "/api/domains/$H/mail/imports/$JOB/resume" "{\"password\":\"$TEST_PASSWORD\"}"; until_ok 40 moving
px sh -c "pkill -9 -f 'imap-import.py run' || true"; sleep 1
is 'öldürülen iş yarıda kaldı diye görünüyor' failed "$(status state)"
resume; is 'kesilen iş sürdürüldü, çift ya da eksik ileti yok' 4006 "$(total)"
is 'hiçbir konu iki kez yok' 0 "$(px doveadm fetch -u yeni@hedef.test hdr.message-id mailbox INBOX ALL | grep -i kaynak.test | sort | uniq -d | wc -l)"
hasnt 'parola diske veya günlüğe yazılmadı' "$TEST_PASSWORD" "$(px sh -c "grep -rl -- '$TEST_PASSWORD' /var/lib/panel-state/mail-import /var/lib/panel-state/log $PANEL/ops/*.log 2>/dev/null | head; grep -rh -- '$TEST_PASSWORD' /var/lib/panel-state/mail-import 2>/dev/null | head -c 200")"

echo '» İki sistem arasında SMTP teslimatı'
px postconf -e "transport_maps = inline:{ { kaynak.test = smtp:[$OTHER_IP] }, { dis.test = smtp:[$OTHER_IP] } }"; px postfix reload >/dev/null 2>&1
mail_out() { printf 'From: yeni@hedef.test\r\nTo: %s\r\nSubject: %s\r\n\r\nx\r\n' "$1" "$2" > "$WORK/g.eml"; curl -sSk -m 40 --mail-from yeni@hedef.test --mail-rcpt "$1" -T "$WORK/g.eml" --ssl-reqd "smtp://$IP:587" --user "yeni@hedef.test:$TEST_PASSWORD" 2>&1; }
arrived() { docker exec "$OTHER" doveadm search -u eski@kaynak.test subject "$1" | grep -q .; }
ok 'dış alan adına gönderildi' mail_out eski@kaynak.test karsiya; ok 'karşı sistem teslim aldı' until_ok 30 arrived karsiya
must POST "/api/domains/$H/mail/aliases" '{"local_part":"bilgi","targets":["eski@kaynak.test"]}'; is "takma ad uygulandı" true "$(json .reload.applied)"
printf 'From: a@dis.test\r\nTo: bilgi@hedef.test\r\nSubject: dolayli\r\n\r\nx\r\n' > "$WORK/g.eml"; curl -sSk --mail-from a@dis.test --mail-rcpt bilgi@hedef.test -T "$WORK/g.eml" "smtp://$IP:25" || true
ok 'takma ad dış sisteme yönlendiriyor' until_ok 30 arrived dolayli
has 'dışarı yönlendirilen iletinin zarf göndereni kendi alan adımız' 'bilgi@hedef.test' "$(docker exec "$OTHER" doveadm fetch -u eski@kaynak.test hdr.return-path subject dolayli)"

echo '» Kimlik doğrulamalı SMTP aktarımı'
px postconf -X transport_maps
CERT="$(docker exec "$OTHER" cat /etc/ssl/private/mail-cert.pem)"; HOST="$(docker exec "$OTHER" openssl x509 -in /etc/ssl/private/mail-cert.pem -noout -subject -nameopt multiline | sed -n 's/ *commonName *= //p')"
relay="$(jq -nc --arg h "$HOST" --arg p "$TEST_PASSWORD" --arg c "$ADMIN_PASSWORD" '{host:$h,port:587,username:"eski@kaynak.test",password:$p,domains:null,confirm_password:$c}')"
px sh -c "echo '$OTHER_IP $HOST' >> /etc/hosts"
api PUT /api/mail/relay "$relay"; is 'sertifikası güvenilmeyen aktarıma parola verilmiyor' 409 "$CODE"
docker exec -i -u 0 "$NAME" sh -c 'cat >> /etc/ssl/certs/ca-certificates.crt' <<<"$CERT"
must PUT /api/mail/relay "$relay"; hasnt 'aktarım parolası geri okunmuyor' "$TEST_PASSWORD" "$BODY"; is 'parola kayıtlı olduğu görünüyor' true "$(json .relay.has_password)"
is 'bütün giden posta aktarıma yöneldi' "[$HOST]:587" "$(px postconf -h relayhost)"
must DELETE /api/mail/relay "{\"password\":\"$ADMIN_PASSWORD\"}"; is 'aktarım kapatılınca doğrudan gönderime dönüldü' '' "$(px postconf -h relayhost)"
