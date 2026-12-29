"""waf-ctl.py ve scan-ctl.py'nin ortak parçası; doğrudan çalıştırılmaz.

Root betikleri panelden JSON alır, JSON döner; açıklanabilen her hata tek satırlık
"HATA: ..." olur (panel onu kullanıcıya gösterir, bkz. apps/api/src/lib/root.ts).
"""
import fcntl
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

DOMAIN = re.compile(r"^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$")
# Dizinler modül yüklenirken de açılır; çağıranın umask'ı 0 olsa bile herkese yazılır kalmasınlar.
os.umask(0o022)
PROXY_ENV = ("HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy")


class Failure(Exception):
    """Kullanıcıya olduğu gibi gösterilecek açıklama."""


def run(*args, timeout=60, stdin=None, check=True):
    env = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C", "HOME": "/root"}
    env.update({name: os.environ[name] for name in PROXY_ENV if name in os.environ})
    try:
        done = subprocess.run(args, capture_output=True, text=True, errors="surrogateescape", timeout=timeout, env=env, input=stdin)
    except subprocess.TimeoutExpired:
        raise Failure(f"{args[0]} {timeout} saniyede bitmedi.") from None
    if check and done.returncode != 0:
        lines = [line for line in (done.stderr or done.stdout).strip().splitlines() if line.strip()]
        raise Failure("; ".join(lines[-3:])[-600:] or f"{args[0]} başarısız oldu.")
    return done


def write(path: Path, text: str, mode: int = 0o644) -> None:
    """Yarım dosya bırakmadan yazar."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(text)
    os.chmod(temp, mode)
    os.replace(temp, path)


def memory_cap(megabytes: int, sacrifice: int) -> list:
    """İç Docker için bellek sınırı.

    --memory, --cpus ve --pids-limit burada kullanılamaz: cgroup v2 kullanan sunucuda (Ubuntu 22.04+) panel konteynerinin
    kök cgroup'u iş parçacıklı kiptedir ve sınırlı konteyner hiç açılmaz. Sınır işlem başınadır; sunucuda bellek
    biterse çekirdek veritabanı veya siteler yerine önce bu konteyneri kapatır."""
    size = megabytes * 1024 * 1024
    return ["--ulimit", f"data={size}:{size}", "--oom-score-adj", str(sacrifice)]


SUBMIT = Path("/var/lib/panel-state/submit-closed")


def close_submit(reason: str, users: list) -> bool:
    """sendmail'i kapatılan sistem kullanıcıları. Gönderim limiti, staging ve askıya alma aynı Postfix ayarını paylaşır;
    her biri yalnız kendi listesini yazar, uygulanan bunların birleşimidir. Değiştiyse True; Postfix yeniden yüklemeden okur."""
    SUBMIT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(SUBMIT / ".lock", "w") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)  # Çok kısa sürer; öteki yazan beklenir.
        write(SUBMIT / f"{reason}.json", json.dumps(sorted(users)), 0o600)
        closed = sorted({name for path in SUBMIT.glob("*.json") for name in read_json(path, [])})
        # Adı olmayan kullanıcı yalnız WordPress deneme kopyalarıdır.
        wanted = ", ".join([f"!{name}" for name in closed] + ["!unknown", "static:anyone"])
        if run("postconf", "-h", "authorized_submit_users").stdout.strip() == wanted:
            return False
        run("postconf", "-e", f"authorized_submit_users = {wanted}")
        return True


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def need_domain(value) -> str:
    if not isinstance(value, str) or not DOMAIN.match(value):
        raise Failure("Geçersiz alan adı.")
    return value.lower()


class Lock:
    """Aynı anda tek değişiklik; ikincisi beklemez, neden yapılamadığını söyler."""

    def __init__(self, path: Path, busy: str):
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path, self.busy, self.handle = path, busy, None

    def take(self) -> bool:
        self.handle = open(self.path, "w")
        try:
            fcntl.flock(self.handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            self.handle.close()
            return False

    def __enter__(self):
        if not self.take():
            raise Failure(self.busy)
        return self

    def __exit__(self, *_):
        self.handle.close()

    def held(self) -> bool:
        """Şu an başka bir süreç tutuyor mu?"""
        if not self.take():
            return True
        self.handle.close()
        return False


def main(doc: str, free: dict, changes: dict, lock: Lock) -> int:
    """`changes` içindekiler kilit altında, tek tek çalışır."""
    if os.geteuid() != 0:
        print("HATA: Bu betik root gerektirir.", file=sys.stderr)
        return 1
    name, args = (sys.argv[1] if len(sys.argv) > 1 else ""), sys.argv[2:]
    if name not in free and name not in changes:
        print(doc, file=sys.stderr)
        return 2
    try:
        if name in free:
            result = free[name](args)
        else:
            with lock:
                result = changes[name](args)
    except (Failure, ValueError) as error:
        print(f"HATA: {error}", file=sys.stderr)
        return 1
    if result is not None:
        print(json.dumps(result))
    return 0
