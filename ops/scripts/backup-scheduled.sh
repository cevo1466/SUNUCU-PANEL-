#!/bin/sh
# Cron entry point. Manual backup-run.sh and backup-verify.sh remain available
# regardless of the panel's automatic-backup setting.
set -eu

PROJECT_ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
ENABLED="$PROJECT_ROOT/ops/generated/automatic-backups.enabled"
[ -f "$ENABLED" ] || exit 0

case "${1:-}" in
  run)
    # Saat basi calisir; hangi sitenin sirasi geldigini yedek plani soyler.
    # Plan okunamazsa sessiz kalinmaz: yedeksiz gecen gece fark edilmelidir.
    cd "$PROJECT_ROOT"
    if ! DUE="$(node ops/scripts/backup-cli.mjs due)"; then
      node ops/scripts/notify.mjs "Zamanlanmış yedekleme başarısız" \
        "Yedek planı okunamadı; veritabanı ve ops/backup.log dosyasını kontrol edin." critical || true
      exit 1
    fi
    [ -n "$DUE" ] || exit 0
    # Kabuk adlari bosluktan boler: alan adi ve uygulama adinda bosluk olamaz.
    # shellcheck disable=SC2086
    exec "$PROJECT_ROOT/ops/scripts/backup-run.sh" $DUE ;;
  verify) exec "$PROJECT_ROOT/ops/scripts/backup-verify.sh" ;;
  *) echo "Usage: $0 {run|verify}" >&2; exit 2 ;;
esac
