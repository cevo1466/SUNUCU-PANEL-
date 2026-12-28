#!/usr/bin/env python3
"""Güvenlik duvarını gerçek çekirdekte sınar: ayrı ağ alanlarında bir sunucu, iki istemci.

    sudo python3 tests/guard/kernel.py

Bu makinenin kendi kurallarına dokunmaz. "docker0" adlı köprünün arkasındaki
konteynere yönlenen port, Docker'ın yayınladığı portu temsil eder.
"""
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if os.environ.get("GUARD_NS") != "1":
    os.environ.update(GUARD_NS="1", STUDIO_GUARD_STATE=tempfile.mkdtemp(prefix="guard-"), STUDIO_GUARD_PANEL_STATE=tempfile.mkdtemp(prefix="panel-"))
    os.execvp("unshare", ["unshare", "-n", "-m", sys.executable, __file__])

sys.path.insert(0, str(ROOT / "guard"))
from studio_guard import addresses, firewall, network  # noqa: E402
from studio_guard.core import GuardError  # noqa: E402

ADMIN = {"name": "test", "ip": "198.51.100.9"}
passed = failed = 0
children = []
IPV6 = os.path.isdir("/proc/sys/net/ipv6")


def check(name, condition):
    global passed, failed
    passed, failed = passed + bool(condition), failed + (not condition)
    print(f"  {'✓' if condition else '✗'} {name}", flush=True)


def sh(command):
    subprocess.run(command, shell=True, check=True)


def netns(command):
    """Ağ alanını açık tutan süreç; numarasıyla içine girilir."""
    child = subprocess.Popen(["unshare", "-n", "sleep", "300"])
    children.append(child)
    time.sleep(0.2)
    return child.pid


def reach(pid, host, port, protocol="tcp", source=None):
    code = f"""
import socket, sys
family = socket.AF_INET6 if ':' in '{host}' else socket.AF_INET
s = socket.socket(family, socket.SOCK_STREAM if '{protocol}' == 'tcp' else socket.SOCK_DGRAM); s.settimeout(0.6)
if {source!r}: s.bind(({source!r}, 0))
try:
    s.connect(('{host}', {port}))
    if '{protocol}' == 'udp': s.send(b'x')
    sys.exit(0 if s.recv(2) == b'ok' else 1)
except OSError: sys.exit(1)
"""
    return subprocess.run(["nsenter", "-t", str(pid), "-n", sys.executable, "-c", code], check=False).returncode == 0


SERVE = """
import socket, threading, time
def tcp(family, port):
    s = socket.socket(family); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if family == socket.AF_INET6: s.setsockopt(41, 26, 1)
    s.bind(('', port)); s.listen(50)
    while True:
        c, _ = s.accept(); c.send(b'ok'); held.append(c)
def udp(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('', port))
    while True:
        _, a = s.recvfrom(10); s.sendto(b'ok', a)
held = []
for port in %r:
    for family in (socket.AF_INET, *([socket.AF_INET6] if %r else [])): threading.Thread(target=tcp, args=(family, port), daemon=True).start()
threading.Thread(target=udp, args=(53,), daemon=True).start()
threading.Thread(target=udp, args=(5353,), daemon=True).start()
time.sleep(300)
"""


def apply(kind, confirm=True, **data):
    result = firewall.apply(kind, data, ADMIN)
    if result["pending"] and confirm:
        firewall.confirm(result["pending"]["token"])
    return result


def refuses(text, function, *args, **kwargs):
    try:
        function(*args, **kwargs)
    except GuardError as err:
        return text in str(err)
    return False


