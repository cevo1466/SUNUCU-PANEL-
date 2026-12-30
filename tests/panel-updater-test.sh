#!/usr/bin/env bash
# panel-updater.sh davranış testi: gerçek git deposu, sahte GitHub API'si ve
# sahte update.sh ile. Docker veya systemd gerektirmez, sunucuya dokunmaz.
set -Eeuo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL="$WORK/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name test
git config --global user.email test@example.invalid
git config --global init.defaultBranch main
git config --global advice.detachedHead false
git config --global commit.gpgsign false

fail() { printf '✗ %s\n' "$*" >&2; [[ -f "$STATUS" ]] && cat "$STATUS" >&2; exit 1; }
pass() { printf '✓ %s\n' "$*"; }

UPSTREAM="$WORK/upstream"
HOST="$WORK/host"
STATUS="$HOST/data/state/update/status.json"
REQUESTS="$HOST/data/state/update/requests"

# --- sahte GitHub: curl yerine yerel dosya okur ------------------------------
mkdir -p "$WORK/bin"
cat > "$WORK/bin/curl" <<EOF
#!/usr/bin/env bash
[[ -f "$WORK/release.json" ]] || exit 22
cat "$WORK/release.json"
EOF
chmod +x "$WORK/bin/curl"
export PATH="$WORK/bin:$PATH"

publish() { # publish <etiket> <update.sh çıkış kodu>
  cat > "$UPSTREAM/update.sh" <<EOF
#!/usr/bin/env bash
if [[ "\${1:-}" == --recover ]]; then
  cat content >> data/recover-calls
  exit "\$(cat data/recover-status)"
fi
jq -c '{state, checking}' data/state/update/status.json > data/status-during-update
echo "» Sahte adım $1"
echo "$1" >> data/update-calls
exit $2
EOF
  echo "$1" > "$UPSTREAM/content"
  git -C "$UPSTREAM" add -A
  # Sürüm zamanı kurulu kaynaktan yeni olmalı.
  stamp=$((stamp + 100))
  GIT_AUTHOR_DATE="@$stamp +0000" GIT_COMMITTER_DATE="@$stamp +0000" git -C "$UPSTREAM" commit -qm "$1"
  git -C "$UPSTREAM" tag "$1"
  release "$1"
}
release() {
  jq -n --arg tag "$1" '{tag_name:$tag,name:("Sürüm "+$tag),body:"Notlar",published_at:"2026-12-25T00:00:00Z",html_url:"https://example.invalid"}' > "$WORK/release.json"
}
updater() { bash "$HOST/panel-updater.sh" "$@"; }
field() { jq -r "$1" "$STATUS"; }
expect() { local got; got=$(field "$1"); [[ "$got" == "$2" ]] || fail "$3 (beklenen: $2, gelen: $got)"; }
request() { printf '%s' "$2" > "$REQUESTS/$1"; }

stamp=1800000000
git init -q "$UPSTREAM"
cp "$SOURCE/panel-updater.sh" "$UPSTREAM/"
printf 'data/\n.env\n' > "$UPSTREAM/.gitignore"
publish v1.0.0 0
# Gerçek kurulum gibi: main dalından sığ klon.
git clone -q --depth 1 --branch main "file://$UPSTREAM" "$HOST"
mkdir -p "$HOST/data/state"
export PANEL_UPDATER_TEST=1

updater prepare
updater check
expect .state idle 'denetimden sonra durum'
expect .latest.version v1.0.0 'son sürüm'
expect .current.version v1.0.0 'kurulu sürüm yayın etiketinden tanınmalı'
expect .update_available false 'aynı sürüm güncelleme sayılmamalı'
pass 'kurulu sürüm güncelse güncelleme önerilmiyor'

publish v1.1.0 0
updater check
expect .update_available true 'yeni sürüm görünmeli'
[[ ! -e "$HOST/data/update-calls" ]] || fail 'denetim kendiliğinden kurulum yaptı'
pass 'yeni sürüm yalnız bildiriliyor, kendiliğinden kurulmuyor'

