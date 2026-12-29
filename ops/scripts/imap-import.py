#!/usr/bin/env python3
"""ops/scripts/imap-import.py check | start | status <iş> | stop <iş> | forget <iş>

Başka bir sunucudaki posta kutusunu IMAP ile buraya kopyalar. Kaynak yalnız okunur
(EXAMINE, BODY.PEEK): orada hiçbir ileti silinmez, okundu işareti bile değişmez.

Her aktarılan iletinin kaynağı (klasör, UIDVALIDITY, UID) kaydedilir. Yarıda kalan iş
kaldığı yerden sürer, sonradan çalıştırılınca yalnız yeni iletiler gelir. Parola diske
ve günlüğe yazılmaz; sürdürmek için yeniden verilir.

  check   stdin: {"host", "port", "security": "tls|starttls", "verify": true, "username", "password", "private": false}
  start   stdin: check + {"id", "account", "folders": [{"source", "target"}], "since": "YYYY-MM-DD"|null}
"""
import base64
import imaplib
import ipaddress
import json
import os
import re
import shlex
import shutil
import socket
import sqlite3
import ssl
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path

from ctl_lib import DOMAIN, Failure, Lock, main, read_json, write

STATE = Path("/var/lib/panel-state/mail-import")
LOCK = Lock(STATE / ".lock", "Taşıma listesi şu an değişiyor; yeniden deneyin.")
JOB = re.compile(r"^[0-9a-f]{24}$")
ACCOUNT = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}@[a-z0-9.-]{3,253}$")
MAX_JOBS = 3
MAX_MESSAGE = 200 * 1024 * 1024
KEEP_FLAGS = {"\\seen", "\\answered", "\\flagged", "\\draft"}
# Webmail'in tanıdığı adlar (lib/webmail-mail.ts).
SPECIAL = {"\\sent": "Sent", "\\drafts": "Drafts", "\\trash": "Trash", "\\junk": "Junk", "\\archive": "Archive"}
NAMES = {"sent items": "Sent", "sent messages": "Sent", "sent mail": "Sent", "gönderilmiş öğeler": "Sent", "gönderilen": "Sent", "gönderilenler": "Sent", "sent": "Sent",
         "drafts": "Drafts", "taslaklar": "Drafts", "trash": "Trash", "deleted items": "Trash", "deleted messages": "Trash", "silinmiş öğeler": "Trash", "çöp kutusu": "Trash",
         "junk": "Junk", "spam": "Junk", "junk e-mail": "Junk", "bulk mail": "Junk", "önemsiz e-posta": "Junk", "istenmeyen": "Junk", "archive": "Archive", "arşiv": "Archive"}
imaplib._MAXLINE = 20_000_000


# --- IMAP klasör adları (RFC 3501 5.1.3) ---

def utf7_encode(text: str) -> str:
    out, run = [], []

    def flush() -> None:
        if run:
            out.append("&" + base64.b64encode("".join(run).encode("utf-16-be")).decode().rstrip("=").replace("/", ",") + "-")
            run.clear()
    for char in text:
        if 0x20 <= ord(char) <= 0x7E:
            flush()
            out.append("&-" if char == "&" else char)
        else:
            run.append(char)
    flush()
    return "".join(out)


def utf7_decode(text: str) -> str:
    def one(match) -> str:
        if not match[1]:
            return "&"
        raw = match[1].replace(",", "/")
        return base64.b64decode(raw + "=" * (-len(raw) % 4)).decode("utf-16-be")
    try:
        return re.sub(r"&([^-]*)-", one, text)
    except ValueError:
        return text


def quoted(name: str) -> str:
    return '"' + utf7_encode(name).replace("\\", "\\\\").replace('"', '\\"') + '"'


# --- bağlantı ---

def public_addresses(host: str, port: int, private: bool) -> list:
    try:
        found = list(dict.fromkeys(item[4][0] for item in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)))
    except OSError:
        raise Failure(f"{host} adı çözülemedi.") from None
    allowed = [address for address in found if private or ipaddress.ip_address(address.split("%")[0]).is_global]
    if not allowed:
        raise Failure("Bu ad bir iç ağ adresine çözülüyor; yalnız internetteki posta sunucularına bağlanılır.")
    return allowed


