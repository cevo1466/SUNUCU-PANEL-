#!/usr/bin/env bash
# E-posta: iki yerel alan adı arasında gerçek SMTP/IMAP/POP3 trafiği ve webmail.
source "$(dirname "$0")/lib.sh"
start_panel

new_domain ali.test; A=$DOMAIN_ID
new_domain veli.test; B=$DOMAIN_ID
must POST "/api/domains/$A/mail" "{\"localPart\":\"ali\",\"password\":\"$TEST_PASSWORD\"}"
must POST "/api/domains/$B/mail" "{\"localPart\":\"veli\",\"password\":\"$TEST_PASSWORD\"}"

send() { # send <gönderen> <alıcı> <konu> [curl argümanları]
  local from="$1" to="$2" subject="$3"; shift 3
  printf 'From: %s\r\nTo: %s\r\nSubject: %s\r\nMessage-ID: <%s@ci.test>\r\n\r\ngovde-%s\r\n' "$from" "$to" "$subject" "$RANDOM$RANDOM" "$subject" > "$WORK/mail.eml"
  curl -sSk -m 40 --mail-from "$from" --mail-rcpt "$to" -T "$WORK/mail.eml" "$@" 2>&1
}
imap_find() { curl -sSk -m 20 "imaps://$IP/INBOX" --user "$1:$TEST_PASSWORD" -X "SEARCH SUBJECT $2" | grep -qE 'SEARCH [0-9]'; }
newest() { curl -sSk -m 20 "imaps://$IP/INBOX;MAILINDEX=${2:-1}" --user "$1:$TEST_PASSWORD" 2>&1; }

echo '» Gönderme ve alma'
ok '587 (STARTTLS) ile gönderme' send ali@ali.test veli@veli.test konu587 --ssl-reqd "smtp://$IP:587" --user "ali@ali.test:$TEST_PASSWORD"
ok 'karşı hesap IMAPS ile aldı' until_ok 40 imap_find veli@veli.test konu587
message="$(newest veli@veli.test)"
# Hesap açmak posta servislerini yeniden yükler; o anda gelen gönderim düşmemeli.
dropped=0
for round in $(seq 1 25); do
  must POST "/api/domains/$B/mail" "{\"localPart\":\"yuk$round\",\"password\":\"$TEST_PASSWORD\"}"
  out="$(send ali@ali.test "yuk$round@veli.test" "yuk$round" --ssl-reqd "smtp://$IP:587" --user "ali@ali.test:$TEST_PASSWORD")" || { dropped=$((dropped + 1)); note "$(date -u +%T) $round. gönderim: $(tail -c 160 <<<"$out" | tr '\n' ' ')"; }
done
is 'hesap açılırken gönderim düşmüyor' 0 "$dropped"
has 'ileti gövdesi bozulmadı' govde-konu587 "$message"
has 'ileti DKIM ile imzalandı' 'd=ali.test' "$message"
ok '465 (TLS) ile gönderme' send veli@veli.test ali@ali.test konu465 "smtps://$IP:465" --user "veli@veli.test:$TEST_PASSWORD"
ok 'yanıt ters yönde ulaştı' until_ok 40 imap_find ali@ali.test konu465
has 'POP3S ile okuma' govde-konu587 "$(curl -sSk -m 20 "pop3s://$IP/1" --user "veli@veli.test:$TEST_PASSWORD" 2>&1)"

echo '» Kötüye kullanım'
if send ali@ali.test veli@veli.test kotu --ssl-reqd "smtp://$IP:587" --user 'ali@ali.test:yanlis' >/dev/null; then fail 'yanlış parola ile gönderme engelli'; else pass 'yanlış parola ile gönderme engelli'; fi
if send ali@ali.test biri@example.com roleci "smtp://$IP:25" >/dev/null; then fail 'dışarıya açık röle değil'; else pass 'dışarıya açık röle değil'; fi
has 'olmayan alıcı kabul anında reddedilir' '550' "$(send biri@dis.test hic-yok@veli.test yok "smtp://$IP:25" -v | tail -c 600)"
ok 'etiketli adres (ad+etiket) kabul edilir' send biri@dis.test veli+fatura@veli.test etiketli "smtp://$IP:25"
ok 've aynı kutuya ulaşır' until_ok 40 imap_find veli@veli.test etiketli

