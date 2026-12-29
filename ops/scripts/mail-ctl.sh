#!/usr/bin/env bash
# ops/scripts/mail-ctl.sh {start|stop|ensure|status|reload}
#
# PROD. Postfix + Dovecot + OpenDKIM'i panelin ürettiği kaynak dosyalardan
# (ops/generated/dovecot-users, ops/generated/postfix-vmailbox-domains,
# ops/generated/dkim/<domain>/default.private.pem) besler — deploy-vhost.sh /
# ftp-ctl.sh / deploy-zone.sh ile AYNI desen. Kaynak dosyalar devuser'a ait ve
# 0600 (parola hash'i taşıyorlar); bu script ROOT olarak çalışıp bunları
# ilgili daemon'ın okuyabileceği root-sahipli konumlara KOPYALAR — panelin
# API kodu hiçbir zaman root-sahipli dosyaya doğrudan yazmaz.
set -euo pipefail

fail() { echo "HATA: $*" >&2; exit 1; }

[ "$(id -u)" = "0" ] || fail "Bu script root gerektirir. 'sudo $0 $*' ile çalıştırın."

source "$(dirname "${BASH_SOURCE[0]}")/root-lib.sh"
# Panelin ürettiği dosyayı panel yetkisiyle okuyup hedefe koyar.
install_from_panel() { # <kaynak> <hedef> <install seçenekleri...>
  local src="$1" dest="$2" tmp code=0; shift 2
  tmp="$(mktemp)"
  if panel_read "$src" > "$tmp"; then install "$@" "$tmp" "$dest" || code=1; else code=1; fi
  rm -f "$tmp"
  return "$code"
}
DOVECOT_USERS_SRC="$PROJECT_ROOT/ops/generated/dovecot-users"
VMAILBOX_DOMAINS_SRC="$PROJECT_ROOT/ops/generated/postfix-vmailbox-domains"
DKIM_DIR="$PROJECT_ROOT/ops/generated/dkim"
MAIL_RULES_SRC="$PROJECT_ROOT/ops/generated/mail-rules.json"
SIGNED_DOMAINS_SRC="$PROJECT_ROOT/ops/generated/mail-signed-domains"
SUSPENDED_SRC="$PROJECT_ROOT/ops/generated/mail-suspended.json"

DOVECOT_PIDFILE="/var/run/dovecot/master.pid"
OPENDKIM_PIDFILE="/run/opendkim/opendkim.pid"
POSTFIX_PIDFILE="/var/spool/postfix/pid/master.pid"

dovecot_running() { [ -f "$DOVECOT_PIDFILE" ] && kill -0 "$(cat "$DOVECOT_PIDFILE")" 2>/dev/null; }
opendkim_running() { [ -f "$OPENDKIM_PIDFILE" ] && kill -0 "$(cat "$OPENDKIM_PIDFILE")" 2>/dev/null; }
postfix_running() { [ -f "$POSTFIX_PIDFILE" ] && kill -0 "$(cat "$POSTFIX_PIDFILE")" 2>/dev/null; }

# --- kaynak dosyaları senkronize et ---

CHANGED_ACCOUNTS=""
PASSWD_WRITTEN_SEC=0
kick_changed_accounts() {
  local account
  while IFS= read -r account; do
    [[ "$account" == *@* ]] || continue
    # Açık oturumu yoksa hata döner; o durumda yapılacak iş de yoktur.
    doveadm kick "$account" </dev/null >/dev/null 2>&1 || true
  done <<< "$CHANGED_ACCOUNTS"
}

