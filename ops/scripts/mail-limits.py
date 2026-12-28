#!/usr/bin/env python3
"""ops/scripts/mail-limits.py status | save | sweep

Hesap ve alan adı başına gönderim limitleri.

Kimliği doğrulanan gönderimi (SMTP, webmail) mail_policy.py kabul anında sayar.
Sitelerin PHP mail() gönderimi SMTP'den geçmez; dakikalık `sweep` onu posta
günlüğünden sayar ve limiti aşan sitenin sendmail iznini süresi dolana dek kaldırır
(Postfix authorized_submit_users). Ele geçirilen siteden spam çoğunlukla bu yolla çıkar.

  save    stdin: mail_policy.DEFAULTS biçiminde ayarlar
"""
import json
import os
import pwd
import re
import subprocess
import sys
import time
from pathlib import Path

from ctl_lib import Failure, Lock, main, need_domain, run, write
from mail_policy import CONFIG, COUNTERS, DAY, STATE, connect, limits, load, used

HERE = Path(__file__).resolve().parent
LOCK = Lock(STATE / ".lock", "Gönderim limitleri şu an güncelleniyor; yeniden deneyin.")
SITE_USERS = Path("/var/lib/panel-state/site-users")
MAIL_LOG = Path("/var/lib/panel-state/log/system.log")
SERVICE = "panel-policy/unix"
# HERE sürüm dizinine çözülür ve güncellemede silinebilir; Postfix ayarına değişmeyen yol yazılır.
POLICY = "/opt/panel-template/ops/scripts/mail_policy.py"
# postfix kullanıcısı bu iş için kullanılamaz (spawn(8)); `mail` başka hiçbir dosyanın sahibi değildir.
RUN_AS = "mail"
CHECK = "check_policy_service { unix:private/panel-policy, default_action=DUNNO, timeout=5s }"
MAX_LIMIT = 100_000
ADDRESS = re.compile(r"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9.-]{3,253}$")
PICKUP = re.compile(r" postfix/pickup\[\d+\]: ([0-9A-Za-z]{6,20}): uid=(\d+) ")
QUEUED = re.compile(r" postfix/qmgr\[\d+\]: ([0-9A-Za-z]{6,20}): from=.*nrcpt=(\d+) \(queue active\)")
FAILED = re.compile(r"^(\w+ +\d+ [\d:]+) .*smtpd\[\d+\]: warning: \S*\[([0-9a-fA-F.:]+)\]: SASL \S+ authentication failed:.*?(?:sasl_username=(\S+))?$")
REASONS = {"account-hour": "saatlik hesap limiti", "account-day": "günlük hesap limiti", "domain-hour": "saatlik alan adı limiti",
           "domain-day": "günlük alan adı limiti", "own-domain": "başka alan adından gönderme"}


# --- Postfix bağlantısı ---

def restrictions() -> str:
    return run("postconf", "-h", "smtpd_end_of_data_restrictions").stdout.strip()


def attach(enabled: bool) -> None:
    """Denetimi Postfix'e bağlar veya çözer; başkasının eklediği kısıtlara dokunmaz."""
    others = restrictions().replace(CHECK, "").strip(" ,")
    wanted = ", ".join(part for part in (CHECK if enabled else "", others) if part)
    service = f"panel-policy unix - n n - 0 spawn user={RUN_AS} argv=/usr/bin/python3 {POLICY}"
    if enabled:
        run("postconf", "-M", f"{SERVICE}={service}")
    run("postconf", "-e", f"smtpd_end_of_data_restrictions = {wanted}")
    if not enabled:
        run("postconf", "-MX", SERVICE, check=False)
        allow_submit([])
    run("postfix", "check")
    run("postfix", "reload")


def allow_submit(blocked: list) -> bool:
    """`blocked` sistem kullanıcılarına sendmail'i kapatır; değiştiyse True. Postfix bunu yeniden yüklemeden okur."""
    wanted = ", ".join([f"!{name}" for name in sorted(blocked)] + ["static:anyone"])
    if run("postconf", "-h", "authorized_submit_users").stdout.strip() == wanted:
        return False
    run("postconf", "-e", f"authorized_submit_users = {wanted}")
    return True


