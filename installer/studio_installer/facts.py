"""Sunucuyu ölçer ve gereksinimlerle karşılaştırır. Hiçbir şeyi değiştirmez.

Durumlar: ok | warn | fail | unknown. fail kurulumu engeller; unknown ölçülemedi demektir.
"""
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import paths

# Kurulumun indirme yaptığı adresler: Docker paketleri, imajlar, Alpine ve npm paketleri, panel kaynağı.
SOURCES = ("download.docker.com", "registry-1.docker.io", "dl-cdn.alpinelinux.org", "registry.npmjs.org", "github.com")
MIN_CPU, MIN_MEM_KIB, MIN_DISK_GIB = 2, 3_500_000, 25
RECOMMENDED_DISK_GIB = 40
SWAP_FILE = "/swapfile-panel"
# Uygulama altyapısının ek ihtiyacı (apps-module.sh require_resources).
APPS_MEM_MIB, APPS_DISK_GIB = 700, 10


def run(*command, timeout: float = 10, **kwargs):
    """(çıkış kodu, çıktı); komut yoksa veya takılırsa (127, "")."""
    try:
        done = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                              timeout=timeout, env={**os.environ, "LC_ALL": "C"}, check=False, **kwargs)
        return done.returncode, done.stdout.decode("utf-8", "replace").strip()
    except (OSError, subprocess.SubprocessError):
        return 127, ""


def read(path: str) -> str:
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""


def os_release() -> dict:
    pairs = (line.split("=", 1) for line in read("/etc/os-release").splitlines() if "=" in line)
    return {key: value.strip("\"'") for key, value in pairs}


def meminfo() -> dict:
    return {line.split(":")[0]: int(line.split()[1]) for line in read("/proc/meminfo").splitlines() if ":" in line}


def mount_of(path: Path) -> dict:
    """Yolun üzerinde durduğu dosya sistemi."""
    while not path.exists():
        path = path.parent
    target = os.path.realpath(path)
    best = {"point": "/", "type": "", "options": ""}
    for line in read("/proc/mounts").splitlines():
        _, point, kind, options = line.split()[:4]
        point = point.replace("\\040", " ")
        if (target == point or target.startswith(point.rstrip("/") + "/")) and len(point) >= len(best["point"]):
            best = {"point": point, "type": kind, "options": options}
    stat = os.statvfs(target)
    best["total_gib"] = round(stat.f_blocks * stat.f_frsize / 2**30, 1)
    best["free_gib"] = round(stat.f_bavail * stat.f_frsize / 2**30, 1)
    best["free_inodes"] = stat.f_favail
    best["total_inodes"] = stat.f_files
    return best


def interface_ips() -> dict:
    """Arayüzlerdeki genel kullanıma uygun adresler."""
    code, out = run("ip", "-j", "addr", "show")
    found = {"v4": [], "v6": []}
    try:
        links = json.loads(out) if code == 0 else []
    except ValueError:
        links = []
    for link in links:
        if link.get("ifname") == "lo" or link.get("ifname", "").startswith(("docker", "br-", "veth")):
            continue
        for address in link.get("addr_info", []):
            if address.get("scope") == "global":
                found["v4" if address["family"] == "inet" else "v6"].append(address["local"])
    return found


def fetch(url: str, timeout: float = 6) -> str:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:  # noqa: S310 - yalnız sabit https adresleri
            return response.read(64).decode("ascii", "replace").strip()
    except (OSError, ValueError):
        return ""


def reachable(host: str) -> bool:
    """Adres çözülüyor ve HTTPS yanıt veriyor mu? HTTP hata kodu da yanıttır."""
    try:
        urllib.request.urlopen(f"https://{host}/", timeout=8).close()  # noqa: S310
        return True
    except urllib.error.HTTPError:
        return True
    except (OSError, ValueError):
        return False


def internet() -> dict:
    with ThreadPoolExecutor(max_workers=len(SOURCES)) as pool:
        return dict(zip(SOURCES, pool.map(reachable, SOURCES)))


