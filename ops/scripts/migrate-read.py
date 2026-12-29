#!/usr/bin/env python3
"""ops/scripts/migrate-read.py unpack|analyze|files|mail ...   (panel kullanıcısıyla çalışır, root gerekmez)

Başka panelden alınmış yedeği okur. Kaynak dosyaya hiç yazmaz.

  unpack  <çalışma> <en çok bayt> <arşiv>...   Arşivleri <çalışma>/icerik altına güvenli açar.
  analyze <çalışma> [ayar JSON'u]              Biçimi tanır, <çalışma>/plan.json yazar (içinde parola özeti vardır, 0600).
  files   <çalışma> <sıra>                     Sitenin dosyalarını yeni yerleşimiyle tar olarak stdout'a yazar.
                                               Aynı anda özetleri <çalışma>/ozet-<sıra>.jsonl dosyasına bırakır.
  sql     <çalışma> <sıra> <çıktı>             Dökümü açar; veritabanı seçen satırları ve MariaDB'de olmayan karşılaştırma adlarını ayıklar.
  mail    <çalışma> <sıra> <site kökü> [adres] Posta kutularını kopyalar; daha önce taşınan ileti ikinci kez yazılmaz.

Desteklenen biçimler ve hangi belgeye dayandığı: docs/MIGRATION_CENTER.md
"""
import gzip
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import time
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path

NAME = re.compile(r"^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$")
LOCAL = re.compile(r"^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$")
SHA512 = re.compile(r"^\$6\$[A-Za-z0-9./]{1,16}\$[A-Za-z0-9./]{86}$")
MYSQL_HASH = re.compile(r"^\*[0-9A-F]{40}$")
NESTED = re.compile(r"\.(tar|tgz|tar\.gz|tar\.bz2|tar\.xz|tar\.zst|tzst)$", re.I)
MAX_FILES = 4_000_000
# Kaynak panelin kendi klasörleri; site içeriği değildir.
HOME_SKIP = {"mail", "etc", "ssl", "logs", "tmp", "public_ftp", "access-logs", "www", "imap", "Maildir", "backups", "domains", "stats", "perl5", ".cpanel", ".trash", ".cagefs", ".cl.selector",
             ".softaculous", ".autorespond", ".spamassassin", ".razor", ".htpasswds", ".lastlogin", ".cphorde", ".sitepad", ".cache", ".bash_history", ".php", ".shadow"}


class Problem(Exception):
    pass


def show(value) -> str:
    """Ekranda ve veritabanında güvenle duracak metin."""
    return str(value).encode("utf-8", "replace").decode("utf-8", "replace").replace("\0", "")


def say(**event) -> None:
    print(json.dumps(event), flush=True)


# --- Açma ------------------------------------------------------------------------------------------------

def clean(name: str):
    parts = [part for part in name.replace("\\", "/").split("/") if part not in ("", ".")]
    if name.startswith("/") or ".." in parts or "\0" in name or any(len(part.encode("utf-8", "surrogateescape")) > 255 for part in parts):
        return None
    return parts


class Unpacker:
    def __init__(self, work: Path, limit: int):
        self.base, self.limit = work / "icerik", limit
        self.bytes = self.files = self.refused = 0
        self.links: list = []
        self.examples: list = []
        self.told = time.monotonic()

    def refuse(self, name: str, why: str) -> None:
        self.refused += 1
        if len(self.examples) < 20:
            self.examples.append(f"{show(name)[:200]}: {why}")

    def place(self, target: Path, parts: list) -> Path:
        # Çalışma klasöründe hiç bağ oluşturulmaz (bağlar listede tutulur); bu yüzden yol dışarı çıkamaz.
        path = target.joinpath(*parts)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        return path

    def run(self, archive: Path, target: Path) -> None:
        """Biçimi (tar, gz, bz2, xz, zst, zip) libarchive tanır; içerik burada tek tek denetlenerek yazılır."""
        target.mkdir(parents=True, exist_ok=True, mode=0o700)
        reader = subprocess.Popen(["bsdtar", "-cf", "-", "--format", "pax", f"@{archive}"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            with tarfile.open(fileobj=reader.stdout, mode="r|", errorlevel=1) as source:
                for item in source:
                    self.one(source, item, target)
            while reader.stdout.read(1 << 20):
                pass
        except tarfile.TarError as err:
            reader.kill()
            detail = reader.stderr.read(2000).decode("utf-8", "replace").strip()
            raise Problem(f"Arşiv okunamadı: {detail or err}") from None
        except BaseException:
            reader.kill()
            raise
        finally:
            tail = reader.stderr.read(4000).decode("utf-8", "replace").strip()
            code = reader.wait()
        if code:
            raise Problem(f"Arşiv bozuk ya da eksik: {tail.splitlines()[-1] if tail else code}")

    def one(self, source, item, target: Path) -> None:
        parts = clean(item.name)
        if parts is None:
            return self.refuse(item.name, "arşivin dışını gösteriyor")
        if not parts:
            return None
        try:
            if item.isdir():
                self.place(target, [*parts, "x"])
            elif item.issym():
                self.links.append([str(target.joinpath(*parts).relative_to(self.base)), item.linkname])
            elif item.islnk():
                origin = clean(item.linkname)
                path = target.joinpath(*origin) if origin else None
                if path is None or not path.is_file():
                    return self.refuse(item.name, "bağ hedefi arşivde yok")
                self.count(path.stat().st_size)
                shutil.copy2(path, self.place(target, parts))
            elif item.isfile():
                self.count(item.size)
                path = self.place(target, parts)
                if path.exists():
                    path.unlink()
                with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), "wb") as out:
                    shutil.copyfileobj(source.extractfile(item), out, 1 << 20)
                    os.fchmod(out.fileno(), item.mode & 0o777 | 0o600)
                os.utime(path, (item.mtime, item.mtime))
            else:
                self.refuse(item.name, "aygıt ya da özel dosya")
        except (NotADirectoryError, FileExistsError, IsADirectoryError):
            self.refuse(item.name, "aynı adda dosya ve klasör var")
        return None

    def count(self, size: int) -> None:
        self.bytes += size
        self.files += 1
        if self.bytes > self.limit:
            raise Problem("Arşivin açılmış hâli bu sunucudaki boş alana sığmıyor. Yer açıp yeniden deneyin.")
        if self.files > MAX_FILES:
            raise Problem(f"Arşivde {MAX_FILES} dosyadan fazlası var; siteleri ayrı yedeklerle taşıyın.")
        if time.monotonic() - self.told > 2:
            self.told = time.monotonic()
            say(files=self.files, bytes=self.bytes)


def unpack(work: Path, limit: int, archives: list) -> None:
    box = Unpacker(work, limit)
    if box.base.exists():
        shutil.rmtree(box.base)
    for index, archive in enumerate(archives):
        source = Path(archive)
        target = box.base / str(index)
        if re.search(r"\.sql(\.gz)?$", source.name, re.I):
            target.mkdir(parents=True, mode=0o700)
            box.count(source.stat().st_size)
            shutil.copyfile(source, target / clean(source.name)[-1])
            continue
        box.run(source, target)
        inner(box, target)
    (work / "acilan.json").write_text(json.dumps({"files": box.files, "bytes": box.bytes, "refused": box.refused, "examples": box.examples, "links": box.links, "names": [Path(item).name for item in archives]}))
    say(done=True, files=box.files, bytes=box.bytes, refused=box.refused)


def inner(box: Unpacker, target: Path) -> None:
    """Yalnız kaynak panelin kendi iç arşivleri açılır; müşterinin sitesindeki zip/tar dosyasına dokunulmaz."""
    plesk = any(target.rglob("*info_*.xml"))
    for path in [item for item in target.rglob("*") if item.is_file() and NESTED.search(item.name)]:
        relative = path.relative_to(target).as_posix()
        if plesk:
            wanted = "/httpdocs/" not in relative
            into = path.with_name(path.name + ".d")
        else:
            wanted = re.fullmatch(r"([^/]+/)?homedir\.tar(\.\w+)?|backup/home\.tar\.\w+", relative) is not None
            into = path.parent / "homedir" if path.name.startswith("homedir") else target
        if wanted:
            box.run(path, into)
            path.unlink()


