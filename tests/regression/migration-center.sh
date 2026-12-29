#!/usr/bin/env bash
# Taşıma Merkezi: cPanel, DirectAdmin, Plesk, Studio Panel ve elle geçiş; durdurma, son fark, kesim ve geri alma.
# Örnek yedekler belgelenmiş dosya düzenine göre üretilir; canlı kaynak panelle deneme değildir.
source "$(dirname "$0")/lib.sh"
SAMPLES="$WORK/ornek"
python3 "$(dirname "$0")/../fixtures/migration/make-samples.py" "$SAMPLES" "$TEST_PASSWORD" >/dev/null || die 'örnek yedek üretilemedi'
python3 "$(dirname "$0")/../fixtures/migration/make-samples.py" "$SAMPLES/tur2" "$TEST_PASSWORD" 2 >/dev/null || die 'ikinci tur yedek üretilemedi'
start_panel
HASHES='\$6\$|\*[0-9A-F]{40}|PRIVATE KEY|Ci-only-Pass'
gonder() { request "$JAR" PUT "/api/migrations/files/$2?offset=${3:-0}" -H 'Content-Type: application/octet-stream' --data-binary "@$1"; }
yukle() { local file; for file in "$@"; do gonder "$file" "$(basename "$file")"; [[ "$CODE" == 200 ]] || die "$file yüklenemedi: $CODE $BODY"; done; }
durum() { api GET "/api/migrations/$1"; STATUS="$(json -r .migration.status)"; }
durul() { durum "$1"; [[ "$STATUS" != analyzing && "$STATUS" != queued && "$STATUS" != running ]]; }
bekle() { until_ok "${2:-240}" durul "$1" || die "taşıma bitmedi: ${BODY:0:600}"; durum "$1"; }
oku() { api POST /api/migrations "$1"; [[ "$CODE" == 202 ]] || die "okuma başlamadı: $CODE $BODY"; M="$(json .id)"; bekle "$M"; }
sec() { api PUT "/api/migrations/$M/choices" "$(json -c "$1")"; }
baslat() { api POST "/api/migrations/$M/start"; [[ "$CODE" == 202 ]] || { fail "taşıma başlamadı: $CODE $BODY"; return 0; }; bekle "$M"; }
adim() { json -r --arg k "$1" '.migration.steps[] | select(.key == $k) | "\(.state) \(.text // "") \((.notes // []) | join(" | "))"'; }
dokum() { note "$(json -c '[.migration.steps[] | select(.state != "ok") | {key,state,text,notes}]' | cut -c1-1800)"; }
kimlik() { api GET /api/domains; json --arg n "$1" '(.domains // .)[] | select(.domain_name == $n) | .id'; }
kutu() { curl -sSk -m 20 "imaps://$IP/${3:-INBOX}" --user "$1:$TEST_PASSWORD" -X "SEARCH SUBJECT $2" 2>/dev/null | grep -qE 'SEARCH [0-9]'; }
# Kaynağın sertifikası taşınan site HTTPS'e yönlenir; ziyaretçi gibi 443'ten bakılır.
web() { curl -sSk -m 60 --resolve "$1:443:$IP" "https://$1${2:-/}" 2>&1; }
web_code() { curl -sk -m 60 -o /dev/null -w '%{http_code}' --resolve "$1:443:$IP" "https://$1${2:-/}"; }
calisiyor() { [[ "$(web_code "$1")" == 200 ]]; }
ftp_listesi() { curl -sSk -m 20 --ssl-reqd "ftp://$IP/" --user "$1:$TEST_PASSWORD" 2>&1; }

new_domain komsu.test; put_file "$DOMAIN_ID" public/index.html 'komsu site'; publish "$DOMAIN_ID"; KOMSU=$DOMAIN_ID
must POST "/api/domains/$KOMSU/databases" '{"engine":"mysql","dbName":"ornekhsp_site","dbUser":"ornekhsp_wp"}'

