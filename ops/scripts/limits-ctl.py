#!/usr/bin/env python3
"""ops/scripts/limits-ctl.py status | apply | boot

Hesap başına işlem sınırları. İki ayrı düzeneği vardır:

* cgroup v2: hesabın PHP, Apache, Redis ve zamanlanmış görev süreçlerinin TOPLAMI (işlemci, bellek, süreç, disk G/Ç).
  Sınırlı sitenin PHP'si ortak PHP ana sürecinden ayrılır, hesabın grubunda kendi ana süreciyle çalışır.
* Nginx: site başına eşzamanlı istek ve eşzamanlı dinamik (statik dosya dışındaki) istek.

Sınırı olmayan hesaba hiçbir şey uygulanmaz. Sunucu desteklemiyorsa sınır "zorlanmıyor" diye bildirilir.

  apply   stdin: {"accounts": [{"id", "cpu", "memory_mb", "processes", "io_mbps", "sites": []}], "sites": {"alan": {"connections", "entry"}}}
  boot    açılışta grupları ve kaydı son ayarla yeniden kurar (siteler başlamadan önce)
"""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from ctl_lib import Failure, Lock, main, need_domain, read_json, run, write

STATE = Path("/var/lib/panel-state/site-limits")
WANTED = STATE / "wanted.json"
SITES = STATE / "sites"
REGISTRY = Path("/var/lib/panel-state/site-users")
ROOT = Path("/sys/fs/cgroup")
GROUPS = ROOT / "hesap"
VHOSTS = "/var/www/vhosts"
NGINX = Path("/etc/nginx/conf.d/sp-limits.conf")
HERE = Path(__file__).resolve().parent
LOCK = Lock(STATE / ".lock", "Hesap sınırları şu an uygulanıyor.")
NEEDED = {"cpu", "memory", "pids"}
# Site Redis'inin kullanıcısı (redis-ctl.sh UID_SHIFT).
REDIS_SHIFT = int(re.search(r"^UID_SHIFT=(\d+)", (HERE / "redis-ctl.sh").read_text(), re.M)[1])
RANGES = {"cpu": (10, 6400), "memory_mb": (128, 10_000_000), "processes": (20, 100_000), "io_mbps": (1, 100_000)}
STATIC = "css|js|mjs|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|pdf|zip|txt|xml"


# --- Sunucunun yeteneği ---

def cgroup_problem():
    """Sınırlar neden zorlanamaz? Zorlanabiliyorsa None."""
    if not (ROOT / "cgroup.controllers").exists():
        return "Sunucu cgroup v1 kullanıyor. Ubuntu 22.04 veya Debian 12 gibi cgroup v2 ile açılan bir sistem gerekir."
    if Path("/proc/self/cgroup").read_text().strip().split(":")[-1] not in ("/", "/panel"):
        return "Panel konteyneri sunucunun cgroup ağacını paylaşıyor; Docker'ın cgroupns ayarı 'private' olmalı."
    missing = NEEDED - set((ROOT / "cgroup.subtree_control").read_text().split())
    if missing:
        return "Panel konteyneri bu sürümün altyapısıyla yeniden oluşturulmamış. Sunucuda ./update.sh çalıştırıldığında açılır."
    return None


def io_device():
    """io.max'ın istediği disk ("253:0") veya (None, neden)."""
    if "io" not in (ROOT / "cgroup.subtree_control").read_text().split():
        return None, "Çekirdek bu gruba disk G/Ç denetimi vermiyor."
    device = os.stat(VHOSTS).st_dev
    major, minor = os.major(device), os.minor(device)
    entry = Path(f"/sys/dev/block/{major}:{minor}")
    if major == 0 or not entry.exists():
        return None, "Site dosyalarının durduğu dosya sistemi tek bir diske karşılık gelmiyor (btrfs, ağ diski veya katmanlı dosya sistemi)."
    if (entry / "partition").exists():
        return (entry.resolve().parent / "dev").read_text().strip(), None
    return f"{major}:{minor}", None


# --- cgroup ---

def number(path: Path):
    try:
        text = path.read_text().strip()
        return None if text == "max" else int(text)
    except (OSError, ValueError):
        return None


def table(path: Path) -> dict:
    try:
        return {name: int(value) for name, value in (line.split() for line in path.read_text().splitlines())}
    except (OSError, ValueError):
        return {}


def usage(group: Path) -> dict:
    cpu, events, pids = table(group / "cpu.stat"), table(group / "memory.events"), table(group / "pids.events")
    read = written = 0
    try:
        for line in (group / "io.stat").read_text().splitlines():
            values = dict(part.split("=") for part in line.split()[1:])
            read, written = read + int(values.get("rbytes", 0)), written + int(values.get("wbytes", 0))
    except (OSError, ValueError):
        pass
    return {"cpu_usec": cpu.get("usage_usec", 0), "throttled": cpu.get("nr_throttled", 0), "memory": number(group / "memory.current"),
            "memory_peak": number(group / "memory.peak"), "oom_kills": events.get("oom_kill", 0), "processes": number(group / "pids.current"),
            "refused_processes": pids.get("max", 0), "read_bytes": read, "written_bytes": written}