class Source(imaplib.IMAP4):
    """Denetlenen IP'ye bağlanır: ad ikinci kez çözülmez, iç ağa yönlendirilemez."""

    def __init__(self, conf: dict):
        self.conf = conf
        self.context = ssl.create_default_context() if conf["verify"] else ssl._create_unverified_context()
        super().__init__(conf["host"], conf["port"], timeout=60)

    def _create_socket(self, timeout):
        error = None
        for address in public_addresses(self.conf["host"], self.conf["port"], self.conf["private"]):
            try:
                plain = socket.create_connection((address, self.conf["port"]), timeout=timeout or 60)
                return self.context.wrap_socket(plain, server_hostname=self.conf["host"]) if self.conf["security"] == "tls" else plain
            except OSError as caught:
                error = caught
        raise error


def clean(data: dict) -> dict:
    host, port = str(data.get("host", "")).strip().lower(), data.get("port")
    try:
        ipaddress.ip_address(host)
        valid = True
    except ValueError:
        valid = bool(DOMAIN.match(host)) or (data.get("private") is True and bool(re.match(r"^[a-z0-9-]{1,63}$", host)))
    if not valid:
        raise Failure("Posta sunucusunun adını yazın (ör. imap.saglayici.com).")
    if type(port) is not int or not 1 <= port <= 65535 or data.get("security") not in ("tls", "starttls"):
        raise Failure("Bağlantı ayarı geçersiz. Şifresiz IMAP desteklenmez.")
    user, password = data.get("username"), data.get("password")
    if not isinstance(user, str) or not isinstance(password, str) or not user or not password or re.search(r"[\r\n\0]", user + password):
        raise Failure("Kullanıcı adı ve parola gerekli.")
    return {"host": host, "port": port, "security": data["security"], "verify": data.get("verify") is not False, "private": data.get("private") is True,
            "username": user, "password": password}


def connect(conf: dict) -> Source:
    try:
        server = Source(conf)
        if conf["security"] == "starttls":
            if "STARTTLS" not in server.capabilities:
                raise Failure("Sunucu bu portta TLS sunmuyor. 993 numaralı portu deneyin.")
            server.starttls(server.context)
    except ssl.SSLCertVerificationError as error:
        raise Failure(f"Kaynak sunucunun sertifikası doğrulanamadı: {error.verify_message}. Sunucuya güveniyorsanız sertifika denetimini kapatabilirsiniz.") from None
    except (OSError, imaplib.IMAP4.error) as error:
        raise Failure(f"Kaynak sunucuya bağlanılamadı: {str(error)[:200]}") from None
    try:
        # PLAIN, ASCII dışındaki parolayı da taşır; LOGIN komutu taşıyamaz.
        if "AUTH=PLAIN" in server.capabilities:
            server.authenticate("PLAIN", lambda _: f"\0{conf['username']}\0{conf['password']}".encode())
        else:
            server.login(conf["username"], conf["password"])
    except (imaplib.IMAP4.error, UnicodeEncodeError) as error:
        text = str(error).replace(conf["password"], "***")
        hint = " Bu sağlayıcı uygulama parolası isteyebilir." if re.search(r"application|app.?password|WEBALERT|basic", text, re.I) or "gmail" in conf["host"] else ""
        raise Failure(f"Kaynak sunucu girişi kabul etmedi.{hint}") from None
    return server


LIST = re.compile(rb'^\((?P<flags>[^)]*)\) (?:"(?P<sep>(?:\\.|[^"])*)"|NIL) (?P<name>.*)$', re.S)


def folders(server) -> list:
    ok, rows = server.list()
    if ok != "OK":
        raise Failure("Klasör listesi alınamadı.")
    found = []
    for row in rows:
        literal = isinstance(row, tuple)
        match = LIST.match(row[0].rsplit(b"{", 1)[0] + b"-" if literal else row or b"")
        if not match:
            continue
        raw = (row[1] if literal else match["name"].strip()).decode("latin-1")
        if not literal and raw.startswith('"'):
            raw = re.sub(r"\\(.)", r"\1", raw[1:-1])
        flags = match["flags"].decode("latin-1").lower().split()
        if "\\noselect" in flags or "\\nonexistent" in flags:
            continue
        separator = re.sub(r"\\(.)", r"\1", (match["sep"] or b"/").decode("latin-1"))
        found.append({"raw": raw, "name": utf7_decode(raw), "separator": separator, "flags": flags})
    return found