sync_dovecot_passwd() {
  PASSWD_WRITTEN_SEC=0
  CHANGED_ACCOUNTS=""
  panel_has "$DOVECOT_USERS_SRC" || { echo "» dovecot-users henüz üretilmedi, atlanıyor." ; return 0; }
  local target=/etc/dovecot/passwd previous
  previous="$(stat -c %Y "$target" 2>/dev/null || echo 0)"
  install_from_panel "$DOVECOT_USERS_SRC" "$target.new" -o root -g dovecot -m 640
  if [ -f "$target" ] && cmp -s "$target.new" "$target"; then
    rm -f "$target.new"
    return 0
  fi
  # Dovecot passwd-file değişimi st_mtime/st_size ile algılar; aynı saniyede
  # art arda yapılan değişikliklerde (SHA-512 hash uzunluğu sabit) st_mtime
  # değişmezse dosya yeniden okunmaz. BusyBox touch -d "@..." desteklemediği
  # için bir sonraki saniyeye geçip gerçek zamanı yazarız.
  if (( $(stat -c %Y "$target.new") == previous )); then
    while (( $(date +%s) == previous )); do sleep 0.1; done
    touch "$target.new"
  fi
  # Parolası değişen, kapatılan veya silinen hesaplar: açık oturumları kesilecek.
  CHANGED_ACCOUNTS="$(grep -vxFf "$target.new" "$target" 2>/dev/null | cut -d: -f1 || true)"
  mv -f "$target.new" "$target"
  PASSWD_WRITTEN_SEC="$(stat -c %Y "$target")"
}

wait_dovecot_passwd_visible() {
  # Dovecot db-passwd-file.c aynı saniyede (pw->last_sync_time == ioloop_time)
  # stat() çağrısı yapmaz. Yazım saniyesi geçince ilk giriş yeni dosyayı okur;
  # Dovecot yeniden yüklenmediği için aktif bağlantılar ve SASL soketi kesilmez.
  if (( PASSWD_WRITTEN_SEC > 0 )) && dovecot_running; then
    while (( $(date +%s) == PASSWD_WRITTEN_SEC )); do sleep 0.1; done
  fi
}

sync_vmailbox_domains() {
  panel_has "$VMAILBOX_DOMAINS_SRC" || panel_write "$VMAILBOX_DOMAINS_SRC" </dev/null
  install_from_panel "$VMAILBOX_DOMAINS_SRC" /etc/postfix/vmailbox_domains -o root -g root -m 644
  # Bu Alpine derlemesinde Berkeley DB (hash:) YOK — main.cf lmdb: kullanıyor.
  postmap lmdb:/etc/postfix/vmailbox_domains
}

# Yönlendirme, takma ad, tatil yanıtı ve filtreler. Betiği derlenemeyen adresin eski kuralı kalır.
RULES_FAILED=""
sync_rules() {
  panel_has "$MAIL_RULES_SRC" || return 0
  RULES_FAILED="$(panel_read "$MAIL_RULES_SRC" | "$(dirname "${BASH_SOURCE[0]}")/mail-rules.py" sync 2>&1 >/dev/null)" && RULES_FAILED="" || true
}

# Askıya alınan hesapların gönderimi. Uygulanamazsa posta servisi yine açılır, hata bildirilir.
sync_suspended() {
  panel_has "$SUSPENDED_SRC" || return 0
  panel_read "$SUSPENDED_SRC" | "$(dirname "${BASH_SOURCE[0]}")/mail-suspend.py" || RULES_FAILED="${RULES_FAILED:-Askıdaki hesapların gönderimi kapatılamadı.}"
}

# Postfix var olmayan adresi SMTP sırasında reddetsin. Liste yokken iletiyi kabul edip
# sonradan iade ediyordu; gönderen sahteyse iade üçüncü bir kişiye gider (backscatter)
# ve sunucu kara listeye girer.
RECIPIENTS=/etc/postfix/vmailbox_users
recipients_enabled() { [ "$(postconf -h virtual_mailbox_maps)" = "lmdb:$RECIPIENTS" ]; }
sync_recipients() {
  [ -f /etc/dovecot/passwd ] || return 0
  { cat /etc/dovecot/passwd; cat /etc/dovecot/forwarders 2>/dev/null || true; } | awk -F: '$1 ~ /@/ { print $1 " OK" }' > "$RECIPIENTS.new"
  chmod 0644 "$RECIPIENTS.new"
  mv -f "$RECIPIENTS.new" "$RECIPIENTS"
  postmap "lmdb:$RECIPIENTS"
  # Yöneticinin kendi haritası varsa ona dokunulmaz.
  if [ -z "$(postconf -h virtual_mailbox_maps)" ]; then
    # Dovecot ad+etiket@alanadı adresini zaten teslim eder; Postfix de aynı ayracı bilmeli.
    [ -n "$(postconf -h recipient_delimiter)" ] || postconf -e 'recipient_delimiter = +'
    postconf -e "virtual_mailbox_maps = lmdb:$RECIPIENTS"
  fi
}

