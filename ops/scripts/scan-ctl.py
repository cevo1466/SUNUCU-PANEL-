#!/usr/bin/env python3
"""ops/scripts/scan-ctl.py status | report | update | scan | cancel | due | schedule | quarantine | restore | purge | remove

Sitelerin dosyalarında zararlı yazılım araması (ClamAV). Sürekli çalışan bir servis
yoktur: tarama, iç Docker'da ağı ve yazma izni olmayan tek kullanımlık bir
konteynerde koşar ve biter. Kendiliğinden hiçbir dosya silinmez veya taşınmaz;
karantina, geri yükleme ve kalıcı silme yöneticinin ayrı ayrı istediği işlerdir.

  update              ClamAV imajını ve imzaları indirir
  scan                stdin: {"domain": "a.test" | null, "path": "wp-content"}
  due                 zamanı geldiyse bütün siteleri tarar (saat başı cron)
  schedule            stdin: {"every": "off|daily|weekly", "hour": 3}
  quarantine          stdin: {"report": id, "index": n}
  restore|purge <id>  karantinadaki dosya
"""
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path

from ctl_lib import DOMAIN, Failure, Lock, main, need_domain, read_json, run, write

HERE = Path(__file__).resolve().parent
VHOSTS = Path("/var/www/vhosts")
STATE = Path("/var/lib/panel-state/scan")
SIGNATURES = STATE / "signatures"
REPORTS = STATE / "reports"
QUARANTINE = STATE / "quarantine"
JOB = STATE / "job.json"
SCHEDULE = STATE / "schedule.json"
LOCK = Lock(STATE / ".lock", "Karantinada başka bir işlem sürüyor; yeniden deneyin.")
JOB_LOCK = Lock(STATE / ".job.lock", "Bir tarama veya imza güncellemesi zaten sürüyor.")
CONTAINER = "panel-scan"
# 1.4, ClamAV'ın uzun destekli dalıdır; "_base" imzasız gelir, imzalar ayrı güncellenir.
IMAGE = "clamav/clamav-debian:1.4_base@sha256:f4faa1693a3e35111b1f847eee98cb226805026062e24958018568149283c622"
MEMORY_MB = 2048
# Resmî imza veritabanı bellekte 1 GB'ı aşar; az belleği olan sunucuda siteleri düşürmek yerine tarama reddedilir.
NEED_MB = 1600
NEED_MB_CUSTOM = 300
NEED_DISK_MB = 1500
STALE = 24 * 3600
MAX_FINDINGS = 500
MAX_REPORTS = 60
TIME_LIMIT = 6 * 3600
ID = re.compile(r"^[0-9a-f]{16}$")
UNCHECKED = "Heuristics.Limits.Exceeded"


# --- durum ---

def job(state: str, kind: str, step: str = "", error: str = "", target: str = "") -> None:
    write(JOB, json.dumps({"state": state, "kind": kind, "step": step, "error": error, "target": target, "at": time.time()}), 0o600)


def signature_files() -> list:
    return [path for path in SIGNATURES.glob("*") if path.suffix in (".cvd", ".cld", ".hdb", ".hsb", ".ndb", ".ldb")]


def signature_time():
    return max((path.stat().st_mtime for path in signature_files()), default=None)


def memory() -> dict:
    text = Path("/proc/meminfo").read_text()
    free = int(re.search(r"^MemAvailable:\s+(\d+)", text, re.M).group(1)) // 1024
    official = any(path.suffix in (".cvd", ".cld") for path in signature_files())
    return {"available_mb": free, "needed_mb": NEED_MB if official or not signature_files() else NEED_MB_CUSTOM}


def reports() -> list:
    found = [read_json(path, None) for path in REPORTS.glob("*.json")]
    return sorted((item for item in found if item), key=lambda item: item["at"], reverse=True)


def quarantined() -> list:
    found = [read_json(path, None) for path in QUARANTINE.glob("*/meta.json")]
    return sorted((item for item in found if item), key=lambda item: item["at"], reverse=True)