def target_of(item: dict) -> str:
    """Kaynaktaki klasörün buradaki adı."""
    name = item["name"]
    if name.upper() == "INBOX":
        return "INBOX"
    for flag, local in SPECIAL.items():
        if flag in item["flags"]:
            return local
    parts = [part.strip() for part in name.split(item["separator"])] if item["separator"] else [name]
    # Dovecot/cPanel "INBOX.Klasör", Gmail "[Gmail]/Klasör" yazar.
    if len(parts) > 1 and (parts[0].upper() == "INBOX" or re.match(r"^\[(gmail|google mail)\]$", parts[0], re.I)):
        parts = parts[1:]
    if len(parts) == 1 and parts[0].lower().replace("i̇", "i") in NAMES:
        return NAMES[parts[0].lower().replace("i̇", "i")]
    return "/".join(re.sub(r"[/%*\\\x00-\x1f]", "_", part).lstrip(".") or "_" for part in parts)


def check(_) -> dict:
    server = connect(clean(json.loads(sys.stdin.read(20_000))))
    try:
        result = []
        for item in folders(server):
            ok, rows = server.status('"' + item["raw"].replace("\\", "\\\\").replace('"', '\\"') + '"', "(MESSAGES)")
            count = re.search(rb"MESSAGES (\d+)", rows[0] or b"") if ok == "OK" else None
            # Gmail'in "Tüm Postalar"ı öteki klasörlerin toplamıdır; alınırsa her ileti iki kez gelir.
            skip = any(flag in item["flags"] for flag in ("\\all", "\\flagged", "\\important"))
            result.append({"source": item["name"], "target": target_of(item), "messages": int(count[1]) if count else 0, "selected": not skip})
        return {"folders": result, "total": sum(item["messages"] for item in result if item["selected"])}
    finally:
        server.shutdown()


# --- iş ---

def job_dir(value) -> Path:
    if not isinstance(value, str) or not JOB.match(value):
        raise Failure("Geçersiz taşıma numarası.")
    return STATE / value


def running(folder: Path) -> bool:
    return Lock(folder / ".lock", "").held() if folder.exists() else False


def status(args) -> dict:
    folder = job_dir(args[0] if args else "")
    found = read_json(folder / "state.json", None)
    if not found:
        return {"state": "unknown"}
    if found["state"] == "running" and not running(folder):
        found.update(state="failed", error="İş yarıda kesildi (sunucu yeniden başlamış olabilir). Parolayı girip sürdürebilirsiniz.")
    return found


def start(_) -> dict:
    data = json.loads(sys.stdin.read(1_000_000))
    conf, folder = clean(data), job_dir(data.get("id"))
    if not ACCOUNT.match(str(data.get("account"))):
        raise Failure("Geçersiz posta hesabı.")
    pairs = data.get("folders")
    if not isinstance(pairs, list) or not 1 <= len(pairs) <= 500 or any(not isinstance(item.get("source"), str) or not isinstance(item.get("target"), str) for item in pairs):
        raise Failure("Taşınacak klasörleri seçin.")
    if data.get("since") is not None and not re.match(r"^\d{4}-\d{2}-\d{2}$", str(data["since"])):
        raise Failure("Tarih geçersiz.")
    if running(folder):
        raise Failure("Bu taşıma zaten sürüyor.")
    if sum(running(path) for path in STATE.glob("*") if path.is_dir()) >= MAX_JOBS:
        raise Failure(f"Aynı anda en çok {MAX_JOBS} kutu taşınır. Biri bitince yeniden deneyin.")
    connect(conf).shutdown()
    folder.mkdir(mode=0o700, exist_ok=True)
    (folder / "stop").unlink(missing_ok=True)
    write(folder / "state.json", json.dumps({"state": "running", "started_at": time.time(), "phase": "Klasörler okunuyor", "copied": 0, "skipped": 0, "failed": 0, "total": 0, "folders": []}), 0o600)
    log = open(folder / "error.log", "w")
    child = subprocess.Popen([sys.executable, os.path.abspath(__file__), "run", folder.name], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=log, start_new_session=True)
    child.stdin.write(json.dumps({**conf, "account": data["account"], "folders": [{"source": item["source"], "target": item["target"]} for item in pairs], "since": data.get("since")}).encode())
    child.stdin.close()
    time.sleep(0.5)
    return status([folder.name])


