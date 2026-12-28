# Testteki ikinci sunucu: kendi çekirdeği ve systemd'si olan temiz bir Ubuntu.
# Docker, Nginx, Node.js bilerek yoktur; hepsini panelin kurulum betiği kurar.
ARG BASE=ubuntu:24.04
FROM ${BASE}
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
  ca-certificates curl jq openssl iproute2 iputils-ping kmod udev procps xz-utils logrotate \
  systemd-sysv systemd-resolved dbus dbus-user-session libpam-systemd openssh-server initramfs-tools linux-image-virtual >/dev/null
# policy-rc.d yalnız Docker imajlarında vardır; gerçek sunucuda kurulan servisler hemen başlar.
RUN printf '[Match]\nName=e*\n[Network]\nDHCP=yes\n' > /etc/systemd/network/20-dhcp.network \
  && systemctl enable systemd-networkd ssh >/dev/null 2>&1; systemctl mask systemd-resolved systemd-networkd-wait-online >/dev/null 2>&1; \
  printf 'PermitRootLogin prohibit-password\nUseDNS no\n' > /etc/ssh/sshd_config.d/10-test.conf; passwd -l root >/dev/null; ssh-keygen -A; \
  echo '/dev/vda / ext4 defaults 0 1' > /etc/fstab; rm -f /etc/machine-id /usr/sbin/policy-rc.d; touch /etc/machine-id
