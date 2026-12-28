"""Uzun süren işler (paket kurulumu gibi). Aynı anda tek iş; çıktısının sonu saklanır."""
import subprocess
import threading
import time

from .core import GuardError, ROOT

current = {"name": None, "state": "idle", "message": "", "started_at": None, "finished_at": None}
lock = threading.Lock()


def start(name: str, work) -> dict:
    with lock:
        if current["state"] == "running":
            raise GuardError("Başka bir kurulum sürüyor.", 409)
        current.update(name=name, state="running", message="", started_at=time.time(), finished_at=None)

    def body():
        try:
            work()
            result = {"state": "done", "message": ""}
        except Exception as err:  # noqa: BLE001 - neden panelde görünür
            result = {"state": "failed", "message": str(err)[-400:]}
        with lock:
            current.update(finished_at=time.time(), **result)

    threading.Thread(target=body, daemon=True).start()
    return dict(current)


def package(name: str) -> None:
    """host-packages.sh üzerinden kurar: dağıtım seçimi ve apt/dnf ayrımı tek yerde."""
    done = subprocess.run(["bash", "-Eeuo", "pipefail", "-c", 'source ./host-packages.sh; detect_host_os; install_security_package "$1"', "_", name],
                          cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=900, check=False)
    if done.returncode:
        lines = done.stdout.decode("utf-8", "replace").strip().splitlines()
        raise GuardError(" ".join(lines[-3:]) or "Paket kurulamadı.")
