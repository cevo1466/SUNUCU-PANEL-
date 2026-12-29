#!/usr/bin/env python3
"""ops/scripts/site-files.py index|import|database <alan adı>

Parça parça geri yüklemenin dosya işleri. Site kendi kullanıcısındaysa onun yetkisiyle, değilse panel
kullanıcısıyla çalışır; root yalnız kullanıcıyı seçer. Hiçbir bağ (symlink) izlenmez, `mail/` klasörüne girilmez.

  index   stdin: {"paths": ["public/a", ...]}. Bugünkü dosyaları özetleriyle yazar (satır başına bir JSON).
  import  stdin: tek satır ayar ({"dest": "", "conflict": "replace|skip|both", "stamp": "...", "fast": false}) ve ardından tar.
          fast: boyutu ve tarihi aynı olan dosya yeniden yazılmaz (taşımada son fark).
          Değişecek dosya silinmez; `geri-yukleme-oncesi-<stamp>/` klasörüne taşınır.
  database stdin: {"root": "public", "from": {"name", "user"}, "to": {"name", "user", "password"}}. Taşınan sitenin wp-config.php ve
          .env dosyasındaki veritabanı adını düzeltir; yalnız eski adı kullanan dosyaya dokunur.
"""
import errno
import hashlib
import json
import os
import re
import stat
import sys
import tarfile
from pathlib import Path

from ctl_lib import Failure, need_domain

VHOSTS = Path("/var/www/vhosts")
USERS = Path("/var/lib/panel-state/site-users")
FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def drop(domain: str) -> None:
    try:
        uid = int((USERS / domain).read_text())
    except (OSError, ValueError):
        uid = VHOSTS.stat().st_uid  # yalıtılmamış sitenin dosyaları panel kullanıcısınındır; adı kurulumdan kuruluma değişir
    if uid < 1000:
        raise SystemExit("HATA: Site kullanıcısı okunamadı.")
    os.setgroups([])
    os.setresgid(uid, uid, uid)
    os.setresuid(uid, uid, uid)
    os.umask(0o022)


def parts(path: str) -> list:
    found = [part for part in path.split("/") if part not in ("", ".")]
    if ".." in found or "\0" in path or found[:1] == ["mail"]:
        raise SystemExit(f"HATA: Bu yol kullanılamaz: {path[:200]}")
    return found


def enter(root: int, names: list, create: bool = False) -> int:
    """Klasörlere tek tek, bağ izlemeden girer. Kökü değiştiren bir bağ işlemi durdurur."""
    at = os.dup(root)
    for name in names:
        try:
            following = os.open(name, FLAGS, dir_fd=at)
        except FileNotFoundError:
            if not create:
                os.close(at)
                raise
            os.mkdir(name, 0o755, dir_fd=at)
            following = os.open(name, FLAGS, dir_fd=at)
        except BaseException:
            os.close(at)
            raise
        os.close(at)
        at = following
    return at


def digest(at: int, name: str) -> str:
    total = hashlib.sha256()
    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=at), "rb") as handle:
        while chunk := handle.read(1 << 20):
            total.update(chunk)
    return total.hexdigest()


def walk(at: int, name: str, path: str) -> None:
    info = os.stat(name, dir_fd=at, follow_symlinks=False)
    entry = {"p": path, "m": stat.S_IMODE(info.st_mode)}
    if stat.S_ISLNK(info.st_mode):
        entry.update(t="l", l=os.readlink(name, dir_fd=at))
    elif stat.S_ISREG(info.st_mode):
        try:
            entry.update(t="f", s=info.st_size, h=digest(at, name))
        except OSError:
            entry.update(t="f", s=info.st_size, h=None)
    elif stat.S_ISDIR(info.st_mode):
        entry["t"] = "d"
    else:
        return
    print(json.dumps(entry, ensure_ascii=False))
    if entry["t"] == "d":
        try:
            below = os.open(name, FLAGS, dir_fd=at)
        except OSError:
            return
        try:
            for child in sorted(os.listdir(below)):
                walk(below, child, f"{path}/{child}")
        finally:
            os.close(below)


def index(root: int, options: dict) -> None:
    for path in options.get("paths") or []:
        names = parts(path)
        try:
            at = enter(root, names[:-1])
        except OSError:
            continue
        try:
            if names:
                walk(at, names[-1], "/".join(names))
            else:
                for child in sorted(os.listdir(at)):
                    if child != "mail":
                        walk(at, child, child)
        except FileNotFoundError:
            pass
        finally:
            os.close(at)


def database(root: int, options: dict) -> None:
    before, after, folder = options["from"], options["to"], parts(options.get("root") or "")
    php = lambda key, value: (re.compile(r"(define\(\s*['\"]" + key + r"['\"]\s*,\s*)(['\"])((?:(?!\2).)*)\2"), lambda found: f"{found[1]}'{value}'")
    env = lambda key, value: (re.compile(rf"^({key}=)(.*)$", re.M), lambda found: f'{found[1]}"{value}"')
    changed = []
    for name, rules, old in (
        ("wp-config.php", [php("DB_NAME", after["name"]), php("DB_USER", after["user"]), *([php("DB_PASSWORD", after["password"])] if after.get("password") else [])], re.compile(r"define\(\s*['\"]DB_NAME['\"]\s*,\s*['\"]" + re.escape(before["name"]) + r"['\"]")),
        (".env", [env("DB_DATABASE", after["name"]), env("DB_USERNAME", after["user"]), *([env("DB_PASSWORD", after["password"])] if after.get("password") else [])], re.compile(rf"^DB_DATABASE=['\"]?{re.escape(before['name'])}['\"]?\s*$", re.M)),
    ):
        for place_ in ([*folder], [*folder][:-1]):  # ayar dosyası yayın klasörünün bir üstünde de durabilir
            try:
                at = enter(root, place_)
            except OSError:
                continue
            try:
                with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=at), "r", encoding="utf-8", errors="surrogateescape", newline="") as handle:
                    content, mode = handle.read(1 << 20), stat.S_IMODE(os.fstat(handle.fileno()).st_mode)
                if not old.search(content):
                    continue
                for pattern, value in rules:
                    content = pattern.sub(value, content, count=1)
                temporary = f".sp-ayar-{os.getpid()}"
                with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode, dir_fd=at), "w", encoding="utf-8", errors="surrogateescape", newline="") as out:
                    out.write(content)
                os.rename(temporary, name, src_dir_fd=at, dst_dir_fd=at)
                changed.append("/".join([*place_, name]))
            except OSError:
                continue
            finally:
                os.close(at)
    print(json.dumps({"changed": changed}))


