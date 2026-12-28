#!/usr/bin/env bash
# release-versions.sh: küçük geçici depolarda sürüm seçimi.
set -Eeuo pipefail
SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/release-versions.sh"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
cd "$WORK"
git init -q -b main .
commit() { git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m "$1"; }
tag() { git -c tag.gpgsign=false tag "$1"; }
is() { [[ "$2" == "$3" ]] || { printf '✗ %s: beklenen "%s", gelen "%s"\n' "$1" "$2" "$3" >&2; exit 1; }; printf '✓ %s\n' "$1"; }
previous() { bash "$SCRIPT" previous; }
pairs() { bash "$SCRIPT" pairs | jq -r 'map("\(.from)>\(.to)") | join(" ")'; }

commit bir
is 'yayın yokken önceki sürüm boş' '' "$(previous)"
is 'yayın yokken yalnız yeniden kurulum' 'HEAD>HEAD' "$(pairs)"
tag v1.0.0
is 'ilk yayında önceki sürüm yok' '' "$(previous)"
commit iki
is 'yayından sonraki kod o yayından yükselir' v1.0.0 "$(previous)"
tag v2.0.0
is 'yayınlanan commit kendisini eski sürüm saymaz' v1.0.0 "$(previous)"
is 'yayınlanan commitin geçişleri' 'v1.0.0>HEAD HEAD>HEAD' "$(pairs)"
commit uc
is 'geliştirme son yayından yükselir' v2.0.0 "$(previous)"
is 'geliştirmenin geçişleri' 'v1.0.0>HEAD v2.0.0>HEAD v1.0.0>v2.0.0 HEAD>HEAD' "$(pairs)"
tag v10.0.0; commit dort
is 'sürümler sayı olarak sıralanır' v10.0.0 "$(previous)"
tag v11.0.0-rc.1; tag vNext; commit bes
is 'ön sürüm ve geçersiz etiket sayılmaz' v10.0.0 "$(previous)"
git checkout -q -b yan v2.0.0; commit yan; tag v99.0.0; git checkout -q main
is 'başka daldaki etiket sayılmaz' v10.0.0 "$(previous)"
git clone -q --depth 1 "file://$WORK" "$WORK/sig" && cd "$WORK/sig"
! previous >/dev/null 2>&1 || { echo '✗ sığ klonda sessizce yanıt verildi' >&2; exit 1; }
echo '✓ sığ klonda tahmin yürütülmez'
echo 'sürüm seçimi testi geçti'
