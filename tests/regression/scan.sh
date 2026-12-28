#!/usr/bin/env bash
# Zararlı yazılım taraması ve karantina: gerçek ClamAV, deneme imzasıyla.
# Resmî imzalar (200 MB üstü) burada indirilmez; indirme yolu yalnız hata davranışıyla denenir.
source "$(dirname "$0")/lib.sh"
start_panel
S=/api/security/scan
# Zararsız EICAR deneme dosyası; tek parça yazılırsa bu betiğin kendisi de virüs sayılır.
EICAR='X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-'; EICAR+='STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
DB=/var/lib/panel-state/scan/signatures
ROOT=/var/www/vhosts
wait_job() { local i; for i in $(seq 300); do api GET $S; [[ "$(json .job.state)" == running ]] || return 0; sleep 1; done; return 1; }
scan() { api POST $S/start "$(jq -nc --arg d "$1" --arg p "${2:-}" '{domain:(if $d=="" then null else $d end),path:$p}')"; [[ "$CODE" == 202 ]] || return 0; sleep 1; wait_job; [[ "$(json .job.state)" != failed ]] || json .job.error >&2; }
last() { json ".reports[0]$1"; }

echo '» Hazırlık'
new_domain a.test; A=$DOMAIN_ID; put_file "$A" public/index.html 'A sitesi'; publish "$A"
new_domain b.test; B=$DOMAIN_ID; put_file "$B" public/index.html 'B sitesi'; publish "$B"
api GET $S; is 'başta kurulu değil' 'false 0' "$(json '"\(.ready) \(.reports|length)"')"
px sh -c "mkdir -p $DB && printf '44d88612fea8a8f36de82e1278abb02f:68:Deneme.Eicar\n' > $DB/deneme.hdb"
is 'raporları yalnız root okur' 700 "$(px stat -c %a /var/lib/panel-state/scan)"
api GET $S; is 'imza gelince hazır' true "$(json .ready)"

echo '» Tarama'
scan a.test; is 'temiz site temiz çıkar' 'done 0 a.test' "$(json '"\(.job.state) \(.reports[0].findings) \(.reports[0].target)"')"
[[ "$(last .scanned)" -ge 1 ]] && pass 'taranan dosya sayısı gerçek' || fail 'hiç dosya taranmadı'
put_file "$A" 'public/yükle/kötü dosya.txt' "$EICAR"
put_file "$B" public/x.txt "$EICAR"
px chmod 600 "$ROOT/b.test/public/x.txt"
px ln -s "$ROOT/b.test/public" "$ROOT/a.test/public/bag"
px sh -c "head -c 105000000 /dev/zero > $ROOT/a.test/public/buyuk.bin"
scan a.test; is 'zararlı dosya bulunur, bağ izlenmez' 1 "$(last .findings)"
is 'sınırı aşan dosya temiz sayılmaz' 1 "$(last .unchecked)"
ONE="$(last .id)"; api GET "$S/reports/$ONE"
is 'raporda yeri ve imzası var' 'a.test public/yükle/kötü dosya.txt Deneme.Eicar.UNOFFICIAL' "$(json '.findings[0]|"\(.domain) \(.path) \(.signature)"')"
is 'tarama dosyaya dokunmaz' "$EICAR" "$(px cat "$ROOT/a.test/public/yükle/kötü dosya.txt")"
scan a.test public/index.html; is 'tek dosya taranır' '1 0' "$(last '|"\(.scanned) \(.findings)"')"
scan ''; is 'bütün siteler birlikte' '2 Bütün siteler' "$(last '|"\(.findings) \(.target)"')"; ALL="$(last .id)"
scan a.test ../b.test/public; is 'site dışına çıkılamaz' failed "$(json .job.state)"
scan a.test public/bag/x.txt; is 'bağ üzerinden de çıkılamaz' failed "$(json .job.state)"
scan a.test yok; has 'olmayan klasör açıkça söylenir' 'bulunamadı' "$(json .job.error)"
scan yok.test; is 'panelde olmayan site' 404 "$CODE"
is 'taramadan konteyner kalmaz' '' "$(px docker ps -aq --filter name=panel-scan)"
is 'site açık' 200 "$(site_code a.test)"

