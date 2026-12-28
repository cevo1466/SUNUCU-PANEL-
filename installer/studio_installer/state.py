"""Kurulumun kalıcı durumu. Motor yazar, web ve terminal okur; içinde sır yoktur."""
import fcntl
import json
import os
import time

from . import paths, rules

# Ekranda görünen adımlar, gerçek çalışma sırasıyla.
INSTALL_STEPS = (
    "prepare", "packages", "docker", "settings", "image", "start", "nginx", "php", "database", "schema",
    "panel", "dns", "mail", "admin", "ssl", "options", "updater", "health", "finish",
)
JOBS = {
    "install": INSTALL_STEPS,
    "update": ("update", "health"),
    "repair": ("recover", "start", "panel", "health"),
}


def load() -> dict:
    try:
        return json.loads(paths.STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save(state: dict) -> None:
    state["revision"] = state.get("revision", 0) + 1
    paths.write_private(paths.STATE_FILE, json.dumps(state, ensure_ascii=False, indent=1))


def new(job: str, config: dict, version: str, language: str = "tr") -> dict:
    return {
        "job": job, "status": "starting", "version": version, "config": config, "language": language, "created_at": time.time(),
        "started_at": time.time(), "finished_at": None, "current": None, "activity": "", "error": None, "two_factor": False,
        "steps": [{"id": step, "status": "waiting", "started_at": None, "finished_at": None} for step in JOBS[job]],
        "services": [], "result": {},
    }


class Lock:
    """Aynı anda tek motor. Kilit süreçle birlikte ölür; bayat kilit kalmaz."""

    def __init__(self):
        self.fd = None

    def take(self) -> bool:
        paths.private_dir(paths.STATE_DIR)
        fd = os.open(paths.LOCK_FILE, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return False
        self.fd = fd
        return True

    def release(self) -> None:
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None


def engine_running() -> bool:
    lock = Lock()
    if not lock.take():
        return True
    lock.release()
    return False


def current() -> dict:
    """Kayıtlı durum; motor ölmüşse "running" yerine "interrupted" döner."""
    state = load()
    if state.get("status") in ("starting", "running") and not engine_running():
        # Motor henüz kilidi almamış olabilir; kısa süre "başlıyor" sayılır.
        if state["status"] == "running" or time.time() - state["started_at"] > 20:
            state["status"] = "interrupted"
    return state


def load_draft() -> dict:
    try:
        return rules.normalize(json.loads(paths.DRAFT_FILE.read_text(encoding="utf-8")))
    except (OSError, ValueError, AttributeError):
        return dict(rules.DEFAULTS)


def save_draft(config: dict) -> None:
    paths.write_private(paths.DRAFT_FILE, json.dumps(rules.normalize(config), ensure_ascii=False))
