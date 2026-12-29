#!/bin/sh
# Proje kotası açık bir diskte çalışan panelin içinde koşar (bkz.
# tests/quota-kernel-test.sh): sınırı FTP, PHP ve gelen postada da çekirdek uygular mı?
P='Ci-only-Pass-2026' J=/tmp/admin.jar U=http://127.0.0.1:3001 V=/var/www/vhosts/kota.test FAILED=0
is() { if [ "$2" = "$3" ]; then echo "✓ $1"; else echo "✗ $1 — beklenen '$2', gelen '$3'"; FAILED=1; fi; }
api() { curl -sS -m 120 -b $J -c $J -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1' -X "$1" ${3:+-d "$3"} "$U$2"; }
get() { python3 -c "import json,sys;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
yaz() { curl -sS -m 60 -H 'Host: kota.test' "http://127.0.0.1/yaz.php?mb=$1"; }
posta() { find $V/mail/kutu/new $V/mail/kutu/cur -type f 2>/dev/null | wc -l; }
kullanim() { api GET /api/customers/$C/usage | get "$1"; }

cd /var/www/vhosts/studio-panel || exit 1
echo "$P" | su panelops -s /bin/sh -c '. ./.env.loopkit 2>/dev/null; set -a; . ./.env.loopkit; set +a; node ops/scripts/seed-admin.mjs admin@example.com ci-admin' >/dev/null
api POST /api/auth/login "{\"email\":\"admin@example.com\",\"password\":\"$P\"}" >/dev/null
is 'çekirdek kotası açık görülüyor' enforced "$(api GET /api/quota | get 'd["status"]["project"]')"
S='"max_domains":null,"max_databases":null,"max_mail_accounts":null,"max_ftp_accounts":null,"max_cron_jobs":null'
PLAN=$(api POST /api/plans "{\"name\":\"Kota\",\"disk_mb\":20,$S}" | get 'd["plan"]["id"]')
C=$(api POST /api/customers "{\"username\":\"kota\",\"email\":\"kota@example.com\",\"password\":\"$P\",\"plan_id\":$PLAN}" | get 'd["id"]')
D=$(api POST /api/domains '{"domain_name":"kota.test"}' | get 'd["domain"]["id"]')
api PUT /api/domains/$D/runtime '{"runtime_type":"php","php_version":"8.4"}' >/dev/null
api POST /api/domains/$D/nginx-config >/dev/null
api POST /api/domains/$D/ftp "{\"username\":\"kotaftp\",\"password\":\"$P\"}" >/dev/null
api POST /api/domains/$D/mail "{\"localPart\":\"kutu\",\"password\":\"$P\"}" >/dev/null
cat > $V/public/yaz.php <<'PHP'
<?php $n = (int) $_GET['mb']; $w = @file_put_contents(__DIR__ . '/veri-' . uniqid(), str_repeat('x', $n * 1048576)); echo $w === $n * 1048576 ? 'yazildi' : 'reddedildi';
PHP
chown "$(stat -c %u:%g $V/public)" $V/public/yaz.php
api POST /api/customers/$C/domains "{\"domain_id\":$D}" >/dev/null
n=0; until [ "$(kullanim 'd["disk"]["enforced"]')" = True ] || [ $n -gt 30 ]; do sleep 2; n=$((n + 1)); done
is 'sınır uygulanıyor olarak görünüyor' True "$(kullanim 'd["disk"]["enforced"]')"
is 'sınırın altında PHP yazabiliyor' yazildi "$(yaz 5)"
head -c 6291456 /dev/urandom > /tmp/altı.bin
curl -sS -m 60 -T /tmp/altı.bin "ftp://kotaftp:$P@127.0.0.1/ftp1.bin" 2>/dev/null; is 'sınırın altında FTP yazabiliyor' 0 $?
teslim() { printf 'From: a@example.com\r\nTo: kutu@kota.test\r\nSubject: deneme\r\n\r\n' > /tmp/m; head -c "$1" /dev/urandom | base64 >> /tmp/m; curl -sS -m 60 --mail-from a@example.com --mail-rcpt kutu@kota.test -T /tmp/m smtp://127.0.0.1:25 2>&1; }
teslim 1000 >/dev/null; sleep 5; is 'posta ulaşıyor' 1 "$(posta)"
is 'sınırı aşan PHP yazması reddediliyor' reddedildi "$(yaz 15)"
rm -f $V/public/veri-*; curl -sS -m 60 -T /tmp/altı.bin "ftp://kotaftp:$P@127.0.0.1/ftp2.bin" 2>/dev/null; is 'yer açılınca hemen yazılabiliyor' 0 $?
curl -sS -m 60 -T /tmp/altı.bin "ftp://kotaftp:$P@127.0.0.1/ftp3.bin" 2>/dev/null
curl -sS -m 60 -T /tmp/altı.bin "ftp://kotaftp:$P@127.0.0.1/ftp4.bin" 2>/dev/null; is 'sınırı aşan FTP yüklemesi reddediliyor' hata "$([ $? = 0 ] && echo oldu || echo hata)"
is 'önceki dosyalar bozulmadı' "$(sha256sum < /tmp/altı.bin)" "$(sha256sum < $V/public/ftp1.bin 2>/dev/null || sha256sum < $V/ftp1.bin)"
BEFORE=$(posta); teslim 3000000 >/dev/null; sleep 6
is 'dolu hesaba gelen posta kutuya yarım yazılmıyor' "$BEFORE" "$(posta)"
is 'posta kaybolmadı, kuyrukta bekliyor' 1 "$(postqueue -j | grep -c '"address": "kutu@kota.test"')"
# XFS dolu hesapta boş dosya da açtırmaz (klasör bloğu gerekir), ext4 açtırır; ikisinde de PHP yanıt vermelidir.
case "$(yaz 0)" in yazildi | reddedildi) echo '✓ site hâlâ açılıyor' ;; *) echo '✗ site hâlâ açılıyor'; FAILED=1 ;; esac
FREE=$(df /var/www/vhosts | awk 'NR==2 {print ($4 > 500000)}'); is 'diskin kendisi dolu değil' 1 "$FREE"
api PUT /api/plans/$PLAN "{\"name\":\"Kota\",\"disk_mb\":100,$S}" >/dev/null; sleep 8
is 'paket yükselince yazılabiliyor' yazildi "$(yaz 15)"
postqueue -f; sleep 8; is 'bekleyen posta teslim edildi' $((BEFORE + 1)) "$(posta)"
api PUT /api/plans/$PLAN "{\"name\":\"Kota\",\"disk_mb\":20,$S}" >/dev/null; sleep 8
is 'paket düşünce var olan dosya silinmiyor' True "$(kullanim 'd["disk"]["bytes"] > 20*1048576')"
is 'paket düşünce yeni yazma duruyor' reddedildi "$(yaz 1)"
[ $FAILED = 0 ] || tail -n 25 ops/watchdog.log
[ $FAILED = 0 ] && echo "KOTA TESTİ GEÇTİ"