class Stopped(Exception):
    pass


class Copier:
    def __init__(self, folder: Path, data: dict):
        self.folder, self.data, self.at = folder, data, 0.0
        self.db = sqlite3.connect(folder / "done.sqlite")
        self.db.execute("CREATE TABLE IF NOT EXISTS done (source TEXT, validity TEXT, uid INTEGER, target TEXT, key TEXT, PRIMARY KEY (source, validity, uid))")
        self.state = {**read_json(folder / "state.json", {}), "folders": [{**item, "total": 0, "done": 0} for item in data["folders"]]}
        self.source = self.local = None

    def save(self, force: bool = False, **values) -> None:
        self.state.update(values)
        if force or time.monotonic() - self.at > 1:
            self.at = time.monotonic()
            write(self.folder / "state.json", json.dumps(self.state), 0o600)

    def open(self) -> None:
        self.close()
        self.source = connect(self.data)
        # Parola gerekmez: kota ve klasör kuralları Dovecot'un kendisinde işler.
        self.local = imaplib.IMAP4_stream(f"/usr/libexec/dovecot/imap -u {shlex.quote(self.data['account'])}")

    def close(self) -> None:
        for server in (self.source, self.local):
            try:
                if server:
                    server.shutdown()
            except (OSError, imaplib.IMAP4.error):
                pass

    @staticmethod
    def rows(answer) -> list:
        """[(başlık metni, veri)]: imaplib'in parçalı FETCH yanıtı."""
        out = []
        for item in answer:
            if isinstance(item, tuple):
                out.append([item[0], item[1]])
            elif isinstance(item, bytes) and out:
                out[-1][0] += b" " + item  # Bazı sunucular bayrakları gövdeden sonra yazar.
        return out

    @staticmethod
    def key(meta: bytes, header: bytes) -> str:
        found = re.search(rb"(?im)^message-id:\s*(<[^>]+>|\S+)", header.replace(b"\r\n ", b" ").replace(b"\r\n\t", b" "))
        if found:
            return found[1].decode("latin-1")
        size, date = re.search(rb"RFC822\.SIZE (\d+)", meta), re.search(rb'INTERNALDATE "([^"]+)"', meta)
        return f"{size and size[1].decode()}|{date and date[1].decode().strip()}"

    def here(self, target: str) -> Counter:
        """Hedefte olup kaydı bizde olmayan iletiler: kayıttan önce kesilen kopya iki kez yazılmaz."""
        found = Counter()
        self.local.create(quoted(target))
        self.local.subscribe(quoted(target))
        ok, rows = self.local.select(quoted(target))
        if ok != "OK":
            raise Failure(f"{target} klasörü açılamadı.")
        if int(rows[0] or 0):
            _, answer = self.local.fetch("1:*", "(RFC822.SIZE INTERNALDATE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])")
            found.update(self.key(meta, header) for meta, header in self.rows(answer))
        for (key,) in self.db.execute("SELECT key FROM done WHERE target = ?", (target,)):
            found[key] -= 1
        return found

    def folder_copy(self, index: int, raw: str) -> None:
        item, server = self.state["folders"][index], self.source
        ok, rows = server.select('"' + raw.replace("\\", "\\\\").replace('"', '\\"') + '"', readonly=True)
        if ok != "OK":
            raise Failure(f"Kaynakta {item['source']} açılamadı.")
        validity = (server.response("UIDVALIDITY")[1][0] or b"0").decode()
        since = self.data.get("since")
        ok, rows = server.uid("SEARCH", *(["SINCE", time.strftime("%d-%b-%Y", time.strptime(since, "%Y-%m-%d"))] if since else ["ALL"]))
        uids = [int(value) for value in (rows[0] or b"").split()]
        done = {uid for (uid,) in self.db.execute("SELECT uid FROM done WHERE source = ? AND validity = ?", (item["source"], validity))}
        item.update(total=len(uids), done=len(done & set(uids)))
        self.state["total"] = sum(entry["total"] for entry in self.state["folders"])
        wanted, present = [uid for uid in uids if uid not in done], self.here(item["target"])
        self.save(True, phase=item["source"])
        for start_at in range(0, len(wanted), 100):
            _, answer = server.uid("FETCH", ",".join(map(str, wanted[start_at:start_at + 100])), "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])")
            for meta, header in self.rows(answer):
                if (self.folder / "stop").exists():
                    raise Stopped
                uid, size = int(re.search(rb"UID (\d+)", meta)[1]), int(re.search(rb"RFC822\.SIZE (\d+)", meta)[1])
                key = self.key(meta, header)
                if present[key] > 0:
                    present[key] -= 1
                    self.state["skipped"] += 1
                elif not self.message(uid, meta, size, item["target"]):
                    self.state["failed"] += 1
                    continue
                else:
                    self.state["copied"] += 1
                with self.db:
                    self.db.execute("INSERT OR REPLACE INTO done VALUES (?, ?, ?, ?, ?)", (item["source"], validity, uid, item["target"], key))
                item["done"] += 1
                self.save()

    def message(self, uid: int, meta: bytes, size: int, target: str) -> bool:
        if size > MAX_MESSAGE:
            return False
        _, answer = self.source.uid("FETCH", str(uid), "(BODY.PEEK[])")
        rows = self.rows(answer)
        if not rows:
            return False
        flags = [flag for flag in re.search(rb"FLAGS \(([^)]*)\)", meta)[1].decode("latin-1").split() if flag.lower() in KEEP_FLAGS or re.match(r"^[$A-Za-z][\w$-]{0,40}$", flag)]
        date = re.search(rb'INTERNALDATE "([^"]+)"', meta)
        ok, reply = self.local.append(quoted(target), f"({' '.join(flags)})", f'"{date[1].decode()}"' if date else None, rows[0][1])
        if ok == "OK":
            return True
        text = b" ".join(part for part in reply if part).decode("latin-1")
        if "OVERQUOTA" in text or "quota" in text.lower():
            raise Failure("Hedef kutunun kotası doldu. Kotayı büyütüp işi sürdürün; kalan yerden devam eder.")
        return False

    def work(self) -> None:
        self.open()
        names = {item["name"]: item["raw"] for item in folders(self.source)}
        index, retries = 0, 0
        while index < len(self.data["folders"]):
            source = self.data["folders"][index]["source"]
            if source not in names:
                raise Failure(f"Kaynakta {source} klasörü yok.")
            try:
                self.folder_copy(index, names[source])
                index, retries = index + 1, 0
            except (OSError, imaplib.IMAP4.abort) as error:
                retries += 1
                if retries > 5:
                    raise Failure(f"Bağlantı sürekli kopuyor: {str(error)[:150]}") from None
                self.save(True, phase=f"Bağlantı koptu, yeniden deneniyor ({retries}/5)")
                time.sleep(min(60, 3 * 2 ** retries))
                self.open()