def required_ports() -> list:
    """compose.yaml'daki portlar: [{proto, first, last, public_only}]."""
    ports = []
    for line in (paths.ROOT / "compose.yaml").read_text(encoding="utf-8").splitlines():
        found = re.fullmatch(r'\s*- "(\$\{SERVER_PUBLIC_IP\}:)?(\d+)(?:-(\d+))?:[\d-]+/(tcp|udp)"', line)
        if found:
            ports.append({"proto": found[4], "first": int(found[2]), "last": int(found[3] or found[2]), "public_only": bool(found[1])})
    return ports


def listeners():
    """Dinlenen portlar: [{proto, address, port, process}]; ölçülemezse None."""
    code, out = run("ss", "-H", "-ltunp")
    if code:
        return None
    rows = []
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 5:
            continue
        address, _, port = parts[4].rpartition(":")
        if not port.isdigit():
            continue
        process = re.search(r'users:\(\("([^"]+)"', line)
        rows.append({"proto": parts[0], "address": address.split("%")[0].strip("[]"), "port": int(port),
                     "process": process[1] if process else ""})
    return rows


def port_conflicts(public_ip: str, busy=None):
    """Gerekli portlardan kullanımda olanlar. busy verilmezse şimdi ölçülür."""
    busy = listeners() if busy is None else busy
    if busy is None:
        return None
    found = {}
    for need in required_ports():
        for row in busy:
            if row["proto"] != need["proto"] or not need["first"] <= row["port"] <= need["last"]:
                continue
            # 53 yalnız genel IP'de açılır; yerel çözücüyle (127.0.0.53) çakışmaz.
            if need["public_only"] and row["address"] not in ("*", "0.0.0.0", "::", public_ip):
                continue
            found[(row["port"], row["proto"])] = row["process"]
    return [{"port": p, "proto": proto, "process": name} for (p, proto), name in sorted(found.items())]


def os_supported() -> bool:
    code, _ = run("bash", "-c", 'source "$1" && detect_host_os', "_", str(paths.ROOT / "host-packages.sh"))
    return code == 0


def existing() -> dict:
    """Bu sunucudaki kurulum izi: ayar dosyası, kalıcı veri, konteyner."""
    values = env_values()
    info = {
        "env": paths.ENV_FILE.exists(),
        "data": any((paths.DATA_DIR / name).is_dir() and any((paths.DATA_DIR / name).iterdir()) for name in ("vhosts", "state")),
        "container": values.get("PANEL_CONTAINER_NAME", ""),
        "running": False,
    }
    if info["container"]:
        code, out = run("docker", "inspect", "-f", "{{.State.Running}}", info["container"])
        info["running"] = code == 0 and out == "true"
    return info


def env_values() -> dict:
    lines = (line for line in read(str(paths.ENV_FILE)).splitlines() if "=" in line and not line.startswith("#"))
    return dict(line.split("=", 1) for line in lines)


def version() -> str:
    code, out = run("git", "-C", str(paths.ROOT), "describe", "--tags", "--exact-match", "--match", "v[0-9]*", "HEAD")
    if code == 0 and out:
        return out
    code, out = run("git", "-C", str(paths.ROOT), "rev-parse", "--short", "HEAD")
    return f"main ({out})" if code == 0 and out else "?"


def guess_ip(ips: dict) -> str:
    outside = fetch("https://api.ipify.org")
    if re.fullmatch(r"(\d{1,3}\.){3}\d{1,3}", outside):
        return outside
    return ips["v4"][0] if len(ips["v4"]) == 1 else ""


def server() -> dict:
    """Kısa kimlik: kullanıcı hangi sunucuya kurduğunu görsün."""
    ips = interface_ips()
    return {"hostname": socket.gethostname(), "ip": ips["v4"][0] if ips["v4"] else "", "os": os_release().get("PRETTY_NAME", "?")}