def main():
    sh("ip link set lo up")
    client, other, container = netns(""), netns(""), netns("")
    # br-out dış arayüzü değil, istemcilerin bağlandığı "internet" ağı: adı br-* olmamalı.
    sh("ip link add wan type bridge && ip link set wan up && ip address add 203.0.113.1/24 dev wan")
    if IPV6:
        sh("ip -6 address add 2001:db8::1/64 dev wan nodad")
    else:
        print("! bu çekirdekte IPv6 yok; IPv6 denetimleri atlanıyor")
    sh("ip link add docker0 type bridge && ip link set docker0 up && ip address add 172.17.0.1/16 dev docker0")
    for name, pid, bridge, ips in (("c1", client, "wan", ["203.0.113.50/24", "203.0.113.51/24", *(["2001:db8::50/64"] if IPV6 else [])]), ("c2", other, "wan", ["203.0.113.60/24"]),
                                   ("k1", container, "docker0", ["172.17.0.2/16"])):
        sh(f"ip link add {name} type veth peer name eth0 netns {pid} && ip link set {name} master {bridge} up")
        for ip in ips:
            sh(f"nsenter -t {pid} -n ip address add {ip} dev eth0 {'nodad' if ':' in ip else ''}")
        sh(f"nsenter -t {pid} -n sh -c 'ip link set lo up; ip link set eth0 up'")
    sh(f"nsenter -t {container} -n ip route add default via 172.17.0.1; nsenter -t {client} -n ip route add 172.17.0.0/16 via 203.0.113.1")
    sh("echo 1 > /proc/sys/net/ipv4/ip_forward")
    # Docker'ın "-p 8080:80" kuralı.
    sh("nft 'table ip nat { chain prerouting { type nat hook prerouting priority dstnat; tcp dport 8080 dnat to 172.17.0.2:80; }; }'")
    children.append(subprocess.Popen([sys.executable, "-c", SERVE % ([22, 80, 443, 3306, 9000], IPV6)]))
    children.append(subprocess.Popen(["nsenter", "-t", str(container), "-n", sys.executable, "-c", SERVE % ([80], IPV6)]))
    time.sleep(1)
    network.ssh_ports = lambda: ["22"]
    addresses.ssh_peers = lambda: ["203.0.113.60"]
    host = "203.0.113.1"

    print("» başlangıç")
    check("kural yokken her port açık", all(reach(client, host, port) for port in (22, 80, 3306, 8080)) and (not IPV6 or reach(client, "2001:db8::1", 80)))
    apply("block_add", address="203.0.113.50", note="deneme")
    check("güvenlik duvarı kapalıyken engel yalnız kaydedilir", reach(client, host, 80) and not firewall.active())

    print("» açma ve onay")
    result = apply("enable", confirm=False)
    check("açma onay bekler ve hemen uygulanır", result["pending"] and firewall.active() and not reach(client, host, 80))
    check("onay beklerken yeni değişiklik kabul edilmez", refuses("Onay bekleyen", apply, "strict", on=True))
    waiting = firewall.pending()
    waiting["deadline"] = time.time() - 1
    firewall.write_json(firewall.PENDING, waiting)
    firewall.tick()
    check("onaylanmazsa süre dolunca eski hâle döner", not firewall.active() and reach(client, host, 80) and not firewall.pending())
    check("süresi geçmiş onay reddedilir", refuses("Onaylanacak", firewall.confirm, waiting["token"]))
    apply("enable")
    check("onaylanan ayar kalıcı", firewall.config()["enabled"] and firewall.active())

    print("» adres engelleme")
    check("engelli adres siteye ve konteynerdeki porta ulaşamaz", not reach(client, host, 80, source="203.0.113.50") and not reach(client, host, 8080, source="203.0.113.50"))
    check("aynı makinedeki diğer adres ve başka istemci ulaşır", reach(client, host, 80, source="203.0.113.51") and reach(other, host, 8080))
    check("engellenen paket sayılır", firewall.read_counters()["blocked_addresses"][0] > 0)
    before = firewall.read_counters()["blocked_addresses"][0]
    # İstemci ::50, sunucunun kendisi ::1 adresindedir; ikisini birden içeren aralık reddedilmelidir.
    apply("block_add", address="2001:db8::40/122", minutes=5)
    if IPV6:
        check("sunucunun kendi IPv6 aralığı engellenemez", refuses("sunucunun kendisine", firewall.change, firewall.config(), "block_add", {"address": "2001:db8::/64", "minutes": 5}, ADMIN))
        check("IPv6 aralığı engellenir", not reach(client, "2001:db8::1", 80))
    check("sayaç kural değişince sıfırlanmaz", firewall.read_counters()["blocked_addresses"][0] >= before)
    conf = firewall.config()
    next(row for row in conf["blocks"] if ":" in row["address"])["expires_at"] = time.time() - 1
    firewall.write_json(firewall.CONFIG, conf)
    firewall.tick()
    check("süresi dolan engel kalkar", (not IPV6 or reach(client, "2001:db8::1", 80)) and len(firewall.config()["blocks"]) == 1)
    apply("trust_add", address="203.0.113.50")
    check("güvenilir adres engeli geçersiz kılar", reach(client, host, 80, source="203.0.113.50"))
    apply("trust_remove", id=firewall.config()["trusted"][0]["id"])
    apply("block_remove", id=firewall.config()["blocks"][0]["id"])

    print("» port kuralları")
    apply("port_set", protocol="tcp", port="3306", access="closed")
    check("kapatılan port kapalı, diğerleri açık", not reach(client, host, 3306) and reach(client, host, 9000))
    apply("port_set", protocol="tcp", port="8080", access="limited", sources=["203.0.113.60"])
    check("Docker'ın yayınladığı port da sınırlanır", not reach(client, host, 8080) and reach(other, host, 8080))
    apply("port_set", protocol="tcp", port="22", access="limited", sources=["203.0.113.60", "198.51.100.9"])
    check("SSH yalnız izinli adrese açık", not reach(client, host, 22) and reach(other, host, 22))

    print("» ülke kuralları")
    lists = Path(os.environ["STUDIO_GUARD_PANEL_STATE"], "access/lists")
    check("verisi olmayan ülke reddedilir", refuses("ülke verisi hazır değil", apply, "port_set", protocol="tcp", port="3306", access="limited", countries=["TR"]))
    lists.mkdir(parents=True)
    (lists / "TR.txt").write_text("203.0.113.60/32\n2001:db8:1::/48\n")
    apply("port_set", protocol="tcp", port="3306", access="limited", countries=["TR"])
    check("port yalnız seçilen ülkeye açık", not reach(client, host, 3306) and reach(other, host, 3306))
    (lists / "TR.txt").write_text("203.0.113.50/31\n")
    os.utime(lists / "TR.txt", (time.time() + 5, time.time() + 5))
    firewall.tick()
    check("ülke verisi yenilenince kural da yenilenir", reach(client, host, 3306) and not reach(other, host, 3306))
    check("SSH, site ve gelen posta portu ülkeye bağlanamaz", all(refuses("ülkeye göre", apply, "port_set", protocol="tcp", port=port, access="limited", countries=["TR"]) for port in ("22", "443", "25", "20-30")))
    apply("port_set", protocol="tcp", port="3306", access="closed")

    print("» katı kip")
    apply("strict", on=True)
    check("listede olmayan TCP ve UDP portu kapanır", not reach(client, host, 9000) and not reach(client, host, 5353, "udp"))
    check("site ve DNS açık kalır", reach(client, host, 80) and reach(client, host, 443) and reach(client, host, 53, "udp"))
    apply("port_set", protocol="tcp", port="9000", access="open")
    check("elle açılan port açılır", reach(client, host, 9000))
    # Sunucunun ve konteynerin kendi başlattığı bağlantılar.
    children.append(subprocess.Popen(["nsenter", "-t", str(other), "-n", sys.executable, "-c", SERVE % ([7000], IPV6)]))
    time.sleep(0.5)
    check("konteynerin dışarı bağlantısı kesilmez", reach(container, "203.0.113.60", 7000) if sh(f"nsenter -t {other} -n ip route add 172.17.0.0/16 via 203.0.113.1") is None else False)
    check("sunucunun dışarı bağlantısı kesilmez", reach(os.getpid(), "203.0.113.60", 7000))
    check("konteyner sunucudaki servise ulaşır", reach(container, "172.17.0.1", 3306))

    print("» koruma")
    check("kendi adresini engelleyemez", refuses("kullandığınız adresi", apply, "block_add", address="198.51.100.0/24"))
    check("açık SSH oturumunu engelleyemez", refuses("SSH bağlantısı", apply, "block_add", address="203.0.113.60"))
    check("sunucunun adresini, iç ağı ve Cloudflare'i engelleyemez", refuses("kendisine ait", apply, "block_add", address=host)
          and refuses("iç ağ", apply, "block_add", address="172.17.0.0/16") and refuses("Cloudflare", apply, "block_add", address="104.16.5.5"))
    check("SSH, 80 ve 443 kapatılamaz", all(refuses("kapatılamaz", apply, "port_set", protocol="tcp", port=port, access="closed") for port in ("22", "80", "400-500")))
    check("SSH'ı kendini dışarıda bırakarak sınırlayamaz", refuses("listede yok", apply, "port_set", protocol="tcp", port="22", access="limited", sources=["198.51.100.9"]))
    check("çakışan aralık reddedilir", refuses("ayrı bir kural", apply, "port_set", protocol="tcp", port="3300-3310", access="closed"))
    check("bozuk girdi kurala dönüşmez", all(refuses("", apply, "block_add", address=value) for value in ("1.2.3.4; drop", "} table x {", "", None, "1.2.3.4/33")))
    check("bayat sayfadan gelen değişiklik reddedilir", refuses("bu arada değişti", firewall.apply, "strict", {"on": False}, ADMIN, 1))

    print("» kalıcılık")
    sh("nft flush ruleset")
    firewall.tick()
    check("başka araç kuralları silerse geri gelir", firewall.active() and not reach(client, host, 3306))
    rules = firewall.export()
    revision = firewall.config()["revision"]
    apply("port_remove", id=next(row["id"] for row in firewall.config()["ports"] if row["port"] == "3306"))
    apply("strict", on=False)
    check("kural kaldırılınca port açılır", reach(client, host, 3306))
    apply("revert", revision=revision)
    check("eski sürüme dönüş", not reach(client, host, 3306) and firewall.config()["strict"])
    apply("import", rules={"ports": [], "blocks": [{"address": "203.0.113.50", "note": "dosyadan"}], "trusted": []})
    check("içe aktarma eski listenin yerini alır", not reach(client, host, 80, source="203.0.113.50") and not firewall.config()["ports"])
    check("bozuk dosya hiçbir şeyi değiştirmez", refuses("2. satır", apply, "import", rules={"blocks": [{"address": "9.9.9.9"}, {"address": "127.0.0.1"}]})
          and len(firewall.config()["blocks"]) == 1)
    apply("import", rules=rules)
    check("dışa aktarılan dosya aynen geri yüklenir", {row["port"] for row in firewall.config()["ports"]} == {"3306", "8080", "22", "9000"})
    apply("disable")
    check("kapatınca panelin tablosu kalkar", not firewall.active() and reach(client, host, 3306))
    check("her değişiklik geçmişte", len(firewall.status()["history"]) > 15)


try:
    main()
finally:
    for child in children:
        child.kill()
print(f"\nguard-kernel: {passed} geçti, {failed} kaldı")
sys.exit(1 if failed else 0)