def status(_) -> dict:
    last = read_json(JOB, None)
    if last and last["state"] == "running" and not JOB_LOCK.held():
        last = {**last, "state": "failed", "error": "İşlem yarıda kesildi."}
    return {
        "ready": bool(signature_files()),
        "signatures_at": signature_time(),
        "memory": memory(),
        "job": last,
        "schedule": read_json(SCHEDULE, {"every": "off", "hour": 3}),
        "reports": [{**item, "findings": len(item["findings"])} for item in reports()],
        "quarantine": quarantined(),
    }


def load_report(value) -> dict:
    if not isinstance(value, str) or not ID.match(value):
        raise Failure("Geçersiz rapor.")
    found = read_json(REPORTS / f"{value}.json", None)
    if not found:
        raise Failure("Tarama raporu bulunamadı.")
    return found


def report(args) -> dict:
    return load_report(args[0] if args else "")


# --- imzalar ve tarama ---

def fetch_signatures() -> None:
    if shutil.disk_usage(STATE).free < NEED_DISK_MB * 1024 * 1024:
        raise Failure(f"İmzalar için diskte en az {NEED_DISK_MB} MB boş yer gerekir.")
    if run("docker", "image", "inspect", IMAGE, check=False).returncode != 0:
        run("docker", "pull", "-q", IMAGE, timeout=1200)
    SIGNATURES.mkdir(parents=True, exist_ok=True)
    # freshclam imzaların sağlamasını kendi doğrular; yarım inen dosya yerine konmaz.
    run("docker", "run", "--rm", "--name", f"{CONTAINER}-imza", "--memory", f"{MEMORY_MB}m", "--memory-swap", f"{MEMORY_MB}m", "--cpus", "1",
        "-v", f"{SIGNATURES}:/var/lib/clamav", "--entrypoint", "sh", IMAGE, "-c",
        "chown clamav: /var/lib/clamav && exec freshclam --stdout --no-warnings --log=/dev/null", timeout=1800)


def update(_) -> None:
    with JOB_LOCK:
        job("running", "update", "İmzalar indiriliyor")
        try:
            fetch_signatures()
        except BaseException as error:
            job("failed", "update", error=str(error) if isinstance(error, Failure) else "Beklenmeyen hata; panel günlüğüne bakın.")
            raise
        job("done", "update")


def sites() -> list:
    return sorted(path.name for path in VHOSTS.iterdir() if DOMAIN.match(path.name) and path.is_dir() and not path.is_symlink())


def clean_path(value) -> str:
    parts = [part for part in str(value or "").split("/") if part]
    if any(part in (".", "..") or "\0" in part for part in parts):
        raise Failure("Geçersiz klasör yolu.")
    return "/".join(parts)


def clamscan(domains: list, path: str) -> subprocess.CompletedProcess:
    mounts = [arg for domain in domains for arg in ("-v", f"{VHOSTS / domain}:/scan/{domain}:ro")]
    targets = [f"/scan/{domain}/{path}".rstrip("/") for domain in domains]
    run("docker", "rm", "-f", CONTAINER, check=False)
    try:
        return run(
            "docker", "run", "--rm", "--name", CONTAINER, "--network", "none", "--read-only", "--tmpfs", "/tmp:size=400m",
            "--memory", f"{MEMORY_MB}m", "--memory-swap", f"{MEMORY_MB}m", "--cpus", "1", "--pids-limit", "64",
            "--cap-drop", "ALL", "--cap-add", "DAC_READ_SEARCH", "--security-opt", "no-new-privileges",
            "-v", f"{SIGNATURES}:/var/lib/clamav:ro", *mounts, "--entrypoint", "nice", IMAGE,
            "-n", "19", "ionice", "-c3", "clamscan", "--recursive", "--infected", "--stdout",
            "--follow-dir-symlinks=0", "--follow-file-symlinks=0", "--max-filesize=100M", "--max-scansize=400M",
            "--alert-exceeds-max=yes", "--", *targets, timeout=TIME_LIMIT, check=False)
    finally:
        run("docker", "rm", "-f", CONTAINER, check=False)