rm "$WORK/release.json"
updater check || true
expect .latest.version v1.1.0 'erişim hatası bilinen sürümü silmemeli'
[[ "$(field .check_error)" != null ]] || fail 'erişim hatası gizlendi'
release v1.1.0
pass 'GitHub erişilemezse hata görünüyor, bilinen sürüm korunuyor'

request update 'v9.9.9'
updater handle || true
expect .last_update.status failed 'yayınlanmamış sürüm reddedilmeli'
[[ ! -e "$HOST/data/update-calls" ]] || fail 'yayınlanmamış sürüm için kurulum çalıştı'
[[ ! -e "$REQUESTS/update" ]] || fail 'istek dosyası temizlenmedi'
pass 'istek yalnız yayınlanan son sürümü kurdurabiliyor'

secret="$WORK/secret"; echo 'gizli-deger' > "$secret"
ln -s "$secret" "$REQUESTS/update"
updater handle || true
[[ -f "$secret" ]] || fail 'bağın hedefi silindi'
! grep -q gizli-deger "$STATUS" || fail 'bağın hedefi durum dosyasına sızdı'
[[ ! -L "$REQUESTS/update" ]] || fail 'bağ temizlenmedi'
[[ ! -e "$HOST/data/update-calls" ]] || fail 'bağlı istek kurulum başlattı'
pass 'sembolik bağlı istek reddediliyor'

echo elle >> "$HOST/content"
request update v1.1.0
updater handle || true
expect .last_update.status failed 'yerel değişiklik varken durmalı'
grep -q elle "$HOST/content" || fail 'yerel değişiklik silindi'
[[ ! -e "$HOST/data/update-calls" ]] || fail 'yerel değişiklik varken kurulum çalıştı'
git -C "$HOST" checkout -q -- content
pass 'elle değiştirilmiş dosyalar korunuyor'

request update v1.1.0
updater handle
expect .last_update.status success 'güncelleme başarılı olmalı'
expect .current.version v1.1.0 'kurulu sürüm ilerlemeli'
expect .update_available false 'kurulan sürüm tekrar önerilmemeli'
[[ "$(cat "$HOST/content")" == v1.1.0 ]] || fail 'kaynak yeni sürüme geçmedi'
pass 'yayınlanan sürüm kuruluyor'

publish v1.2.0 1
request update v1.2.0
updater handle || true
expect .last_update.status failed 'başarısız kurulum gizlenmemeli'
expect .current.version v1.1.0 'başarısızlıkta eski sürüm yazmalı'
expect .state idle 'başarısızlıktan sonra yeniden denenebilmeli'
[[ "$(cat "$HOST/content")" == v1.1.0 ]] || fail 'kurulum kaynağı eski sürüme dönmedi'
pass 'kurulum başarısız olursa kaynak eski sürüme dönüyor'

publish v1.3.0 3
request update v1.3.0
updater handle || true
expect .last_update.status broken 'geri dönüş de başarısızsa ayrı bildirilmeli'
pass 'geri dönüş başarısızlığı ayrı bildiriliyor'

release v1.0.0
updater check
expect .update_available false 'eski sürüme düşürme önerilmemeli'
pass 'eski sürüm güncelleme olarak önerilmiyor'

# Etiket sonradan başka koda taşınırsa kurulmamalı.
publish v1.4.0 0
updater check
echo degisti > "$UPSTREAM/content"; git -C "$UPSTREAM" commit -qam tasindi; git -C "$UPSTREAM" tag -f v1.4.0 >/dev/null
calls=$(wc -l < "$HOST/data/update-calls")
request update v1.4.0
updater handle || true
expect .last_update.status failed 'taşınmış etiket reddedilmeli'
[[ "$(wc -l < "$HOST/data/update-calls")" == "$calls" ]] || fail 'taşınmış etiket kuruldu'
pass 'yayından sonra taşınan etiket kurulmuyor'