echo '» Yükleme'
C="$SAMPLES/cpmove-ornekhsp.tar.gz"
head -c 5000 "$C" > "$WORK/p1"; tail -c +5001 "$C" > "$WORK/p2"
gonder "$WORK/p1" cpmove-ornekhsp.tar.gz; is 'ilk parça yazıldı' '200 5000' "$CODE $(json .bytes)"
gonder "$WORK/p2" cpmove-ornekhsp.tar.gz 4000; is 'yanlış yerden süren parça nereden süreceğini söyler' '409 5000' "$CODE $(json .bytes)"
gonder "$WORK/p2" cpmove-ornekhsp.tar.gz 5000; is 'yükleme kaldığı yerden tamamlandı' "200 $(stat -c %s "$C")" "$CODE $(json .bytes)"
request "$JAR" PUT '/api/migrations/files/..%2F..%2Fkotu.tar.gz?offset=0' -H 'Content-Type: application/octet-stream' --data-binary x; is 'klasör dışına ad' 400 "$CODE"
yukle "$SAMPLES"/{user.admin.daornek.tar.zst,backup_2512010101.tar,elle-site.zip,Elle-Db.sql.gz,bozuk.tar.gz} "$SAMPLES/tur2/cpmove-ornekhsp-2.tar.gz"
must POST /api/customers "{\"username\":\"musteri\",\"email\":\"musteri@example.com\",\"password\":\"$TEST_PASSWORD\",\"plan_id\":null}"; MUSTERI="$(json .id)"
login "$WORK/m.jar" musteri@example.com "$TEST_PASSWORD"
api_as "$WORK/m.jar" GET /api/migrations; is 'müşteri taşıma ekranını göremez' 403 "$CODE"
api_as "$WORK/m.jar" POST /api/migrations '{"files":["cpmove-ornekhsp.tar.gz"]}'; is 'müşteri taşıma başlatamaz' 403 "$CODE"

echo '» Bozuk ve yanlış dosya'
oku '{"files":["bozuk.tar.gz"]}'; is 'bozuk arşiv anlaşılır hata verir' 'failed true' "$STATUS $(json '.migration.error | test("bozuk|eksik")')"
oku "{\"files\":[\"cpmove-ornekhsp.tar.gz\"],\"sha256\":\"$(printf '0%.0s' {1..64})\"}"; has 'özeti tutmayan dosya açılmaz' 'SHA-256' "$(json .migration.error)"
python3 - "$WORK/bomba.tar.gz" <<'P'
import gzip, io, sys, tarfile
class Sifir(io.RawIOBase):
    left = 60 * 1024 ** 3
    def readable(self): return True
    def readinto(self, b):
        n = min(len(b), self.left); b[:n] = bytes(n); self.left -= n; return n
raw = gzip.open(sys.argv[1], "wb", 1)
item = tarfile.TarInfo("cpmove-x/homedir/public_html/dev.bin"); item.size = 900 * 1024 ** 3
raw.write(item.tobuf(tarfile.GNU_FORMAT)); raw.write(bytes(1 << 20)); raw.close()
P
yukle "$WORK/bomba.tar.gz"; oku '{"files":["bomba.tar.gz"]}'; is 'diskten büyük açılan arşiv durdurulur' failed "$STATUS"; note "$(json .migration.error)"
is 'başarısız okumadan dosya kalmaz' 0 "$(sudo sh -c "ls -d '$DATA'/vhosts/studio-panel/ops/backups/.tasima/is-* 2>/dev/null | wc -l")"