def prepare() -> None:
    """Sayaç dosyasını denetimi çalıştıran kullanıcıya verir."""
    owner = pwd.getpwnam(RUN_AS)
    # Denetim ayarı okur ama değiştiremez; yazabildiği tek yer sayaç dizinidir.
    os.chown(STATE, 0, owner.pw_gid)
    STATE.chmod(0o750)
    COUNTERS.parent.mkdir(exist_ok=True)
    os.chown(COUNTERS.parent, owner.pw_uid, owner.pw_gid)
    COUNTERS.parent.chmod(0o700)
    connect().close()
    os.chown(COUNTERS, owner.pw_uid, owner.pw_gid)
    COUNTERS.chmod(0o600)


# --- PHP gönderimi ---

def site_users() -> dict:
    """uid → (alan adı, sistem kullanıcısı)"""
    found = {}
    for path in SITE_USERS.glob("*"):
        uid = path.read_text().strip()
        if uid.isdigit():
            found[int(uid)] = (path.name.lower(), f"sp{uid}")
    return found


def new_lines(db) -> list:
    """Günlüğün son okumadan bu yana eklenen satırları; dosya döndüyse eskisinin kuyruğu da okunur."""
    if not MAIL_LOG.exists():
        return []
    row = db.execute("SELECT value FROM cursor WHERE name = 'mail-log'").fetchone()
    inode, offset = map(int, row[0].split(":")) if row else (0, 0)
    chunks, current = [], MAIL_LOG.stat()
    if row and inode != current.st_ino:
        previous = MAIL_LOG.with_name("system.log.0")
        if previous.exists() and previous.stat().st_ino == inode:
            with open(previous, "rb") as handle:
                handle.seek(offset)
                chunks.append(handle.read())
        offset = 0
    with open(MAIL_LOG, "rb") as handle:
        # İlk açılışta geçmiş sayılmaz; yarım son satır bir sonraki tura kalır.
        handle.seek(offset if row and offset <= current.st_size else current.st_size if not row else 0)
        chunk = handle.read()
        end = chunk.rfind(b"\n") + 1
        chunks.append(chunk[:end])
        position = handle.tell() - len(chunk) + end
    db.execute("INSERT OR REPLACE INTO cursor VALUES ('mail-log', ?)", (f"{current.st_ino}:{position}",))
    return b"".join(chunks).decode("utf-8", "replace").splitlines()


def count_php(db, now: float) -> None:
    users, submitted, recipients = site_users(), {}, {}
    for line in new_lines(db):
        if match := PICKUP.search(line):
            submitted[match[1]] = int(match[2])
        elif match := QUEUED.search(line):
            recipients[match[1]] = max(int(match[2]), recipients.get(match[1], 0))
    for entry, uid in submitted.items():
        if uid in users:
            domain = users[uid][0]
            db.execute("INSERT INTO sent VALUES (?, ?, ?, ?)", (now, f"php:{domain}", domain, recipients.get(entry, 1)))


def over(db, config: dict, domain: str, now: float):
    limit = limits(config, domain, "domain")
    for period, total in zip(("hour", "day"), used(db, "domain", domain, now)):
        if limit[period] and total >= limit[period]:
            return f"domain-{period}"
    return None


def sweep(_) -> dict:
    config, now = load(), time.time()
    if not config["enabled"]:
        return {"enabled": False}
    db = connect()
    try:
        db.execute("BEGIN IMMEDIATE")
        count_php(db, now)
        blocked = {}
        for domain, user in site_users().values():
            if reason := over(db, config, domain, now):
                blocked[user] = (domain, reason)
        known = run("postconf", "-h", "authorized_submit_users").stdout
        for user, (domain, reason) in blocked.items():
            if f"!{user}," not in known:
                db.execute("INSERT INTO refused (at, account, domain, reason) VALUES (?, ?, ?, ?)", (now, f"php:{domain}", domain, reason))
        db.execute("DELETE FROM sent WHERE at < ?", (now - 2 * DAY,))
        db.execute("DELETE FROM refused WHERE at < ?", (now - 30 * DAY,))
        # Aynı hesap için günde bir bildirim yeter.
        fresh = db.execute("""SELECT account, reason, COUNT(*) FROM refused WHERE notified = 0 AND account NOT IN
            (SELECT account FROM refused WHERE notified = 1 AND at > ?) GROUP BY account""", (now - DAY,)).fetchall()
        db.execute("UPDATE refused SET notified = 1 WHERE notified = 0")
        db.execute("COMMIT")
    finally:
        db.close()
    allow_submit(list(blocked))
    if fresh:
        names = "\n".join(f"{account.replace('php:', 'PHP, ')}: {REASONS[reason]}" for account, reason, _ in fresh[:10])
        subprocess.run(["node", str(HERE / "notify.mjs"), "Gönderim limiti aşıldı", f"{names}\nGönderim durduruldu. Hesabın veya sitenin ele geçirilmediğini kontrol edin."],
                       check=False, timeout=60, env={**os.environ, "PANEL_ROOT": "/var/www/vhosts/studio-panel"}, stdout=subprocess.DEVNULL)
    return {"enabled": True, "blocked": sorted(domain for domain, _ in blocked.values())}


