#!/usr/bin/env python3
"""ops/scripts/php-ctl.py <komut>

PHP sürümleri ve eklentileri. Eklenti bir sürümün TAMAMINDA geçerlidir: o sürümü
kullanan bütün siteler etkilenir. Değişiklik önce denenir, havuzlar yanıt vermezse
eski hâline döner.

  status                          sürümler, eklentiler ve kullanan site sayısı (JSON)
  version  <83|84|85> <on|off>    sürümü yeni seçimlere açar/kapatır; kullanılırken kapatılamaz
  extension <83|84|85> <ad> <on|off>   eklentiyi açar (gerekirse kurar) veya kapatır
  apply                           stdin: php.json; yedekteki seçimleri tek tek dener
  restore                         açılışta kayıtlı seçimleri yeniden uygular
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from ctl_lib import Failure, Lock, main, read_json, run, write  # noqa: E402

STATE = Path("/var/lib/panel-state/php")
SITE_PHP = Path("/var/lib/panel-state/site-php")
REGISTRY = Path("/var/lib/panel-state/site-users")
SOCKETS = Path("/var/www/vhosts/.sp-php")
VERSIONS = ("83", "84", "85")
DEFAULT = "84"
# Alpine paketi olan, ek kurulabilir eklentiler. Listede olmayan ad kurulamaz.
OPTIONAL = {
    "imagick": "pecl-imagick", "apcu": "pecl-apcu", "memcached": "pecl-memcached", "mongodb": "pecl-mongodb", "imap": "imap",
    "ldap": "ldap", "gmp": "gmp", "bz2": "bz2", "xsl": "xsl", "snmp": "snmp", "tidy": "tidy", "sqlite3": "sqlite3",
    "pdo_sqlite": "pdo_sqlite", "posix": "posix", "shmop": "shmop", "sysvsem": "sysvsem", "sysvshm": "sysvshm",
    "sysvmsg": "sysvmsg", "enchant": "enchant", "dba": "dba", "odbc": "odbc", "ssh2": "pecl-ssh2", "yaml": "pecl-yaml",
}
# Panelin kendisi ve WordPress bunlarsız çalışmaz; kapatılamaz.
CORE = {"mysqli", "mysqlnd", "pdo", "pdo_mysql", "openssl", "curl", "mbstring", "session", "json", "opcache", "ctype", "tokenizer", "dom", "xml", "phar", "iconv"}
# Yüklenmesi için önce başka eklenti gerekenler (PHP'nin kendi bağımlılık listesinden).
NEEDS = {
    "pdo_mysql": {"pdo", "mysqlnd"}, "mysqli": {"mysqlnd"}, "pdo_pgsql": {"pdo"}, "pdo_sqlite": {"pdo", "sqlite3"},
    "xmlreader": {"dom"}, "xsl": {"dom"}, "redis": {"igbinary", "msgpack", "session"}, "memcached": {"igbinary", "msgpack", "session"},
}


def need_version(value: str) -> str:
    if value not in VERSIONS:
        raise Failure("Desteklenmeyen PHP sürümü.")
    return value


def conf_dir(version: str) -> Path:
    return Path(f"/etc/php{version}/conf.d")


def ini_files(version: str) -> dict:
    """{eklenti: (dosya, açık mı)}; ad, dosyanın yüklediği .so'dan okunur."""
    found = {}
    for file in sorted(conf_dir(version).glob("*.ini*")):
        on = file.suffix == ".ini"
        if not on and file.suffix != ".off":
            continue
        for match in re.finditer(r"^\s*(?:zend_)?extension\s*=\s*\"?(?:.*/)?([A-Za-z0-9_]+)(?:\.so)?", file.read_text(), re.M):
            found[match[1].lower()] = (file, on)
    return found


def sites() -> dict:
    """{sürüm: [domain]} — kayıt FPM'in kullandığı dosyadır, veritabanı değil."""
    out = {version: [] for version in VERSIONS}
    for entry in sorted(REGISTRY.iterdir()) if REGISTRY.is_dir() else []:
        try:
            version = (SITE_PHP / entry.name).read_text().splitlines()[0].removeprefix("version=")
        except (OSError, IndexError):
            version = DEFAULT
        out.setdefault(version if version in VERSIONS else DEFAULT, []).append(entry.name)
    return out


