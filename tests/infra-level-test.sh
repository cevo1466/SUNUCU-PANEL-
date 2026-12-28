#!/usr/bin/env bash
# Altyapı dosyaları değişince deploy/infra-level bilerek gözden geçirilmiş mi?
#
# Yönetim güncellemesi çalışan konteynere dokunmaz; bu dosyalardaki değişiklik
# sunucuya ancak altyapı güncellemesiyle ulaşır. Yeni panel kodu değişikliğe
# muhtaçsa ilk satırdaki düzey artırılır (kurulumda kısa kesinti olur). Muhtaç
# değilse düzey kalır. İki durumda da özet yenilenir:
#
#   tests/infra-level-test.sh --write
set -euo pipefail
cd "$(dirname "$0")/.."
files=(Dockerfile compose.yaml deploy/container-init.sh deploy/proxy/Dockerfile)
digest="$(sed -E '/^[[:space:]]*(#|$)/d' "${files[@]}" | sha256sum | cut -c1-16)"
level="$(head -n1 deploy/infra-level)"
[[ "$level" =~ ^[1-9][0-9]*$ ]] || { echo "deploy/infra-level ilk satırı sayı olmalı: '$level'" >&2; exit 1; }
if [[ "${1:-}" == --write ]]; then printf '%s\n%s\n' "$level" "$digest" > deploy/infra-level; exit 0; fi
[[ "$(sed -n 2p deploy/infra-level)" == "$digest" ]] || {
  printf 'Altyapı dosyaları (%s) değişmiş.\nYeni panel bu değişikliğe muhtaçsa deploy/infra-level düzeyini artırın, sonra: %s --write\n' "${files[*]}" "$0" >&2
  exit 1
}
echo "altyapı düzeyi $level güncel"