# --- Ortak ----------------------------------------------------------------------------------------------

def text(path, limit: int = 8 << 20) -> str:
    try:
        with open(path, "rb") as handle:
            return handle.read(limit).decode("utf-8", "replace")
    except (OSError, TypeError):
        return ""


def pairs(path, separator: str = "=") -> dict:
    found = {}
    for line in text(path).splitlines():
        key, mark, value = line.partition(separator)
        if mark and not line.lstrip().startswith("#"):
            found[key.strip()] = value.strip()
    return found


def host(value: str):
    name = value.strip().strip("'\"").rstrip(".").lower()
    if not name.isascii():
        try:
            name = name.encode("idna").decode()
        except UnicodeError:
            return None
    return name if NAME.match(name) else None


def usage(path: Path) -> dict:
    count = size = 0
    for folder, _, names in os.walk(path):
        for name in names:
            try:
                size += os.lstat(os.path.join(folder, name)).st_size
                count += 1
            except OSError:
                pass
    return {"files": count, "bytes": size}


class Plan:
    def __init__(self, base: Path, kind: str, version: str = ""):
        self.base, self.kind, self.version = base, kind, version
        self.account = ""
        self.domains: list = []
        self.databases: list = []
        self.issues: list = []

    def rel(self, path: Path) -> str:
        return str(path.relative_to(self.base))

    def issue(self, level: str, area: str, message: str, domain: str = "") -> None:
        """level: manual (elle yapılacak), changed (farklı taşınacak), info."""
        self.issues.append({"level": level, "area": area, "text": show(message)[:600], "domain": domain})

    def domain(self, name: str, kind: str = "site", parent=None) -> dict:
        for known in self.domains:
            if known["name"] == name:
                return known
        entry = {"name": name, "kind": kind, "parent": parent, "maps": [], "document_root": "public", "files": {"files": 0, "bytes": 0}, "runtime": "static", "php": None, "engine": "nginx",
                 "aliases": [], "zone": None, "mailboxes": [], "mail_aliases": [], "ftp": [], "cron": [], "redirects": [], "certificate": None, "package": None, "wordpress": False}
        self.domains.append(entry)
        return entry

    def find(self, name: str):
        return next((entry for entry in self.domains if entry["name"] == name), None)

    def mailbox(self, entry: dict, local: str, secret, quota: int, folder) -> None:
        local = local.lower()
        if not LOCAL.match(local) or ".." in local:
            self.issue("manual", "mail", f"{local}@{entry['name']} adresinin adı bu panelde kullanılamıyor.", entry["name"])
            return
        if any(box["local"] == local for box in entry["mailboxes"]):
            return
        store, size = None, {"files": 0, "bytes": 0}
        if folder is not None and folder.is_dir():
            if (folder / "cur").is_dir() or any(folder.glob("*/cur")):
                store, size = self.rel(folder), usage(folder)
            elif any(folder.rglob("dbox.index*")) or any(folder.rglob("mdbox*")) or (folder / "storage").is_dir():
                self.issue("manual", "mail", f"{local}@{entry['name']} kutusu mdbox biçiminde saklanıyor. Kutu açılır; iletileri E-posta ekranındaki IMAP taşıma ile alın.", entry["name"])
        entry["mailboxes"].append({"local": local, "hash": secret if secret and SHA512.match(secret) else None, "quota_mb": quota or None, "path": store, "rules": {}, **size})

    def place_site(self, entry: dict, root: Path, claimed: list) -> None:
        """Yayın klasörü site klasörünün altına taşınır; içinde yayınlanan diğer siteler ayrı taşınır."""
        if not root.is_dir():
            self.issue("info", "files", f"{entry['name']} için yayın klasörü yedekte yok; site boş açılır.", entry["name"])
            return
        inside = [str(other.relative_to(root)) for other in claimed if other != root and root in other.parents]
        # Laravel gibi uygulamalarda yayın klasörü uygulamanın alt klasörüdür; üstü de gerekir.
        if root.name in ("public", "web", "public_html") and ((root.parent / "composer.json").is_file() or (root.parent / "artisan").is_file()) and root.name != "public_html":
            entry["document_root"] = f"uygulama/{root.name}"
            entry["maps"].append({"from": self.rel(root.parent), "to": "uygulama", "skip": [str(other.relative_to(root.parent)) for other in claimed if other != root and root.parent in other.parents]})
        else:
            entry["maps"].append({"from": self.rel(root), "to": "public", "skip": inside})
        self.inspect(entry, root)

    def inspect(self, entry: dict, root: Path) -> None:
        for one in entry["maps"]:
            size = usage(self.base / one["from"])
            for skipped in one["skip"]:
                less = usage(self.base / one["from"] / skipped)
                size = {key: size[key] - less[key] for key in size}
            entry["files"] = {key: entry["files"][key] + size[key] for key in size}
        names = {item.name for item in root.iterdir()} if root.is_dir() else set()
        if any(name.endswith(".php") for name in names):
            entry["runtime"] = "php"
        entry["wordpress"] = "wp-config.php" in names or ("wp-includes" in names)
        rules = text(root / ".htaccess", 1 << 20)
        if rules:
            # WordPress'in kendi bloğunu Nginx zaten karşılar; başka kural varsa Apache gerekir.
            rest = re.sub(r"# BEGIN WordPress.*?# END WordPress", "", rules, flags=re.S)
            rest = [line for line in rest.splitlines() if line.strip() and not line.strip().startswith("#")]
            if rest and entry["runtime"] == "php":
                entry["engine"] = "apache"
                self.issue("changed", "web", f"{entry['name']} kendi .htaccess kurallarını kullanıyor; site Apache motoruyla açılır.", entry["name"])
            elif rest:
                self.issue("manual", "web", f"{entry['name']} statik bir site ama .htaccess kuralları var; Nginx bunları okumaz. Yönlendirmeleri Web ekranından ekleyin.", entry["name"])
        if "web.config" in names:
            self.issue("info", "web", f"{entry['name']} içinde web.config var; IIS'e özeldir, burada etkisi yoktur.", entry["name"])

    def php(self, entry: dict, given: str) -> None:
        found = re.search(r"(\d)\.?(\d+)", given or "")
        if found:
            entry["php"] = f"{found[1]}.{found[2]}"

    def database(self, engine: str, name: str, path, users: list, owner: str = "") -> None:
        first = users[0] if users else {}
        entry = {"engine": engine, "name": name, "file": self.rel(path) if path else None, "bytes": path.stat().st_size if path else 0,
                 "user": first.get("user"), "hash": first.get("hash"), "domain": owner or self.guess(name)}
        if len(users) > 1:
            self.issue("changed", "database", f"{name} veritabanını {len(users)} kullanıcı kullanıyordu; panel tek kullanıcı ({first['user']}) açar. Diğerleri: {', '.join(item['user'] for item in users[1:])}.")
        self.databases.append(entry)

    def guess(self, name: str) -> str:
        """Veritabanının adı hangi sitenin ayar dosyasında geçiyor?"""
        wanted = re.compile(rb"(?<![A-Za-z0-9_])" + re.escape(name.encode()) + rb"(?![A-Za-z0-9_])")
        for entry in self.domains:
            for one in entry["maps"]:
                root = self.base / one["from"]
                for folder, folders, files in os.walk(root):
                    depth = len(Path(folder).relative_to(root).parts)
                    folders[:] = [] if depth >= 3 else [item for item in folders if item not in ("node_modules", "vendor", "wp-content", "wp-includes", "wp-admin", ".git")]
                    for file in files:
                        if not re.search(r"(\.php|\.env|\.ini|\.ya?ml|\.json|\.conf|\.inc)$|^\.env", file):
                            continue
                        path = Path(folder) / file
                        try:
                            if path.stat().st_size <= 300_000 and wanted.search(path.read_bytes()):
                                return entry["name"]
                        except OSError:
                            continue
        return self.domains[0]["name"] if self.domains else ""

    def crontab(self, entry, content: str, home: str) -> None:
        if entry is None:
            return
        for line in content.splitlines():
            line = re.sub(r"^\d+=", "", line.strip())
            if not line or line.startswith("#") or re.match(r"^[A-Z_]+\s*=", line):
                continue
            found = re.match(r"^(@\w+|(?:\S+\s+){4}\S+)\s+(.+)$", line)
            if not found:
                self.issue("manual", "cron", f"Şu zamanlanmış görev okunamadı: {line[:200]}", entry["name"])
                continue
            schedule = {"@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *"}.get(found[1], found[1])
            command, target = found[2].strip(), entry
            for site in self.domains:  # Komut hangi sitenin klasörünü kullanıyorsa görev oraya aittir.
                for one in site["maps"]:
                    source = one.get("source")
                    if source and re.search(re.escape(source) + r"(?=[/\s'\";]|$)", command):
                        command, target = re.sub(re.escape(source) + r"(?=[/\s'\";]|$)", f"/var/www/vhosts/{site['name']}/{one['to']}", command), site
            command = re.sub(r"(?<!\S)(/usr/local/bin/|/usr/bin/|/opt/cpanel/ea-php\d+/root/usr/bin/|/opt/plesk/php/[\d.]+/bin/|/usr/local/php\d+/bin/)php(?=\s)", "php", command)
            if schedule.startswith("@"):
                self.issue("manual", "cron", f"{schedule} zamanlaması desteklenmiyor: {command[:200]}", target["name"])
                continue
            if home and home in command:
                self.issue("manual", "cron", f"Şu görev eski sunucunun yolunu kullanıyor, komutu düzeltin: {command[:200]}", target["name"])
            target["cron"].append({"schedule": schedule, "command": command})

    def ftp(self, entry, user: str, secret, folder: str) -> None:
        if entry is not None and not any(item["user"] == user for item in entry["ftp"]):
            entry["ftp"].append({"user": user, "hash": secret if secret and SHA512.match(secret) else None, "folder": folder})

    def certificates(self, folders: list) -> None:
        """Anahtarı ve adı tutan, süresi dolmamış sertifikayı seçer; son denetim kurulumda yinelenir."""
        certs, keys = [], []
        for folder in folders:
            for path in sorted(folder.rglob("*") if folder.is_dir() else [folder])[:600]:
                if not path.is_file() or path.stat().st_size > 200_000:
                    continue
                body = text(path)
                key = re.search(r"-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----.+?-----END (?:[A-Z]+ )?PRIVATE KEY-----", body, re.S)
                chain = re.findall(r"-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----", body, re.S)
                if key:
                    keys.append((public(key[0]), key[0]))
                if chain:
                    certs.append(chain)
        extra = [chain for chain in certs]
        for entry in self.domains:
            best = None
            for chain in certs:
                info = describe(chain[0])
                if info is None or info["ends"] < time.time() or not covers(info["names"], entry["name"]):
                    continue
                key = next((body for digest, body in keys if digest and digest == info["key"]), None)
                if key and (best is None or info["ends"] > best[0]):
                    rest = chain[1:] or issuers(chain[0], extra)
                    best = (info["ends"], "\n".join([chain[0], *rest]), key)
            if best:
                entry["certificate"] = {"chain": best[1], "key": best[2], "ends": int(best[0])}
        if certs and not any(entry["certificate"] for entry in self.domains):
            self.issue("manual", "ssl", "Yedekteki sertifikaların süresi dolmuş ya da anahtarları yok; DNS kesiminden sonra SSL ekranından yeni sertifika alın.")