def parse(output: str) -> tuple:
    """clamscan çıktısı → (bulgular, denetlenemeyenler, özet)."""
    findings, unchecked = [], 0
    for line in output.splitlines():
        match = re.match(r"^/scan/([^/]+)/(.+): (\S+) FOUND$", line)
        if not match:
            continue
        domain, path, name = match.groups()
        if name.startswith(UNCHECKED):
            unchecked += 1
        elif len(findings) < MAX_FINDINGS:
            findings.append({"domain": domain, "path": path, "signature": name})
    count = {key: int(value) for key, value in re.findall(r"^(Scanned files|Total errors): (\d+)$", output, re.M)}
    return findings, unchecked, count


def scan_job(domain, path: str, source: str) -> None:
    with JOB_LOCK:
        started, target = time.time(), domain or "Bütün siteler"
        job("running", "scan", "Hazırlanıyor", target=target)
        try:
            path = clean_path(path)
            if path and not domain:
                raise Failure("Klasör taraması için alan adı seçin.")
            domains = [domain] if domain else sites()
            if not domains:
                raise Failure("Taranacak site yok.")
            if domain and domain not in sites():
                raise Failure("Bu alan adının dosya klasörü bulunamadı.")
            if path:
                parent, name = open_parent(domain, path)
                try:
                    os.stat(name, dir_fd=parent, follow_symlinks=False)
                except OSError:
                    raise Failure("Taranacak dosya veya klasör bulunamadı.") from None
                finally:
                    os.close(parent)
            warning = ""
            if not signature_files() or time.time() - signature_time() > STALE:
                job("running", "scan", "İmzalar güncelleniyor", target=target)
                try:
                    fetch_signatures()
                except Failure as error:
                    if not signature_files():
                        raise
                    warning = f"İmzalar güncellenemedi, eldekilerle tarandı: {error}"
            room = memory()
            if room["available_mb"] < room["needed_mb"]:
                raise Failure(f"Tarama {room['needed_mb']} MB boş bellek ister, şu an {room['available_mb']} MB var. Siteler etkilenmesin diye başlatılmadı.")
            job("running", "scan", "Dosyalar taranıyor", target=target)
            done = clamscan(domains, path)
            if done.returncode == 137:
                raise Failure("Tarama durduruldu veya belleği yetmedi.")
            findings, unchecked, count = parse(done.stdout)
            # 0 temiz, 1 bulgu, 2 bazı dosyalar okunamadı; özet yoksa tarama hiç bitmemiştir.
            if done.returncode not in (0, 1, 2) or "Scanned files" not in count:
                raise Failure("Tarama tamamlanamadı: " + ((done.stderr or done.stdout).strip().splitlines() or ["çıktı yok"])[-1][:300])
            for item in findings:
                item["sha256"] = file_hash(item["domain"], item["path"])
            found = {"id": secrets.token_hex(8), "at": started, "seconds": round(time.time() - started), "target": target, "path": path,
                     "source": source, "scanned": count["Scanned files"], "unchecked": unchecked + count.get("Total errors", 0),
                     "warning": warning, "findings": findings}
            write(REPORTS / f"{found['id']}.json", json.dumps(found), 0o600)
            for old in reports()[MAX_REPORTS:]:
                (REPORTS / f"{old['id']}.json").unlink(missing_ok=True)
        except BaseException as error:
            job("failed", "scan", error=str(error) if isinstance(error, Failure) else "Beklenmeyen hata; panel günlüğüne bakın.", target=target)
            raise
        job("done", "scan", target=target)
    if findings:
        names = "\n".join(f"{item['domain']}/{item['path']}: {item['signature']}" for item in findings[:5])
        more = f"\nve {len(findings) - 5} dosya daha" if len(findings) > 5 else ""
        subprocess.run(["node", str(HERE / "notify.mjs"), "Zararlı dosya bulundu", f"{names}{more}\nHiçbir dosyaya dokunulmadı; Güvenlik Merkezi'nden inceleyin."],
                       check=False, timeout=60, env={**os.environ, "PANEL_ROOT": str(VHOSTS / "studio-panel")}, stdout=subprocess.DEVNULL)


