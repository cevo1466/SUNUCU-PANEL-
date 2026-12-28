#!/usr/bin/env bash
# Mail kuyruğu: gerçek Postfix'te ertelenen iletiler, tek ve toplu işlemler.
source "$(dirname "$0")/lib.sh"
start_panel
Q=/api/mail/queue
send() { px sh -c "printf 'Subject: deneme\n\ngizli-icerik\n' | sendmail -f '$1' '$2'"; }
act() { api POST $Q/actions "$(jq -nc --arg a "$1" --argjson i "$2" --arg p "${3:-}" '{action:$a,items:$i}+(if $p=="" then {} else {password:$p} end)')"; }
pick() { api GET $Q; json "[.messages[]|select($1)|{id,at}]"; }
count() { api GET $Q; json "[.messages[]|select($1)]|length"; }
waits() { [[ "$(count "$1")" == "$2" ]]; }

echo '» Hazırlık'
# Biri bağlantıyı reddeder, öteki gri listeyle erteler; dışarı ileti çıkmaz.
px sh -c 'cat > /tmp/smtp.py' <<'PY'
import socketserver
class S(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(b"220 sahte\r\n")
        for line in self.rfile:
            verb = line[:4].upper()
            if verb == b"QUIT": return
            self.wfile.write(b"451 4.7.1 Greylisting in action\r\n" if verb == b"RCPT" else b"250 tamam\r\n")
socketserver.ThreadingTCPServer.allow_reuse_address = True
socketserver.ThreadingTCPServer(("127.0.0.1", 2525), S).serve_forever()
PY
docker exec -d "$NAME" python3 /tmp/smtp.py
px postconf -e 'transport_maps = inline:{ { kapali.test = smtp:[127.0.0.1]:2 }, { gri.test = smtp:[127.0.0.1]:2525 } }'; px postfix reload >/dev/null 2>&1
api GET $Q; is 'boş kuyruk' '0 0' "$(json '"\(.total) \(.messages|length)"')"
send bilgi@a.test ali@kapali.test; send bilgi@a.test veli@gri.test; send satis@b.test can@kapali.test
if until_ok 60 waits '.queue=="deferred"' 3; then pass 'ulaşmayan iletiler ertelenmiş görünür'; else fail "kuyruk: $BODY"; fi

echo '» Bilgiler'
api GET $Q; M="$(json '.messages[]|select(.recipients[0].address=="ali@kapali.test")')"
is 'gönderici ve alıcı' 'bilgi@a.test ali@kapali.test' "$(jq -r '"\(.sender) \(.recipients[0].address)"' <<<"$M")"
has 'son hata' 'refused' "$(jq -r '.recipients[0].reason' <<<"$M")"
is 'boyut, sonraki deneme ve iade zamanı ölçülmüş' true "$(jq '.size>0 and .next_at>=.at and .expires_at==.at+432000' <<<"$M")"
is 'deneme sayısı günlükten' true "$(jq '.attempts>=1' <<<"$M")"
hasnt 'içerik hiçbir yerde yok' gizli-icerik "$BODY"
ID="$(jq -r .id <<<"$M")"; api GET "$Q/$ID/log"; has 'ileti günlüğü' 'status=deferred' "$BODY"
hasnt 'günlükte adres gizli' 'ali@kapali.test' "$BODY"; has 'ama alan adı görünür' 'a***@kapali.test' "$BODY"
api GET "$Q/..%2f..%2fetc/log"; is 'geçersiz numara' 400 "$CODE"

echo '» İşlemler'
ONE="$(pick '.recipients[0].address=="ali@kapali.test"')"
act hold "$ONE"; is 'tek ileti bekletilir' '200 1' "$CODE $(json .done)"; is 'bekletilen' 1 "$(count '.queue=="hold"')"
px postqueue -f; sleep 2; is 'bekletilen gönderilmez' 1 "$(count '.queue=="hold"')"
act release "$ONE"; is 'bekletme kalkar' '200 0' "$CODE $(count '.queue=="hold"')"
api GET $Q; BEFORE="$(json '.messages[]|select(.recipients[0].address=="veli@gri.test").attempts')"
act retry "$(pick '.recipients[0].address=="veli@gri.test"')"; is 'yeniden denenir' 200 "$CODE"
tried() { api GET $Q; [[ "$(json '.messages[]|select(.recipients[0].address=="veli@gri.test").attempts')" -gt "$BEFORE" ]]; }
until_ok 30 tried && pass 'deneme sayısı artar' || fail 'yeniden denenmedi'
act delete "$ONE"; is 'silme parola ister' 403 "$CODE"
STALE="$(jq -c 'map(.at-=5)' <<<"$ONE")"; act delete "$STALE" "$ADMIN_PASSWORD"; is 'numarası aynı başka iletiye dokunulmaz' '0 1' "$(json '"\(.done) \(.gone)"')"
act delete "$ONE" "$ADMIN_PASSWORD"; is 'parolayla silinir' '200 1' "$CODE $(json .done)"; is 'yalnız o ileti silinir' 2 "$(count true)"
ALL="$(pick true)"; act retry "$ALL"; is 'toplu işlem parola ister' 403 "$CODE"
act hold "$ALL" "$ADMIN_PASSWORD"; is 'toplu bekletme' '200 2' "$CODE $(count '.queue=="hold"')"
act delete '[{"id":"ALL","at":1}]' "$ADMIN_PASSWORD"; is 'ALL numara sayılmaz' 400 "$CODE"
act delete "$ALL" "$ADMIN_PASSWORD"; is 'toplu silme' '200 0' "$CODE $(count true)"

echo '» Yetki'
is 'oturumsuz okunamaz' 401 "$(curl -s -o /dev/null -w '%{http_code}' "http://$IP$Q")"
