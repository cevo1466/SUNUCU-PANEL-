"""Ayrıcalıklı yardımcı: web sürecinin isteyebileceği işlemlerin tamamı bu dosyadaki listedir.

Tarayıcıdan komut, dosya yolu veya kabuk metni kabul edilmez. Gelen her değer
rules.py ile yeniden doğrulanır; oturum da burada denetlenir.
"""
import json
import os
import shutil
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

from . import dnscheck, engine, facts, paths, rules, state as store, totp
from .report import build_report
from .session import Sessions

MAX_MESSAGE = 128 * 1024
IDLE_EXIT = 2 * 3600
CLOSE_AFTER_DONE = 15 * 60


class Refused(Exception):
    def __init__(self, code: str, **extra):
        super().__init__(code)
        self.payload = {"error": code, **extra}


def recv_json(conn: socket.socket) -> dict:
    head = conn.recv(4, socket.MSG_WAITALL)
    if len(head) != 4:
        raise ValueError("kısa ileti")
    size = struct.unpack("!I", head)[0]
    if size > MAX_MESSAGE:
        raise ValueError("uzun ileti")
    data = conn.recv(size, socket.MSG_WAITALL)
    if len(data) != size:
        raise ValueError("yarım ileti")
    message = json.loads(data)
    if not isinstance(message, dict):
        raise ValueError("beklenmeyen ileti")
    return message


def send_json(conn: socket.socket, message: dict) -> None:
    data = json.dumps(message, ensure_ascii=False).encode()
    conn.sendall(struct.pack("!I", len(data)) + data)


