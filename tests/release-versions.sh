#!/usr/bin/env bash
# Yükseltme testinin hangi sürümden hangi sürüme koşacağını seçer.
#
#   release-versions.sh previous   HEAD'den önceki son yayın (yoksa boş)
#   release-versions.sh pairs      denenecek geçişler: [{"from":...,"to":...}]
#
# Yalnız HEAD'in geçmişindeki vX.Y.Z etiketleri sayılır; HEAD'in kendi etiketi
# "önceki sürüm" değildir. Yayından sonra main ile son etiket aynı commit olur:
# yalnız en yeni etikete bakmak, sürümü kendi üzerine yükseltmek demekti.
set -Eeuo pipefail

# Sığ klonda etiketlerin HEAD'in geçmişinde olup olmadığı bilinemez.
[[ "$(git rev-parse --is-shallow-repository)" == false ]] \
  || { echo 'HATA: tam geçmiş gerekli: git fetch --unshallow --tags' >&2; exit 1; }

earlier() { # eskiden yeniye
  local head tag
  head="$(git rev-parse 'HEAD^{commit}')"
  git tag --list 'v[0-9]*' --merged HEAD | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | while read -r tag; do
    [[ "$(git rev-parse "refs/tags/$tag^{commit}")" == "$head" ]] || printf '%s\n' "$tag"
  done
}

case "${1:-}" in
  previous) earlier | tail -1 ;;
  pairs)
    mapfile -t tags < <(earlier)
    {
      for tag in "${tags[@]}"; do printf '%s HEAD\n' "$tag"; done
      for (( i = 1; i < ${#tags[@]}; i++ )); do printf '%s %s\n' "${tags[i-1]}" "${tags[i]}"; done
      # Aynı sürümün yeniden kurulması.
      printf 'HEAD HEAD\n'
    } | jq -Rnc '[inputs | split(" ") | {from: .[0], to: .[1]}]'
    ;;
  *) echo "Kullanım: $0 previous|pairs" >&2; exit 2 ;;
esac
