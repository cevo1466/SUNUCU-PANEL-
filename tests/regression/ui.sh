#!/usr/bin/env bash
# Arayüzün otomatik tarayıcı testi: 4 rol, 7 genişlik, açık/koyu tema, Türkçe/İngilizce,
# erişilebilirlik (WCAG 2.2 AA), kontrast, klavye, diyalog, dosya yükleme ve veri yalıtımı.
#
#   IMAGE=clean-panel:test tests/regression/ui.sh
#
# Ekran görüntüleri UI_SHOTS klasörüne gizli veri olmadan kaydedilir.
export NAME="${NAME:-panel-ui-test}" NET="${NET:-sp-ui-test}" SUBNET="${SUBNET:-172.30.19.0/24}" IP="${IP:-172.30.19.10}"
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/lib.sh"
start_panel
source "$HERE/../browser/seed.sh"

# Playwright ve axe-core mevcut değilse geçici klasöre kurulur.
if [[ -z "${NODE_PATH:-}" ]] || ! NODE_PATH="$NODE_PATH" node -e 'require("playwright"); require("@axe-core/playwright")' >/dev/null 2>&1; then
  PW_DIR="${PW_DIR:-$WORK/pw}"
  mkdir -p "$PW_DIR"
  (cd "$PW_DIR" && npm init -y >/dev/null && npm install --no-audit --no-fund playwright@1.63.0 @axe-core/playwright >/dev/null && npx playwright install chromium >/dev/null) || die 'Playwright kurulamadı'
  export NODE_PATH="$PW_DIR/node_modules"
fi

export BASE_URL="http://$IP"
export ADMIN_EMAIL ADMIN_PASSWORD TEST_PASSWORD D_ATOLYE ATOLYE_ID="$ATOLYE"
export RESULTS SUITE
export UI_SHOTS="${UI_SHOTS:-$WORK/ui-shots}"

echo '» Tarayıcı denetimi başlıyor'
if node "$HERE/../browser/audit.cjs"; then
  pass 'tarayıcı paketi (audit.cjs) tamamlandı'
else
  fail 'tarayıcı paketi (audit.cjs) hatalar buldu'
fi
