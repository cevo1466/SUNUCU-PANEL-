#!/usr/bin/env bash
# Bilgisayardaki başlatıcılar: sahte ssh ve sahte tarayıcıyla. pwsh varsa kur.ps1 de denenir.
# Gerçek Windows'un yerine geçmez; docs/WEB_INSTALLER.md hangi sistemde denendiğini yazar.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
passed=0 failed=0
check() { if grep -qE -- "$2" "$3"; then passed=$((passed+1)); echo "✓ $1"; else failed=$((failed+1)); echo "✗ $1"; sed 's/^/    /' "$3"; fi; }
absent() { if grep -qE -- "$2" "$3"; then failed=$((failed+1)); echo "✗ $1"; else passed=$((passed+1)); echo "✓ $1"; fi; }

cat > "$work/ssh" <<'E2'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$FAKE/args"
runs=$(( $(cat "$FAKE/runs" 2>/dev/null || echo 0) + 1 )); echo "$runs" > "$FAKE/runs"
case "$MODE" in
  ok) printf 'Kurulacak sürüm: v2.2.0\r\nSTUDIO-PANEL-READY port=8484 code=ABCD-EFGH-JKMN\r\n» Panel imajı oluşturuluyor\nSTUDIO-PANEL-CLOSED\n';;
  refused) echo 'HATA: Desteklenmeyen sistem'; exit 1;;
  drop) if (( runs == 1 )); then echo 'STUDIO-PANEL-READY port=8484 code=ABCD-EFGH-JKMN'; exit 255; fi
        printf 'STUDIO-PANEL-READY port=8484 code=ZZZZ-EFGH-JKMN\nSTUDIO-PANEL-CLOSED\n';;
esac
E2
printf '#!/usr/bin/env bash\necho "$1" >> "$FAKE/url"\n' > "$work/xdg-open"
chmod +x "$work/ssh" "$work/xdg-open"
export FAKE="$work" DISPLAY=:9 PATH="$work:$PATH"

run_bash() { bash "$ROOT/kur.sh" "$@"; }
run_pwsh() { pwsh -NoProfile -File "$ROOT/kur.ps1" "$@"; }
# Tarayıcı arka planda açılır; yavaş makinede adresin yazılması beklenir.
opened() { local i; for ((i=0; i<100; i++)); do [[ -s "$work/url" ]] && return; sleep 0.1; done; touch "$work/url"; }
suite() { # suite <ad> <komut> <kullanıcı hedefi…>
  local name=$1 run=$2
  rm -f "$work"/{args,runs,url}
  MODE=ok "$run" "melih@203.0.113.10" > "$work/out" 2>&1 < /dev/null || true
  opened
  check "$name: tarayıcı kodla açıldı" '^http://127\.0\.0\.1:[0-9]+/#k=ABCD-EFGH-JKMN&p=[0-9]+$' "$work/url"
  check "$name: sunucu iletileri görünüyor" 'Panel imajı oluşturuluyor' "$work/out"
  absent "$name: iç işaret satırı görünmüyor" 'STUDIO-PANEL-' "$work/out"
  check "$name: tünel yalnız yerel adreste" '^127\.0\.0\.1:[0-9]+:127\.0\.0\.1:8484$' "$work/args"
  check "$name: sudo için terminal" '^-tt$' "$work/args"
  absent "$name: sunucu anahtarı denetimi kapatılmıyor" 'StrictHostKeyChecking|UserKnownHostsFile' "$work/args"
  check "$name: uzak komut bozulmadan geçti" "^exec sh -c 'f=\\\$\(mktemp\) && if command -v curl .*exit \\\$s'\$" "$work/args"
  check "$name: servis kapanınca bitiyor" 'Kurulum servisi kapandı' "$work/out"
  rm -f "$work"/{args,runs,url}
  MODE=refused "$run" 203.0.113.10 > "$work/out" 2>&1 < /dev/null || true
  check "$name: sunucu hatası açıklanıyor" 'başlatılamadı' "$work/out"
  check "$name: root ile terminal açılmıyor" '^-T$' "$work/args"
  rm -f "$work/args"
  for bad in '-oProxyCommand=id' 'a;id' 'x y' 'root@$(id)'; do MODE=ok "$run" "$bad" > "$work/out" 2>&1 < /dev/null || true; done
  if [[ -e "$work/args" ]]; then failed=$((failed+1)); echo "✗ $name: bozuk adres ssh'a gitti"; else passed=$((passed+1)); echo "✓ $name: bozuk adres ssh'a gitmiyor"; fi
}
suite kur.sh run_bash
# Kopma: soru /dev/tty'den okunur, bu yüzden sahte terminal gerekir.
rm -f "$work"/{args,runs,url}
MODE=drop script -qec "bash '$ROOT/kur.sh' 203.0.113.10" /dev/null > "$work/out" 2>&1 <<< $'e\n' || true
opened
check 'kur.sh: kopunca yeniden bağlanıp yeni kodla açıyor' 'k=ZZZZ-EFGH-JKMN' "$work/url"
if command -v pwsh >/dev/null 2>&1; then suite kur.ps1 run_pwsh; else echo '- kur.ps1 atlandı: pwsh yok'; fi
if LC_ALL=C grep -nP '[^\x00-\x7F]' "$ROOT/kur.ps1"; then failed=$((failed+1)); echo '✗ kur.ps1 saf ASCII değil'; else passed=$((passed+1)); echo '✓ kur.ps1 saf ASCII'; fi
echo; echo "başlatıcı: $passed geçti, $failed kaldı"
(( failed == 0 ))