def openssl(*args, body: str) -> str:
    done = subprocess.run(["openssl", *args], input=body, capture_output=True, text=True, timeout=20, check=False)
    return done.stdout if done.returncode == 0 else ""


def public(key: str) -> str:
    return openssl("pkey", "-passin", "pass:", "-pubout", body=key).strip()


CACHE: dict = {}


def describe(cert: str):
    if cert not in CACHE:
        out = openssl("x509", "-noout", "-enddate", "-dateopt", "iso_8601", "-ext", "subjectAltName", "-pubkey", "-subject", "-issuer", "-nameopt", "RFC2253", body=cert)
        ends = re.search(r"notAfter=(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)", out)
        CACHE[cert] = None if not ends else {
            "ends": time.mktime(time.strptime(f"{ends[1]} {ends[2]}", "%Y-%m-%d %H:%M:%S")),
            "names": [item.lower() for item in re.findall(r"DNS:([^,\s]+)", out)] or [item.lower() for item in re.findall(r"CN=([^,\n]+)", out)[:1]],
            "key": (re.search(r"-----BEGIN PUBLIC KEY-----.+?-----END PUBLIC KEY-----", out, re.S) or [""])[0].strip(),
            "subject": (re.search(r"subject=(.*)", out) or ["", ""])[1], "issuer": (re.search(r"issuer=(.*)", out) or ["", ""])[1]}
    return CACHE[cert]


def issuers(cert: str, pool: list) -> list:
    found, info = [], describe(cert)
    for _ in range(4):
        following = next((chain[0] for chain in pool if chain[0] not in found and chain[0] != cert and info and (describe(chain[0]) or {}).get("subject") == info["issuer"]), None)
        if following is None or (describe(following) or {}).get("subject") == (describe(following) or {}).get("issuer"):
            break
        found.append(following)
        info = describe(following)
    return found


def covers(names: list, wanted: str) -> bool:
    return any(name == wanted or (name.startswith("*.") and wanted.partition(".")[2] == name[2:]) for name in names)


def grants(content: str) -> dict:
    """mysql.sql: hangi kullanıcı hangi veritabanını, hangi parola özetiyle kullanıyor."""
    secrets, rights = {}, {}
    for line in content.splitlines():
        user = re.search(r"(?:TO|USER(?: IF NOT EXISTS)?)\s+['`]([^'`]+)['`]@['`]([^'`]+)['`]", line)
        if not user:
            continue
        secret = re.search(r"'(\*[0-9A-Fa-f]{40})'", line)
        if secret:
            secrets[user[1]] = secret[1].upper()
        base = re.search(r"\sON\s+`?((?:[^`.]|\\_)+)`?\.\*", line)
        if base and base[1] != "*":
            rights.setdefault(base[1].replace("\\", ""), []).append(user[1])
    return {base: [{"user": name, "hash": secrets.get(name)} for name in sorted(set(names), key=lambda item: (item not in secrets, item != base, item))] for base, names in rights.items()}


def mail_lines(plan: Plan, entry: dict, content: str) -> None:
    """Exim takma adları: `adres: hedef1, hedef2`."""
    for line in content.splitlines():
        address, mark, targets = line.partition(":")
        local = address.strip().lower().partition("@")[0]
        if not mark or not local or line.lstrip().startswith("#"):
            continue
        good, other = [], []
        for target in [item.strip().strip('"') for item in re.split(r",(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)", targets)]:
            if not target:
                continue
            if target.startswith((":fail:", ":blackhole:")):
                continue
            if "autorespond" in target:
                continue
            plain = target.lower() if "@" in target else f"{target.lower()}@{entry['name']}"
            (good if re.fullmatch(r"[^\s@|/:\"]+@[^\s@|/:\"]+", plain) else other).append(plain if "@" in target or not target.startswith(("|", "/", ":")) else target)
        if local == "*" and len(good) == 1 and good[0].partition("@")[0] == plan.account.lower():
            continue  # kaynak panelin varsayılanı: eşleşmeyen posta sistem hesabına
        if other:
            plan.issue("manual", "mail", f"{local}@{entry['name']} bir programa ya da dosyaya yönleniyor, taşınmaz: {other[0][:200]}", entry["name"])
        if not good:
            continue
        box = next((item for item in entry["mailboxes"] if item["local"] == local), None)
        others = [item for item in good if item != f"{local}@{entry['name']}"]
        if box and others:
            box["rules"].update(forward=others[:10], keep_copy=True)
        elif not box and others:
            entry["mail_aliases"].append({"local_part": local, "targets": others[:50]})
        elif not box:
            plan.issue("info", "mail", f"{local}@{entry['name']} kaynakta sistem hesabının kendi kutusudur; gerekiyorsa posta hesabı olarak açın.", entry["name"])