def scan(_) -> None:
    data = json.loads(sys.stdin.read(10_000))
    domain = data.get("domain")
    # Kalan denetimler işin içindedir: istek beklemediği için hata yalnız orada görünür.
    scan_job(need_domain(domain) if domain else None, str(data.get("path") or ""), "manual")


def cancel(_) -> dict:
    run("docker", "kill", CONTAINER, check=False)
    return {"ok": True}


def schedule(_) -> dict:
    data = json.loads(sys.stdin.read(1_000))
    every, hour = data.get("every"), data.get("hour")
    if every not in ("off", "daily", "weekly") or type(hour) is not int or not 0 <= hour <= 23:
        raise Failure("Geçersiz zamanlama.")
    write(SCHEDULE, json.dumps({"every": every, "hour": hour}), 0o600)
    return {"ok": True}


def due(_) -> None:
    plan, now = read_json(SCHEDULE, {"every": "off"}), time.localtime()
    if plan["every"] == "off" or now.tm_hour != plan["hour"] or (plan["every"] == "weekly" and now.tm_wday != 6):
        return
    if JOB_LOCK.held() or any(item["source"] == "schedule" and time.time() - item["at"] < 20 * 3600 for item in reports()):
        return
    scan_job(None, "", "schedule")


# --- karantina ---
#
# Klasörler müşterinindir; işlem sürerken adları sembolik bağla değiştirilebilir. Bu
# yüzden yol her basamakta bağ izlenmeden açılır ve dosyaya hep o tanıtıcıyla ulaşılır.

def open_parent(domain: str, path: str) -> tuple:
    *folders, name = clean_path(path).split("/")
    if not name:
        raise Failure("Geçersiz dosya yolu.")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        current = os.open(VHOSTS / domain, flags)
        for folder in folders:
            try:
                following = os.open(folder, flags, dir_fd=current)
            finally:
                os.close(current)
            current = following
    except OSError:
        raise Failure("Dosyanın klasörü artık yok.") from None
    return current, name


def open_file(parent: int, name: str) -> int:
    try:
        handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    except OSError:
        raise Failure("Dosya artık yerinde değil.") from None
    if not stat.S_ISREG(os.fstat(handle).st_mode):
        os.close(handle)
        raise Failure("Bu yol artık normal bir dosya değil.")
    return handle


def copy(source: int, target) -> str:
    """Tanıtıcıdan okur, istenirse yazar; içeriğin özetini döner."""
    digest = hashlib.sha256()
    while block := os.read(source, 1 << 20):
        digest.update(block)
        if target is not None:
            target.write(block)
    if target is not None:
        target.flush()
        os.fsync(target.fileno())
    return digest.hexdigest()


def file_hash(domain: str, path: str) -> str:
    try:
        parent, name = open_parent(domain, path)
    except Failure:
        return ""
    try:
        handle = open_file(parent, name)
        try:
            return copy(handle, None)
        finally:
            os.close(handle)
    except Failure:
        return ""
    finally:
        os.close(parent)