class Helper:
    def __init__(self, port: int):
        self.port = port
        self.sessions = Sessions()
        self.mutex = threading.RLock()
        self.facts = None
        self.totp = None              # onaylanmamış anahtar
        self.two_factor = None        # {"secret", "codes"} onaylanmış
        self.closing = threading.Event()
        self.last_use = time.time()
        self.done_seen = None
        # Açık listenin kendisi: burada olmayan işlem çağrılamaz.
        self.operations = {
            "bootstrap": self.op_bootstrap, "facts": self.op_facts, "draft": self.op_draft, "validate": self.op_validate,
            "password": self.op_password, "dns": self.op_dns, "cloudflare": self.op_cloudflare,
            "totp_begin": self.op_totp_begin, "totp_confirm": self.op_totp_confirm, "totp_clear": self.op_totp_clear,
            "start": self.op_start, "progress": self.op_progress, "retry": self.op_retry, "job": self.op_job,
            "log": self.op_log, "report": self.op_report, "restart": self.op_restart, "finish": self.op_finish,
        }

    # --- web sürecinden gelen istek ---

    def handle(self, message: dict) -> dict:
        try:
            name = message.get("op")
            data = message.get("data")
            data = data if isinstance(data, dict) else {}
            if name == "login":
                with self.mutex:
                    result = self.sessions.login(str(data.get("code", "")))
                if isinstance(result, str):
                    return {"error": result}
                self.last_use = time.time()
                return {"cookie": result[0], "csrf": result[1]}
            with self.mutex:
                if not self.sessions.valid(str(message.get("cookie") or ""), str(message.get("csrf") or "")):
                    return {"error": "session"}
            operation = self.operations.get(name)
            if not operation:
                return {"error": "unknown_operation"}
            self.last_use = time.time()
            return operation(data)
        except Refused as err:
            return err.payload
        except Exception as err:  # noqa: BLE001 - web süreci iç ayrıntı görmesin
            print(f"yardımcı hata: {type(err).__name__}: {err}", file=sys.stderr, flush=True)
            return {"error": "internal"}

    # --- okuma ---

    def measured(self, fresh: bool = False) -> dict:
        with self.mutex:
            if fresh or not self.facts:
                self.facts = facts.collect()
            return self.facts

    def mode(self) -> str:
        """new: temiz sunucu, resume: bu sihirbazın işi sürüyor veya yarım, existing: kurulu panel."""
        state = store.current()
        if state.get("status") in ("starting", "running", "needs_password", "failed", "interrupted"):
            return "resume"
        if state.get("status") == "done" and state.get("finished_at", 0) > time.time() - CLOSE_AFTER_DONE * 4:
            return "resume"
        found = facts.existing()
        return "existing" if found["env"] or found["data"] else "new"

    def op_bootstrap(self, _data) -> dict:
        zones = rules.timezones()
        return {
            "version": facts.version(), "server": facts.server(), "mode": self.mode(), "draft": store.load_draft(),
            "timezones": zones, "timezone": facts.current_timezone(), "directory": str(paths.ROOT),
            "profiles": rules.PROFILES, "core": rules.CORE_SERVICES, "two_factor": self.two_factor is not None,
            "existing": self.existing(),
        }

    def existing(self) -> dict:
        found, env = facts.existing(), facts.env_values()
        if not found["env"]:
            return found
        pending = env.get("PANEL_DOMAIN_PENDING") == "1"
        found["host"] = "" if pending else env.get("PANEL_HOSTNAME", "")
        found["ip"] = env.get("SERVER_PUBLIC_IP", "")
        found["name"] = rules.display_name(env.get("PANEL_DISPLAY_NAME", ""))
        return found

    def op_facts(self, data) -> dict:
        config = rules.normalize({**store.load_draft(), **clean(data.get("config"))})
        found = self.measured(fresh=data.get("fresh") is True)
        rows = facts.checks(found, config if config["public_ip"] else None)
        return {"checks": rows, "blocked": any(r["status"] == "fail" for r in rows), "ip": found["guess_ip"], "ips": found["ips"],
                "apps_ready": all(r["status"] == "ok" for r in rows if r["id"] == "rootless"), "swap": bool(found["swap_kib"]),
                "hostname": found["hostname"], "ports": facts.required_ports(), "min_disk": facts.MIN_DISK_GIB,
                "disk_free": found["disk"]["free_gib"], "firewall": found["firewall"]}

    def op_draft(self, data) -> dict:
        """Seçimler sayfa yenilenince kaybolmasın. Parola ve anahtar bu kayda girmez."""
        store.save_draft({**store.load_draft(), **clean(data.get("config"))})
        return {"ok": True}

    def op_validate(self, data) -> dict:
        step = data.get("step")
        if step not in rules.STEPS:
            raise Refused("unknown_operation")
        config = rules.normalize(clean(data.get("config")))
        errors = rules.validate(config, step)
        if step == "server" and "public_ip" not in errors and config["public_ip"] not in self.measured()["ips"]["v4"]:
            errors["public_ip"] = "ip_not_local"
        if step == "services" and config["apps"] and not self.op_facts({"config": config})["apps_ready"]:
            errors["apps"] = "rootless_unfit"
        if not errors:
            store.save_draft(config)
        return {"errors": errors, "config": config, "hosts": rules.hosts(config)}

    def op_password(self, data) -> dict:
        if data.get("generate") is True:
            return {"password": rules.generate_password()}
        password, names = data.get("password"), [str(n) for n in (data.get("names") or []) if isinstance(n, str)][:4]
        code = rules.password_error(password)
        return {"error_code": code, "strength": 0 if code else rules.password_strength(password, *names)}

    def op_dns(self, data) -> dict:
        config = rules.normalize(clean(data.get("config")))
        errors = {k: v for k, v in rules.validate(config).items() if k in ("domain", "public_ip", "dns_primary_ns", "dns_secondary_ns")}
        if not config["domain"] or errors:
            raise Refused("invalid", errors=errors)
        return {**dnscheck.check(config, rules.hosts(config)), "hosts": rules.hosts(config)}

    def op_cloudflare(self, data) -> dict:
        """Anahtarı yalnız Cloudflare'ın doğrulama adresine sorar; kayıt okumaz, yazmaz."""
        token = str(data.get("token") or "").strip()
        if not valid_token(token):
            return {"valid": False}
        request = urllib.request.Request("https://api.cloudflare.com/client/v4/user/tokens/verify", headers={"Authorization": f"Bearer {token}"})
        try:
            with urllib.request.urlopen(request, timeout=10) as response:  # noqa: S310
                return {"valid": json.load(response).get("result", {}).get("status") == "active"}
        except urllib.error.HTTPError:
            return {"valid": False}
        except (OSError, ValueError):
            return {"valid": None}

    def op_progress(self, data) -> dict:
        """Durum değişene kadar en çok 15 saniye bekler; bağlantı koparsa kurulum etkilenmez."""
        revision, offset = as_int(data.get("revision"), -1), as_int(data.get("offset"), 0)
        end = time.time() + 15
        while True:
            state = store.current()
            size = paths.LOG_FILE.stat().st_size if paths.LOG_FILE.exists() else 0
            if state.get("revision", 0) != revision or size != offset or state.get("status") not in ("starting", "running") or time.time() > end:
                break
            time.sleep(0.5)
        if state.get("status") == "done" and not self.done_seen:
            self.done_seen = time.time()
        chunk, position = read_log(offset if 0 <= offset <= size else 0)
        return {"state": public_state(state), "log": chunk, "offset": position, "now": time.time()}

    def op_log(self, _data) -> dict:
        try:
            return {"text": paths.LOG_FILE.read_text(encoding="utf-8", errors="replace")[-2_000_000:]}
        except OSError:
            return {"text": ""}

    def op_report(self, data) -> dict:
        return {"text": build_report(store.current(), "en" if data.get("language") == "en" else "tr")}

    # --- iki adımlı giriş ---

    def op_totp_begin(self, data) -> dict:
        config = rules.normalize(clean(data.get("config")))
        errors = {k: v for k, v in rules.validate(config).items() if k in ("admin_email", "panel_name")}
        if errors:
            raise Refused("invalid", errors=errors)
        with self.mutex:
            self.totp, self.two_factor = totp.new_secret(), None
            return {"secret": self.totp, "uri": totp.uri(self.totp, config["panel_name"], config["admin_email"])}

    def op_totp_confirm(self, data) -> dict:
        with self.mutex:
            if not self.totp or not totp.verify(self.totp, "".join(str(data.get("code") or "").split())):
                raise Refused("totp_wrong")
            self.two_factor = {"secret": self.totp, "codes": totp.recovery_codes()}
            self.totp = None
            return {"codes": self.two_factor["codes"]}

    def op_totp_clear(self, _data) -> dict:
        with self.mutex:
            self.totp = self.two_factor = None
        return {"ok": True}

    # --- kurulum ---

    def op_start(self, data) -> dict:
        config = rules.normalize(clean(data.get("config")))
        errors = rules.validate(config)
        password, token = data.get("admin_password"), str(data.get("cloudflare_token") or "").strip()
        code = rules.password_error(password)
        if code:
            errors["admin_password"] = code
        elif rules.password_strength(password, config["admin_user"], config["admin_email"].split("@")[0]) == 0 and data.get("weak_ok") is not True:
            errors["admin_password"] = "password_weak"
        if token and not valid_token(token):
            errors["cloudflare_token"] = "cloudflare_token"
        if errors:
            raise Refused("invalid", errors=errors)
        with self.mutex:
            if self.mode() == "existing":
                raise Refused("already_installed")
            if store.engine_running() or store.current().get("status") in ("starting", "running", "done", "failed", "interrupted", "needs_password"):
                raise Refused("already_started")
            values = {"admin_password": password}
            if token and config["dns_provider"] == "cloudflare":
                values["cloudflare_token"] = token
            if self.two_factor:
                values.update(totp_secret=self.two_factor["secret"], recovery_codes=self.two_factor["codes"])
            engine.write_secrets(values)
            store.save(store.new("install", config, facts.version(), "en" if data.get("language") == "en" else "tr"))
            launch_engine()
        return {"ok": True}

    def op_retry(self, data) -> dict:
        """Kaldığı adımdan sürer. Parola bellekten silinmişse yeniden istenir."""
        with self.mutex:
            state = store.current()
            if state.get("status") not in ("failed", "interrupted", "needs_password"):
                raise Refused("already_started")
            waiting = {s["id"] for s in state["steps"] if s["status"] not in ("done", "warning")}
            if "admin" in waiting and not engine.read_secrets().get("admin_password"):
                password = data.get("admin_password")
                if rules.password_error(password):
                    raise Refused("password_needed")
                values = {"admin_password": password}
                if self.two_factor:
                    values.update(totp_secret=self.two_factor["secret"], recovery_codes=self.two_factor["codes"])
                engine.write_secrets(values)
            state.update(status="starting", started_at=time.time(), error=None)
            store.save(state)
            launch_engine()
        return {"ok": True}

    def op_restart(self, _data) -> dict:
        """Hiçbir kalıcı veri oluşmadan kalan denemeyi siler ve seçimlere döner."""
        with self.mutex:
            state = store.current()
            if state.get("status") not in ("failed", "interrupted", "needs_password") or state.get("job") != "install":
                raise Refused("already_started")
            if facts.existing()["data"]:
                raise Refused("has_data")
            # Konteyner hiç açılmadı: dosyada yalnız kullanılmamış rastgele anahtarlar var.
            paths.ENV_FILE.unlink(missing_ok=True)
            store.save_draft(state["config"])
            paths.STATE_FILE.unlink(missing_ok=True)
            engine.drop_secrets()
        return {"ok": True}

    def op_job(self, data) -> dict:
        """Kurulu panelde güncelleme veya onarım. Veriye dokunan kısım mevcut betiklerdedir."""
        job = data.get("job")
        if job not in ("update", "repair"):
            raise Refused("unknown_operation")
        with self.mutex:
            if self.mode() != "existing" or not facts.existing()["env"]:
                raise Refused("already_started")
            env = facts.env_values()
            pending = env.get("PANEL_DOMAIN_PENDING") == "1"
            config = rules.normalize({
                "panel_name": env.get("PANEL_DISPLAY_NAME"), "container_name": env.get("PANEL_CONTAINER_NAME"),
                "shell_user": env.get("PANEL_SHELL_USER"), "public_ip": env.get("SERVER_PUBLIC_IP"),
                "domain": "" if pending else env.get("PANEL_HOSTNAME", "").partition(".")[2], "admin_email": env.get("PANEL_OWNER_EMAIL"),
            })
            store.save(store.new(job, config, facts.version()))
            launch_engine()
        return {"ok": True}

    def op_finish(self, _data) -> dict:
        """Oturumu ve başlangıç yetkisini siler, servisi kapatır. Süren kurulum varsa kapanmaz."""
        with self.mutex:
            if store.current().get("status") in ("starting", "running"):
                raise Refused("still_running")
            self.sessions.close()
        threading.Timer(1.5, self.closing.set).start()
        return {"ok": True}

    # --- ömür ---

    def should_close(self) -> bool:
        if self.closing.is_set():
            return True
        now = time.time()
        if store.current().get("status") in ("starting", "running"):
            self.last_use = now
            return False
        if self.done_seen and now - max(self.done_seen, self.last_use) > CLOSE_AFTER_DONE:
            return True
        return now - self.last_use > IDLE_EXIT


