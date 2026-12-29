#!/usr/bin/env python3
"""ops/scripts/diagnose.py site|mail|dnssec <alan adı> | server

Studio Teşhis'in root gerektiren ölçümleri. Yalnız okur: hiçbir ayarı, dosyayı veya servisi değiştirmez.
Yol, port veya adres kabul etmez; ne okunacağı alan adından ve panelin kendi kayıtlarından çıkar.
Ölçülemeyen değer null döner; "yok" ile karışmaz.
"""
import importlib.util
import json
import os
import re
import stat
import subprocess
import sys
import time
from pathlib import Path

import fcgi
from ctl_lib import SUBMIT, main, need_domain, read_json, run

STATE = Path("/var/lib/panel-state")
VHOSTS = Path("/var/www/vhosts")
CONF = Path("/etc/nginx/conf.d")
SOCKETS = VHOSTS / ".sp-php"
NGINX_UID = 101
INDEXES = ("index.php", "index.html", "index.htm")
TAIL = 400


def directives(text: str, name: str) -> list:
    return list(dict.fromkeys(re.findall(rf"^[^#\n]*?\b{name}\s+([^;\n]+);", text, re.M)))


def answers(socket: Path):
    """Soketin varlığı kanıt değildir; havuza gerçek bir istek sorulur."""
    try:
        return fcgi.request(str(socket), "/sp-ping", timeout=4).strip() == "pong"
    except FileNotFoundError:
        return False
    except ConnectionRefusedError:
        return False
    except (OSError, ValueError):
        return None


def docker_text(*args):
    done = subprocess.run(["docker", "exec", "proxy-server", *args], capture_output=True, timeout=20, check=False)
    return done.stdout.decode("utf-8", "replace") if done.returncode == 0 else None


def site_uid(domain: str):
    try:
        return int((STATE / "site-users" / domain).read_text())
    except (OSError, ValueError):
        return None


def as_nginx(path: Path, mode: str) -> bool:
    return subprocess.run(["setpriv", f"--reuid={NGINX_UID}", f"--regid={NGINX_UID}", "--clear-groups", "test", mode, str(path)], capture_output=True, check=False).returncode == 0


def folder(domain: str) -> dict:
    root = VHOSTS / domain / "public"
    if root.is_symlink() or not root.is_dir():
        return {"exists": False}
    names = sorted(entry.name for entry in os.scandir(root))
    index = [name for name in INDEXES if name in names]
    found = root.stat()
    unreadable = [name for name in index if not as_nginx(root / name, "-r")]
    return {"exists": True, "entries": len(names), "index": index, "owner": found.st_uid, "mode": f"{found.st_mode & 0o7777:o}", "nginx_reads": as_nginx(root, "-x"), "unreadable_index": unreadable,
            "htaccess": ".htaccess" in names, "wordpress": "wp-config.php" in names, "changed_at": int(max([found.st_mtime, *[(root / name).lstat().st_mtime for name in names[:200]]]))}


