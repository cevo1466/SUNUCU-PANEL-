"""Web girişlerini izler: sitelerin erişim günlüğünden WordPress denemelerini ve taramaları,
panelden başarısız girişleri alıp fail2ban'ın okuduğu tek dosyaya yazar.

Günlükler iç Nginx konteynerindedir; root onları sürecin kök dizininden okur.
"""
import ipaddress
import os
import re
import threading
import time
from collections import deque
from pathlib import Path

from .core import LOG_DIR, private_dir

OUT = LOG_DIR / "logins.log"
LIMIT = 5 * 1024 * 1024
# Nginx "combined" biçimi; istemcinin yazabildiği alanlar tırnak içindedir ve en sondadır.
LINE = re.compile(r'^(\S+) - \S.* \[[^\]]+\] "([A-Z]+) (\S+) HTTP/[\d.]+" (\d{3}) ')
SCANS = re.compile(r"^/+(?:\.env|\.git/|\.aws/|\.ssh/|phpunit|vendor/phpunit|cgi-bin/|boaform|HNAP1|actuator|solr/|_ignition/|wp-config\.php[.~]|phpmyadmin|pma/|server-status)", re.I)
write_lock = threading.Lock()
recent = deque(maxlen=500)


def classify(line: str):
    match = LINE.match(line)
    if not match:
        return None
    address, method, path, status = match.groups()
    # WordPress yanlış parolada 200, doğru girişte 302 döner.
    if method == "POST" and re.search(r"/wp-login\.php(?:\?|$)", path) and status == "200":
        return "wordpress", address
    if method == "POST" and re.search(r"/xmlrpc\.php(?:\?|$)", path) and status in ("200", "403"):
        return "wordpress", address
    if status in ("400", "403", "404") and SCANS.match(path):
        return "web", address
    return None


def add(kind: str, address: str, site: str = "") -> None:
    try:
        address = str(ipaddress.ip_address(address))
    except ValueError:
        return
    with write_lock:
        private_dir(LOG_DIR)
        if OUT.exists() and OUT.stat().st_size > LIMIT:
            os.replace(OUT, OUT.with_suffix(".log.1"))
        with OUT.open("a", encoding="utf-8") as handle:
            handle.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {kind} {address}\n")
    recent.append({"at": time.time(), "kind": kind, "address": address, "site": site})


def nginx_logs(proc: Path = Path("/proc")):
    """İç Nginx ana sürecinin günlük klasörü: üç kat süreç alanının içindeki 1 numara."""
    for entry in proc.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            if (entry / "comm").read_text().strip() != "nginx":
                continue
            ids = re.search(r"^NSpid:\s*(.+)$", (entry / "status").read_text(), re.M)[1].split()
        except (OSError, TypeError):
            continue
        if len(ids) >= 3 and ids[-1] == "1":
            return entry / "root/var/log/nginx"
    return None


class Watcher:
    def __init__(self):
        self.files = {}
        self.folder = None

    def scan(self) -> None:
        if self.folder is None or not self.folder.is_dir():
            self.folder = nginx_logs()
        if self.folder is None:
            return
        for path in self.folder.glob("*.access.log"):
            try:
                self.read(path)
            except OSError:
                self.files.pop(path.name, None)

    def read(self, path: Path) -> None:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as handle:
            status = os.fstat(fd)
            inode, position = self.files.get(path.name, (None, None))
            if inode is None:
                # İlk görülen günlüğün geçmişi sayılmaz; yalnız yeni satırlar.
                self.files[path.name] = (status.st_ino, status.st_size)
                return
            if inode != status.st_ino or status.st_size < position:
                position = 0
            handle.seek(position)
            data = handle.read(4 * 1024 * 1024)
        end = data.rfind(b"\n") + 1
        self.files[path.name] = (status.st_ino, position + end)
        for raw in data[:end].splitlines():
            if b"POST" not in raw and b'" 40' not in raw:
                continue
            found = classify(raw.decode("utf-8", "replace"))
            if found:
                add(*found, path.name[:-len(".access.log")])