def clean(config) -> dict:
    return {key: value for key, value in config.items() if key in rules.DEFAULTS} if isinstance(config, dict) else {}


def as_int(value, default: int) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else default


def valid_token(token: str) -> bool:
    return 20 <= len(token) <= 200 and all(ch.isalnum() or ch in "_-" for ch in token) and token.isascii()


def read_log(offset: int):
    try:
        with paths.LOG_FILE.open("rb") as handle:
            handle.seek(offset)
            data = handle.read(48 * 1024)
    except OSError:
        return "", 0
    # Türkçe harfin ortasında kesilmesin: son tam satıra kadar gönderilir.
    end = data.rfind(b"\n") + 1 or len(data)
    return data[:end].decode("utf-8", "replace"), offset + end


def public_state(state: dict) -> dict:
    keys = ("job", "status", "version", "current", "activity", "error", "steps", "started_at", "created_at", "finished_at", "services",
            "result", "revision", "two_factor", "config")
    return {key: state.get(key) for key in keys} if state else {"status": "none"}


def launch_engine() -> None:
    """Motor kendi systemd biriminde çalışır: web servisi, tarayıcı veya SSH kapanınca durmaz."""
    command = [sys.executable, "-I", str(paths.INSTALLER / "run.py"), "engine"]
    if os.path.isdir("/run/systemd/system") and shutil.which("systemd-run"):
        done = subprocess.run(
            ["systemd-run", f"--unit={paths.ENGINE_UNIT}", "--collect", "--quiet", "--property=EnvironmentFile=-/etc/environment",
             "--setenv=HOME=/root", "--setenv=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", *command],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
        if done.returncode:
            raise Refused("engine_start", detail=done.stdout.decode("utf-8", "replace")[:300])
        return
    subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


# --- süreçler ---

def serve(port: int) -> int:
    """Dinleyen soketi açar, web sürecini yetkisiz başlatır, sonra yalnız yardımcı olarak çalışır."""
    from .web import web_process

    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", port))
    listener.listen(32)
    ours, theirs = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
    child = os.fork()
    if child == 0:
        status = 1
        try:
            ours.close()
            web_process(listener, theirs, paths.INSTALLER)
            status = 0
        except BaseException as err:  # noqa: BLE001
            print(f"web süreci: {type(err).__name__}: {err}", file=sys.stderr, flush=True)
        finally:
            os._exit(status)
    listener.close()
    theirs.close()

    helper = Helper(port)
    paths.private_dir(paths.RUN_DIR)
    paths.CONTROL_SOCKET.unlink(missing_ok=True)
    control = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old_mask = os.umask(0o177)
    control.bind(str(paths.CONTROL_SOCKET))
    os.umask(old_mask)
    control.listen(4)
    signal.signal(signal.SIGTERM, lambda *_: helper.closing.set())
    threading.Thread(target=accept_web, args=(helper, ours), daemon=True).start()
    threading.Thread(target=accept_control, args=(helper, control), daemon=True).start()
    try:
        while not helper.should_close():
            helper.closing.wait(1)
            if os.waitpid(child, os.WNOHANG)[0]:
                child = 0
                print("web süreci beklenmedik biçimde kapandı", file=sys.stderr, flush=True)
                return 1
    finally:
        helper.sessions.close()
        paths.CONTROL_SOCKET.unlink(missing_ok=True)
        if child:
            os.kill(child, signal.SIGKILL)
            os.waitpid(child, 0)
        if store.current().get("status") == "done":
            engine.drop_secrets()
    return 0


def accept_web(helper: Helper, channel: socket.socket) -> None:
    """Web süreci her istek için yeni bir kanal ucu gönderir; başka kimse bu sokete erişemez."""
    slots = threading.BoundedSemaphore(24)
    while True:
        try:
            data, fds, _, _ = socket.recv_fds(channel, 1, 1)
        except OSError:
            return
        if not data:
            return
        for fd in fds:
            slots.acquire()
            threading.Thread(target=answer, args=(helper, socket.socket(fileno=fd), slots), daemon=True).start()


def answer(helper: Helper, conn: socket.socket, slots) -> None:
    try:
        with conn:
            conn.settimeout(60)
            send_json(conn, helper.handle(recv_json(conn)))
    except (OSError, ValueError):
        pass
    finally:
        slots.release()


def accept_control(helper: Helper, control: socket.socket) -> None:
    """Yalnız root'un açabildiği yerel soket: terminal yeni giriş kodunu ve durumu buradan alır."""
    while True:
        conn, _ = control.accept()
        try:
            with conn:
                conn.settimeout(5)
                request = recv_json(conn)
                if request.get("op") == "code":
                    with helper.mutex:
                        send_json(conn, {"code": helper.sessions.new_code(), "port": helper.port})
                    helper.last_use = time.time()
                elif request.get("op") == "close":
                    send_json(conn, {"ok": True})
                    helper.closing.set()
                else:
                    send_json(conn, {"port": helper.port})
        except (OSError, ValueError):
            pass


def ask_control(op: str) -> dict:
    """Çalışan servise terminalden sorar; servis yoksa boş sözlük."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            conn.settimeout(5)
            conn.connect(str(paths.CONTROL_SOCKET))
            send_json(conn, {"op": op})
            return recv_json(conn)
    except (OSError, ValueError):
        return {}
