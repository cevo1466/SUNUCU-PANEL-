#!/usr/bin/env bash
# Güncellemeden önce sunucuyu denetler. Hiçbir şeyi değiştirmez.
#
#   sudo bash update-check.sh          sonucu yazar
#
# Çıkış kodu: 0 = güncelleme başlayabilir (uyarı olabilir), 1 = başlamamalı.
# update.sh ilk iş olarak bunu çalıştırır; panelin sürümü ne olursa olsun kural aynıdır.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT" || exit 1
name=$(sed -n 's/^PANEL_CONTAINER_NAME=//p' .env 2>/dev/null | head -1)
[[ "$name" =~ ^[a-z][a-z0-9_-]{1,49}$ ]] || { echo 'HATA: Kurulu panel bulunamadı.' >&2; exit 1; }
image="$name:local"
app="data/vhosts/studio-panel"
failed=0
ok() { printf '  ✓ %-14s %s\n' "$1" "$2"; }
warn() { printf '  ! %-14s %s\n' "$1" "$2"; }
stop() { printf '  ✗ %-14s %s\n' "$1" "$2"; failed=1; }
inside() { timeout 30 docker exec "$name" "$@" 2>/dev/null; }

echo '» Güncelleme öncesi denetim'

# --- sunucu ---
# shellcheck disable=SC1091
if message=$(source "$ROOT/host-packages.sh" && detect_host_os 2>&1); then ok Sistem "$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release | tr -d '"')"
else stop Sistem "${message#HATA: } Önce işletim sistemini desteklenen bir sürüme yükseltin ya da yeni bir sunucuya taşıyın."; fi

read -r memory swap < <(awk '/^MemAvailable/ {m = $2} /^SwapFree/ {s = $2} END {print int(m / 1024), int(s / 1024)}' "${PANEL_MEMINFO:-/proc/meminfo}")
if (( memory + swap < 700 )); then stop Bellek "Boşta $((memory + swap)) MB var; yeni sürümün derlenmesi en az 700 MB ister. Takas alanı ekleyin ya da sunucuyu büyütün."
elif (( memory + swap < 1500 )); then warn Bellek "Boşta $((memory + swap)) MB var; derleme uzun sürebilir. Yoğun olmayan bir saat seçin."
else ok Bellek "$((memory + swap)) MB boş"; fi

data_kib=$(du -skc "$app/packages/db/.pgdata" data/state/mysql 2>/dev/null | tail -1 | cut -f1)
needed=$(( data_kib * 2 + 5 * 1024 * 1024 )) free=$(df -Pk "$ROOT" | awk 'NR == 2 {print $4}')
if (( free < needed )); then stop Disk "Boş disk yetersiz: $((needed / 1048576 + 1)) GB gerekli, $((free / 1048576)) GB var."
else ok Disk "$((free / 1048576)) GB boş, en çok $((needed / 1048576 + 1)) GB kullanılır"; fi
inodes=$(df -Pi "$ROOT" | awk 'NR == 2 {print $4}')
[[ ! "$inodes" =~ ^[0-9]+$ ]] || (( inodes == 0 || inodes >= 200000 )) || stop Disk "Boş dosya düğümü (inode) $inodes; en az 200.000 gerekli. Gereksiz küçük dosyaları silin."

[[ -e "${PANEL_IF_INET6:-/proc/net/if_inet6}" ]] || stop IPv6 'Çekirdekte IPv6 kapatılmış (ipv6.disable=1); Nginx bu durumda açılmaz. Bu ayarı kaldırıp sunucuyu yeniden başlatın. IPv6 kullanmak istemiyorsanız net.ipv6.conf.all.disable_ipv6=1 yeterlidir.'