# DKIM anahtarlarını sadece GERÇEK mail hesabı olan domainler için taşır —
# self-test'in ürettiği onlarca test.invalid anahtarı OpenDKIM'e hiç girmez
# (bkz. ops/generated/dkim/, doğal olarak vmailbox_domains'te yer almazlar).
# OpenDKIM'e tablolari YENIDEN OKUT.
#
# GERCEK ARIZA (2026-09-02): `reload` KeyTable/SigningTable dosyalarini
# yeniden yaziyor ama opendkim'e hicbir sey soylemiyordu. OpenDKIM bu
# tablolari YALNIZCA baslangicta okur; zaten calisiyorsa `start_opendkim`
# hicbir sey yapmaz. Sonuc: panelden acilan yeni bir posta domaini HIC
# imzalanmiyordu — Hotmail "gonderenin geldigini dogrulayamadik" diyordu ve
# sebebi gorunmuyordu, cunku KeyTable dogru, anahtar dogru, DNS dogruydu;
# yalnizca surec onlari bilmiyordu. Postfix ve Dovecot reload ediliyordu,
# opendkim atlanmisti.
#
# SIGUSR1 opendkim'in belgelenmis yeniden yukleme sinyali; surec
# oldurulmedigi icin akistaki mesaj etkilenmez (yeniden baslatmak
# milter'i kisa sureligine kapatir ve o aralikta giden posta IMZASIZ
# cikardi).
reload_opendkim() {
  if opendkim_running; then
    kill -USR1 "$(cat "$OPENDKIM_PIDFILE")" 2>/dev/null \
      && echo "  · opendkim tablolari yeniden okundu (SIGUSR1)" \
      || echo "  ! opendkim'e SIGUSR1 gonderilemedi" >&2
  fi
}

sync_opendkim_keys() {
  # İzin açıkça verilir: çağıranın umask'ı 077 ise OpenDKIM anahtarları okuyamaz
  # ve Postfix her iletiyi geçici hatayla reddeder.
  install -d -m 0755 /etc/opendkim/keys
  : > /etc/opendkim/KeyTable
  : > /etc/opendkim/SigningTable
  chmod 0644 /etc/opendkim/KeyTable /etc/opendkim/SigningTable
  local source="$SIGNED_DOMAINS_SRC"
  panel_has "$source" || source="$VMAILBOX_DOMAINS_SRC"
  panel_has "$source" || return 0
  while IFS=$'\t' read -r domain _rest; do
    [[ "$domain" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ && "$domain" != *..* ]] || continue
    local_key="$DKIM_DIR/$domain/default.private.pem"
    panel_has "$local_key" || continue
    install -d -m 0755 "/etc/opendkim/keys/$domain"
    install_from_panel "$local_key" "/etc/opendkim/keys/$domain/default.private" -o opendkim -g opendkim -m 400 </dev/null
    echo "default._domainkey.${domain} ${domain}:default:/etc/opendkim/keys/${domain}/default.private" >> /etc/opendkim/KeyTable
    echo "*@${domain} default._domainkey.${domain}" >> /etc/opendkim/SigningTable
  done < <(panel_read "$source")
  chown root:opendkim /etc/opendkim/KeyTable /etc/opendkim/SigningTable
  chmod 640 /etc/opendkim/KeyTable /etc/opendkim/SigningTable
}