echo '» cPanel: ön analiz'
oku "{\"files\":[\"cpmove-ornekhsp.tar.gz\"],\"sha256\":\"$(sha256sum "$C" | cut -d' ' -f1)\"}"; CP=$M
is 'cPanel yedeği tanındı' 'ready cpanel 3' "$STATUS $(json '"\(.migration.kind) \(.migration.plan.domains | length)"')"; [[ "$STATUS" == ready ]] || die "$BODY"
[[ "$BODY" =~ $HASHES ]] && fail 'yanıtta parola özeti ya da anahtar var' || pass 'yanıtta parola özeti ve anahtar yok'
is 'analiz hiçbir site açmadı' '' "$(kimlik kaynakc.test)"
has 'taşınamayan parola önceden söylenir' 'yeni parola verin: eski' "$BODY"
has 'arşiv dışına çıkan yol açılmadı' 'kacak.txt' "$(json -c .migration.plan.issues)"; is 'dışarı dosya yazılmadı' '' "$(sudo find "$DATA/vhosts" -name 'kacak*' -o -name 'mutlak.txt' -path '*/tmp/*' | grep -v tasima)"
has 'PHP farkı gösterilir' 'PHP 8.1' "$(json -c .review)"
is 'çakışan veritabanı adı değiştirildi' 'ornekhsp_site_2 ornekhsp_wp_2' "$(json '.migration.choices.databases[0] | "\(.as) \(.user)"')"
sec '.migration.choices | .domains[1].target = "komsu.test"'; is 'var olan site hedef seçilirse engellenir' true "$(json '[.conflicts[] | select(.level == "block")] | length == 1')"
api POST "/api/migrations/$M/start"; is 'engel varken başlamaz' 409 "$CODE"; durum "$M"
sec '.migration.choices | .domains[1].target = "ek-c.test" | .domains[0].owner_id = '"$MUSTERI"' | .domains[2].owner_id = '"$MUSTERI"; is 'eşleme düzeltildi' 0 "$(json '[.conflicts[] | select(.level == "block")] | length')"; [[ "$CODE" == 200 ]] || note "$BODY"

echo '» cPanel: taşıma'
baslat; is 'taşıma uyarılarla bitti' partial "$STATUS"; dokum
CD="$(kimlik kaynakc.test)"; ok 'site panelde açıldı' test -n "$CD"
has 'site kaynaktaki veriyle çalışıyor' 'cpanel urunu 1' "$(web kaynakc.test /)"
is '.htaccess yönlendirmesi çalışıyor' '301' "$(web_code kaynakc.test /eski-sayfa)"
is 'ek alan adı ayrı site oldu' 'ek site' "$(site ek-c.test /)"; is 'alt alan adı kendi PHP sürümünde' 'blog 8' "$(site blog.kaynakc.test /)"
has 'müşteri kendi sitesini görür' kaynakc.test "$(api_as "$WORK/m.jar" GET /api/domains; echo "$BODY")"; api_as "$WORK/m.jar" GET /api/domains; hasnt 'müşteri başkasının sitesini görmez' ek-c.test "$BODY"
durum "$CP"; has 'dosya özetleri doğrulandı' 'özetleri kaynakla aynı' "$(adim kaynakc.test/files)"; has 'dışarıyı gösteren bağ alınmadı' 'dis-bag' "$(adim kaynakc.test/files)"
R="$DATA/vhosts/kaynakc.test"; is 'dosyalar sitenin kullanıcısında, 0600 korundu' "$((20000 + CD)) 600" "$(sudo stat -c '%u %a' "$R/public/wp-config.php")"
is 'yayınlanmayan klasör internete kapalı' '1 404' "$(sudo ls "$R/ev-dosyalari/ozel-notlar" | wc -l) $(web_code kaynakc.test /ev-dosyalari/ozel-notlar/not.txt)"
ok 'eski parolayla posta girişi, ileti yerinde' until_ok 30 kutu bilgi@kaynakc.test gelen1
ok 'gönderilenler klasörü' kutu bilgi@kaynakc.test giden Sent; ok 'Türkçe adlı alt klasör' kutu bilgi@kaynakc.test turkce 'M%26APw-steri/Arsiv'
is 'okunmuş ileti okunmuş kaldı' 1 "$(curl -sSk "imaps://$IP/INBOX" --user "bilgi@kaynakc.test:$TEST_PASSWORD" -X 'SEARCH UNSEEN' | tr -d '\r' | wc -w | awk '{print $1-2}')"
kutu eski@kaynakc.test gelen1 && fail 'taşınamayan parola çalışmamalıydı' || pass 'taşınamayan parola uydurulmadı'
api GET "/api/domains/$CD/ftp"; is 'FTP hesapları açıldı' 2 "$(json '(.accounts // .ftp_accounts // .) | length')"; FTPU="$(json -r '(.accounts // .ftp_accounts // .)[0].username')"
has 'eski parolayla FTP girişi' index.php "$(ftp_listesi "$FTPU")$(ftp_listesi ornekhsp)"
api GET "/api/domains/$CD/dns"; is 'DNS taslağı: adres bu sunucu, eski IPv6 yok, başka sunucu korunmuş' "$IP null 203.0.113.50" "$(json '(.records // .) as $r | "\([$r[] | select(.record_type == "A" and .name == "@") | .content][0]) \([$r[] | select(.record_type == "AAAA") | .content][0]) \([$r[] | select(.name == "ofis") | .content][0])"')"
is 'eski imza anahtarı taşınmadı, yenisi yazıldı' '1 false' "$(json '(.records // .) | [.[] | select(.name == "default._domainkey") | .content] | "\(length) \(.[0] | contains("ESKIANAHTAR"))"')"
is 'DNS yayınlanmadı' '' "$(dig +short +time=3 +tries=1 @"$IP" kaynakc.test A | grep -v '^;')"
api GET "/api/domains/$CD/cron"; is 'görev kapalı geldi' false "$(json '[.. | objects | select(has("schedule")) | .enabled] | any')"
is 'kaynak sertifikası sunuluyor' 'CN=kaynakc.test' "$(openssl s_client -connect "$IP:443" -servername kaynakc.test </dev/null 2>/dev/null | openssl x509 -noout -subject | sed 's/^subject=//; s/ //g')"
is 'komşu site ve veritabanı aynı' 'komsu site' "$(site komsu.test /)"