def quarantine(_) -> dict:
    data = json.loads(sys.stdin.read(1_000))
    found, index = load_report(data.get("report")), data.get("index")
    if type(index) is not int or not 0 <= index < len(found["findings"]):
        raise Failure("Tarama bulgusu bulunamadı.")
    item = found["findings"][index]
    if item.get("quarantined"):
        raise Failure("Bu dosya zaten karantinada.")
    parent, name = open_parent(item["domain"], item["path"])
    try:
        handle = open_file(parent, name)
        try:
            info, entry = os.fstat(handle), secrets.token_hex(8)
            if shutil.disk_usage(STATE).free < info.st_size + 100 * 1024 * 1024:
                raise Failure("Karantina için diskte yeterli yer yok.")
            folder = QUARANTINE / entry
            folder.mkdir(parents=True, mode=0o700)
            QUARANTINE.chmod(0o700)
            try:
                with open(folder / "file", "xb", opener=lambda path, flags: os.open(path, flags, 0o600)) as target:
                    digest = copy(handle, target)
                if digest != item["sha256"]:
                    raise Failure("Dosya taramadan sonra değişmiş. Yeniden tarayın.")
                meta = {"id": entry, "at": time.time(), "domain": item["domain"], "path": item["path"], "signature": item["signature"],
                        "sha256": digest, "size": info.st_size, "mode": stat.S_IMODE(info.st_mode) & 0o777, "uid": info.st_uid, "gid": info.st_gid,
                        "mtime": info.st_mtime}
                write(folder / "meta.json", json.dumps(meta), 0o600)
                # Asıl dosya ancak kopyası doğrulandıktan sonra ve hâlâ aynı dosyaysa kaldırılır.
                if os.stat(name, dir_fd=parent, follow_symlinks=False).st_ino != info.st_ino:
                    raise Failure("Dosya işlem sırasında değişti. Yeniden tarayın.")
                os.unlink(name, dir_fd=parent)
            except BaseException:
                shutil.rmtree(folder)
                raise
        finally:
            os.close(handle)
    finally:
        os.close(parent)
    item["quarantined"] = entry
    write(REPORTS / f"{found['id']}.json", json.dumps(found), 0o600)
    return {"id": entry}


def held(args) -> tuple:
    entry = args[0] if args else ""
    meta = read_json(QUARANTINE / entry / "meta.json", None) if ID.match(entry) else None
    if not meta:
        raise Failure("Karantinada böyle bir dosya yok.")
    return QUARANTINE / entry, meta


def restore(args) -> dict:
    folder, meta = held(args)
    parent, name = open_parent(meta["domain"], meta["path"])
    try:
        try:
            handle = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        except FileExistsError:
            raise Failure("Aynı yerde artık başka bir dosya var; üzerine yazılmadı.") from None
        try:
            with os.fdopen(handle, "wb") as target:
                source = os.open(folder / "file", os.O_RDONLY)
                try:
                    if copy(source, target) != meta["sha256"]:
                        raise Failure("Karantinadaki kopya bozulmuş; geri yüklenmedi.")
                finally:
                    os.close(source)
                os.fchown(target.fileno(), meta["uid"], meta["gid"])
                os.fchmod(target.fileno(), meta["mode"])
                os.utime(target.fileno(), (time.time(), meta["mtime"]))
        except BaseException:
            os.unlink(name, dir_fd=parent)
            raise
    finally:
        os.close(parent)
    shutil.rmtree(folder)
    for found in reports():
        for item in found["findings"]:
            if item.get("quarantined") == meta["id"]:
                del item["quarantined"]
                write(REPORTS / f"{found['id']}.json", json.dumps(found), 0o600)
    return {"path": f"{meta['domain']}/{meta['path']}"}


def purge(args) -> dict:
    folder, meta = held(args)
    shutil.rmtree(folder)
    return {"path": f"{meta['domain']}/{meta['path']}"}


def remove(_) -> dict:
    """İmajı ve imzaları kaldırır; raporlar ve karantinadaki dosyalar kalır."""
    with JOB_LOCK:
        if SIGNATURES.exists():
            shutil.rmtree(SIGNATURES)
        run("docker", "rmi", IMAGE, check=False)
        SCHEDULE.unlink(missing_ok=True)
        JOB.unlink(missing_ok=True)
    return {"ok": True}


# Uzun süren işler kendi kilidini tutar; tarama sürerken karantina yönetilebilir.
FREE = {"status": status, "report": report, "update": update, "scan": scan, "cancel": cancel, "due": due}
CHANGES = {"schedule": schedule, "quarantine": quarantine, "restore": restore, "purge": purge, "remove": remove}


if __name__ == "__main__":
    sys.exit(main(__doc__, FREE, CHANGES, LOCK))
