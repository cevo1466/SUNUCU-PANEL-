#!/bin/sh
# Panel imajının içinde çalışır: imajın kökünü proje kotası açık bir ext4 veya xfs diske ($1)
# kopyalar, onu açacak çekirdeği ve başlangıç dosyasını /o altına bırakır.
set -e
FS="${1:-ext4}"
apk add -q --no-scripts linux-virt e2fsprogs xfsprogs
KERNEL="$(ls /lib/modules)"
depmod -a "$KERNEL"
cp /boot/vmlinuz-virt /o/vmlinuz
cp /o/quota-vm.sh /guest.sh; cp /o/quota-guest.sh /vm-test.sh; chmod +x /guest.sh
[ ! -f /o/quota-vm-env.sh ] || cp /o/quota-vm-env.sh /vm-env.sh
date +%s > /build-time

mkdir -p /mnt/root; mount --bind / /mnt/root
truncate -s 6G /o/disk.img
case "$FS" in
  ext4) mke2fs -q -t ext4 -O quota,project -E quotatype=usrquota:prjquota -d /mnt/root /o/disk.img ;;
  # mkfs.xfs klasörden doldurmayı bu sürümde yapamıyor (musl'da çöküyor); disk bağlanıp kopyalanır.
  xfs) mkfs.xfs -q -f /o/disk.img; mkdir -p /mnt/disk; mount -o loop /o/disk.img /mnt/disk
       cp -a /mnt/root/. /mnt/disk/; umount /mnt/disk ;;
esac
umount /mnt/root

mkdir -p /i/bin /i/lib /i/kmods /i/newroot /i/proc /i/dev
cp /bin/busybox /i/bin/; cp /lib/ld-musl* /i/lib/
# Kök diskin modülleri, bağımlılık sırasıyla.
for name in virtio_blk "$FS" quota_v2; do
  modprobe --show-depends -S "$KERNEL" "$name" 2>/dev/null | awk '$1 == "insmod" { print $2 }'
done | awk '!seen[$0]++' > /i/order
n=100
while read -r module; do
  n=$((n + 1)); to="/i/kmods/$n-$(basename "$module" | sed 's/\.\(gz\|xz\|zst\)$//')"
  case "$module" in *.gz) gzip -dc "$module" ;; *.xz) xz -dc "$module" ;; *.zst) zstd -dc "$module" ;; *) cat "$module" ;; esac > "$to"
done < /i/order
cat > /i/init <<I
#!/bin/busybox sh
/bin/busybox mount -t proc p /proc; /bin/busybox mount -t devtmpfs d /dev
for module in /kmods/*; do /bin/busybox insmod "\$module"; done
/bin/busybox sleep 1
/bin/busybox mount -t $FS -o usrquota,prjquota /dev/vda /newroot
/bin/busybox umount /proc
exec /bin/busybox switch_root /newroot /guest.sh
I
chmod +x /i/init
cd /i && find . | cpio -o -H newc 2>/dev/null | gzip -1 > /o/initrd