def collect() -> dict:
    """Ölçümlerin tamamı; checks() bunu değerlendirir."""
    release, mem = os_release(), meminfo()
    ips = interface_ips()
    docker_code, docker = run("docker", "version", "-f", "{{.Server.Version}}")
    compose_code, compose = run("docker", "compose", "version", "--short")
    virt_code, virt = run("systemd-detect-virt", "--container")
    disk = mount_of(paths.ROOT)
    kinds = {row.split()[2] for row in read("/proc/mounts").splitlines() if row.split()[1] == "/sys/fs/cgroup"}
    return {
        "os": release.get("PRETTY_NAME", "?"), "os_supported": os_supported(),
        "arch": platform.machine(), "kernel": platform.release(),
        "cpu": len(os.sched_getaffinity(0)),
        "mem_kib": mem.get("MemTotal", 0), "mem_available_kib": mem.get("MemAvailable", 0), "swap_kib": mem.get("SwapTotal", 0),
        "disk": disk, "docker_disk": mount_of(Path("/var/lib/docker")),
        "docker_installed": shutil.which("docker") is not None,
        "docker": docker if docker_code == 0 else "", "compose": compose if compose_code == 0 else "",
        "cgroup": 2 if "cgroup2" in kinds else 1 if kinds else 0,
        "systemd": Path("/run/systemd/system").is_dir(),
        "container": virt if virt_code == 0 else "", "container_known": virt_code != 127,
        "userns": int(read("/proc/sys/user/max_user_namespaces") or 0),
        "ipv6_kernel": Path("/proc/net/if_inet6").exists(),
        "ips": ips, "guess_ip": guess_ip(ips), "hostname": socket.gethostname(),
        "timezone": current_timezone(),
        "resolves": resolves("download.docker.com"),
        "internet": internet(),
        "conflicts": port_conflicts(""), "listeners": listeners(),
        "firewall": firewall(),
        "existing": existing(),
    }


def current_timezone() -> str:
    link = os.path.realpath("/etc/localtime")
    return link.split("/zoneinfo/", 1)[1] if "/zoneinfo/" in link else "UTC"


def resolves(host: str) -> bool:
    try:
        return bool(socket.getaddrinfo(host, 443))
    except OSError:
        return False


def firewall() -> str:
    """Etkin güvenlik duvarı yöneticisi; kurulum hiçbirini değiştirmez."""
    if shutil.which("ufw") and "Status: active" in run("ufw", "status")[1]:
        return "ufw"
    if run("systemctl", "is-active", "firewalld")[1] == "active":
        return "firewalld"
    return ""


