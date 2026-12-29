# shellcheck shell=bash
# Hesap başına işlem sınırlarının (cgroup v2) kabuk tarafı; limits-ctl.py yazar, site-user.sh ve redis-ctl.sh okur.
# $LIMITS/sites/<site uid> dosyasında sınırlı hesabın numarası vardır; dosya yoksa site sınırsızdır.
LIMITS=/var/lib/panel-state/site-limits
LIMIT_GROUPS=/sys/fs/cgroup/hesap

# Sitenin sınırlı hesabı; sınırı yoksa ya da sunucu desteklemiyorsa boş.
limited_account() { # <site uid>
  local id=""
  if [ -f "$LIMITS/sites/$1" ]; then read -r id < "$LIMITS/sites/$1" || true; fi
  if [[ "$id" =~ ^[0-9]{1,9}$ ]] && [ -w "$LIMIT_GROUPS/$id/cgroup.procs" ]; then printf '%s' "$id"; fi
}
# Çağıran kabuğu (ve sonradan exec edeceği programı) hesabın grubuna taşır.
enter_limits() { # <site uid>
  local id; id="$(limited_account "$1")"
  if [ -n "$id" ]; then echo "$BASHPID" > "$LIMIT_GROUPS/$id/cgroup.procs"; fi
}
