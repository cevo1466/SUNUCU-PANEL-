#!/usr/bin/env python3
"""Güncelleme sürerken bütün servisleri dışarıdan, sürekli ve YAZARAK yoklar.

Kullanım: service-probe.py <ip> <ayar.json> <dur dosyası> <sonuç.json>

Her servis kendi iş parçacığında döner. Başarısız ya da zaman aşımına uğrayan her
deneme hata nedeniyle kaydedilir; kesinti, ilk hatalı denemenin başından sonraki
ilk başarılı denemenin sonuna kadar geçen süredir. Sunucunun "yazdım" dediği her
kayıt listelenir; test sonunda hepsi aranır.
"""
import base64, collections, ftplib, hashlib, http.client, imaplib, io, json, os, poplib, re, smtplib, socket, ssl, struct, sys, threading, time

IP, CONFIG, STOP, OUT = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3], sys.argv[4]
TIMEOUT, PASSWORD = 5, CONFIG["password"]
PHP_HOST = CONFIG.get("php_host", "php.test")
FTP_USER = CONFIG.get("ftp_user", "probeftp")
SKIP = set(CONFIG.get("skip", []))
TLS = ssl.create_default_context(); TLS.check_hostname = False; TLS.verify_mode = ssl.CERT_NONE
stats, written, lock = {}, collections.defaultdict(list), threading.Lock()


def http_get(host, path="/", tls=False, expect=None):
    connection = http.client.HTTPConnection(IP, timeout=TIMEOUT)
    try:
        if tls: connection.sock = TLS.wrap_socket(socket.create_connection((IP, 443), TIMEOUT), server_hostname=host)
        connection.request("GET", path, headers={"Host": host, "Connection": "close"})
        response = connection.getresponse(); body = response.read().decode("utf-8", "replace")
        if response.status != 200: raise RuntimeError(f"HTTP {response.status}")
        if expect and expect not in body: raise RuntimeError(f"beklenmeyen içerik: {body[:80]!r}")
        return body
    finally:
        connection.close()


def write_row(kind, path):
    number = f"{kind}-{time.time_ns()}"
    http_get(PHP_HOST, f"/{path}?kayit={number}", expect=f"yazildi {number}")
    written[kind].append(number)


def dns():
    packet = struct.pack(">HHHHHH", 7, 0, 1, 0, 0, 0) + b"".join(bytes([len(p)]) + p.encode() for p in ("statik", "test")) + b"\0\0\1\0\1"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(TIMEOUT); sock.sendto(packet, (IP, 53)); answer = sock.recv(512)
    if answer[3] & 15 or struct.unpack(">H", answer[6:8])[0] < 1: raise RuntimeError("DNS yanıtı boş")


def smtp():
    number = f"posta-{time.time_ns()}"
    with smtplib.SMTP(IP, 587, timeout=TIMEOUT) as server:
        server.starttls(context=TLS); server.login("ali@posta.test", PASSWORD)
        server.sendmail("ali@posta.test", ["veli@posta.test"], f"From: ali@posta.test\r\nTo: veli@posta.test\r\nMessage-ID: <{number}@ci.test>\r\nSubject: {number}\r\n\r\nicerik\r\n")
    written["posta"].append(number)


def imap():
    server = imaplib.IMAP4_SSL(IP, 993, ssl_context=TLS, timeout=TIMEOUT)
    try: server.login("veli@posta.test", PASSWORD); server.select("INBOX", readonly=True)
    finally: server.shutdown()


def pop3():
    server = poplib.POP3_SSL(IP, 995, timeout=TIMEOUT, context=TLS)
    try: server.user("veli@posta.test"); server.pass_(PASSWORD); server.stat()
    finally: server.close()


def ftp():
    number = f"ftp-{time.time_ns()}"
    with ftplib.FTP(timeout=TIMEOUT) as server:
        server.connect(IP, 21); server.login(FTP_USER, PASSWORD)
        server.storbinary(f"STOR public/yuklenen/{number}", io.BytesIO(number.encode()))
    written["ftp"].append(number)


def panel_login():
    http_get("panel.invalid", "/login")


def panel_api():
    http_get("panel.invalid", "/api/branding")