def checks(f: dict, config=None) -> list:
    """Gereksinim listesi. value ekranda görünen ölçüm, code açıklama metninin anahtarıdır."""
    config = config or {}
    rows = []

    def add(name, status, value="", code="", **params):
        rows.append({"id": name, "status": status, "value": value, "code": code, "params": params})

    gib = lambda kib: round(kib / 1048576, 1)  # noqa: E731
    add("os", "ok" if f["os_supported"] else "fail", f["os"], "" if f["os_supported"] else "os_unsupported")
    add("arch", "ok" if f["arch"] == "x86_64" else "fail", f["arch"], "" if f["arch"] == "x86_64" else "arch_unsupported")
    add("kernel", "ok", f["kernel"])
    if f["container"] in ("lxc", "lxc-libvirt", "openvz"):
        add("virtualization", "fail", f["container"], "virt_unsupported")
    elif not f["container_known"]:
        add("virtualization", "unknown", "", "not_measured")
    else:
        add("virtualization", "ok", f["container"] or "KVM / VM")
    add("systemd", "ok" if f["systemd"] else "fail", "", "" if f["systemd"] else "systemd_missing")
    add("cpu", "ok" if f["cpu"] >= MIN_CPU else "fail", str(f["cpu"]), "" if f["cpu"] >= MIN_CPU else "cpu_low", min=MIN_CPU)
    add("memory", "ok" if f["mem_kib"] >= MIN_MEM_KIB else "fail", f"{gib(f['mem_kib'])} GB",
        "mem_ok" if f["mem_kib"] >= MIN_MEM_KIB else "mem_low", free=gib(f["mem_available_kib"]))
    if f["swap_kib"]:
        add("swap", "ok", f"{gib(f['swap_kib'])} GB")
    else:
        add("swap", "warn", "0 GB", "swap_none")
    disk = f["disk"]
    enough = disk["free_gib"] >= MIN_DISK_GIB
    roomy = disk["total_gib"] >= RECOMMENDED_DISK_GIB - 4
    add("disk", "fail" if not enough else "ok" if roomy else "warn", f"{disk['free_gib']} / {disk['total_gib']} GB",
        "disk_low" if not enough else "" if roomy else "disk_small", min=MIN_DISK_GIB, recommended=RECOMMENDED_DISK_GIB)
    if f["docker_disk"]["point"] != disk["point"] and f["docker_disk"]["free_gib"] < 10:
        add("docker_disk", "fail", f"{f['docker_disk']['free_gib']} GB", "docker_disk_low", point=f["docker_disk"]["point"])
    if disk["total_inodes"]:
        low = disk["free_inodes"] < 500_000
        add("inodes", "warn" if low else "ok", f"{disk['free_inodes']:,}".replace(",", "."), "inodes_low" if low else "")
    else:
        # btrfs gibi dosya sistemlerinde sabit inode sayısı yoktur.
        add("inodes", "ok", disk["type"], "inodes_dynamic")
    quota = "prjquota" in disk["options"] or "pquota" in disk["options"]
    add("quota", "ok" if quota else "warn", disk["type"], "" if quota else "quota_measure_only")
    add("cgroup", "ok" if f["cgroup"] == 2 else "warn" if f["cgroup"] else "unknown",
        f"v{f['cgroup']}" if f["cgroup"] else "", "" if f["cgroup"] == 2 else "cgroup_old" if f["cgroup"] else "not_measured")
    if not f["docker_installed"]:
        add("docker", "ok", "", "docker_will_install")
    elif not f["compose"]:
        add("docker", "fail", f["docker"], "compose_missing")
    elif not f["docker"]:
        add("docker", "warn", "", "docker_stopped")
    else:
        add("docker", "ok", f"{f['docker']} · Compose {f['compose']}")
    apps_ok = f["cgroup"] == 2 and f["userns"] > 0 and f["mem_available_kib"] / 1024 >= APPS_MEM_MIB \
        and f["docker_disk"]["free_gib"] >= MIN_DISK_GIB + APPS_DISK_GIB
    add("rootless", "ok" if apps_ok else "warn", "", "" if apps_ok else "rootless_unfit")
    ip = config.get("public_ip") or f["guess_ip"]
    if not ip:
        add("ipv4", "warn", ", ".join(f["ips"]["v4"]), "ip_unknown")
    elif ip not in f["ips"]["v4"]:
        add("ipv4", "fail", ip, "ip_not_local", local=", ".join(f["ips"]["v4"]) or "-")
    else:
        add("ipv4", "ok", ip)
    # Nginx ve Dovecot [::] adresini de dinler; IPv6 çekirdekten kapatılmışsa ikisi de açılamaz.
    if not f["ipv6_kernel"]:
        add("ipv6", "fail", "", "ipv6_disabled")
    else:
        add("ipv6", "ok", ", ".join(f["ips"]["v6"][:2]), "" if f["ips"]["v6"] else "ipv6_none")
    add("hostname", "ok", f["hostname"])
    add("dns", "ok" if f["resolves"] else "fail", "", "" if f["resolves"] else "dns_broken")
    blocked = [host for host, good in f["internet"].items() if not good]
    add("internet", "fail" if blocked else "ok", "", "internet_blocked" if blocked else "", hosts=", ".join(blocked))
    conflicts = port_conflicts(ip, f["listeners"]) if f["listeners"] is not None else None
    if conflicts is None:
        add("ports", "unknown", "", "not_measured")
    elif conflicts:
        add("ports", "fail", "", "ports_busy",
            ports=", ".join(f"{c['port']}/{c['proto']}" + (f" ({c['process']})" if c["process"] else "") for c in conflicts[:12]))
    else:
        add("ports", "ok", "", "ports_free")
    add("firewall", "ok", f["firewall"], "" if f["firewall"] else "firewall_none")
    return rows