def run_job(args) -> None:
    folder = job_dir(args[0] if args else "")
    data = json.loads(sys.stdin.buffer.read())
    with Lock(folder / ".lock", "Bu taşıma zaten sürüyor."):
        copier = Copier(folder, data)
        try:
            copier.work()
            copier.save(True, state="done", phase=None, error=None)
        except Stopped:
            copier.save(True, state="stopped", phase=None, error=None)
        except Failure as error:
            copier.save(True, state="failed", phase=None, error=str(error))
        except Exception as error:  # noqa: BLE001 - parola izde görünmesin diye iz yazılmaz
            copier.save(True, state="failed", phase=None, error=f"Beklenmeyen hata: {type(error).__name__}")
        finally:
            copier.close()
            copier.save(True, finished_at=time.time())


def stop(args) -> dict:
    folder = job_dir(args[0] if args else "")
    if folder.exists():
        (folder / "stop").touch()
    return {"ok": True}


def forget(args) -> dict:
    folder = job_dir(args[0] if args else "")
    if running(folder):
        raise Failure("Taşıma sürüyor; önce durdurun.")
    shutil.rmtree(folder, ignore_errors=True)
    return {"ok": True}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"check": check, "status": status, "run": run_job, "stop": stop}, {"start": start, "forget": forget}, LOCK))