# --- panel ---

def auth_failures() -> list:
    """Posta sunucusunda tutmayan girişler, hesap ve adres başına (elde kalan günlükten)."""
    found = {}
    for name in ("system.log.0", "system.log"):
        path = MAIL_LOG.with_name(name)
        if not path.exists():
            continue
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if "authentication failed" in line and (match := FAILED.match(line.rstrip("\n"))):
                    account = "" if match[3] in (None, "(unavailable)") else match[3]
                    item = found.setdefault((account, match[2]), {"account": account, "address": match[2], "count": 0, "last": ""})
                    item["count"] += 1
                    item["last"] = match[1]
    return sorted(found.values(), key=lambda item: item["count"], reverse=True)[:100]


def status(_) -> dict:
    config, now = load(), time.time()
    result = {"config": config, "attached": CHECK in restrictions(), "accounts": [], "domains": [], "refused": [], "auth_failures": auth_failures()}
    if not COUNTERS.exists():
        return result
    db = connect()
    try:
        for column, kind in (("account", "accounts"), ("domain", "domains")):
            for (name,) in db.execute(f"SELECT {column} FROM sent WHERE at > ? GROUP BY {column} ORDER BY SUM(count) DESC LIMIT 200", (now - DAY,)).fetchall():
                hour, day = used(db, column, name, now)
                result[kind].append({"name": name, "hour": hour, "day": day})
        result["refused"] = [dict(zip(("account", "reason", "count", "at"), row)) for row in db.execute(
            "SELECT account, reason, COUNT(*), MAX(at) FROM refused WHERE at > ? GROUP BY account, reason ORDER BY MAX(at) DESC LIMIT 100", (now - 7 * DAY,))]
    finally:
        db.close()
    return result


def clean_limit(value) -> dict:
    limit = {period: value.get(period) for period in ("hour", "day")} if isinstance(value, dict) else {}
    if not limit or not all(type(number) is int and 0 <= number <= MAX_LIMIT for number in limit.values()):
        raise Failure(f"Limit 0 ile {MAX_LIMIT} arasında olmalı (0 sınırsız).")
    return limit


def save(_) -> dict:
    data = json.loads(sys.stdin.read(500_000))
    overrides = data.get("overrides") or {}
    if not isinstance(overrides, dict) or len(overrides) > 1000:
        raise Failure("Geçersiz özel limitler.")
    for name in overrides:
        if not (ADDRESS.match(name) if "@" in name else need_domain(name) == name):
            raise Failure(f"Geçersiz hesap veya alan adı: {name[:80]}")
    config = {"enabled": data.get("enabled") is True, "own_domain": data.get("own_domain") is True, "account": clean_limit(data.get("account")),
              "domain": clean_limit(data.get("domain")), "overrides": {name: clean_limit(value) for name, value in overrides.items()}}
    before = load()
    prepare()
    write(CONFIG, json.dumps(config))
    try:
        if config["enabled"] != before["enabled"] or config["enabled"] != (CHECK in restrictions()):
            attach(config["enabled"])
    except Failure:
        write(CONFIG, json.dumps(before))
        attach(before["enabled"])
        raise
    return {"ok": True}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"status": status}, {"save": save, "sweep": sweep}, LOCK))
