"""Yollar, hata türü, dış komut ve atomik dosya yazımı."""
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(os.environ.get("STUDIO_GUARD_ROOT") or Path(__file__).resolve().parents[2])
STATE = Path(os.environ.get("STUDIO_GUARD_STATE") or "/var/lib/studio-panel-guard")
# Panel konteyneri bu klasörü /var/lib/panel-state/guard olarak görür.
SOCKET = Path(os.environ.get("STUDIO_GUARD_SOCKET") or ROOT / "data/state/guard/guard.sock")
PANEL_STATE = Path(os.environ.get("STUDIO_GUARD_PANEL_STATE") or ROOT / "data/state")
LOG_DIR = STATE / "log"
PANEL_UID = 1001


class GuardError(Exception):
    """Panelde olduğu gibi gösterilen hata. status, panelin döneceği HTTP kodudur."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def run(*command, stdin=None, timeout: float = 20):
    """(çıkış kodu, stdout, stderr). Komut yoksa 127; kabuk hiç kullanılmaz."""
    try:
        done = subprocess.run(command, input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, check=False,
                              text=True, errors="replace", env={**os.environ, "LC_ALL": "C.UTF-8"})
        return done.returncode, done.stdout, done.stderr
    except FileNotFoundError:
        return 127, "", f"{command[0]} bulunamadı"
    except subprocess.TimeoutExpired:
        return 124, "", f"{command[0]} zaman aşımına uğradı"


def have(command: str) -> bool:
    return shutil.which(command) is not None


def private_dir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    os.chmod(path, 0o700)


def write_atomic(path: Path, content: str, mode: int = 0o600) -> None:
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(name, mode)
        os.replace(name, path)
    except BaseException:
        os.unlink(name)
        raise


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def write_json(path: Path, value) -> None:
    write_atomic(path, json.dumps(value, ensure_ascii=False, indent=1))