echo '» Önizleme'
api POST "/api/domains/$CD/onizleme"; P="$(json .path)"; H="$(curl -sS -D - "http://$IP$P" -o "$WORK/onizleme.html")"
has 'önizleme oturumsuz açılır, ayrı kökende çalışır' 'sandbox allow-scripts' "$H"; hasnt 'çerez vermez' 'set-cookie' "${H,,}"
has 'kök adresler önizlemede kalır' "href=\"${P}stil.css\"" "$(cat "$WORK/onizleme.html")"; has 'kendi alan adı da çevrilir' "src=\"${P}resim.png\"" "$(cat "$WORK/onizleme.html")"
is 'resim bozulmadan gelir' "$(sudo sha256sum "$R/public/resim.png" | cut -d' ' -f1)" "$(curl -sS "http://$IP${P}resim.png" | sha256sum | cut -d' ' -f1)"
is 'uydurma anahtar' 410 "$(curl -s -o /dev/null -w '%{http_code}' "http://$IP/api/onizleme/uydurma/")"
api_as "$WORK/m.jar" POST "/api/domains/$KOMSU/onizleme"; is 'başkasının sitesi önizlenemez' 404 "$CODE"

echo '» Son fark'
put_file "$CD" public/burada.txt 'bu sunucuda eklendi'
M=$CP; api POST "/api/migrations/$M/delta" '{"files":["backup_2512010101.tar"]}'; bekle "$M"; has 'başka kaynağın yedeği reddedilir' 'aynı kaynağa ait değil' "$(json .migration.error)"
api POST "/api/migrations/$M/delta" '{"files":["cpmove-ornekhsp-2.tar.gz"]}'; is 'son fark başladı' 202 "$CODE"; bekle "$M"; dokum
has 'yalnız yeni ileti geldi' 'ok 1 ileti taşındı' "$(adim fark:kaynakc.test/mail)"
is 'değişen ve yeni dosya geldi' 'tur 2 sonradan eklendi' "$(web kaynakc.test '/s%C3%BCr%C3%BCm.txt') $(web kaynakc.test /sonradan.txt)"
has 'veritabanı yenilendi ve ayar dosyası doğru kaldı' 'cpanel urunu 2' "$(web kaynakc.test /)"; is 'buradaki ek dosya durdu' 'bu sunucuda eklendi' "$(web kaynakc.test /burada.txt)"