def vacation(entry: dict, local: str, subject: str, body: str, start=None, stop=None) -> bool:
    box = next((item for item in entry["mailboxes"] if item["local"] == local), None)
    if box is None or not body.strip():
        return False
    day = lambda value: time.strftime("%Y-%m-%d", time.gmtime(int(value))) if str(value or "").isdigit() and int(value) > 0 else None
    box["rules"]["vacation"] = {"enabled": True, "subject": re.sub(r"[\x00-\x1f\x7f]", " ", subject)[:200], "message": body.strip()[:4000], "from": day(start), "until": day(stop), "interval_days": 3}
    return True


# --- cPanel ---------------------------------------------------------------------------------------------

def yaml(content: str) -> dict:
    """cPanel userdata dosyalarının kullandığı küçük YAML alt kümesi: anahtar, tek düzey eşleme, liste."""
    found, key = {}, None
    for line in content.splitlines():
        if not line.strip() or line.strip() in ("---", "...") or line.lstrip().startswith("#"):
            continue
        body = line.strip()
        if not line.startswith((" ", "-")):
            key, _, value = body.partition(":")
            key, value = key.strip().strip("'\""), value.strip().strip("'\"")
            found[key] = {} if value in ("", "{}") else [] if value == "[]" else value
        elif key is not None and body.startswith("-"):
            if not isinstance(found[key], list):
                found[key] = []
            found[key].append(body[1:].strip().strip("'\""))
        elif key is not None and isinstance(found[key], dict):
            name, _, value = body.partition(":")
            found[key][name.strip().strip("'\"")] = value.strip().strip("'\"")
    return found


