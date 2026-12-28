"""Web terminali: panelden, yetkisiz bir sistem hesabıyla kısa süreli kabuk.

Kapalı gelir ve yalnız sunucuda root ile açılır (security-module.sh terminal on):
ele geçirilmiş bir panel bunu kendine açamaz. Hesabın parolası, sudo yetkisi ve Docker
erişimi yoktur. Yönetici root işi yapacaksa `su -` ile root parolasını kendisi yazar.
"""
import base64
import binascii
import fcntl
import os
import pwd
import secrets
import signal
import struct
import subprocess
import termios
import threading
import time

from .core import STATE, GuardError, read_json, run, write_json

USER = "studio-terminal"
HOME = f"/var/lib/{USER}"
FLAG = STATE / "terminal.json"
LIFETIME = 15 * 60
IDLE = 5 * 60
KEEP = 256 * 1024  # Tarayıcı kısa süre koparsa kaçırdığı çıktı.
WAIT = 20

lock = threading.Lock()
current = None


def enabled() -> bool:
    return bool(read_json(FLAG, {}).get("enabled"))


def switch(on: bool) -> None:
    """Yalnız komut satırından çağrılır; soketteki işlemler arasında yoktur."""
    exists = any(entry.pw_name == USER for entry in pwd.getpwall())
    if on:
        if not exists:
            # Kayıtlı ev dizini ve kabuğu yok: terminalde bırakılan bir SSH anahtarı dışarıdan giriş veremez.
            code, _, err = run("useradd", "--system", "--user-group", "--no-create-home", "--home-dir", "/nonexistent", "--shell", "/usr/sbin/nologin", USER)
            if code:
                raise GuardError(f"Terminal hesabı açılamadı: {err.strip()[:200]}", 500)
        # Günlükleri okuyabilsin; dağıtımda olmayan grup atlanır.
        for group in ("systemd-journal", "adm"):
            run("usermod", "-aG", group, USER)
        run("install", "-d", "-m", "700", "-o", USER, "-g", USER, HOME)
    elif exists:
        # Oturumdan arta kalan süreç veya zamanlanmış iş kapatmadan sonra çalışmasın.
        run("crontab", "-r", "-u", USER)
        run("pkill", "-KILL", "-u", USER)
    write_json(FLAG, {"enabled": on})


class Session:
    def __init__(self, actor: dict, cols: int, rows: int):
        self.id = secrets.token_hex(16)
        self.actor = actor["name"]
        self.unit = f"studio-terminal-{self.id[:12]}"
        self.started = self.used = time.monotonic()
        self.data = bytearray()
        self.base = 0  # self.data[0] baytının akıştaki yeri
        self.closed = False
        self.change = threading.Condition()
        self.io = threading.Lock()  # Kapanmış uç birime yazılmasın.
        self.master, slave = os.openpty()
        self.resize(cols, rows)

        def own_terminal():
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        # Ayrı birim: süre dolunca arkada bırakılan süreçler de kapanır, bellek sınırı uygulanır.
        self.process = subprocess.Popen(
            ["systemd-run", "--quiet", "--collect", "--pty", f"--unit={self.unit}", f"--uid={USER}", "-p", "MemoryMax=512M", "-p", "TasksMax=128",
             "-p", f"RuntimeMaxSec={LIFETIME + 30}", "-p", f"WorkingDirectory={HOME}", "--setenv=TERM=xterm-256color", "--setenv=LANG=C.UTF-8",
             f"--setenv=HOME={HOME}", "/bin/bash", "-l"],
            stdin=slave, stdout=slave, stderr=slave, close_fds=True, preexec_fn=own_terminal)
        os.close(slave)
        threading.Thread(target=self.pump, daemon=True).start()

    def pump(self) -> None:
        while True:
            try:
                chunk = os.read(self.master, 65536)
            except OSError:  # Kabuk kapandı.
                chunk = b""
            with self.change:
                if chunk:
                    self.data += chunk
                    extra = len(self.data) - KEEP
                    if extra > 0:
                        del self.data[:extra]
                        self.base += extra
                else:
                    self.closed = True
                self.change.notify_all()
            if not chunk:
                self.close()
                with self.io:
                    os.close(self.master)
                    self.master = None
                return

    def read(self, after: int) -> dict:
        with self.change:
            self.change.wait_for(lambda: self.closed or self.base + len(self.data) > after, WAIT)
            start = min(max(after, self.base), self.base + len(self.data))
            chunk = bytes(self.data[start - self.base:])
            return {"data": base64.b64encode(chunk).decode(), "next": start + len(chunk), "closed": self.closed, "seconds_left": max(0, int(LIFETIME - (time.monotonic() - self.started)))}

    def resize(self, cols: int, rows: int) -> None:
        with self.io:
            if self.master is not None:
                fcntl.ioctl(self.master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def write(self, data: bytes) -> None:
        self.used = time.monotonic()
        with self.io:
            while data and self.master is not None:
                try:
                    data = data[os.write(self.master, data[:4096]):]
                except OSError:  # Kabuk bu sırada kapandı; okuma tarafı bildirir.
                    return

    def expired(self) -> bool:
        now = time.monotonic()
        return now - self.started > LIFETIME or now - self.used > IDLE

    def close(self) -> None:
        global current
        with lock:
            if current is self:
                current = None
        with self.change:
            already, self.closed = self.closed and self.process.poll() is not None, True
            self.change.notify_all()
        if already:
            return
        run("systemctl", "stop", self.unit)
        if self.process.poll() is None:
            self.process.send_signal(signal.SIGHUP)
            try:
                self.process.wait(5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()


def size(args) -> tuple:
    try:
        return min(max(int(args.get("cols") or 80), 20), 400), min(max(int(args.get("rows") or 24), 5), 200)
    except (TypeError, ValueError):
        raise GuardError("Geçersiz pencere boyutu.") from None


def owned(args, actor) -> Session:
    session = current
    if not session or not secrets.compare_digest(session.id, str(args.get("id") or "")) or session.actor != actor["name"]:
        raise GuardError("Terminal oturumu kapanmış.", 404)
    return session


def status(args, actor) -> dict:
    return {"enabled": enabled(), "active": bool(current), "user": USER, "lifetime": LIFETIME, "idle": IDLE}


def start(args, actor) -> dict:
    global current
    if not enabled():
        raise GuardError("Web terminali bu sunucuda kapalı.", 409)
    cols, rows = size(args)
    with lock:
        if current:
            raise GuardError("Açık bir terminal oturumu var. Önce onu kapatın veya süresinin dolmasını bekleyin.", 409)
        current = Session(actor, cols, rows)
        return {"id": current.id, "seconds_left": LIFETIME}


def read(args, actor) -> dict:
    try:
        after = max(0, int(args.get("after") or 0))
    except (TypeError, ValueError):
        raise GuardError("Geçersiz istek.") from None
    return owned(args, actor).read(after)


def write(args, actor) -> None:
    session = owned(args, actor)
    try:
        data = base64.b64decode(str(args.get("data") or ""), validate=True)
    except binascii.Error:
        raise GuardError("Geçersiz istek.") from None
    session.write(data)


def resize(args, actor) -> None:
    owned(args, actor).resize(*size(args))


def stop(args, actor) -> None:
    """Oturumu açan yönetici veya onu gören başka bir yönetici kapatabilir."""
    session = current
    if session:
        session.close()


def tick() -> None:
    session = current
    if session and (session.expired() or not enabled()):
        session.close()
