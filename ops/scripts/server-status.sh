#!/usr/bin/env bash
# ops/scripts/server-status.sh
#
# Panelin "Sunucu sagligi" sayfasi icin root gerektiren iki bilgiyi okur ve
# TSV olarak basar: sertifika envanteri ve zamanlanmis isler.
#
# NEDEN ROOT: /etc/letsencrypt/live 0700 root ve /etc/crontabs/devuser 0600
# root. Panel devuser olarak calisiyor, ikisini de dogrudan okuyamaz.
# (Bu tuzak daha once yasandi: `existsSync` izin hatasinda da false donuyor ve
# panel var olan bir sertifikayi "yok" saniyordu.)
#
# NEDEN TSV, JSON DEGIL: kabukta JSON uretmek tirnak kacirma hatalarina acik;
# alan adlari ve komut satirlari tirnak icerebiliyor. TSV'yi TypeScript
# tarafinda ayristirmak hem daha kisa hem daha guvenli.
#
# CIKTI:
#   CERT<TAB>ad<TAB>alan_adlari_virgullu<TAB>bitis_ISO
#   CRON<TAB>zamanlama<TAB>komut
#   PROC<TAB>ad<TAB>1|0   (portu olmayan servisler)
set -euo pipefail

[ "$(id -u)" = "0" ] || { echo "HATA: root gerekir." >&2; exit 1; }

# --- Sertifikalar ---
# Dosyadan okunur: `certbot certificates` kilit tutuyor, aynı anda iki istek
# ya da süren bir yenileme bütün sayfayı "okunamadı" yapıyordu.
for conf in /etc/letsencrypt/renewal/*.conf; do
  [ -f "$conf" ] || continue
  name="$(basename "$conf" .conf)" pem="/etc/letsencrypt/live/$(basename "$conf" .conf)/cert.pem"
  [ -f "$pem" ] || continue
  names="$(openssl x509 -in "$pem" -noout -ext subjectAltName 2>/dev/null | sed -n 's/DNS://g; s/[[:space:]]//g; 2p')"
  ends="$(openssl x509 -in "$pem" -noout -enddate -dateopt iso_8601 2>/dev/null | sed 's/^notAfter=//; s/ /T/')" || continue
  printf 'CERT\t%s\t%s\t%s\n' "$name" "$names" "$ends"
done

# --- Zamanlanmis isler ---
# Yorumlar ve bos satirlar atlanir; ilk bes alan zamanlama, gerisi komut.
if [ -f /etc/crontabs/devuser ]; then
  awk 'NF && $1 !~ /^#/ {
    sched = $1 " " $2 " " $3 " " $4 " " $5
    cmd = ""
    for (i = 6; i <= NF; i++) cmd = cmd (i > 6 ? " " : "") $i
    print "CRON\t" sched "\t" cmd
  }' /etc/crontabs/devuser
fi

# --- Portu olmayan servisler ---
for name in crond syslogd; do
  if pidof "$name" >/dev/null; then printf 'PROC\t%s\t1\n' "$name"; else printf 'PROC\t%s\t0\n' "$name"; fi
done
# Ortak ya da siteye özel: kayıtlı her Redis yanıt veriyor mu?
if "$(dirname "$(readlink -f "$0")")/redis-ctl.sh" healthy; then printf 'PROC\tredis\t1\n'; else printf 'PROC\tredis\t0\n'; fi
if timeout 5 docker info >/dev/null 2>&1; then printf 'PROC\tdocker\t1\n'; else printf 'PROC\tdocker\t0\n'; fi