# Güncelleme sürerken sunucu kapandı: kaynak yeni sürümde, durum "updating".
interrupt() { # interrupt <--recover çıkış kodu>
  echo "$1" > "$HOST/data/recover-status"
  rm -f "$HOST/data/recover-calls"
  jq --arg p "$(git -C "$HOST" rev-parse v1.1.0)" --arg t v1.3.0 \
    '.state="updating" | .previous_ref=$p | .target=$t' "$STATUS" > "$STATUS.t" && mv "$STATUS.t" "$STATUS"
  git -C "$HOST" checkout -q v1.3.0
  # Açılışta çalışan komut; GitHub'a erişmeden toparlamalı.
  mv "$WORK/bin/curl" "$WORK/curl-off"
  updater recover || fail 'açılışta toparlanma çalışmadı'
  mv "$WORK/curl-off" "$WORK/bin/curl"
  [[ "$(cat "$HOST/data/recover-calls" 2>/dev/null)" == v1.3.0 ]] \
    || fail 'yarım güncelleme, onu başlatan sürümün betiğiyle toparlanmalı'
  expect .state idle 'yarıda kesilen güncelleme kilitli kalmamalı'
}
interrupt 1
expect .last_update.status interrupted 'yarıda kesilme bildirilmeli'
expect .current.version v1.1.0 'toparlanınca eski sürüm yazmalı'
[[ "$(cat "$HOST/content")" == v1.1.0 ]] || fail 'kurulum kaynağı eski sürüme dönmedi'
interrupt 3
expect .last_update.status broken 'toparlanamayan panel ayrı bildirilmeli'
interrupt 0
expect .last_update.status success 'yeni sürüm açıldıysa güncelleme tamamlanmalı'
expect .current.version v1.3.0 'çalışan yeni sürüm yazmalı'
[[ "$(cat "$HOST/content")" == v1.3.0 ]] || fail 'kaynak çalışan sürümden geri alındı'
pass 'yarıda kesilen güncelleme panelle birlikte toparlanıyor'

# Panel yalnız istek dosyasına bakarsa, süren denetimi bitmiş sanır.
release v1.3.0
cat > "$WORK/bin/curl" <<EOF
#!/usr/bin/env bash
jq -c '{checking, pending: \$p}' --argjson p "\$([[ -e "$REQUESTS/check" ]] && echo true || echo false)" "$STATUS" > "$WORK/during-check"
cat "$WORK/release.json"
EOF
request check ''
updater handle
[[ "$(cat "$WORK/during-check")" == '{"checking":true,"pending":false}' ]] || fail "süren denetim görünmüyor: $(cat "$WORK/during-check")"
expect .checking false 'biten denetim işareti kalkmalı'
jq '.checking=true' "$STATUS" > "$STATUS.t" && mv "$STATUS.t" "$STATUS"
updater check
expect .checking false 'yarıda kesilen denetimin işareti kalkmalı'
publish v1.5.0 0
request update v1.5.0
updater handle
[[ "$(cat "$HOST/data/status-during-update")" == '{"state":"updating","checking":false}' ]] || fail 'güncelleme başlayınca denetim işareti kalkmalı'
expect .last_update.status success 'işaretten sonra güncelleme'
pass 'denetim sürdüğü sürece durumda görünüyor'

# Kurulum .env yazılmadan bırakılırsa bootstrap yeniden çalıştırılabilmeli.
git init -q "$WORK/first"
printf 'cat "$(dirname "$0")/content"\n' > "$WORK/first/install.sh"
for version in yayin main; do
  echo "$version" > "$WORK/first/content"
  git -C "$WORK/first" add -A
  git -C "$WORK/first" commit -qm "$version"
  [[ "$version" != yayin ]] || git -C "$WORK/first" tag v2.0.0
