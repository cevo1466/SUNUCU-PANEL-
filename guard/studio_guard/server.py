"""Unix soketi: panelden gelen tanımlı işlemler. Komut metni veya dosya yolu kabul etmez."""
import json
import os
import socket
import socketserver
import struct
import threading
import time
import traceback

from . import addresses, fail2ban, firewall, jobs, logins, ssh, terminal
from .core import PANEL_UID, SOCKET, STATE, GuardError, private_dir

MAX_REQUEST = 2 * 1024 * 1024


def trusted_changed(kind: str) -> None:
    if kind in ("trust_add", "trust_remove", "import", "revert"):
        try:
            fail2ban.refresh()
        except GuardError:
            pass  # Güvenlik duvarı uygulandı; fail2ban eski istisnalarla çalışır.


def fw_apply(args, actor):
    result = firewall.apply(str(args.get("kind")), args.get("data") or {}, actor, args.get("revision"), args.get("seconds") or 120)
    if not result["pending"]:
        trusted_changed(args.get("kind"))
    return result


def fw_confirm(args, actor):
    result = firewall.confirm(args.get("token"))
    trusted_changed("import")
    return result


def f2b_install(args, actor):
    return jobs.start("fail2ban", fail2ban.install)


def overview(args, actor):
    conf = firewall.config()
    return {"firewall": {"enabled": conf["enabled"], "active": firewall.active(), "strict": conf["strict"],
                         "blocks": len(conf["blocks"]), "pending": firewall.public_pending(firewall.pending())},
            "fail2ban": fail2ban.status(), "logins": list(logins.recent)[-20:][::-1], "job": dict(jobs.current)}


OPERATIONS = {
    "overview": overview,
    "firewall.status": lambda args, actor: firewall.status(),
    "firewall.preview": lambda args, actor: firewall.preview(str(args.get("kind")), args.get("data") or {}, actor),
    "firewall.apply": fw_apply,
    "firewall.confirm": fw_confirm,
    "firewall.rollback": lambda args, actor: firewall.rollback(),
    "firewall.export": lambda args, actor: firewall.export(),
    "fail2ban.status": lambda args, actor: {**fail2ban.status(), "job": dict(jobs.current)},
    "fail2ban.settings": lambda args, actor: fail2ban.settings(),
    "fail2ban.install": f2b_install,
    "fail2ban.save": lambda args, actor: fail2ban.save(str(args.get("name")), args),
    "fail2ban.unban": lambda args, actor: fail2ban.unban(str(args.get("name")), args.get("address")),
    "fail2ban.ban": lambda args, actor: fail2ban.ban(str(args.get("name")), args.get("address"), actor["ip"]),
    "logins.panel": lambda args, actor: logins.add("panel", str(args.get("address"))),
    "logins.recent": lambda args, actor: list(logins.recent),
    "ssh.status": lambda args, actor: ssh.status(),
    "ssh.key_add": lambda args, actor: ssh.key_add(str(args.get("user")), args.get("key"), args.get("label")),
    "ssh.key_remove": lambda args, actor: ssh.key_remove(str(args.get("user")), str(args.get("fingerprint"))),
    "ssh.session_close": lambda args, actor: ssh.session_close(str(args.get("id"))),
    "terminal.status": terminal.status,
    "terminal.start": terminal.start,
    "terminal.read": terminal.read,
    "terminal.write": terminal.write,
    "terminal.resize": terminal.resize,
    "terminal.stop": terminal.stop,
}


def answer(raw: bytes) -> dict:
    try:
        request = json.loads(raw)
        actor = request.get("actor") or {}
        actor = {"name": str(actor.get("name") or "panel")[:120], "ip": str(actor.get("ip") or "")[:45]}
        operation = OPERATIONS.get(request.get("op"))
        args = request.get("args") or {}
        if not operation or not isinstance(args, dict):
            raise GuardError("Bilinmeyen işlem.", 404)
        return {"ok": True, "result": operation(args, actor)}
    except GuardError as err:
        return {"ok": False, "error": str(err), "status": err.status}
    except (ValueError, AttributeError):
        return {"ok": False, "error": "İstek okunamadı.", "status": 400}
    except Exception:  # noqa: BLE001 - ayrıntı yalnız sunucu günlüğüne
        traceback.print_exc()
        return {"ok": False, "error": "Güvenlik servisinde beklenmeyen hata. Sunucuda: journalctl -u studio-panel-guard", "status": 500}


class Handler(socketserver.StreamRequestHandler):
    timeout = 30

    def handle(self):
        _, uid, _ = struct.unpack("3i", self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if uid not in (0, PANEL_UID):
            return
        raw = self.rfile.readline(MAX_REQUEST)
        if raw:
            self.wfile.write(json.dumps(answer(raw), ensure_ascii=False).encode() + b"\n")


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True


def notify() -> None:
    """systemd'ye kuralların yerinde olduğunu bildirir (Type=notify)."""
    target = os.environ.get("NOTIFY_SOCKET")
    if target:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as channel:
            channel.sendto(b"READY=1", "\0" + target[1:] if target.startswith("@") else target)


def serve() -> int:
    private_dir(STATE)
    private_dir(STATE / "log")
    SOCKET.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(SOCKET.parent, 0o755)
    SOCKET.unlink(missing_ok=True)
    firewall.restore()
    server = Server(str(SOCKET), Handler)
    os.chown(SOCKET, 0, PANEL_UID)
    os.chmod(SOCKET, 0o660)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print("güvenlik servisi hazır", flush=True)
    notify()
    watcher = logins.Watcher()
    while True:
        for work in (firewall.tick, watcher.scan, terminal.tick):
            try:
                work()
            except Exception:  # noqa: BLE001 - tek turun hatası servisi durdurmasın
                traceback.print_exc()
        time.sleep(3)


__all__ = ["serve", "addresses"]