echo '» Kesim'
api POST "/api/migrations/$M/cutover" '{"domain":"kaynakc.test","provider":"local","password":"yanlis"}'; is 'yanlış parolayla kesim yapılmaz' 403 "$CODE"
api POST "/api/migrations/$M/cutover" "{\"domain\":\"kaynakc.test\",\"provider\":\"local\",\"password\":\"$ADMIN_PASSWORD\"}"; is 'kesim yapıldı' 200 "$CODE"; note "${BODY:0:900}"
is 'DNS bu sunucudan yanıt veriyor' "$IP" "$(dig +short @"$IP" kaynakc.test A)"
api GET "/api/domains/$CD/cron"; is 'panele uyan görev açıldı' true "$(json '[.. | objects | select(has("schedule")) | .enabled] | any')"
printf 'From: bilgi@kaynakc.test\r\nTo: eski@kaynakc.test\r\nSubject: kesimsonrasi\r\n\r\nx\r\n' > "$WORK/m.eml"
curl -sSk -m 30 --ssl-reqd --mail-from bilgi@kaynakc.test --mail-rcpt bilgi@kaynakc.test -T "$WORK/m.eml" "smtp://$IP:587" --user "bilgi@kaynakc.test:$TEST_PASSWORD"; ok 'posta artık buraya teslim ediliyor' until_ok 30 kutu bilgi@kaynakc.test kesimsonrasi
yaz() { must PUT "/api/domains/$CD/files" "$(jq -nc --arg c "$1" '{path:"public/yeni-sayfa.html",content:$c}')"; }; yaz 'kesimden sonra değişti'
api POST "/api/migrations/$M/delta" '{"files":["cpmove-ornekhsp-2.tar.gz"]}'; bekle "$M"; is 'kesimden sonra dosya ve veritabanı farkı alınmaz' 'kesimden sonra değişti 0' "$(web kaynakc.test /yeni-sayfa.html) $(json '[.migration.steps[] | select(.key | test("^fark:kaynakc.test/(files|db)"))] | length')"
api POST "/api/migrations/$M/revert" "{\"password\":\"$ADMIN_PASSWORD\"}"; is 'kesilmiş taşıma toptan geri alınmaz' 409 "$CODE"

echo '» DirectAdmin'
oku '{"files":["user.admin.daornek.tar.zst"]}'; DA=$M; is 'DirectAdmin yedeği tanındı' 'ready directadmin 2' "$STATUS $(json '"\(.migration.kind) \(.migration.plan.domains | length)"')"
baslat; [[ "$STATUS" == ok || "$STATUS" == partial ]] && pass 'taşıma bitti' || fail "taşıma: $STATUS"; dokum
has 'site veritabanıyla çalışıyor' 'directadmin urunu' "$(web kaynakd.test /)"; is 'alt alan adı' 'magaza alt alani' "$(site magaza.kaynakd.test /)"
ok 'posta eski parolayla' until_ok 30 kutu destek@kaynakd.test gelen1; has 'FTP eski parolayla' index.php "$(ftp_listesi tasarimci)"
is 'ek ad aynı siteyi açar, yönlendirme adı yönlenir' '200 301' "$(site_code park-d.test) $(site_code yonlen-d.test)"
api POST "/api/migrations/$M/revert" '{"password":"yanlis"}'; is 'geri alma parola ister' 403 "$CODE"
api POST "/api/migrations/$M/revert" "{\"password\":\"$ADMIN_PASSWORD\"}"; is 'geri alındı' 200 "$CODE"; [[ "$CODE" == 200 ]] || note "$BODY"
is 'geri alınan site gitti' '' "$(kimlik kaynakd.test)$(kimlik magaza.kaynakd.test)$(sudo ls "$DATA/vhosts" | grep kaynakd)"
is 'öteki siteler durdu' 'komsu site ek site' "$(site komsu.test /) $(site ek-c.test /)"; has 'cPanel sitesi durdu' 'cpanel urunu' "$(web kaynakc.test /)"
is 'yedek dosyası silinmedi' true "$(api GET /api/migrations; json '[.inbox.files[].name] | index("user.admin.daornek.tar.zst") != null')"

