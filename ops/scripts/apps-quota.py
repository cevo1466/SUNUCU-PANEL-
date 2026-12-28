#!/usr/bin/env python3
"""ops/scripts/apps-quota.py <kurulum klasörü>

Hesapların ayrı uygulama ortamlarına (/var/lib/sp-apps-h<hesap no>) çekirdek
kotası koyar. Sunucuda (konteynerin dışında) root ile, zamanlayıcıdan çalışır.

Panel istediği sınırı data/state/apps-accounts/wanted/limits.json dosyasına
yazar: {"<hesap no>": <MB> | null}. Buradan yalnız sayı okunur. Sonuç
data/state/apps-accounts/status.json dosyasındadır; klasör root'undur.

Dosya sistemini ve bağlama ayarlarını DEĞİŞTİRMEZ: proje kotası kapalıysa
durumu "off" yazar ve hiçbir şeye dokunmaz (bkz. docs/QUOTA_MANAGEMENT.md).
"""
import ctypes
import importlib.util
import json
import os
import re
import stat
import sys
import time

HOMES = "/var/lib"
HOME = re.compile(r"^sp-apps-h([1-9]\d{0,7})$")
# Panelin dosya kotası 100001-100000000 aralığını kullanır (quota-ctl.py).
PROJECT_BASE = 200_000_000
Q_SETQUOTA, Q_GETQUOTA, PRJQUOTA = 0x800008, 0x800007, 2
QIF_BLIMITS = 1


class Quota(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint64) for name in ("bhard", "bsoft", "space", "ihard", "isoft", "inodes", "btime", "itime")] + [("valid", ctypes.c_uint32)]


libc = ctypes.CDLL(None, use_errno=True)


def quotactl(command, device, project, data):
    code = ctypes.c_int(((command << 8) | PRJQUOTA) & 0xFFFFFFFF).value
    if libc.quotactl(code, device.encode(), project, ctypes.byref(data)):
        number = ctypes.get_errno()
        raise OSError(number, os.strerror(number))


def filesystem(path):
    """Klasörün dosya sistemi: (aygıt, proje kotası uygulanıyor mu)."""
    device = os.stat(path).st_dev
    with open("/proc/self/mountinfo") as handle:
        for line in handle:
            left, right = line.split(" - ", 1)
            if left.split()[2] != f"{os.major(device)}:{os.minor(device)}":
                continue
            kind, source, options = right.split()[:3]
            if source == "/dev/root":
                source = f"/dev/block/{os.major(device)}:{os.minor(device)}"
            return source, kind in ("ext4", "xfs") and "prjquota" in options.split(",")
    return "", False


def wanted(folder):
    """Panelin yazdığı sınırlar. Dosya panelindir: bağ izlenmez, yalnız sayı alınır."""
    try:
        fd = os.open(folder + "/wanted/limits.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return {}
    with os.fdopen(fd) as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            return {}
        try:
            data = json.loads(handle.read(1 << 20))
        except ValueError:
            return {}
    if not isinstance(data, dict):
        return {}
    return {int(key): value for key, value in data.items() if re.match(r"^[1-9]\d{0,7}$", key) and type(value) is int and 0 < value < 1 << 30}


def tagger(root):
    spec = importlib.util.spec_from_file_location("quota_ctl", root + "/ops/scripts/quota-ctl.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.PROJECT_MIN, module.PROJECT_MAX = PROJECT_BASE + 1, PROJECT_BASE + 99_999_999
    return module.tag_tree


def main():
    if os.geteuid() != 0 or len(sys.argv) != 2:
        sys.exit("HATA: root ile, kurulum klasörü verilerek çalıştırılır.")
    root = os.path.abspath(sys.argv[1])
    folder = root + "/data/state/apps-accounts"
    limits, tag, result = wanted(folder), tagger(root), {}
    for name in sorted(os.listdir(HOMES)):
        found = HOME.match(name)
        home = f"{HOMES}/{name}"
        if not found or not stat.S_ISDIR(os.lstat(home).st_mode):
            continue
        account = int(found.group(1))
        device, enforced = filesystem(home)
        row = {"quota": "enforced" if enforced else "off", "limit_mb": None, "bytes": None, "error": None}
        result[str(account)] = row
        if not enforced:
            continue
        try:
            project = PROJECT_BASE + account
            tag(home, project, False)
            quota = Quota(bhard=limits.get(account, 0) * 1024, bsoft=0, valid=QIF_BLIMITS)
            quotactl(Q_SETQUOTA, device, project, quota)
            now = Quota()
            quotactl(Q_GETQUOTA, device, project, now)
            row["limit_mb"], row["bytes"] = now.bhard // 1024 or None, now.space
        except OSError as err:
            row["quota"], row["error"] = "error", str(err)[:200]
    target = folder + "/status.json"
    with open(target + ".new", "w") as handle:
        json.dump({"checked_at": int(time.time()), "accounts": result}, handle)
        os.fchmod(handle.fileno(), 0o644)
    os.replace(target + ".new", target)


if __name__ == "__main__":
    main()
