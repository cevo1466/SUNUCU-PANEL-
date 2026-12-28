#!/usr/bin/env bash
# Merkezi güvenlik olayları: toplama, gruplama, seviye, kapanma, bildirim eşiği, yetki.
source "$(dirname "$0")/lib.sh"
start_panel
E=/api/security/events
sql() { px sh -c "set -a; . $PANEL/.env.loopkit; psql \"\$DATABASE_URL\" -Atqc \"\$1\"" sh "$1"; }
refresh() { must POST $E/refresh '{}'; must GET $E; }
event() { json "[.events[]|select(.label==\"$1\")][0]|$2"; }
bad() { api_as /dev/null POST /api/auth/login "{\"email\":\"$1\",\"password\":\"yanlis-parola\"}"; }

echo '» Toplama ve gruplama'
refresh; is 'temiz panelde olay yok' 0 "$(json '.events|length')"; is 'bütün kaynaklar okunur, kurulu olmayan modül hata sayılmaz' '[]' "$(json '.failed|tostring')"
for i in 1 2 3; do bad yok@example.com; done; refresh; is 'üç hatalı parola olay sayılmaz' 0 "$(json '.events|length')"
for i in 1 2 3; do bad yok@example.com; done; refresh; is 'yinelenen deneme tek olayda toplanır' '1 1 6' "$(json '"\(.events|length) \(.events[0].level) \(.events[0].count)"')"
refresh; is 'yeniden okununca sayı şişmez' 6 "$(event 'Hatalı panel girişi' .count)"
has 'etki ve öneri yazılı' 'iki adımlı' "$(event 'Hatalı panel girişi' .advice)"
sql "INSERT INTO audit_events (kind, action, actor, outcome, ip) SELECT 'auth', 'login.failed', 'yok@example.com', 'denied', ip FROM audit_events, generate_series(1, 9) WHERE action = 'login.failed'" >/dev/null
refresh; is 'sayı artınca seviye yükselir' '2 60' "$(event 'Hatalı panel girişi' '"\(.level) \(.count)"')"

echo '» Görüldü ve kapatma'
ID="$(event 'Hatalı panel girişi' .id)"; api POST $E/change "{\"id\":$ID,\"action\":\"seen\"}"; is 'görüldü denir' 200 "$CODE"
api POST $E/change "{\"id\":$ID,\"action\":\"close\"}"; is 'kapatılır' 200 "$CODE"; api POST $E/change "{\"id\":$ID,\"action\":\"close\"}"; is 'kapanmış olay yeniden kapatılamaz' 409 "$CODE"
refresh; is 'kapatılan olay eski kayıtlarla geri gelmez' 'true 1' "$(json '"\(.events[0].closed_at != null) \(.events|length)"')"; is 'işlem geçmişi durur' "$ADMIN_EMAIL Kapattı" "$(json '.events[0].history[1]|"\(.actor) \(.text)"')"
bad yok@example.com; refresh; is 'yeni denemeyle yeni olay açılır' 2 "$(json '.events|length')"

echo '» Süren sorunlar'
sql "INSERT INTO alert_events (kind, name, detail) VALUES ('down', 'Veritabanı', 'Durum: yanıt yok'), ('down', 'CPU kullanımı', 'Ölçüm: %97')" >/dev/null
refresh; is 'kesinti kritik, kaynak uyarısı orta' '4 2' "$(json '[.events[]|select(.label=="Kesinti veya kaynak uyarısı")]|sort_by(.subject)|"\(.[1].level) \(.[0].level)"')"
is 'en ağır olay en üstte' 4 "$(json '.events[0].level')"
api POST $E/change "{\"id\":$(json '.events[0].id'),\"action\":\"close\"}"; is 'süren sorun elle kapatılamaz' 409 "$CODE"
sql "INSERT INTO alert_events (kind, name, detail) VALUES ('up', 'Veritabanı', 'Süre: 3 dk')" >/dev/null; refresh
is 'düzelince kendiliğinden kapanır' 'Sorun ortadan kalktı' "$(json '[.events[]|select(.subject=="Veritabanı")][0]|select(.closed_at != null).history[-1].text')"
must POST /api/domains '{"domain_name":"dns.test","dns_provider":"local"}'; must POST "/api/domains/$(json .domain.id)/dns/local-apply"
api PUT /api/dns-server/secondaries "{\"secondaries\":[{\"name\":\"ns2.sunucu.test\",\"ip\":\"$LAN.77\"}],\"password\":\"$ADMIN_PASSWORD\"}"; is 'ikincil eklenir' 200 "$CODE"
refresh; has 'yanıt vermeyen ikincil DNS olay açar' 'ns2.sunucu.test yanıt vermiyor' "$(event 'İkincil DNS uyumsuz' .detail)"

sql "UPDATE users SET quota_levels = '{\"disk\":\"full\"}' WHERE id = 1" >/dev/null; refresh; has 'dolan paket sınırı olay açar' 'hesabının disk sınırı doldu' "$(event 'Paket sınırına yaklaşıldı' .detail)"
sql "UPDATE users SET quota_levels = '{}' WHERE id = 1" >/dev/null; refresh; is 'yer açılınca kapanır' true "$(event 'Paket sınırına yaklaşıldı' '.closed_at != null')"

echo '» Bildirim eşiği'
is 'eşiğin altındaki olay bildirilmez' '' "$(sql "SELECT kind FROM security_events WHERE notified_level IS NOT NULL")"
api PUT $E/settings '{"notify_level":1}'; is 'eşik değişir' 200 "$CODE"; refresh
is 'eşiği geçenler bir kez işaretlenir, kesinti ikinci kez bildirilmez' 'panel_login,secondary_dns' "$(sql "SELECT string_agg(kind, ',' ORDER BY kind) FROM security_events WHERE notified_level IS NOT NULL")"
api PUT $E/settings '{"notify_level":9}'; is 'geçersiz eşik reddedilir' 400 "$CODE"; api PUT $E/settings '{"notify_level":null}'; is 'bildirim kapatılabilir' 200 "$CODE"

echo '» Yetki ve eskime'
must POST /api/plans '{"name":"Paket","max_domains":null,"disk_mb":null,"max_databases":null,"max_mail_accounts":null,"max_ftp_accounts":null,"max_cron_jobs":null}'
must POST /api/customers "{\"username\":\"ayse\",\"email\":\"ayse@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":$(json .plan.id)}"; M="$WORK/m.jar"; login "$M" ayse@example.com "$TEST_PASSWORD"
api_as "$M" GET $E; is 'müşteri olayları okuyamaz' 403 "$CODE"; api_as "$M" POST $E/refresh '{}'; is 'müşteri denetim başlatamaz' 403 "$CODE"
sql "UPDATE security_events SET last_at = now() - interval '8 days' WHERE kind = 'panel_login' AND closed_at IS NULL" >/dev/null; refresh
is 'yinelenmeyen olay bir hafta sonra kapanır' 0 "$(json '[.events[]|select(.label=="Hatalı panel girişi" and .closed_at == null)]|length')"