def saved() -> dict:
    return read_json(STATE / "php.json", {"off_versions": [], "extensions": {}})


def loaded(version: str) -> set:
    """Gerçekten yüklenen eklentiler; uyarı varsa eklenti bozuktur."""
    done = run(f"/usr/bin/php{version}", "-d", "display_errors=stderr", "-d", "display_startup_errors=1", "-r", "echo implode(' ', array_map('strtolower', get_loaded_extensions()));", check=False)
    if done.returncode != 0 or "Unable to load dynamic library" in done.stderr or "Cannot load" in done.stderr:
        raise Failure("Eklenti yüklenemedi: " + (done.stderr.strip().splitlines() or ["bilinmeyen neden"])[-1][:300])
    return {name.replace("zend opcache", "opcache") for name in done.stdout.replace("zend opcache", "opcache").split()}


def status(_args):
    used, state = sites(), saved()
    out = []
    for version in VERSIONS:
        if not Path(f"/usr/sbin/php-fpm{version}").exists():
            continue
        files, active = ini_files(version), loaded(version)
        full = run(f"/usr/bin/php{version}", "-r", "echo PHP_VERSION;").stdout.strip()
        names = sorted(set(files) | set(OPTIONAL))
        out.append({
            "id": version, "name": f"{version[0]}.{version[1]}", "full": full, "enabled": version not in state["off_versions"],
            "sites": used[version], "builtin": sorted(active - set(files)),
            "extensions": [{
                "name": name, "installed": name in files, "enabled": name in active, "locked": name in CORE,
                "needs": sorted(NEEDS.get(name, ())), "needed_by": sorted(other for other in active if name in NEEDS.get(other, ())),
            } for name in names],
        })
    return {"default": f"{DEFAULT[0]}.{DEFAULT[1]}", "versions": out}


def set_version(args):
    version, on = need_version(args[0]), switch(args[1])
    users, state = sites()[version], saved()
    if not on and version == DEFAULT:
        raise Failure("Varsayılan PHP sürümü kapatılamaz.")
    if not on and users:
        raise Failure(f"Bu sürümü {len(users)} site kullanıyor ({', '.join(users[:5])}). Önce siteleri başka sürüme geçirin.")
    state["off_versions"] = sorted(set(state["off_versions"]) - {version} | (set() if on else {version}))
    write(STATE / "php.json", json.dumps(state))
    return {"ok": True}


def switch(value: str) -> bool:
    if value not in ("on", "off"):
        raise Failure("Durum on veya off olmalı.")
    return value == "on"


def reload_pools(version: str) -> None:
    """Sürümün ana süreci çalışıyorsa yeniden yükler ve sitelerin havuzlarını tek tek yoklar."""
    run(f"/usr/sbin/php-fpm{version}", "-t", "--fpm-config", f"/etc/php{version}/php-fpm.conf")
    run(str(HERE / "site-user.sh"), "reload", timeout=120)
    for domain in sites()[version]:
        uid = (REGISTRY / domain).read_text().strip()
        socket = SOCKETS / (f"{uid}.sock" if version == DEFAULT else f"{uid}-{version}.sock")
        for _ in range(3):
            if subprocess.run([sys.executable, str(HERE / "fcgi.py"), str(socket), "/sp-ping"], capture_output=True, text=True).stdout.strip() == "pong":
                break
        else:
            raise Failure(f"{domain} sitesinin PHP havuzu yanıt vermedi.")


def toggle(version: str, name: str, on: bool) -> list:
    """Dosyaları değiştirir; geri almak için yapılanları döner."""
    done, files = [], ini_files(version)
    wanted = sorted(NEEDS.get(name, ())) + [name] if on else [name]
    for item in wanted:
        if item not in files:
            continue
        file, enabled = files[item]
        if enabled != on:
            target = file.with_suffix(".ini") if on else file.with_name(file.name + ".off")
            if on:
                target = file.with_name(file.name.removesuffix(".off"))
            file.rename(target)
            done.append((target, file))
    return done