def cpanel(plan: Plan, root: Path) -> None:
    user = next(item.name for item in (root / "cp").iterdir() if item.is_file())
    main = pairs(root / "cp" / user)
    plan.account, plan.version = user, next((line.strip() for line in text(root / "version").splitlines() if re.search(r"\d", line)), "")
    home, old_home = root / "homedir", next((line.strip() for line in text(root / "homedir_paths").splitlines() if line.startswith("/")), f"/home/{user}")
    data = root / "userdata"
    tree = yaml(text(data / "main"))
    first = host(str(tree.get("main_domain") or main.get("DNS", "")))
    if not first:
        raise Problem("Yedekte hesabın ana alan adı bulunamadı.")
    addon = tree.get("addon_domains") if isinstance(tree.get("addon_domains"), dict) else {}
    if not data.is_dir():
        addon = pairs(root / "addons")
    addon = {host(key): value for key, value in addon.items() if host(key)}
    behind = {str(value).lower().replace("_", ".") for value in addon.values()}
    subs = tree.get("sub_domains") if isinstance(tree.get("sub_domains"), list) else [line.partition("=")[0] for line in text(root / "sds").splitlines()]
    subs = [name for name in (host(item.replace("_", ".")) for item in subs) if name and name not in behind]
    parked = tree.get("parked_domains") if isinstance(tree.get("parked_domains"), list) else text(root / "pds").split()

    def settings(name: str) -> dict:
        return yaml(text(data / name)) or {}

    folders, sub_folder = {}, pairs(root / "sds2")
    for name in [first, *addon, *subs]:
        given = settings(name) or settings(str(addon.get(name, "")))
        path = str(given.get("documentroot") or "")
        old_home = str(given.get("homedir") or old_home)
        relative = path[len(old_home):].strip("/") if path.startswith(old_home) else ""
        if not relative:
            relative = "public_html" if name == first else (sub_folder.get(str(addon.get(name, name)).replace(".", "_", 1)) or sub_folder.get(name) or f"public_html/{name.partition('.')[0]}")
        folders[name] = home.joinpath(*(clean(relative) or ["public_html"]))
        entry = plan.domain(name, "ana" if name == first else "ek" if name in addon else "alt", next((parent for parent in [first, *addon] if name in subs and name.endswith(f".{parent}")), None))
        plan.php(entry, str(given.get("phpversion") or ""))
    for name, folder in folders.items():
        entry = plan.find(name)
        plan.place_site(entry, folder, list(folders.values()))
        for one in entry["maps"]:
            one["source"] = f"{old_home}/{(plan.base / one['from']).relative_to(home).as_posix()}"
    ana = plan.find(first)
    ana["aliases"] = [{"name": name, "kind": "alias"} for name in (host(item) for item in parked) if name]
    leftovers(plan, ana, home, folders.values())
    for entry in plan.domains:
        name = entry["name"]
        zone = root / "dnszones" / f"{name}.db"
        entry["zone"] = text(zone) or None
        folder = home / "etc" / name
        shadow = {line.split(":")[0]: line.split(":")[1] for line in text(folder / "shadow").splitlines() if line.count(":") >= 1}
        limits = {line.split(":")[0]: line.split(":")[1] for line in text(folder / "quota").splitlines() if line.count(":") >= 1}
        for line in text(folder / "passwd").splitlines():
            local = line.partition(":")[0].strip()
            if local:
                size = limits.get(local, "0").strip()
                plan.mailbox(entry, local, shadow.get(local), int(size) // 1048576 if size.isdigit() else 0, home / "mail" / name / local)
        mail_lines(plan, entry, text(root / "va" / name))
        for path in sorted((home / ".autorespond").glob(f"*@{name}")) if (home / ".autorespond").is_dir() else []:
            head, _, body = text(path).partition("\n\n")
            when = json.loads(text(path.with_name(path.name + ".json")) or "{}") if path.with_name(path.name + ".json").is_file() else {}
            subject = re.search(r"^Subject:\s*(.*)$", head, re.M | re.I)
            if not vacation(entry, path.name.partition("@")[0], subject[1] if subject else "", body, when.get("start"), when.get("stop")):
                plan.issue("manual", "mail", f"{path.name} otomatik yanıtının kutusu yok; taşınmadı.", name)
        if re.search(r"^\s*if\b", text(root / "vf" / name), re.M):
            plan.issue("manual", "mail", f"{name} için Exim e-posta süzgeçleri var; E-posta kuralları ekranında yeniden tanımlayın.", name)
    if (home / "mail" / "cur").is_dir() and any((home / "mail" / "cur").iterdir()):
        plan.issue("info", "mail", f"Hesabın sistem kutusunda ({user}) ileti var; adresi olmadığı için taşınmaz.")
    owners = grants(text(root / "mysql.sql"))
    for path in sorted((root / "mysql").glob("*.sql")) if (root / "mysql").is_dir() else []:
        plan.database("mysql", path.stem, path, owners.get(path.stem, []))
    for path in sorted((root / "psql").glob("*.tar")) if (root / "psql").is_dir() else []:
        plan.database("postgres", path.stem, dump_text(plan, path), [])
    for path in sorted((root / "cron").iterdir()) if (root / "cron").is_dir() else []:
        plan.crontab(ana, text(path), old_home)
    for line in text(root / "proftpdpasswd").splitlines():
        parts = line.split(":")
        if len(parts) >= 6 and not parts[0].endswith("_logs"):
            plan_ftp(plan, ana, parts[0], parts[1], parts[5].replace("/./", "/"))
    plan.certificates([root / "apache_tls", home / "ssl", root / "sslcerts", root / "sslkeys", root / "ssl"])
    if main.get("SUSPENDED") == "1" or (root / "suspended").exists():
        plan.issue("info", "account", "Hesap kaynakta askıda görünüyor; burada açık olarak kurulur.")
    if any((root / "resellerconfig").rglob("*")) if (root / "resellerconfig").is_dir() else False:
        plan.issue("manual", "account", "Hesap kaynakta bayiydi; bayilik yetkisi taşınmaz, Müşteriler ekranından tanımlayın.")


def plan_ftp(plan: Plan, main: dict, user: str, secret: str, folder: str) -> None:
    best = None
    for entry in plan.domains:
        for one in entry["maps"]:
            source = one.get("source")
            if source and (folder == source or folder.startswith(source + "/")) and (best is None or len(source) > len(best[2])):
                best = (entry, f"{one['to']}{folder[len(source):]}", source)
    entry, below = (best[0], best[1]) if best else (main, "")
    plan.ftp(entry, user, secret, below)


def leftovers(plan: Plan, entry: dict, home: Path, claimed) -> None:
    """Yayınlanmayan ev klasörü içeriği kaybolmaz: ana sitenin dışarıya kapalı klasörüne konur."""
    if not home.is_dir():
        return
    tops = {item.relative_to(home).parts[0] for item in claimed if home in item.parents}
    extra = [item for item in sorted(home.iterdir()) if item.name not in HOME_SKIP and item.name not in tops and not re.match(r"^\.(bash|profile|zsh|viminfo|wget|contactemail|lastlogin|my\.cnf|gemrc|emacs|kshrc)", item.name)]
    for item in extra:
        size = usage(item) if item.is_dir() else {"files": 1, "bytes": item.stat().st_size}
        entry["maps"].append({"from": plan.rel(item), "to": f"ev-dosyalari/{item.name}", "skip": []})
        entry["files"] = {key: entry["files"][key] + size[key] for key in size}
    if extra:
        plan.issue("changed", "files", f"Yayınlanmayan ev klasörü dosyaları {entry['name']}/ev-dosyalari altına konur (internete kapalı): {', '.join(item.name for item in extra[:10])}", entry["name"])


def dump_text(plan: Plan, path: Path):
    """pg_dump'ın ikili biçimi düz SQL'e çevrilir; içindeki sahiplik ve yetki satırları alınmaz."""
    out = path.with_suffix(".sql")
    done = subprocess.run(["pg_restore", "--no-owner", "--no-privileges", "-f", str(out), str(path)], capture_output=True, text=True, timeout=1800, check=False)
    if done.returncode == 0:
        return out
    plan.issue("manual", "database", f"{path.stem} PostgreSQL dökümü okunamadı: {done.stderr.strip()[-200:]}")
    return None


# --- DirectAdmin ----------------------------------------------------------------------------------------

def directadmin(plan: Plan, root: Path) -> None:
    box = root / "backup"
    user = pairs(box / "user.conf")
    plan.account = user.get("username") or user.get("name") or ""
    old_home = f"/home/{plan.account}"
    names = [host(item.name) for item in sorted(box.iterdir()) if item.is_dir() and (item / "domain.conf").is_file()]
    names = [name for name in names if name]
    first = host(user.get("domain", "")) or (names[0] if names else None)
    if not first:
        raise Problem("Yedekte alan adı bulunamadı.")
    names = [first, *[name for name in names if name != first]]
    folders = {}
    for name in names:
        plan.domain(name, "ana" if name == first else "ek")
        folders[name] = root / "domains" / name / "public_html"
        for sub in text(box / name / "subdomain.list").split():
            full = host(f"{sub}.{name}")
            if full:
                plan.domain(full, "alt", name)
                own = root / "domains" / full / "public_html"
                folders[full] = own if own.is_dir() else folders[name] / sub
    for name, folder in folders.items():
        entry = plan.find(name)
        plan.place_site(entry, folder, list(folders.values()))
        for one in entry["maps"]:
            one["source"] = f"{old_home}/{(plan.base / one['from']).relative_to(root).as_posix()}"
    leftovers(plan, plan.find(first), root / "home" if (root / "home").is_dir() else root / "-", folders.values())
    for name in names:
        entry, conf = plan.find(name), box / name
        about = pairs(conf / "domain.conf")
        plan.php(entry, about.get("php1_release", "") if "." in about.get("php1_release", "") else "")
        for line in text(conf / "domain.pointers").splitlines():
            pointer, _, kind = line.partition("=")
            if host(pointer):
                entry["aliases"].append({"name": host(pointer), "kind": "alias" if "alias" in kind or not kind else "redirect"})
        entry["zone"] = text(conf / f"{name}.db") or text(box / f"{name}.db") or None
        limits = pairs(conf / "email" / "quota", ":")
        for local, secret in pairs(conf / "email" / "passwd", ":").items():
            size = limits.get(local, "0")
            plan.mailbox(entry, local, secret.partition(":")[0], int(size) // 1048576 if size.isdigit() else 0, root / "imap" / name / local / "Maildir")
        mail_lines(plan, entry, text(conf / "email" / "aliases"))
        for local in pairs(conf / "email" / "autoresponder.conf", ":"):
            reply = text(conf / "email" / "reply" / f"{local}.msg")
            if not vacation(entry, local, "", reply):
                plan.issue("manual", "mail", f"{local}@{name} otomatik yanıtı taşınamadı; kutusu ya da metni yok.", name)
        if text(conf / "email" / "filter").strip() and "=" in text(conf / "email" / "filter"):
            plan.issue("manual", "mail", f"{name} için spam ve engel süzgeçleri var; E-posta kuralları ekranında yeniden tanımlayın.", name)
        for line in text(conf / "ftp.passwd").splitlines():
            login, _, rest = line.partition("=")
            given = urllib.parse.parse_qs(rest)
            if login and given.get("path"):
                plan_ftp(plan, entry, login, given.get("passwd", [""])[0], given["path"][0])
            elif line.count(":") >= 5:
                parts = line.split(":")
                plan_ftp(plan, entry, parts[0], parts[1], parts[5])
    plan.certificates([box / name for name in names])
    for path in sorted([*box.glob("*.sql"), *box.glob("*.sql.gz")]):
        base = re.sub(r"\.sql(\.gz)?$", "", path.name)
        users = []
        for key, value in pairs(box / f"{base}.conf").items():
            secret = (urllib.parse.parse_qs(value).get("passwd") or [""])[0].upper()
            if key != "accesshosts" and "passwd=" in value:
                users.append({"user": key, "hash": secret if MYSQL_HASH.match(secret) else None})
        plan.database("mysql", base, path, users)
    plan.crontab(plan.find(first), text(box / "crontab.conf"), old_home)
    if user.get("suspended") == "yes":
        plan.issue("info", "account", "Hesap kaynakta askıda görünüyor; burada açık olarak kurulur.")


# --- Plesk ----------------------------------------------------------------------------------------------

def plesk(plan: Plan, root: Path) -> None:
    document = max(root.rglob("*info_*.xml"), key=lambda item: item.stat().st_size)
    raw = document.read_bytes()
    if re.search(rb"<!(DOCTYPE|ENTITY)", raw[:200_000], re.I):
        raise Problem("Plesk yedek tanımı beklenmeyen bir belge türü bildirimi içeriyor.")
    try:
        tree = ET.fromstring(raw)
    except ET.ParseError as err:
        raise Problem(f"Plesk yedek tanımı okunamadı: {err}") from None
    for node in tree.iter():
        node.tag = node.tag.rpartition("}")[2] if isinstance(node.tag, str) else "yorum"
    if tree.tag not in ("migration-dump", "dump"):
        raise Problem("Bu XML bir Plesk yedek tanımı değil.")
    plan.version = tree.get("dump-version") or tree.get("content-version") or ""
    client = next(tree.iter("client"), None)
    plan.account = (client.get("name") if client is not None else "") or ""
    index: dict = {}
    for path in root.rglob("*"):
        if path.is_dir() and path.name.endswith(".d"):
            index.setdefault(path.name[:-2], []).append(path)
        elif path.is_file():
            index.setdefault(path.name, []).append(path)

    def content(node, *kinds) -> list:
        """<cid type="..." path="..."><content-file>ad</content-file></cid>"""
        found = []
        for cid in node.iter("cid"):
            if cid.get("type") not in kinds:
                continue
            for item in cid.iter("content-file"):
                name = (item.text or "").strip().rpartition("/")[2]
                hits = index.get(name, [])
                where = (cid.get("path") or "").strip("/")
                hit = next((path for path in hits if where and f"/{where}/" in f"/{path.relative_to(root).as_posix()}/"), hits[0] if hits else None)
                if hit:
                    found.append((hit, item.get("offset") or cid.get("offset") or ""))
                else:
                    plan.issue("manual", "files", f"Yedek tanımında geçen {name} dosyası arşivde yok.")
        return found

    def password(node):
        one = node if node.tag == "password" else node.find(".//password")
        if one is None:
            return None, None
        value = (one.text or "").strip()
        if one.get("encoding") == "base64":
            import base64
            value = base64.b64decode(value).decode("utf-8", "replace")
        return (None, value) if one.get("type") == "plain" else (value, None)

    sites, folders, spaces = [], {}, {}
    for space in tree.iter("domain"):
        if not host(space.get("name", "")):
            continue
        base = host(space.get("name"))
        nested = [site for site in space.iter("site") if host(site.get("name", ""))]
        sites += [(space, base, "ana", None), *[(site, host(site.get("name")), "ek", None) for site in nested]]
        data = [path for path, _ in content(space, "user-data", "docroot", "vhost") if path.is_dir()]
        spaces[base] = data
        for node, name, *_ in sites[-1 - len(nested):]:
            hosting = node.find("phosting")
            www = (hosting.get("www-root") if hosting is not None else None) or ("httpdocs" if name == base else name)
            folders[name] = next((path.joinpath(*(clean(www) or [])) for path in data if path.joinpath(*(clean(www) or [])).is_dir()), data[0] if data and name == base and not (data[0] / "httpdocs").is_dir() else root / "-yok-")
    for node, name, kind, parent in sites:
        entry = plan.domain(name, "alt" if any(name.endswith(f".{other}") for _, other, *_ in sites if other != name) else kind, next((other for _, other, *_ in sites if other != name and name.endswith(f".{other}")), parent))
        plan.place_site(entry, folders[name], list(folders.values()))
        own = [child for child in node if child.tag != "phosting"] + [child for hosting in node.findall("phosting") for child in hosting if child.tag != "sites"]
        scope = lambda tag: (found for child in own for found in child.iter(tag))
        for script in scope("scripting"):
            plan.php(entry, script.get("php_handler_id") or script.get("php-handler-id") or script.get("php_version") or "")
        for alias in scope("domain-alias"):
            if host(alias.get("name", "")):
                entry["aliases"].append({"name": host(alias.get("name")), "kind": "alias"})
        rows = []
        for record in scope("dnsrec"):
            kind_, src, dst, opt = (record.get("type") or "").upper(), (record.get("src") or "").rstrip("."), record.get("dst") or "", record.get("opt") or ""
            if kind_ in ("A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA") and src:
                value = json.dumps(dst, ensure_ascii=False) if kind_ == "TXT" and not dst.startswith('"') else f"{dst.rstrip('.')}." if kind_ in ("CNAME", "MX", "NS") else dst
                rows.append(f"{src}. 3600 IN {kind_} {opt + ' ' if kind_ in ('MX', 'SRV', 'CAA') and opt else ''}{value}")
        entry["zone"] = "\n".join(rows) or None
        whole = [path for child in own for path, _ in content(child, "domainmail")]
        for person in scope("mailuser"):
            local = (person.get("name") or "").lower()
            secret, plain = password(person)
            own_box = next((path for path, _ in content(person, "mailbox")), None)
            places = [item for item in ([own_box, own_box / "Maildir"] if own_box else [])] + [path / local / "Maildir" for path in whole] + [path / local for path in whole]
            folder = next((path for path in places if (path / "cur").is_dir()), None)
            box = person.find(".//mailbox")
            size = person.get("mailbox-quota") or (box.get("quota") if box is not None else "") or "0"
            plan.mailbox(entry, local, hash_of(plain) or secret, int(size) // 1048576 if size.isdigit() else 0, folder)
            one = next((item for item in entry["mailboxes"] if item["local"] == local), None)
            targets = [(item.text or "").strip().lower() for item in person.iter("forwarding")] + [(item.text or "").strip().lower() for item in person.iter("redirect")]
            targets = [item for item in targets if "@" in item]
            if one and targets:
                one["rules"].update(forward=targets[:10], keep_copy=True)
            for item in person.iter("alias"):
                if LOCAL.match((item.text or "").strip().lower()):
                    entry["mail_aliases"].append({"local_part": item.text.strip().lower(), "targets": [f"{local}@{name}"]})
            for item in person.iter("autoresponder"):
                body = next((part.text or "" for part in item.iter("text")), "")
                vacation(entry, local, item.get("subject") or "", body)
        for base_ in scope("database"):
            engine = {"mysql": "mysql", "postgresql": "postgres"}.get(base_.get("type") or "mysql")
            if engine is None:
                plan.issue("manual", "database", f"{base_.get('name')} ({base_.get('type')}) bu panelde desteklenmiyor.", name)
                continue
            dump = next((path for path, _ in content(base_, "sqldump")), None)
            if dump is not None and dump.is_dir():
                dump = max((item for item in dump.rglob("*") if item.is_file()), key=lambda item: item.stat().st_size, default=None)
            people = []
            for person in base_.iter("dbuser"):
                secret, plain = password(person)
                if plain:
                    secret = database_hash(engine, person.get("name") or "", plain)
                people.append({"user": person.get("name"), "hash": secret if secret and re.fullmatch(r"\*[0-9A-F]{40}|md5[0-9a-f]{32}", secret) else None})
            if dump is None:
                plan.issue("manual", "database", f"{base_.get('name')} veritabanının dökümü yedekte yok.", name)
            plan.database(engine, base_.get("name") or "", dump, people, name)
        for tag in ("sysuser", "ftpuser"):
            for person in scope(tag):
                secret, plain = password(person)
                below = (person.get("home") or "").strip("/")
                below = "public" + below[len("httpdocs"):] if below.startswith("httpdocs") else ""
                plan.ftp(entry, person.get("name") or "", hash_of(plain) or secret, below)
        for tasks in scope("crontab"):
            plan.crontab(entry, tasks.text or "", "/var/www/vhosts/" + name)
    pems = root / "-sertifikalar-"
    pems.mkdir()
    for number, one in enumerate(tree.iter("certificate")):
        parts = [urllib.parse.unquote(part.text or "") if "%0A" in (part.text or "") else part.text or "" for tag in ("certificate-data", "ca-certificate", "private-key") for part in one.iter(tag)]
        (pems / f"{number}.pem").write_text("\n".join(parts))
    plan.certificates([pems])
    if any(True for _ in tree.iter("reseller")):
        plan.issue("manual", "account", "Yedekte bayi hesabı var; bayilik yetkisi taşınmaz, Müşteriler ekranından tanımlayın.")


def database_hash(engine: str, user: str, plain: str) -> str:
    """Site ayar dosyasındaki parola aynen çalışsın diye motorun kendi özeti üretilir."""
    if engine == "postgres":
        return "md5" + hashlib.md5((plain + user).encode()).hexdigest()  # PostgreSQL'in kendi biçimi
    return "*" + hashlib.sha1(hashlib.sha1(plain.encode()).digest()).hexdigest().upper()  # mysql_native_password


def hash_of(plain):
    """Düz metin parola plana yazılmaz; hemen özete çevrilir."""
    return openssl("passwd", "-6", "-stdin", body=plain).strip() if plain else None


# --- Studio Panel ve elle ---------------------------------------------------------------------------------

def studio(plan: Plan, root: Path) -> None:
    meta = root / "_studio-panel"
    if (meta / "files.jsonl").is_file() and text(root / "_studio-panel" / "incremental", 10):
        raise Problem("Bu artımlı bir yedek. Kaynak panelde İndir düğmesini kullanın; inen dosya zinciri birleştirir.")
    records = json.loads(text(meta / "panel-records.json"))
    name = next((item.name for item in root.iterdir() if item.is_dir() and host(item.name)), None)
    if not name:
        raise Problem("Studio Panel yedeğinde alan adı klasörü yok.")
    entry = plan.domain(name, "ana")
    about = records.get("domain") or {}
    entry.update(package=plan.rel(meta), runtime=about.get("runtime_type") or "static", php=about.get("php_version"), document_root="",
                 aliases=[{"name": item["name"], "kind": item["kind"]} for item in records.get("domain_aliases") or []])
    entry["maps"].append({"from": plan.rel(root / name), "to": "", "skip": ["mail"]})
    entry["files"] = usage(root / name)
    for item in records.get("mail_accounts") or []:
        plan.mailbox(entry, item["local_part"], item.get("password_hash"), item.get("quota_mb") or 0, root / name / "mail" / item["local_part"])
    for box in entry["mailboxes"]:
        entry["files"] = {key: entry["files"][key] - box[key] for key in ("files", "bytes")}
    entry["mail_aliases"] = [{"local_part": item["local_part"], "targets": item["targets"]} for item in records.get("mail_aliases") or []]
    entry["ftp"] = [{"user": item["username"], "hash": item.get("password_hash"), "folder": item.get("home_dir", "").partition(f"/{name}/")[2]} for item in records.get("ftp_accounts") or []]
    entry["cron"] = [{"schedule": item["schedule"], "command": item["command"]} for item in records.get("cron_jobs") or []]
    entry["dns_records"] = len(json.loads(text(meta / "dns-records.json") or "[]"))
    if text(meta / "certificates.pem"):
        entry["certificate"] = {"package": True}
    if about.get("runtime_type") == "app":
        plan.issue("manual", "web", "Bu site bir uygulamaya bağlıydı. Uygulama kendi yedeğiyle taşınır; site o zamana kadar dosyalarıyla açılır.", name)
    for item in records.get("databases") or []:
        dump = next((path for path in root.rglob(f"*{item['name']}*.sql") if "/mail/" not in path.as_posix() and path.relative_to(root).parts[0] != name), None)
        plan.database(item["engine"], item["name"], dump, [{"user": item["user"], "hash": item.get("password_hash")}], name)


def manual(plan: Plan, folders: list, options: dict) -> None:
    name = host(options.get("domain") or "")
    if not name:
        raise Problem("Bu dosya bilinen bir panel yedeği değil. Elle geçiş için sitenin alan adını yazın.")
    entry = plan.domain(name, "ana")
    entry["loose"] = True
    found: list = []
    for folder in folders:
        dumps = [path for path in folder.iterdir() if path.is_file() and re.search(r"\.sql(\.gz)?$", path.name, re.I)]
        rest = [path for path in folder.iterdir() if path not in dumps]
        if rest and not entry["maps"]:
            root = folder
            for _ in range(3):  # tek klasöre sarılmış arşivlerde o klasörün içi sitedir
                items = [item for item in root.iterdir() if item not in dumps and item.name not in ("__MACOSX", ".DS_Store")]
                inside = next((item for item in items if item.is_dir() and item.name in ("public_html", "httpdocs", "www", "htdocs")), None)
                if inside or (len(items) == 1 and items[0].is_dir()):
                    root = inside or items[0]
                else:
                    break
            plan.place_site(entry, root, [])
        found += dumps
    settings = site_database(plan, entry)
    for path in found:
        engine = "postgres" if "PostgreSQL database dump" in head_of(path) else "mysql"
        name_ = show(re.sub(r"\.sql(\.gz)?$", "", path.name, flags=re.I))[:64]
        # Tek döküm varsa sitenin ayar dosyasındaki veritabanı odur; dosyanın adı farklı olabilir.
        mine = settings and (len(found) == 1 or settings["name"] == name_)
        users = [{"user": settings["user"], "hash": database_hash(engine, settings["user"], settings["password"])}] if mine and settings["user"] and settings["password"] else []
        plan.database(engine, settings["name"] if mine else name_, path, users, name)
    if not entry["maps"] and not plan.databases:
        raise Problem("Arşivde site dosyası ya da SQL dökümü bulunamadı.")
    plan.issue("info", "mail", "Posta kutuları dosyada yok. Kutuları açtıktan sonra E-posta ekranındaki IMAP taşıma ile iletileri alın.", name)


def site_database(plan: Plan, entry: dict):
    """Sitenin wp-config.php ya da .env dosyasındaki veritabanı bilgisi; parola yalnız özete çevrilir."""
    for one in entry["maps"]:
        for folder in (plan.base / one["from"], (plan.base / one["from"]).parent):
            config = text(folder / "wp-config.php", 1 << 20)
            values = [re.search(r"define\(\s*['\"]" + key + r"['\"]\s*,\s*(['\"])((?:(?!\1).)*)\1", config) for key in ("DB_NAME", "DB_USER", "DB_PASSWORD")]
            values = [found and found[2] for found in values]
            if not values[0]:
                env = pairs(folder / ".env")
                values = [env.get(key, "").strip("'\"") for key in ("DB_DATABASE", "DB_USERNAME", "DB_PASSWORD")]
            if values[0]:
                return {"name": show(values[0])[:64], "user": show(values[1] or "")[:64], "password": values[2]}
    return None


def head_of(path: Path) -> str:
    raw = path.read_bytes()[:4096] if path.stat().st_size < (1 << 20) else open(path, "rb").read(4096)
    if raw[:2] == b"\x1f\x8b":
        raw = subprocess.run(["sh", "-c", 'gzip -dc -- "$1" 2>/dev/null | head -c 4096', "sh", str(path)], capture_output=True, check=False).stdout
    return raw.decode("utf-8", "replace")


# --- Komutlar --------------------------------------------------------------------------------------------

def analyze(work: Path, options: dict) -> None:
    base, opened = work / "icerik", json.loads((work / "acilan.json").read_text())
    parts: list = []
    loose: list = []
    for folder in sorted(base.iterdir(), key=lambda item: int(item.name)):
        tops = [folder, *[item for item in folder.iterdir() if item.is_dir()]]
        known = next(((kind, reader, top) for top in tops for kind, reader, mark in (
            ("cpanel", cpanel, lambda at: (at / "cp").is_dir() and any((at / "cp").iterdir()) and ((at / "homedir").is_dir() or (at / "userdata").is_dir())),
            ("directadmin", directadmin, lambda at: (at / "backup" / "user.conf").is_file()),
            ("studio", studio, lambda at: (at / "_studio-panel" / "panel-records.json").is_file())) if mark(top)), None)
        if known is None and any(folder.rglob("*info_*.xml")):
            known = ("plesk", plesk, folder)
        if known is None:
            loose.append(folder)
            continue
        plan = Plan(base, known[0])
        known[1](plan, known[2])
        parts.append(plan)
    if loose:
        if parts:
            raise Problem(f"{', '.join(opened['names'][int(item.name)] for item in loose)} bir panel yedeği değil. Panel yedeği ile elle hazırlanmış dosyaları ayrı geçişlerde taşıyın.")
        plan = Plan(base, "manual")
        manual(plan, loose, options)
        parts.append(plan)
    result = {"kind": parts[0].kind, "version": show(parts[0].version)[:100], "account": show(parts[0].account)[:100], "domains": [], "databases": [], "issues": []}
    for plan in parts:
        for entry in plan.domains:
            if any(item["name"] == entry["name"] for item in result["domains"]):
                raise Problem(f"{entry['name']} birden çok arşivde var; tek arşiv seçin.")
            result["domains"].append(entry)
        result["databases"] += plan.databases
        result["issues"] += plan.issues
    hidden = 0
    for entry in result["domains"]:
        lost = [box["local"] for box in entry["mailboxes"] if not box["hash"]]
        hidden += len(lost)
        if lost:
            result["issues"].append({"level": "manual", "area": "password", "domain": entry["name"], "text": f"Şu kutuların parolası bu panelin okuyabildiği biçimde değil, yeni parola verin: {', '.join(lost[:20])}"})
        for item in entry["ftp"]:
            if not item["hash"]:
                result["issues"].append({"level": "manual", "area": "password", "domain": entry["name"], "text": f"{item['user']} FTP hesabının parolası taşınamaz; hesap kapalı açılır, yeni parola verin."})
    for one in result["databases"]:
        if not one["hash"]:
            result["issues"].append({"level": "manual", "area": "password", "domain": one["domain"], "text": f"{one['name']} veritabanının parolası taşınamaz; yeni parola üretilir ve site ayar dosyasına yazılması gerekir."})
    if opened["refused"]:
        result["issues"].append({"level": "info", "area": "files", "domain": "", "text": f"Arşivdeki {opened['refused']} öğe güvenli olmadığı için açılmadı: {'; '.join(opened['examples'][:3])}"})
    result["totals"] = {"files": opened["files"], "bytes": opened["bytes"]}
    target = work / "plan.json"
    with open(os.open(target.with_suffix(".yeni"), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8", errors="replace") as out:
        json.dump(result, out)
    os.replace(target.with_suffix(".yeni"), target)
    say(done=True, kind=result["kind"], domains=len(result["domains"]))


def chosen(work: Path, index: str) -> tuple:
    entry = json.loads((work / "plan.json").read_text())["domains"][int(index)]
    return work / "icerik", entry


class Hashing:
    """Dosya tar'a yazılırken özeti de çıkarılır; kaynak ikinci kez okunmaz."""

    def __init__(self, handle):
        self.handle, self.total = handle, hashlib.sha256()

    def read(self, size: int = -1) -> bytes:
        chunk = self.handle.read(size)
        self.total.update(chunk)
        return chunk


def sql(work: Path, index: str, target: Path) -> None:
    entry = json.loads((work / "plan.json").read_text())["databases"][int(index)]
    source = work / "icerik" / entry["file"]
    with open(source, "rb") as probe:
        packed = probe.read(2) == b"\x1f\x8b"
    dropped = changed = 0
    choose = re.compile(rb"^\s*(/\*!\d+\s*)?((CREATE|DROP|ALTER)\s+DATABASE\b|USE\s+[`\w])", re.I)
    with (gzip.open if packed else open)(source, "rb") as given, open(target, "wb") as out:
        inside = False
        for line in given:
            data = inside or line[:6].upper() == b"INSERT"
            if not data and choose.match(line):
                dropped += 1
                continue
            if not data and b"utf8mb4_0900" in line:
                line, changed = re.sub(rb"utf8mb4_0900_\w+", b"utf8mb4_unicode_ci", line), changed + 1
            inside = data and not line.rstrip().endswith(b";")
            out.write(line)
    say(done=True, dropped=dropped, collations=changed)


def files(work: Path, index: str) -> None:
    base, entry = chosen(work, index)
    digests = open(work / f"ozet-{index}.jsonl", "w", encoding="utf-8", errors="surrogateescape")

    def add(item: tarfile.TarInfo, handle) -> None:
        reading = Hashing(handle)
        out.addfile(item, reading)
        digests.write(json.dumps({"p": item.name, "h": reading.total.hexdigest()}, ensure_ascii=True) + "\n")

    links = json.loads((work / "acilan.json").read_text())["links"]
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|", format=tarfile.PAX_FORMAT) as out:
        def info(path: str, kind: bytes, mode: int, mtime: float, size: int = 0) -> tarfile.TarInfo:
            item = tarfile.TarInfo(path)
            item.type, item.mode, item.mtime, item.size = kind, mode, mtime, size
            return item
        for one in entry["maps"]:
            root, skip = base / one["from"], set(one["skip"])
            join = lambda *names: "/".join(name for name in names if name)
            if root.is_file():
                state = root.stat()
                with open(root, "rb") as handle:
                    add(info(one["to"], tarfile.REGTYPE, state.st_mode & 0o777, state.st_mtime, state.st_size), handle)
                continue
            for folder, folders, names in os.walk(root):
                below = os.path.relpath(folder, root)
                below = "" if below == "." else below
                folders[:] = sorted(item for item in folders if join(below, item) not in skip)
                if below:
                    out.addfile(info(join(one["to"], below), tarfile.DIRTYPE, 0o755, os.stat(folder).st_mtime))
                for name in sorted(names):
                    path = os.path.join(folder, name)
                    state = os.lstat(path)
                    if not stat.S_ISREG(state.st_mode) or join(below, name) in skip:
                        continue
                    # Elle hazırlanan zip çoğu kez izin bilgisi taşımaz; sunucu dosyayı okuyabilmeli.
                    extra = 0o644 if entry.get("loose") and name not in ("wp-config.php", ".env") else 0
                    with open(path, "rb") as handle:
                        add(info(join(one["to"], below, name), tarfile.REGTYPE, state.st_mode & 0o755 | extra, state.st_mtime, state.st_size), handle)
            for link, target in links:
                if not link.startswith(one["from"] + "/"):
                    continue
                below = link[len(one["from"]) + 1:]
                if any(below == item or below.startswith(item + "/") for item in skip):
                    continue
                source = one.get("source")
                if source and target.startswith(source + "/"):  # sitenin kendi içini gösteren tam yol
                    target = os.path.relpath(target[len(source) + 1:], os.path.dirname(below) or ".")
                inside = os.path.normpath(join(one["to"], os.path.dirname(below), target))
                if target.startswith("/") or inside.startswith(".."):
                    print(f"BAĞ {show(below)} → {show(target)}", file=sys.stderr)
                    continue
                item = info(join(one["to"], below), tarfile.SYMTYPE, 0o777, time.time())
                item.linkname = target
                out.addfile(item)


def mail(work: Path, index: str, site: Path, only: str) -> None:
    base, entry = chosen(work, index)
    done = {"messages": 0, "bytes": 0, "already": 0, "boxes": {}}
    for box in entry["mailboxes"]:
        if not box["path"] or (only and box["local"] != only):
            continue
        source, target = base / box["path"], site / "mail" / box["local"]
        if target.is_symlink() or target.parent.is_symlink():
            raise Problem("Posta klasörü bir bağ; taşıma durduruldu.")
        memory = work / f"tasinan-{entry['name']}-{box['local']}.txt"
        seen = set(memory.read_text().splitlines()) if memory.is_file() else set()
        added, folders = 0, []
        with open(memory, "a", encoding="utf-8", errors="surrogateescape") as note:
            for folder, _, _ in os.walk(source):
                if os.path.basename(folder) not in ("cur", "new"):
                    continue
                parent = Path(folder).parent.relative_to(source).as_posix()
                # İki tarafta da Maildir++ kullanılır: alt klasörler ".Üst.Alt" adlı kardeş klasörlerdir.
                if parent != "." and (not parent.startswith(".") or "/" in parent):
                    continue
                room = target / parent
                for sub in ("cur", "new", "tmp"):
                    (room / sub).mkdir(parents=True, exist_ok=True, mode=0o700)
                name = "" if parent == "." else parent
                if name and name not in folders:
                    folders.append(name)
                    (room / "maildirfolder").touch(0o600)
                here = {item.partition(":2,")[0] for sub in ("cur", "new") for item in os.listdir(room / sub)}
                kind = os.path.basename(folder)
                for file in sorted(os.listdir(folder)):
                    path, key = os.path.join(folder, file), file.partition(":2,")[0]
                    mark = f"{name}/{key}"
                    if mark in seen or key in here:
                        done["already"] += 1
                        continue
                    if not stat.S_ISREG(os.lstat(path).st_mode):
                        continue
                    temporary = room / "tmp" / key[:200]
                    shutil.copyfile(path, temporary, follow_symlinks=False)
                    os.chmod(temporary, 0o600)
                    state = os.stat(path)
                    os.utime(temporary, (state.st_mtime, state.st_mtime))
                    # Özel etiket harfleri kaynağın dizin dosyasına bağlıdır; yalnız standart bayraklar taşınır.
                    base_name, mark_, flags = file.partition(":2,")
                    final = f"{base_name}:2,{''.join(sorted(set(flags) & set('DFPRST')))}" if kind == "cur" or mark_ else base_name
                    os.rename(temporary, room / ("cur" if ":2," in final else "new") / final)
                    note.write(mark + "\n")
                    added += 1
                    done["bytes"] += state.st_size
        listing = target / "subscriptions"
        if target.is_dir() and not listing.exists():
            listing.write_text("V\t2\n\n" + "".join("\t".join(name[1:].split(".")) + "\n" for name in sorted(folders)))
        done["messages"] += added
        done["boxes"][box["local"]] = added
    say(done=True, **{key: value for key, value in done.items()})


if __name__ == "__main__":
    os.umask(0o077)
    try:
        match sys.argv[1:]:
            case ["unpack", work, limit, *archives] if archives:
                unpack(Path(work), int(limit), archives)
            case ["analyze", work, *rest]:
                analyze(Path(work), json.loads(rest[0]) if rest else {})
            case ["sql", work, index, target]:
                sql(Path(work), index, Path(target))
            case ["files", work, index]:
                files(Path(work), index)
            case ["mail", work, index, site, *rest]:
                mail(Path(work), index, Path(site), rest[0] if rest else "")
            case _:
                sys.exit(__doc__)
    except Problem as problem:
        sys.exit(f"HATA: {problem}")
    except OSError as problem:
        sys.exit(f"HATA: {problem.strerror or problem}{f' ({problem.filename})' if problem.filename and problem.errno != 28 else ''}")
