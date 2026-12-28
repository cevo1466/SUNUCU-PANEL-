#!/bin/sh
# Panel imajının içinde çalışır: imajın kökünü proje kotası açık bir ext4 diske
# kopyalar, onu açacak çekirdeği ve başlangıç dosyasını /o altına bırakır.
set -e
apk add -q --no-scripts linux-virt e2fsprogs
KERNEL="$(ls /lib/modules)"
depmod -a "$KERNEL"
cp /boot/vmlinuz-virt /o/vmlinuz
cp /o/quota-vm.sh /guest.sh; cp /o/quota-guest.sh /vm-test.sh; chmod +x /guest.sh
[ ! -f /o/quota-vm-env.sh ] || cp /o/quota-vm-env.sh /vm-env.sh
date +%s > /build-time

mkdir -p /mnt/root; mount --bind / /mnt/root
truncate -s 6G /o/disk.img
mke2fs -q -t ext4 -O quota,project -E quotatype=usrquota:prjquota -d /mnt/root /o/disk.img
umount /mnt/root

mkdir -p /i/bin /i/lib /i/kmods /i/newroot /i/proc /i/dev
cp /bin/busybox /i/bin/; cp /lib/ld-musl* /i/lib/
# Kök diskin modülleri, bağımlılık sırasıyla.
for name in virtio_blk ext4 quota_v2; do
  modprobe --show-depends -S "$KERNEL" "$name" 2>/dev/null | awk '$1 == "insmod" { print $2 }'
done | awk '!seen[$0]++' > /i/order
n=100
while read -r module; do
  n=$((n + 1)); to="/i/kmods/$n-$(basename "$module" | sed 's/\.\(gz\|xz\|zst\)$//')"
  case "$module" in *.gz) gzip -dc "$module" ;; *.xz) xz -dc "$module" ;; *.zst) zstd -dc "$module" ;; *) cat "$module" ;; esac > "$to"
done < /i/order
cat > /i/init <<'I'
#!/bin/busybox sh
/bin/busybox mount -t proc p /proc; /bin/busybox mount -t devtmpfs d /dev
for module in /kmods/*; do /bin/busybox insmod "$module"; done
/bin/busybox sleep 1
/bin/busybox mount -t ext4 -o usrquota,prjquota /dev/vda /newroot
/bin/busybox umount /proc
exec /bin/busybox switch_root /newroot /guest.sh
I
chmod +x /i/init
cd /i && find . | cpio -o -H newc 2>/dev/null | gzip -1 > /o/initrd