def install(version: str, name: str, offline: bool = False) -> None:
    package = f"php{version}-{OPTIONAL[name]}"
    cache = STATE / "apk" / f"{version}-{name}"
    cached = sorted(str(path) for path in cache.glob("*.apk"))
    if offline and cached and run("apk", "add", "--no-network", *cached, check=False, timeout=120).returncode == 0:
        return
    run("apk", "add", "--no-cache", package, timeout=300)
    # Konteyner yeniden kurulunca paket ağ olmadan da geri gelsin.
    cache.mkdir(parents=True, exist_ok=True)
    run("apk", "fetch", "--no-cache", "-R", "-o", str(cache), package, check=False, timeout=300)


def extension(args):
    version, name, on = need_version(args[0]), args[1], switch(args[2])
    files = ini_files(version)
    if name not in files and name not in OPTIONAL:
        raise Failure("Bu eklenti desteklenmiyor.")
    if not on and name in CORE:
        raise Failure("Bu eklenti panel ve siteler için zorunlu; kapatılamaz.")
    active = loaded(version)
    if not on:
        users = sorted(other for other in active if name in NEEDS.get(other, ()))
        if users:
            raise Failure(f"Önce buna bağlı eklentileri kapatın: {', '.join(users)}.")
    for need in NEEDS.get(name, ()) if on else ():
        if need not in files and need in OPTIONAL and need not in active:
            install(version, need)
    if on and name not in files:
        install(version, name)
    done = toggle(version, name, on)
    try:
        now = loaded(version)
        if on != (name in now):
            raise Failure("Eklenti istenen duruma geçmedi." if on else "Eklenti PHP'ye gömülü, kapatılamaz.")
        reload_pools(version)
    except Failure as error:
        for target, original in reversed(done):
            target.rename(original)
        if on and name not in files:
            for item, (file, enabled) in ini_files(version).items():
                if item == name and enabled:
                    file.rename(file.with_name(file.name + ".off"))
        run(str(HERE / "site-user.sh"), "reload", check=False, timeout=120)
        raise Failure(f"Değişiklik geri alındı. {error}") from None
    state = saved()
    state["extensions"].setdefault(version, {})[name] = on
    for need in NEEDS.get(name, ()) if on else ():
        state["extensions"][version][need] = True
    write(STATE / "php.json", json.dumps(state))
    return {"ok": True, "sites": sites()[version]}


def restore(_args):
    failed = []
    for version, choices in saved()["extensions"].items():
        if version not in VERSIONS or not Path(f"/usr/sbin/php-fpm{version}").exists():
            continue
        for name, on in choices.items():
            try:
                if on and name not in ini_files(version) and name in OPTIONAL:
                    install(version, name, offline=True)
                toggle(version, name, on)
                loaded(version)
            except (Failure, OSError) as error:
                toggle(version, name, not on)
                failed.append(f"PHP {version} {name}: {error}")
    for line in failed:
        print(f"  ! {line}", file=sys.stderr)
    return {"failed": failed}


def apply(_args):
    wanted, failed = json.loads(sys.stdin.read(100_000)), []
    for version, choices in (wanted.get("extensions") or {}).items():
        for name, on in choices.items():
            try:
                extension([version, name, "on" if on else "off"])
            except (Failure, KeyError) as error:
                failed.append(f"PHP {version} {name}: {error}")
    for version in wanted.get("off_versions") or []:
        try:
            set_version([version, "off"])
        except Failure as error:
            failed.append(str(error))
    if failed:
        raise Failure("; ".join(failed)[:600])
    return {"ok": True}


if __name__ == "__main__":
    os.umask(0o022)
    lock = Lock(Path("/run/studio-php/ctl.lock"), "Başka bir PHP işlemi sürüyor; biraz sonra tekrar deneyin.")
    sys.exit(main(__doc__, {"status": status}, {"version": set_version, "extension": extension, "restore": restore, "apply": apply}, lock))
