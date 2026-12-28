"""Yetkisiz web süreci: sayfayı sunar, isteği biçim olarak denetler, ayrıcalıklı yardımcıya iletir.

Dosyalar belleğe alındıktan sonra boş bir köke kilitlenir ve root yetkisi bırakılır.
Bu süreç ele geçirilse bile yalnız helper.py'deki işlem listesini, geçerli oturumla çağırabilir.
"""
import ctypes
import hashlib
import http.server
import json
import os
import re
import resource
import socket
import sys
import tempfile
import threading
from http import cookies

MAX_BODY = 32 * 1024
MAX_THREADS = 24
COOKIE = "sp_installer"
HOSTS = re.compile(r"(127\.0\.0\.1|localhost)(:\d{1,5})?")
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2"}
HEADERS = {
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; "
                               "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()", "Cache-Control": "no-store",
}
# Paketlerde kullanılmayan bir numara; bu kimliğe ait dosya veya başka süreç yoktur.
WEB_UID = 64861


def load_files(installer) -> dict:
    files = {}
    for folder, prefix in ((installer / "web", "/"), (installer / "i18n", "/i18n/")):
        for path in sorted(folder.rglob("*")):
            if path.is_file() and path.suffix in TYPES:
                files[prefix + str(path.relative_to(folder))] = (TYPES[path.suffix], path.read_bytes())
    files["/"] = files["/index.html"]
    return files


def drop_privileges() -> None:
    """Geri dönüşü olmayan yetki bırakma. root değilsek (test) yalnız sınırlar uygulanır."""
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    if os.geteuid() != 0:
        return
    empty = tempfile.mkdtemp(prefix="studio-panel-web-")
    os.chmod(empty, 0o555)
    os.chroot(empty)
    os.chdir("/")
    os.setgroups([])
    os.setresgid(WEB_UID, WEB_UID, WEB_UID)
    os.setresuid(WEB_UID, WEB_UID, WEB_UID)
    # PR_SET_NO_NEW_PRIVS: setuid dosyalarla bile yetki geri alınamaz.
    if ctypes.CDLL(None, use_errno=True).prctl(38, 1, 0, 0, 0):
        raise OSError("no_new_privs ayarlanamadı")
    if os.geteuid() == 0 or os.getegid() == 0:
        raise OSError("yetki bırakılamadı")


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version, sys_version = "studio-panel-installer", ""
    timeout = 40

    def log_message(self, *_args) -> None:
        """İstek satırı günlüğe yazılmaz."""

    def reply(self, status: int, body: bytes, kind: str, extra=()) -> None:
        self.send_response(status)
        for name, value in HEADERS.items():
            self.send_header(name, value)
        for name, value in extra:
            self.send_header(name, value)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def reply_json(self, status: int, data: dict, extra=()) -> None:
        self.reply(status, json.dumps(data, ensure_ascii=False).encode(), TYPES[".json"], extra)

    def local_host(self) -> bool:
        """DNS rebinding: istek yalnız bu iki adla gelebilir. Port tünelde farklı olabilir."""
        values = self.headers.get_all("Host") or []
        return len(values) == 1 and bool(HOSTS.fullmatch(values[0]))

    def do_GET(self) -> None:
        if not self.local_host():
            return self.reply_json(421, {"error": "host"})
        path = self.path.split("?", 1)[0]
        if path != self.path:
            # Sorguyla gelen değer geçmişe ve kayda düşer; bu servis sorgu kullanmaz.
            return self.reply_json(400, {"error": "query"})
        found = self.server.files.get(path)
        if not found:
            return self.reply_json(404, {"error": "not_found"})
        return self.reply(200, found[1], found[0])

    do_HEAD = do_GET

    def same_origin(self) -> bool:
        site = self.headers.get("Sec-Fetch-Site")
        return self.headers.get("Origin") == f"http://{self.headers.get('Host')}" and site in (None, "same-origin")

    def do_POST(self) -> None:
        # Reddedilen isteğin gövdesi okunmaz; bağlantı bu yüzden kapatılır.
        self.close_connection = True
        if not self.local_host():
            return self.reply_json(421, {"error": "host"})
        if not self.same_origin():
            return self.reply_json(403, {"error": "origin"})
        if self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json" or self.headers.get("Transfer-Encoding"):
            return self.reply_json(415, {"error": "type"})
        size = self.headers.get("Content-Length", "")
        if not size.isdigit() or int(size) > MAX_BODY:
            return self.reply_json(413, {"error": "size"})
        found = re.fullmatch(r"/api/([a-z_]{2,20})", self.path)
        if not found:
            return self.reply_json(404, {"error": "not_found"})
        try:
            data = json.loads(self.rfile.read(int(size)) or b"{}")
            jar = cookies.SimpleCookie(self.headers.get("Cookie", ""))
        except (ValueError, cookies.CookieError):
            return self.reply_json(400, {"error": "json"})
        self.close_connection = False
        try:
            answer = self.server.ask({"op": found[1], "data": data, "cookie": jar[COOKIE].value if COOKIE in jar else "",
                                      "csrf": self.headers.get("X-Installer-Token", "")})
        except (OSError, ValueError):
            return self.reply_json(503, {"error": "helper"})
        extra = []
        if found[1] == "login" and "cookie" in answer:
            # http://127.0.0.1 üzerinde Secure bayrağı bazı tarayıcılarda çerezi düşürür; trafik zaten SSH tünelindedir.
            extra = [("Set-Cookie", f"{COOKIE}={answer.pop('cookie')}; HttpOnly; SameSite=Strict; Path=/api/")]
        status = {"session": 401, "too_many": 429, "code_wrong": 403, "code_expired": 403, "internal": 500}.get(answer.get("error"), 200)
        return self.reply_json(status, answer, extra)


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, listener: socket.socket, files: dict, channel: socket.socket):
        super().__init__(listener.getsockname(), Handler, bind_and_activate=False)
        self.socket.close()
        self.socket = listener
        self.files = files
        self.channel = channel
        self.channel_lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(MAX_THREADS)

    def ask(self, message: dict) -> dict:
        """Her isteğe ayrı kanal: uzun bekleyen ilerleme sorgusu diğerlerini durdurmaz."""
        from .helper import recv_json, send_json

        ours, theirs = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
        with ours:
            with theirs, self.channel_lock:
                socket.send_fds(self.channel, [b"x"], [theirs.fileno()])
            ours.settimeout(90)
            send_json(ours, message)
            return recv_json(ours)

    def process_request(self, request, client_address) -> None:
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, _request, _client_address) -> None:
        """Yarıda kesilen bağlantı olağandır; günlük doldurmasın."""


def web_process(listener: socket.socket, channel: socket.socket, installer) -> None:
    files = load_files(installer)
    digest = hashlib.sha256(b"".join(body for _, body in files.values())).hexdigest()[:12]
    # Köke kilitlendikten sonra içe aktarma yapılamaz; gerekenler şimdiden yüklenir.
    import encodings.idna  # noqa: F401
    from . import helper  # noqa: F401

    server = Server(listener, files, channel)
    drop_privileges()
    print(f"arayüz hazır ({digest})", file=sys.stderr, flush=True)
    server.serve_forever()