def exists(at: int, name: str):
    try:
        return os.stat(name, dir_fd=at, follow_symlinks=False)
    except FileNotFoundError:
        return None


def receive(root: int, options: dict) -> None:
    conflict, stamp, dest = options.get("conflict"), options.get("stamp", ""), parts(options.get("dest") or "")
    if conflict not in ("replace", "skip", "both") or not re.fullmatch(r"[0-9TZ-]{10,30}", stamp):
        raise SystemExit("HATA: Geri yükleme seçeneği geçersiz.")
    safe, done = f"geri-yukleme-oncesi-{stamp}", {"written": 0, "skipped": 0, "kept_old": 0, "renamed": 0, "failed": []}
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as archive:
        for item in archive:
            names = dest + parts(item.name)
            if not names:
                continue
            try:
                place(root, archive, item, names, conflict, stamp, safe, done, options.get("fast") is True)
            except OSError as err:
                # Bir dosya yazılamadı diye geri kalanı yarıda bırakılmaz; hangisi olduğu sonuçta görünür.
                if err.errno == errno.ENOSPC or len(done["failed"]) >= 50:
                    raise
                done["failed"].append(f"{'/'.join(names)}: {err.strerror}")
    print(json.dumps({**done, "kept_in": safe if done["kept_old"] else None}))


def place(root: int, archive, item, names: list, conflict: str, stamp: str, safe: str, done: dict, fast: bool) -> None:
    at = enter(root, names[:-1], create=True)
    try:
        name, live = names[-1], exists(at, names[-1])
        if item.isdir():
            if live and stat.S_ISDIR(live.st_mode):
                return
            if live:
                if conflict == "skip":
                    done["skipped"] += 1
                    return
                away(root, at, names, safe)
                done["kept_old"] += 1
            os.mkdir(name, item.mode & 0o775 | 0o700, dir_fd=at)
            return
        if not (item.isfile() or item.issym()):
            return  # sabit bağ ve aygıt dosyası geri yüklenmez
        if live and (conflict == "skip" or fast and item.isfile() and stat.S_ISREG(live.st_mode) and live.st_size == item.size and int(live.st_mtime) == int(item.mtime)):
            done["skipped"] += 1
            return
        temporary = f".sp-geri-{os.getpid()}"
        try:
            if item.issym():
                os.symlink(item.linkname, temporary, dir_fd=at)
            else:
                with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=at), "wb") as out:
                    source = archive.extractfile(item)
                    while chunk := source.read(1 << 20):
                        out.write(chunk)
                    os.fchmod(out.fileno(), item.mode & 0o777)
                os.utime(temporary, (item.mtime, item.mtime), dir_fd=at)
            # Eski dosya, yenisi diske tamamen yazıldıktan sonra kenara alınır.
            if live and conflict == "both":
                stem, dot, ext = name.rpartition(".")
                name = f"{stem}.yedek-{stamp}.{ext}" if dot and stem else f"{name}.yedek-{stamp}"
                done["renamed"] += 1
            elif live:
                away(root, at, names, safe)
                done["kept_old"] += 1
            os.rename(temporary, name, src_dir_fd=at, dst_dir_fd=at)
        except BaseException:
            try:
                os.unlink(temporary, dir_fd=at)
            except OSError:
                pass
            raise
        done["written"] += 1
    finally:
        os.close(at)


def away(root: int, at: int, names: list, safe: str) -> None:
    box = enter(root, [safe, *names[:-1]], create=True)
    try:
        os.rename(names[-1], names[-1], src_dir_fd=at, dst_dir_fd=box)
    finally:
        os.close(box)


if __name__ == "__main__":
    command = (sys.argv + [""])[1]
    if command not in ("index", "import", "database"):
        sys.exit(__doc__)
    try:
        domain = need_domain((sys.argv + ["", ""])[2])
    except Failure as err:
        sys.exit(f"HATA: {err}")
    drop(domain)
    # Seçenekler tek satırdır; tar gövdesi hemen arkasından gelir. Tamponlu okuma gövdeyi yutmaz, aynı akış sürer.
    given = json.loads(sys.stdin.buffer.readline(4 << 20) or b"{}")
    try:
        folder = os.open(VHOSTS / domain, FLAGS)
    except OSError:
        sys.exit("HATA: Site klasörü açılamadı.")
    try:
        {"index": index, "import": receive, "database": database}[command](folder, given)
    except (OSError, tarfile.TarError) as err:
        sys.exit(f"HATA: {err.strerror if isinstance(err, OSError) and err.strerror else err}")
