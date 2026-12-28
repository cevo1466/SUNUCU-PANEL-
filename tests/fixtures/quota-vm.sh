#!/bin/sh
# Sanal makinenin ilk süreci: paneli açar, quota-guest.sh'i çalıştırır, kapatır.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root
mount -t proc p /proc; mount -t sysfs s /sys; mount -t devtmpfs d /dev 2>/dev/null
mkdir -p /dev/pts /dev/shm
mount -t devpts x /dev/pts; mount -t tmpfs x /dev/shm; mount -t tmpfs x /run; mount -t tmpfs x /tmp; chmod 1777 /tmp
ln -sf /proc/self/fd /dev/fd; ln -sf fd/0 /dev/stdin; ln -sf fd/1 /dev/stdout; ln -sf fd/2 /dev/stderr
mount -t cgroup2 c /sys/fs/cgroup; hostname panel
for module in virtio_net overlay br_netfilter veth bridge nf_tables nft_compat xt_MASQUERADE xt_addrtype xt_conntrack ip_tables iptable_nat iptable_filter af_packet ipv6; do
  modprobe "$module" 2>/dev/null || true
done
printf '127.0.0.1 localhost panel\n' > /etc/hosts; echo 'nameserver 10.0.2.3' > /etc/resolv.conf
sleep 1
ip link set lo up; ip link set eth0 up; ip addr add 10.0.2.15/24 dev eth0; ip route add default via 10.0.2.2
date -s "@$(cat /build-time)" >/dev/null
echo "Kök disk: $(grep ' / ' /proc/mounts)"

set -a
PANEL_DISPLAY_NAME='Deneme Paneli' PANEL_CONTAINER_NAME=vm PANEL_SHELL_USER=panelops PANEL_HOSTNAME=panel.invalid MAIL_HOSTNAME=mail.panel.invalid
PANEL_DOMAIN_PENDING=1 DNS_PRIMARY_NS=ns1.panel.invalid DNS_SECONDARY_NS= DNS_HOSTMASTER_EMAIL=hostmaster@example.com SERVER_PUBLIC_IP=10.0.2.15
PANEL_OWNER_EMAIL=admin@example.com STUDIO_PG_USER=studio STUDIO_PG_PASSWORD=ci-only-pg-password STUDIO_PG_DATABASE=studio_panel
MYSQL_ADMIN_USER=panel_admin MYSQL_ADMIN_PASSWORD=ci-only-mysql-password DATABASE_URL=postgres://studio:ci-only-pg-password@127.0.0.1:5433/studio_panel
SESSION_SECRET=ci-only-session-secret-long-enough-123456 DOCKER_TLS_CERTDIR=
# Test ortamının kendi ağ ayarı (vekil gibi); CI'da yoktur.
[ ! -f /vm-env.sh ] || . /vm-env.sh
set +a

/usr/local/sbin/panel-container-init > /tmp/init.log 2>&1 &
waited=0
until curl -fsS http://127.0.0.1:3001/api/health >/dev/null 2>&1 && curl -fsS http://127.0.0.1:3000/login >/dev/null 2>&1; do
  sleep 3; waited=$((waited + 3))
  [ "$waited" -lt 900 ] || { echo '✗ panel açılmadı'; tail -n 60 /tmp/init.log; poweroff -f; }
done
echo "Panel $(cut -d. -f1 /proc/uptime). saniyede açıldı."
sh /vm-test.sh 2>&1
sync; poweroff -f
