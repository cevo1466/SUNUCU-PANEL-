#!/usr/bin/env bash
# Çekirdeğin uyguladığı disk sınırını, proje kotası açık gerçek bir ext4 diskte
# çalışan TAM panelle sınar: FTP, PHP ve gelen posta sınırda durmalı, var olan
# hiçbir şey silinmemeli. Bu makinenin diskine ve bağlama ayarlarına dokunmaz;
# panel imajı QEMU ile ayrı bir çekirdekte açılır (KVM varsa kullanılır).
#
#   IMAGE=clean-panel:test tests/quota-kernel-test.sh
set -Eeuo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${IMAGE:-clean-panel:test}"
WORK="$(mktemp -d)"
trap 'sudo rm -rf "$WORK"' EXIT
cp "$ROOT/tests/fixtures/quota-guest.sh" "$ROOT/tests/fixtures/quota-vm.sh" "$ROOT/tests/fixtures/quota-vm-build.sh" "$WORK/"
# Vekil arkasındaki geliştirme makinesinde ağ ayarı buradan verilir.
[[ -z "${VM_ENV:-}" ]] || cp "$VM_ENV" "$WORK/quota-vm-env.sh"

docker run --rm --privileged --entrypoint sh -v "$WORK:/o" "$IMAGE" /o/quota-vm-build.sh
kvm=(); [[ ! -e /dev/kvm ]] || kvm=(--device /dev/kvm)
docker run --rm "${kvm[@]}" --entrypoint sh -v "$WORK:/o" "$IMAGE" -c '
  apk add -q qemu-system-x86_64 >/dev/null
  accel="tcg,thread=multi"; [ ! -e /dev/kvm ] || accel=kvm
  exec timeout "${1:-1500}" qemu-system-x86_64 -accel "$accel" -cpu max -smp 2 -m 4096 -nographic -no-reboot \
    -kernel /o/vmlinuz -initrd /o/initrd -append "console=ttyS0 quiet panic=-1" \
    -drive file=/o/disk.img,if=virtio,format=raw,cache=unsafe -nic user,model=virtio-net-pci' | tee "$WORK/log"
grep -q 'KOTA TESTİ GEÇTİ' "$WORK/log"