def set_group(account: dict, device) -> None:
    group = GROUPS / str(account["id"])
    group.mkdir(exist_ok=True)
    cpu, memory, processes, io = (account.get(key) for key in ("cpu", "memory_mb", "processes", "io_mbps"))
    (group / "cpu.max").write_text(f"{cpu * 1000} 100000" if cpu else "max 100000")
    (group / "memory.max").write_text(str(memory * 1048576) if memory else "max")
    # Bellek sınırı takas alanına taşarak bütün sunucuyu yavaşlatmasın.
    if (group / "memory.swap.max").exists():
        (group / "memory.swap.max").write_text("0" if memory else "max")
    (group / "pids.max").write_text(str(processes) if processes else "max")
    if device:
        limit = str(io * 1048576) if io else "max"
        (group / "io.max").write_text(f"{device} rbps={limit} wbps={limit}")


def move(uids: set, group: Path) -> None:
    """Çalışan Apache, Redis ve görevleri gruba taşır; PHP kendi ana süreciyle orada açılır."""
    target = group / "cgroup.procs"
    for status_file in Path("/proc").glob("[0-9]*/status"):
        try:
            found = re.search(r"^Uid:\s+\d+\s+(\d+)", status_file.read_text(), re.M)
            if found and int(found[1]) in uids:
                target.write_text(status_file.parent.name)
        except OSError:
            pass  # Süreç bu arada bitti.


def site_uid(domain: str):
    try:
        uid = int((REGISTRY / domain).read_text().strip())
        return uid if uid > 20000 else None
    except (OSError, ValueError):
        return None


def groups_ready() -> None:
    GROUPS.mkdir(exist_ok=True)
    wanted = (ROOT / "cgroup.subtree_control").read_text().split()
    (GROUPS / "cgroup.subtree_control").write_text(" ".join(f"+{name}" for name in wanted if name in NEEDED | {"io"}))


def clean(data) -> dict:
    # Eksik alan "sınır yok" sayılmaz; yoksa bozuk bir istek bütün sınırları kaldırırdı.
    if not isinstance(data, dict) or not isinstance(data.get("accounts"), list) or not isinstance(data.get("sites"), dict):
        raise Failure("İstek geçersiz.")
    if not all(isinstance(item, dict) for item in [*data["accounts"], *data["sites"].values()]):
        raise Failure("İstek geçersiz.")
    accounts, sites = [], {}
    for item in data["accounts"]:
        row = {"id": item.get("id"), "sites": sorted({need_domain(name) for name in item.get("sites") or []})}
        if not isinstance(row["id"], int) or not 0 < row["id"] < 10**9:
            raise Failure("Hesap numarası geçersiz.")
        for key, (low, high) in RANGES.items():
            value = item.get(key)
            if value is not None and (not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high):
                raise Failure(f"Sınır geçersiz: {key}")
            row[key] = value
        if any(row[key] is not None for key in RANGES):
            accounts.append(row)
    for name, item in data["sites"].items():
        row = {}
        for key in ("connections", "entry"):
            value = item.get(key)
            if value is not None and (not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 100_000):
                raise Failure(f"Sınır geçersiz: {key}")
            if value:
                row[key] = value
        if row:
            sites[need_domain(name)] = row
    return {"accounts": accounts, "sites": sites}


def register(wanted: dict) -> dict:
    """Site → hesap kaydını yazar; kaydı değişen siteleri {alan: uid} döner."""
    SITES.mkdir(mode=0o755, parents=True, exist_ok=True)
    STATE.chmod(0o755)
    target = {}
    for account in wanted["accounts"]:
        for domain in account["sites"]:
            uid = site_uid(domain)
            if uid:
                target[uid] = (str(account["id"]), domain)
    names, changed = {uid: path.name for path in REGISTRY.glob("*") if (uid := site_uid(path.name))}, {}
    for path in SITES.glob("*"):
        if path.name.isdigit() and int(path.name) not in target:
            path.unlink()
            if int(path.name) in names:
                changed[names[int(path.name)]] = int(path.name)
    for uid, (account, domain) in target.items():
        path = SITES / str(uid)
        if not path.exists() or path.read_text().strip() != account:
            write(path, account, 0o644)
            changed[domain] = uid
    return changed


def dissolve(group: Path) -> bool:
    """Kalan süreçleri panel grubuna geçirir ve boşalan grubu siler."""
    for _ in range(25):
        for pid in (group / "cgroup.procs").read_text().split():
            try:
                (ROOT / "panel/cgroup.procs").write_text(pid)
            except OSError:
                pass
        try:
            group.rmdir()
            return True
        except OSError:
            time.sleep(0.2)  # Kapanan süreç gruptan birkaç an sonra düşer.
    return False