def php_errors(uid) -> list:
    """Dosya sitenindir: bağ izlenmez, yalnız sonu ve yalnız veri olarak okunur."""
    if not uid:
        return []
    try:
        fd = os.open(STATE / "site-tmp" / str(uid) / "php-error.log", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return []
    with os.fdopen(fd, "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode):
            return []
        handle.seek(max(0, info.st_size - 200_000))
        return [line for line in handle.read(200_000).decode("utf-8", "replace").splitlines() if line.startswith("[") and "PHP " in line][-TAIL:]


def waf_mode(domain: str) -> str:
    try:
        return json.loads((STATE / "waf" / "sites" / f"{domain}.conf").read_text().split("\n", 1)[0][2:])["mode"] if (STATE / "waf" / "enabled").exists() else "off"
    except (OSError, ValueError, KeyError):
        return "off"


def dnssec(args) -> dict:
    """DS üst bölgede, DNSKEY alan adının kendisindedir. Yanıt kodu NOERROR değilse "yok" sayılmaz."""
    domain, out = need_domain(args[0] if args else ""), {}
    for kind in ("DS", "DNSKEY"):
        done = run("dig", "+time=3", "+tries=2", "+cd", "+noall", "+comments", "+answer", domain, kind, check=False, timeout=15).stdout
        code = re.search(r"status: (\w+)", done)
        out[kind] = {"status": code[1] if code else None, "values": [line.split(None, 4)[4][:200] for line in done.splitlines() if not line.startswith(";") and re.search(rf"\sIN\s+{kind}\s", line)]}
    return out


def processes(uid):
    if not uid:
        return None
    done = run("ps", "-eo", "user,pid,rss,comm", check=False).stdout.splitlines()  # busybox: uid yerine ad verir
    rows = [line.split(None, 3) for line in done[1:] if line.split(None, 1)[:1] == [f"sp{uid}"]]
    size = lambda text: float(text[:-1]) * {"m": 1024, "g": 1024 ** 2}[text[-1]] if text[-1] in "mg" else float(text)
    return {"count": len(rows), "rss_mb": round(sum(size(row[2]) for row in rows) / 1024)}


def site(args) -> dict:
    domain = need_domain(args[0] if args else "")
    uid = site_uid(domain)
    live, paused = CONF / f"{domain}.conf", CONF / f"{domain}.conf.paused"
    text = live.read_text(errors="replace") if live.is_file() else None
    vhost = {"present": text is not None, "paused": paused.is_file()}
    pools = {}
    if text is not None:
        sockets = [item.removeprefix("unix:") for item in directives(text, "fastcgi_pass") if item.startswith("unix:")]
        vhost.update({"sockets": sockets, "roots": directives(text, "root"), "upstreams": [item for item in directives(text, "proxy_pass") if item.startswith("http://")],
                      "https": bool(re.search(r"^[^#\n]*listen\s+443", text, re.M)), "names": sorted({name for line in directives(text, "server_name") for name in line.split()}), "changed_at": int(live.stat().st_mtime)})
        for item in sockets:
            path = Path(item)
            # Yalnız panelin soket klasörü: ayar dosyasına elle yazılmış başka bir yola bağlanılmaz.
            pools[item] = {"exists": path.is_socket(), "answers": answers(path)} if path.parent == SOCKETS else {"exists": None, "answers": None}
    expected, version = None, None
    if uid:
        try:
            match = re.search(r"^version=(\d\d)$", (STATE / "site-php" / domain).read_text(), re.M)
        except OSError:
            match = None
        version = match[1] if match else "84"
        expected = str(SOCKETS / (f"{uid}.sock" if version == "84" else f"{uid}-{version}.sock"))
        if expected not in pools:
            pools[expected] = {"exists": Path(expected).is_socket(), "answers": answers(Path(expected))}
    master = version and bool(run("pgrep", "-f", rf"^php-fpm: master process \(/etc/php{version}/", check=False).stdout.strip())
    log = docker_text("tail", "-n", str(TAIL), f"/var/log/nginx/{domain}.error.log")
    access = docker_text("tail", "-n", "5000", f"/var/log/nginx/{domain}.access.log")
    full = []
    if version:
        try:
            with open(f"/var/log/php{version}/error.log", encoding="utf-8", errors="replace") as handle:
                full = [line.strip()[:300] for line in handle.readlines()[-3000:] if f"pool sp{uid}]" in line and "max_children" in line][-5:]
        except OSError:
            full = None
    codes, recent = {}, time.time() - 3600
    for line in (access or "").splitlines():
        match = re.match(r'^\S+ \S+ \S+ \[([^\]]+)\] "[^"]*" (\d{3}) ', line)
        try:
            if match and time.mktime(time.strptime(match[1].split()[0], "%d/%b/%Y:%H:%M:%S")) > recent:
                codes[match[2]] = codes.get(match[2], 0) + 1
        except ValueError:
            continue
    return {"at": int(time.time()), "uid": uid, "vhost": vhost, "expected_socket": expected, "php": version and f"{version[0]}.{version[1]}", "fpm_master": master, "pools": pools, "folder": folder(domain),
            "errors": None if log is None else [line[:600] for line in log.splitlines() + php_errors(uid)], "waf": waf_mode(domain), "codes": None if access is None else codes, "max_children": full, "processes": processes(uid),
            "apache": bool((STATE / "site-apache" / f"{uid}.conf").is_file()) if uid else False}


def mail(args) -> dict:
    domain = need_domain(args[0] if args else "")
    spec = importlib.util.spec_from_file_location("mail_queue", Path(__file__).resolve().parent / "mail-queue.py")
    queue = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(queue)
    found = queue.trace([domain])
    since = time.time() - 86_400
    recent = [row for row in found["deliveries"] if row["at"] > since]
    running = {name: bool(run("pgrep", "-x", process, check=False).stdout.strip()) for name, process in (("postfix", "master"), ("dovecot", "dovecot"), ("opendkim", "opendkim"))}
    try:
        accepts = any(line.split()[:1] == [domain] for line in Path("/etc/postfix/vmailbox_domains").read_text().splitlines())
    except OSError:
        accepts = None
    return {"at": int(time.time()), "running": running, "accepts_locally": accepts, "waiting": found["waiting"][:50], "waiting_count": len(found["waiting"]),
            "failed": [row for row in recent if row["state"] in ("bounced", "deferred", "rejected", "expired")][:50], "delivered": sum(row["state"] == "sent" for row in recent),
            "submit_closed": [path.stem for path in SUBMIT.glob("*.json") if f"sp{site_uid(domain)}" in read_json(path, [])]}


def server(_) -> dict:
    disk, state = os.statvfs(VHOSTS), {}
    for name in ("cpu", "memory", "io"):
        try:
            state[name] = float(re.search(r"some avg10=[\d.]+ avg60=([\d.]+)", Path(f"/proc/pressure/{name}").read_text())[1])
        except (OSError, TypeError):
            state[name] = None
    memory = dict(re.findall(r"^(\w+):\s+(\d+) kB", Path("/proc/meminfo").read_text(), re.M))
    connections = sum(1 for name in ("tcp", "tcp6") if Path(f"/proc/net/{name}").exists() for _ in open(f"/proc/net/{name}"))
    return {"at": int(time.time()), "disk": {"total": disk.f_blocks * disk.f_frsize, "free": disk.f_bavail * disk.f_frsize}, "inodes": {"total": disk.f_files, "free": disk.f_favail},
            "memory": {"total": int(memory["MemTotal"]) * 1024, "available": int(memory["MemAvailable"]) * 1024}, "load": os.getloadavg()[1], "cpus": os.cpu_count(), "pressure": state, "connections": connections}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"site": site, "mail": mail, "dnssec": dnssec, "server": server}, {}, None))
