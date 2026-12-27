# shellcheck shell=bash
# Root betiklerinin ortak parçası; doğrudan çalıştırılmaz, `source` edilir.
#
# Root, panel kullanıcısının yazabildiği bir yolu kendi yetkisiyle açmaz: oraya
# konan bir bağ, root'a başka bir dosyayı okutabilir veya yazdırabilirdi. Bu
# dosyalar panel kullanıcısı olarak okunur ve yazılır.
PANEL_USER=devuser
PROJECT_ROOT="${PANEL_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"

as_panel() {
  setpriv --reuid="$(id -u "$PANEL_USER")" --regid="$(id -g "$PANEL_USER")" --clear-groups \
    --no-new-privs --inh-caps=-all --bounding-set=-all "$@"
}
panel_has() { as_panel test -f "$1"; }
panel_read() { as_panel cat -- "$1"; }
panel_write() { as_panel sh -c 'cat > "$1"' sh "$1"; }

# Panelin dosyasıysa panel yetkisiyle, değilse root olarak.
read_conf() { case "$1" in "$PROJECT_ROOT"/*) panel_read "$1" ;; *) cat -- "$1" ;; esac; }
write_conf() { case "$1" in "$PROJECT_ROOT"/*) panel_write "$1" ;; *) cat > "$1" ;; esac; }

# .env.loopkit'ten tek değer. Dosya `source` EDİLMEZ: panelin yazdığı bir satır
# root kabuğunda komut olarak çalışırdı.
panel_env() { # <ad>
  { panel_read "$PROJECT_ROOT/.env.loopkit" 2>/dev/null || true; } \
    | sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=[[:space:]]*//p" | tail -n 1 \
    | sed -E "s/[[:space:]]+\$//; s/^\"(.*)\"\$/\1/; s/^'(.*)'\$/\1/"
}