def apply_groups(wanted: dict, rehome: bool) -> tuple:
    problem, device, io_reason, failed = cgroup_problem(), None, None, []
    if problem:
        # Kayıt boş kalır: siteler sınırsız, ortak PHP ana süreciyle çalışır.
        changed = register({"accounts": [], "sites": {}})
    else:
        groups_ready()
        device, io_reason = io_device()
        for account in wanted["accounts"]:
            set_group(account, device)
        changed = register(wanted)
    for domain in sorted(changed) if rehome else []:
        done = subprocess.run([str(HERE / "site-user.sh"), "rehome", domain], capture_output=True, text=True, timeout=120)
        if done.returncode:
            failed.append(f"{domain}: {done.stderr.strip()[-300:]}")
    if not problem:
        for account in wanted["accounts"]:
            uids = {uid for name in account["sites"] if (uid := site_uid(name))}
            move(uids | {uid + REDIS_SHIFT for uid in uids}, GROUPS / str(account["id"]))
        keep = {str(account["id"]) for account in wanted["accounts"]}
        for group in GROUPS.iterdir():
            if group.is_dir() and group.name not in keep:
                if not dissolve(group):
                    failed.append(f"Sınırı kalkan hesabın grubu silinemedi: {group.name}")
    return problem, io_reason, failed


# --- Nginx ---

def nginx_text(sites: dict) -> str:
    lines = ["# ops/scripts/limits-ctl.py üretir, elle değiştirmeyin.", f'map $uri $sp_dynamic {{\n    default 1;\n    "~*\\.(?:{STATIC})$" "";\n}}']
    for key, mark, source in (("connections", "c", "$server_name"), ("entry", "e", '"$sp_dynamic:$server_name"')):
        for limit in sorted({row[key] for row in sites.values() if key in row}):
            zone, prefix = f"sp_{mark}{limit}", "" if key == "connections" else "1:"
            names = [(f"{www}{domain}", domain) for domain, row in sorted(sites.items()) if row.get(key) == limit for www in ("", "www.")]
            # Boş anahtar sayılmaz: listede olmayan site bu sınırdan etkilenmez.
            rows = "".join(f'    "{prefix}{name}" "{domain}";\n' for name, domain in names)
            lines.append(f'map {source} ${zone} {{\n    default "";\n{rows}}}\nlimit_conn_zone ${zone} zone={zone}:1m;\nlimit_conn {zone} {limit};')
    longest = max((len(name) for name in sites), default=0)
    head = [f"map_hash_bucket_size {128 if longest < 90 else 512};", "map_hash_max_size 8192;", "limit_conn_status 429;", "limit_conn_log_level warn;"]
    return "\n".join(lines[:1] + head + lines[1:]) + "\n"


def apply_nginx(sites: dict):
    before = NGINX.read_text() if NGINX.exists() else None
    wanted = nginx_text(sites) if sites else None
    if before == wanted:
        return None
    if wanted:
        write(NGINX, wanted, 0o644)
    else:
        NGINX.unlink()
    test = run("docker", "exec", "proxy-server", "nginx", "-t", check=False)
    if test.returncode == 0 and run(str(HERE / "nginx-reload.sh"), check=False).returncode == 0:
        return None
    if before is None:
        NGINX.unlink(missing_ok=True)
    else:
        write(NGINX, before, 0o644)
    return f"Bağlantı sınırı uygulanamadı: {test.stderr.strip()[-300:]}"


# --- Komutlar ---

def status(_) -> dict:
    problem = cgroup_problem()
    device, io_reason = (None, None) if problem else io_device()
    wanted, saved = read_json(WANTED, {"accounts": [], "sites": {}}), {}
    if not problem and GROUPS.is_dir():
        saved = {group.name: usage(group) for group in GROUPS.iterdir() if group.is_dir()}
    return {"at": time.time(), "enforced": problem is None, "reason": problem, "io_enforced": device is not None, "io_reason": problem or io_reason,
            "accounts": saved, "limits": {str(item["id"]): item for item in wanted["accounts"]}, "sites": wanted["sites"],
            "limited_sites": sorted(path.name for path in SITES.glob("*"))}


def apply(_) -> dict:
    wanted = clean(json.loads(sys.stdin.read(4_000_000)))
    write(WANTED, json.dumps(wanted), 0o600)
    problem, _io, failed = apply_groups(wanted, True)
    nginx = apply_nginx(wanted["sites"])
    return {**status(None), "failed": failed + ([nginx] if nginx else [])}


def boot(_) -> dict:
    problem, _io, _failed = apply_groups(read_json(WANTED, {"accounts": [], "sites": {}}), False)
    return {"enforced": problem is None, "reason": problem}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"status": status}, {"apply": apply, "boot": boot}, LOCK))