echo '» Webmail'
has 'webmail sayfası açılıyor' '<html' "$(site webmail.veli.test / -L)"
wm() { # wm <METOT> <yol> [json]
  local args=(-H "Cookie: ${COOKIE:-}"); (( $# < 3 )) || args+=(-H 'Content-Type: application/json' --data-binary "$3")
  request /dev/null "$1" "$2" "${args[@]}" -H 'Host: webmail.veli.test'
}
COOKIE="$(curl -sS -D - -o /dev/null -H 'Host: webmail.veli.test' -H 'Content-Type: application/json' \
  -d "{\"address\":\"veli@veli.test\",\"password\":\"$TEST_PASSWORD\"}" "http://$IP/api/webmail/login" | tr -d '\r' | sed -nE 's/^[Ss]et-[Cc]ookie: ([^;]+).*/\1/p' | head -1)"
[[ -n "$COOKIE" ]] && pass 'webmail girişi' || fail 'webmail girişi'
wm GET '/api/webmail/messages?mailbox=INBOX'
has 'webmail gelen kutusunu gösteriyor' konu587 "$BODY"
wm POST /api/webmail/send '{"to":"ali@ali.test","subject":"webmailden","text":"govde"}'
is 'webmailden gönderme' 200 "$CODE"
ok 'webmail iletisi ulaştı' until_ok 40 imap_find ali@ali.test webmailden
COOKIE='' wm GET '/api/webmail/messages?mailbox=INBOX'
is 'webmail oturumsuz kapalı' 401 "$CODE"

echo '» Hesap yönetimi'
must GET "/api/domains/$B/mail"; ACCOUNT="$(json '.accounts[]|select(.local_part=="veli").id')"
hold() { # hold <hesap>: IMAP oturumu açar ve açık tutar, süreç HELD'e yazılır
  ( printf 'a login %s %s\r\n' "$1" "$TEST_PASSWORD"; sleep 60 ) | openssl s_client -connect "$IP:993" -quiet > "$WORK/oturum-$1" 2>/dev/null &
  HELD=$!; until_ok 15 grep -q '^a OK' "$WORK/oturum-$1" || die "$1 IMAP oturumu açılmadı"
}
hold veli@veli.test; VELI=$HELD; hold ali@ali.test; ALI=$HELD
must PATCH "/api/domains/$B/mail/$ACCOUNT" '{"enabled":false}'
gone() { ! kill -0 "$VELI" 2>/dev/null; }
ok 'kapatılan hesabın açık oturumu kesiliyor' until_ok 10 gone
ok 'başka hesabın açık oturumu sürüyor' kill -0 "$ALI"
kill "$ALI" 2>/dev/null || true
if curl -sk -m 15 "imaps://$IP/INBOX" --user "veli@veli.test:$TEST_PASSWORD" >/dev/null; then fail 'kapatılan hesap giremiyor'; else pass 'kapatılan hesap giremiyor'; fi
must PATCH "/api/domains/$B/mail/$ACCOUNT" '{"enabled":true}'
ok 'açılan hesabın eski iletileri yerinde' until_ok 15 imap_find veli@veli.test konu587
imap_login() { curl -sk -m 15 "imaps://$IP/INBOX" --user "veli@veli.test:$1" >/dev/null; }
must PATCH "/api/domains/$B/mail/$ACCOUNT" '{"password":"Ci-only-Bir-2026"}'
must PATCH "/api/domains/$B/mail/$ACCOUNT" '{"password":"Ci-only-Iki-2026"}'
ok 'art arda değişen parolanın sonuncusu hemen geçerli' imap_login Ci-only-Iki-2026
if imap_login Ci-only-Bir-2026 || imap_login "$TEST_PASSWORD"; then fail 'eski parolalar geçersiz'; else pass 'eski parolalar geçersiz'; fi

# Konteynerde syslog yok: neden bulunabilsin diye günlük yalnız hata varsa açılır.
if (( FAIL > 0 )); then
  echo '--- posta tanılama'
  px sh -c 'postconf -e maillog_file=/var/log/postfix.log; postfix reload; sleep 2; postfix check; postfix status; ls -la /var/spool/postfix/private | head -40; ls -la /etc/opendkim /etc/opendkim/keys; ps -o pid,user,args | grep -E "opendkim|dovecot|master" | grep -v grep' 2>&1 || true
  for port in 25 587; do printf '%s: ' "$port"; timeout 8 bash -c "exec 3<>/dev/tcp/$IP/$port; head -1 <&3" 2>&1 || true; done
  timeout 8 openssl s_client -connect "$IP:465" -quiet </dev/null 2>&1 | tail -5 || true
  send ali@ali.test veli@veli.test tani --ssl-reqd "smtp://$IP:587" --user "ali@ali.test:$TEST_PASSWORD" -v | grep -aE '^[<>] ' | grep -av 'AUTH' || true
  px sh -c 'ls -ld / /var /var/lib /var/lib/panel-state /var/lib/panel-state/opendkim; ls -l /etc/opendkim/keys/*; cat /etc/opendkim/KeyTable /etc/opendkim/opendkim.conf; tail -40 /var/log/postfix.log' 2>&1 || true
fi