def loop(name, action, period):
    fails, down_since, longest, total_down, outages, count, errors = 0, None, 0.0, 0.0, 0, 0, collections.Counter()
    while not os.path.exists(STOP):
        begin = time.time(); count += 1
        try:
            action()
            if down_since is not None:
                dur = time.time() - down_since
                longest = max(longest, dur); total_down += dur; down_since = None
        except Exception as error:  # noqa: BLE001 — her hata türü ölçümün kendisidir
            fails += 1; errors[f"{type(error).__name__}: {str(error)[:90]}"] += 1
            if down_since is None:
                down_since = begin; outages += 1
        time.sleep(max(0, period - (time.time() - begin)))
    if down_since is not None:
        dur = time.time() - down_since
        longest = max(longest, dur); total_down += dur
    with lock:
        stats[name] = {
            "requests": count, "failed": fails, "outage_count": outages,
            "outage": round(longest, 1), "total_outage": round(total_down, 1),
            "errors": dict(errors.most_common(5)),
        }


def websocket():
    """Tek bağlantı baştan sona açık kalır; saniyede iki ileti gidip gelir. Koparsa yeniden kurar ve sayar."""
    drops, messages, down_since, longest, total_down, outages, errors, sock = 0, 0, None, 0.0, 0.0, 0, collections.Counter(), None
    while not os.path.exists(STOP):
        begin = time.time()
        try:
            if sock is None:
                sock = socket.create_connection((IP, 80), TIMEOUT); sock.settimeout(TIMEOUT)
                key = base64.b64encode(os.urandom(16)).decode()
                sock.sendall(f"GET / HTTP/1.1\r\nHost: ws.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n".encode())
                head = b""
                while b"\r\n\r\n" not in head:
                    part = sock.recv(1024)
                    if not part: raise RuntimeError("el sıkışma kesildi")
                    head += part
                if b" 101 " not in head.split(b"\r\n")[0]: raise RuntimeError(head.split(b"\r\n")[0].decode())
            text = str(time.time_ns())[-10:].encode(); mask = os.urandom(4)
            sock.sendall(b"\x81" + bytes([0x80 | len(text)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(text)))
            got = b""
            while len(got) < 2 + len(text):
                part = sock.recv(64)
                if not part: raise RuntimeError("bağlantı kapandı")
                got += part
            if got[2:] != text: raise RuntimeError("yankı farklı")
            messages += 1
            if down_since is not None:
                dur = time.time() - down_since
                longest = max(longest, dur); total_down += dur; down_since = None
        except Exception as error:  # noqa: BLE001
            drops += 1; errors[f"{type(error).__name__}: {str(error)[:90]}"] += 1
            if down_since is None:
                down_since = begin; outages += 1
            if sock is not None: sock.close(); sock = None
        time.sleep(0.5)
    if down_since is not None:
        dur = time.time() - down_since
        longest = max(longest, dur); total_down += dur
    with lock:
        stats["websocket"] = {
            "requests": messages + drops, "failed": drops, "outage_count": outages,
            "outage": round(longest, 1), "total_outage": round(total_down, 1),
            "errors": dict(errors.most_common(5)),
        }


PROBES = {
    "statik": (lambda: http_get("duz.test", expect="statik-site"), 0.25),
    "https": (lambda: http_get("statik.test", tls=True, expect="statik-site"), 0.25),
    "php": (lambda: http_get(PHP_HOST, "/index.php", expect=CONFIG.get("php_expect", "php-site")), 0.25),
    "mariadb": (lambda: write_row("mariadb", "mariadb.php"), 0.5),
    "postgresql": (lambda: write_row("postgresql", "postgresql.php"), 0.5),
    "vekil": (lambda: http_get("ws.test", expect="vekil-site"), 0.25),
    "dns": (dns, 0.25), "smtp": (smtp, 1), "imap": (imap, 1), "pop3": (pop3, 1), "ftp": (ftp, 1),
    "webmail": (lambda: http_get("webmail.posta.test", "/webmail"), 0.5),
    "panel": (panel_login, 0.5), "panel-api": (panel_api, 0.25),
}
if CONFIG.get("wordpress"): PROBES["wordpress"] = (lambda: http_get("wp.test", expect="wp-"), 0.5)
threads = [threading.Thread(target=loop, args=(name, action, period)) for name, (action, period) in PROBES.items() if name not in SKIP]
if "websocket" not in SKIP:
    threads.append(threading.Thread(target=websocket))
for thread in threads: thread.start()
for thread in threads: thread.join()
json.dump({"services": stats, "written": written}, open(OUT, "w"), ensure_ascii=False, indent=1)