echo '» Karantina'
isolate() { api POST $S/quarantine "$(jq -nc --arg r "$1" --argjson i "$2" '{report:$r,index:$i}')"; }
F="$ROOT/a.test/public/yükle/kötü dosya.txt"; BEFORE="$(px stat -c '%u %g %a %Y' "$F")"
isolate "$ONE" 0; is 'karantinaya alınır' 200 "$CODE"
px test ! -e "$F" && pass 'dosya siteden kalkar' || fail 'dosya hâlâ sitede'
api GET $S; Q="$(json '.quarantine[0].id')"; is 'karantina listesinde' 'public/yükle/kötü dosya.txt 68' "$(json '.quarantine[0]|"\(.path) \(.size)"')"
isolate "$ONE" 0; is 'ikinci kez alınamaz' 409 "$CODE"
is 'karantinayı panel kullanıcısı okuyamaz' reddedildi "$(px su panelops -c "cat /var/lib/panel-state/scan/quarantine/$Q/file" >/dev/null 2>&1 && echo okundu || echo reddedildi)"
put_file "$A" 'public/yükle/kötü dosya.txt' 'yeni içerik'
api POST $S/restore "{\"id\":\"$Q\"}"; is 'dolu yerin üzerine geri yüklenmez' 409 "$CODE"
is 'yeni dosya yerinde' 'yeni içerik' "$(px cat "$F")"; px rm "$F"
api POST $S/restore "{\"id\":\"$Q\"}"; is 'geri yüklenir' 200 "$CODE"
is 'içerik aynı' "$EICAR" "$(px cat "$F")"; is 'sahibi, izni ve tarihi aynı' "$BEFORE" "$(px stat -c '%u %g %a %Y' "$F")"
api GET $S; is 'karantina boşalır' 0 "$(json '.quarantine|length')"
api GET "$S/reports/$ALL"; I="$(json '[.findings[].domain]|index("b.test")')"
px sh -c "printf 'müşteri düzeltti' > $ROOT/b.test/public/x.txt"; isolate "$ALL" "$I"
is 'sonradan değişen dosya alınmaz' "409 müşteri düzeltti" "$CODE $(px cat "$ROOT/b.test/public/x.txt")"
# Müşteri klasörü bağla değiştirirse root başka sitenin dosyasını taşımamalı.
put_file "$B" 'public/yükle/kötü dosya.txt' "$EICAR"
px mv "$ROOT/a.test/public/yükle" "$ROOT/a.test/public/eski"; px ln -s "$ROOT/b.test/public/yükle" "$ROOT/a.test/public/yükle"
isolate "$ONE" 0; is 'klasör yerine konan bağ izlenmez' 409 "$CODE"
px test -f "$ROOT/b.test/public/yükle/kötü dosya.txt" && pass 'diğer sitenin dosyası yerinde' || fail 'diğer sitenin dosyası taşındı'
px rm "$ROOT/a.test/public/yükle"; px mv "$ROOT/a.test/public/eski" "$ROOT/a.test/public/yükle"
isolate "$ONE" 0; api GET $S; Q="$(json '.quarantine[0].id')"
api POST $S/purge "{\"id\":\"$Q\",\"password\":\"yanlis\"}"; is 'kalıcı silme parola ister' 403 "$CODE"
api POST $S/purge "$(jq -nc --arg i "$Q" --arg p "$ADMIN_PASSWORD" '{id:$i,password:$p}')"; is 'parolayla silinir' 200 "$CODE"
api GET $S; is 'karantinada iz kalmaz' 0 "$(json '.quarantine|length')"
api POST $S/restore '{"id":"../../../../etc"}'; is 'kimliğe yol yazılamaz' 400 "$CODE"

echo '» Zamanlama ve hata'
api PUT $S/schedule "{\"every\":\"daily\",\"hour\":$(px date +%-H)}"; is 'zamanlanır' 200 "$CODE"
due() { px /opt/panel-template/ops/scripts/root.sh scan-ctl.py due; }
api GET $S; N="$(json '.reports|length')"; due; api GET $S; is 'saati gelince tarar' $((N + 1)) "$(json '.reports|length')"
due; api GET $S; is 'aynı gün ikinci kez taramaz' $((N + 1)) "$(json '.reports|length')"
px crontab -l -u panelops 2>/dev/null | grep -q 'scan-ctl.py due' || px grep -q 'scan-ctl.py due' /etc/crontabs/panelops && pass 'cron bağlı' || fail 'cron satırı yok'
px touch -d '3 days ago' "$DB/deneme.hdb"
scan b.test; is 'imza sunucusuna ulaşılamasa da eldekiyle tarar' done "$(json .job.state)"
api POST $S/remove; is 'kaldırılır' 200 "$CODE"
api GET $S; is 'kaldırınca raporlar kalır' 'false true' "$(json '"\(.ready) \(.reports|length > 0)"')"