# --- çalışan panel ---
if [[ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" != true ]]; then
  warn Panel 'Panel şu an çalışmıyor; veritabanı sürümleri denetlenemedi. Yedek, dosya kopyası olarak alınır.'
else
  schema=$(inside sh -c '
    . /var/www/vhosts/studio-panel/.env.loopkit
    PGPASSWORD="$STUDIO_PG_PASSWORD" psql -h 127.0.0.1 -p 5433 -U "$STUDIO_PG_USER" "$STUDIO_PG_DATABASE" -qtAc "SELECT name FROM pgmigrations"')
  if [[ -z "$schema" ]]; then warn Şema 'Panelin veritabanı kaydı okunamadı; güncelleme sırasında yeniden denetlenir.'
  else
    # Yalnız ÇALIŞAN sürümün kendi değişikliği sayılır. Denenip geri alınmış bir sürümün veritabanında bıraktığı ek
    # tablo, düzeltilmiş sürümün kurulmasını engellemez.
    current=$(inside sh -c 'ls /var/www/vhosts/studio-panel/packages/db/migrations' | sed -n 's/\.sql$//p' | sort)
    leftover=$(comm -23 <(sort <<<"$schema") <(cd packages/db/migrations 2>/dev/null && printf '%s\n' *.sql | sed 's/\.sql$//' | sort))
    unknown=$(comm -12 <(printf '%s' "$leftover") <(printf '%s' "$current"))
    # v1.0.0 yayınının son göçü; daha eski bir deneme kurulumunun yolu sınanmadı.
    if ! grep -qx '1788300000000_ssl-custom' <<<"$schema"; then stop Sürüm "Kurulu panel v1.0.0'dan eski; bu geçiş denenmedi. Önce v1.0.0'a, sonra bu sürüme geçin: docs/UPGRADE_TO_V3_TR.md"
    elif [[ -n "$unknown" && "${PANEL_ESKI_SURUME_DON:-}" != 1 ]]; then stop Sürüm "Sunucudaki veritabanı bu sürümden yeni ($(wc -l <<<"$unknown") tanınmayan değişiklik). Daha yeni sürümü kurun; bilerek geri dönüyorsanız komutun başına PANEL_ESKI_SURUME_DON=1 yazın."
    elif [[ -n "$leftover" && -z "$unknown" ]]; then ok Şema "$(wc -l <<<"$schema") veritabanı değişikliği kurulu; $(wc -l <<<"$leftover") tanesi geri alınmış bir sürümden kalma, zararsız"
    else ok Şema "$(wc -l <<<"$schema") veritabanı değişikliği kurulu"; fi
  fi
  engine=$(inside sh -c 'mariadbd --version | sed -nE "s/.*Ver ([0-9]+\.[0-9]+).*/\1/p"')
  [[ -z "$engine" ]] || ok MariaDB "$engine"
  cluster=$(inside cat /var/www/vhosts/studio-panel/packages/db/.pgdata/PG_VERSION)
  if [[ -n "$cluster" && "$cluster" != 16 ]]; then stop PostgreSQL "Veriler PostgreSQL $cluster biçiminde; bu sürüm 16 ile çalışır."; elif [[ -n "$cluster" ]]; then ok PostgreSQL "$cluster"; fi

  wanted=$(head -n1 deploy/infra-level 2>/dev/null) running=$(inside sh -c 'head -n1 /etc/panel-infra-level 2>/dev/null || echo 0')
  if [[ -n "$wanted" && "$wanted" != "${running:-0}" ]]; then warn Bakım "Altyapı değişiyor (düzey ${running:-0} → $wanted): siteler, posta, FTP ve DNS birkaç dakika kapanır. Bakım saatinde yapın."
  elif [[ -n "$wanted" ]]; then ok Bakım 'Siteler açık kalır; yalnız panel yenilenir'; fi
fi

# --- yedek ---
newest=$(find "$app/ops/backups" -maxdepth 2 -name '*.tgz' -size +0 -printf '%T@\n' 2>/dev/null | sort -rn | head -1)
if [[ -z "$newest" ]]; then warn Yedek 'Bu sunucuda site yedeği yok. Güncelleme veritabanlarını yedekler, site dosyalarını yedeklemez; önce Yedekler ekranından yedek alın.'
elif (( $(date +%s) - ${newest%.*} > 7 * 86400 )); then warn Yedek "En yeni site yedeği $(( ($(date +%s) - ${newest%.*}) / 86400 )) günlük; yeni bir yedek alın."
else ok Yedek 'Son 7 gün içinde site yedeği alınmış'; fi

(( failed == 0 )) || { printf '\nGüncelleme başlatılmadı; sunucuda hiçbir şey değişmedi.\n' >&2; exit 1; }