done
release v2.0.0
printf '#!/bin/sh\ncat "%s/release.json"\n' "$WORK" > "$WORK/bin/curl"
sed -e "s#^target=.*#target=$WORK/installer#" -e "s#https://github.com/cevo1466/SUNUCU-PANEL-.git#file://$WORK/first#" \
  -e '/EUID/,/^fi$/d' "$SOURCE/bootstrap.sh" > "$WORK/bootstrap.sh"
# Yetki denetiminden bir parça kalırsa betik kendini sudo ile sonsuza kadar yeniden açar.
! grep -q 'exec sudo' "$WORK/bootstrap.sh" || fail 'yetki denetimi testten çıkarılamadı'
[[ "$(bash "$WORK/bootstrap.sh" 2>/dev/null | tail -1)" == yayin ]] || fail 'ilk kurulum yayınlanan sürümü almalı'
echo daha-yeni > "$WORK/first/content"; git -C "$WORK/first" commit -qam daha-yeni
[[ "$(bash "$WORK/bootstrap.sh" 2>/dev/null | tail -1)" == yayin ]] || fail 'yarım bırakılan kurulum yeniden başlatılamadı'
pass 'yarım bırakılan ilk kurulum yeniden başlatılabiliyor'

# Altyapı: bekleyen paketler ve bakım gerektiren sürüm panele yazılıyor mu?
printf '#!/bin/sh\necho 1\n' > "$WORK/bin/docker"; chmod +x "$WORK/bin/docker"
cat > "$WORK/bin/curl" <<EOF
#!/bin/sh
cat "$WORK/release.json"
EOF
mkdir -p "$UPSTREAM/deploy" "$HOST/data/upgrade-backups"
printf 'nginx-2\nphp-2\n' > "$HOST/data/upgrade-backups/infra-pending"
git -C "$UPSTREAM" checkout -q -B main
echo 1 > "$UPSTREAM/deploy/infra-level"; publish v1.6.0 0; updater check
expect .maintenance false 'altyapı düzeyi aynıysa bakım istenmemeli'
expect .infra.packages 2 'bekleyen altyapı paketleri görünmeli'
echo 2 > "$UPSTREAM/deploy/infra-level"; publish v1.7.0 0; updater check
expect .update_available true 'altyapılı sürüm görünmeli'
expect .maintenance true 'altyapı düzeyi değişince bakım bildirilmeli'
: > "$HOST/data/upgrade-backups/infra-pending"; updater check
expect .infra.packages 0 'kurulan paketler beklemede kalmamalı'
pass 'altyapı güncellemesi ve bakım gereği panele bildiriliyor'

# Geliştirme dalı varsayılan olarak kapalıdır, eski onayla yeni kod kurulamaz.
git -C "$UPSTREAM" checkout -qb gelistirme/katvo
publish v1.8.0 0
release v1.7.0
updater check
expect .development null 'geliştirme kanalı varsayılan olarak kapalı'
git -C "$HOST" config katvo.developmentUpdates true
updater check
expect .development.available true 'geliştirme güncellemesi görünmeli'
request update "$(field .development.version)"
publish v1.9.0 0
release v1.7.0
if updater handle; then fail 'değişen dal eski onayla kuruldu'; fi
expect .last_update.status failed 'eski onay reddedilmeli'
request update "$(field .development.version)"
updater handle
expect .last_update.status success 'onaylanan geliştirme sürümü kurulmalı'
expect .development.available false 'kurulan commit tekrar önerilmemeli'
[[ "$(git -C "$HOST" rev-parse HEAD)" == "$(git -C "$UPSTREAM" rev-parse HEAD)" ]] || fail 'dal ile kurulum farklı'
publish v1.10.0 1
updater check
request update "$(field .development.version)"
if updater handle; then fail 'başarısız güncelleme başarı sayıldı'; fi
[[ "$(cat "$HOST/content")" == v1.9.0 ]] || fail 'önceki geliştirme sürümüne dönülmedi'
pass 'geliştirme kanalı, onay, sürüm sabitleme ve geri dönüş'

echo 'panel-updater testleri geçti'