echo '» Plesk: durdurma ve sürdürme'
oku '{"files":["backup_2512010101.tar"]}'; PL=$M; is 'Plesk yedeği tanındı' 'ready plesk 2' "$STATUS $(json '"\(.migration.kind) \(.migration.plan.domains | length)"')"
has 'desteklenmeyen veritabanı söylenir' mssql "$(json -c .migration.plan.issues)"
api POST "/api/migrations/$M/start"; api POST "/api/migrations/$M/stop"; is 'durdurma kabul edildi' 200 "$CODE"; bekle "$M"; is 'iş duraklatıldı' paused "$STATUS"
baslat; [[ "$STATUS" == ok || "$STATUS" == partial ]] && pass 'kaldığı yerden bitti' || fail "sürdürme: $STATUS"; dokum
has 'site çalışıyor' 'plesk urunu' "$(web kaynakp.test /)"; is 'ek site' 'plesk ek site' "$(site ek-p.test /)"
is 'müşterinin kendi arşivi açılmadan geldi' 'musterinin kendi dosyasi, acilmamali' "$(web kaynakp.test /arsiv.tar.gz)"
ok 'posta eski parolayla' until_ok 30 kutu iletisim@kaynakp.test gelen1
api GET "/api/domains/$(kimlik kaynakp.test)/mail"; has 'takma ad ve kutu geldi' iletisim "$BODY"
api POST "/api/migrations/$M/close" '{"delete_archives":true}'; is 'çalışma dosyaları ve yedek silindi, site durdu' '200 false 200' "$CODE $(api GET /api/migrations; json '[.inbox.files[].name] | index("backup_2512010101.tar") != null') $(web_code kaynakp.test)"

echo '» Elle ve Studio Panel'
oku '{"files":["elle-site.zip","Elle-Db.sql.gz"],"domain":"elle.test"}'; is 'zip ve SQL tanındı, veritabanı ayar dosyasından bulundu' 'ready manual Elle-Db true' "$STATUS $(json '"\(.migration.kind) \(.migration.plan.databases[0] | "\(.name) \(.password)")"')"
baslat; has 'site düzeltilen veritabanı adıyla çalışıyor' 'elle urun' "$(site elle.test /)"; dokum
api POST "/api/domains/$KOMSU/backups" '{"mode":"full"}'; A="$(json .name)"; curl -sS -b "$JAR" "http://$IP/api/domains/$KOMSU/backups/download?name=$A" -o "$WORK/studio-komsu.tar.gz"
yukle "$WORK/studio-komsu.tar.gz"; oku '{"files":["studio-komsu.tar.gz"]}'; is 'kendi yedeğimiz tanındı' 'ready studio' "$STATUS $(json .migration.kind)"
is 'aynı ad varken engellenir' true "$(json '[.review.conflicts[] | select(.level == "block")] | length > 0')"
sec '.migration.choices | .domains[0].target = "kopya.test"'; is 'başka adla açılabilir' 200 "$CODE"; baslat; is 'kopya çalışıyor, asıl site durdu' 'komsu site komsu site' "$(site kopya.test /) $(site komsu.test /)"; dokum

echo '» Panel yeniden başlarsa'
api GET /api/audit; hasnt 'işlem geçmişinde parola yok' "$ADMIN_PASSWORD" "$BODY"
recreate_panel; login "$JAR" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
has 'taşınan site yeniden kurulumdan sonra çalışıyor' 'cpanel urunu' "$(until_ok 60 calisiyor kaynakc.test; web kaynakc.test /)"; durum "$CP"; is 'iş kaydı duruyor' true "$([[ "$STATUS" == ok || "$STATUS" == partial ]] && echo true)"