# --- daemon start/stop ---

start_dovecot() {
  dovecot_running && return 0
  dovecot -c /etc/dovecot/dovecot.conf
  for _ in $(seq 1 30); do dovecot_running && return 0; sleep 0.2; done
  fail "dovecot başlatılamadı."
}
stop_dovecot() {
  dovecot_running || return 0
  kill "$(cat "$DOVECOT_PIDFILE")"
  for _ in $(seq 1 30); do dovecot_running || return 0; sleep 0.2; done
}

start_opendkim() {
  opendkim_running && return 0
  /usr/sbin/opendkim -x /etc/opendkim/opendkim.conf -u opendkim
  for _ in $(seq 1 30); do opendkim_running && return 0; sleep 0.2; done
  fail "opendkim başlatılamadı."
}
stop_opendkim() {
  opendkim_running || return 0
  kill "$(cat "$OPENDKIM_PIDFILE")"
  for _ in $(seq 1 30); do opendkim_running || return 0; sleep 0.2; done
}

start_postfix() {
  postfix_running && return 0
  postfix start
  for _ in $(seq 1 30); do postfix_running && return 0; sleep 0.2; done
  fail "postfix başlatılamadı."
}
stop_postfix() {
  postfix_running || return 0
  postfix stop
}

case "${1:-}" in
  reload)
    sync_dovecot_passwd
    sync_vmailbox_domains
    sync_rules
    sync_suspended
    sync_recipients
    sync_opendkim_keys
    start_opendkim; start_dovecot; start_postfix
    postfix reload
    # Dovecot yeniden yüklenmez: parola soketini kapatıp açar, o anda bağlanan
    # gönderici düşer. Hesap dosyasındaki değişikliği zaten kendisi görür.
    kick_changed_accounts
    reload_opendkim
    wait_dovecot_passwd_visible
    [ -z "$RULES_FAILED" ] || { echo "$RULES_FAILED" >&2; exit 1; }
    echo "✓ posta hesapları ve alan adları uygulandı."
    ;;
  start)
    sync_dovecot_passwd
    sync_vmailbox_domains
    sync_rules
    sync_suspended
    sync_recipients
    sync_opendkim_keys
    start_opendkim
    start_dovecot
    start_postfix
    echo "✓ postfix + dovecot + opendkim çalışıyor."
    ;;
  stop)
    stop_postfix
    stop_dovecot
    stop_opendkim
    ;;
  restart)
    case "${2:-}" in
      postfix|dovecot|opendkim) "stop_$2"; "start_$2" ;;
      *) fail "Bilinmeyen servis: ${2:-(boş)}" ;;
    esac
    echo "✓ $2 yeniden başlatıldı."
    ;;
  ensure)
    # Konteyner yeniden açılmadan güncellenen kurulumlarda liste ilk kez burada kurulur.
    if [ -z "$(postconf -h virtual_mailbox_maps)" ]; then
      sync_recipients
      if postfix_running && recipients_enabled; then postfix reload; fi
    fi
    opendkim_running || { echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] opendkim çalışmıyor, başlatılıyor"; start_opendkim; }
    dovecot_running  || { echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] dovecot çalışmıyor, başlatılıyor"; start_dovecot; }
    postfix_running  || { echo "[$(date -u '+%Y-%m-%dT%H:%M:%SZ')] postfix çalışmıyor, başlatılıyor"; start_postfix; }
    ;;
  status)
    opendkim_running && echo "opendkim çalışıyor." || echo "opendkim çalışmıyor."
    dovecot_running && echo "dovecot çalışıyor." || echo "dovecot çalışmıyor."
    postfix_running && echo "postfix çalışıyor." || echo "postfix çalışmıyor."
    ;;
  *)
    echo "Kullanım: $0 {start|stop|reload|restart <servis>|ensure|status}" >&2
    exit 2
    ;;
esac
