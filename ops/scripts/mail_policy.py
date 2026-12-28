#!/usr/bin/env python3
"""Gönderim limitlerinin Postfix'e verdiği yanıt (SMTPD policy delegation).

Postfix bunu kendisi başlatır (master.cf, panel-policy) ve kimliği doğrulanmış her
gönderimde, ileti kabul edilmeden önce sorar. Hata durumunda "DUNNO" denir: limit
denetimi bozulursa posta durmaz.

Sayaç ve kurallar mail-limits.py ile ortaktır.
"""
import json
import sqlite3
import sys
import time
from pathlib import Path

STATE = Path("/var/lib/panel-state/mail-limits")
CONFIG = STATE / "config.json"
# Kendi dizini: SQLite yanına günlük dosyası açar. Yapışkan ortak dizinde Ubuntu (fs.protected_regular=2) root'a bile yazdırmaz.
COUNTERS = STATE / "counters" / "counters.db"
HOUR, DAY = 3600, 86400
# Postfix'in ayar yoksa da çalışan varsayılanı: kapalı.
DEFAULTS = {"enabled": False, "own_domain": False, "account": {"hour": 100, "day": 500}, "domain": {"hour": 300, "day": 1500}, "overrides": {}}


def load() -> dict:
    try:
        return {**DEFAULTS, **json.loads(CONFIG.read_text())}
    except (OSError, ValueError):
        return DEFAULTS


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(COUNTERS, timeout=5, isolation_level=None)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS sent (at REAL NOT NULL, account TEXT NOT NULL, domain TEXT NOT NULL, count INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS sent_domain ON sent (domain, at);
        CREATE INDEX IF NOT EXISTS sent_at ON sent (at);
        CREATE TABLE IF NOT EXISTS refused (at REAL NOT NULL, account TEXT NOT NULL, domain TEXT NOT NULL, reason TEXT NOT NULL, notified INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS cursor (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    """)
    return db


def limits(config: dict, name: str, kind: str) -> dict:
    return config["overrides"].get(name) or config[kind]


def used(db, column: str, name: str, now: float) -> tuple:
    row = db.execute(f"SELECT COALESCE(SUM(CASE WHEN at > ? THEN count END), 0), COALESCE(SUM(count), 0) FROM sent WHERE {column} = ? AND at > ?",
                     (now - HOUR, name, now - DAY)).fetchone()
    return row[0], row[1]


def exceeded(db, config: dict, account: str, domain: str, count: int, now: float):
    """Bu gönderimle aşılacak limitin adı; aşılmıyorsa None. 0 sınırsız demektir."""
    for kind, column, name in (("account", "account", account), ("domain", "domain", domain)):
        limit = limits(config, name, kind)
        for period, total in zip(("hour", "day"), used(db, column, name, now)):
            if limit[period] and total + count > limit[period]:
                return f"{kind}-{period}"
    return None


REPLIES = {
    "account-hour": "450 4.7.1 Hourly sending limit reached for this account, try again later",
    "account-day": "450 4.7.1 Daily sending limit reached for this account, try again later",
    "domain-hour": "450 4.7.1 Hourly sending limit reached for this domain, try again later",
    "domain-day": "450 4.7.1 Daily sending limit reached for this domain, try again later",
    "own-domain": "553 5.7.1 Sender address does not belong to the authenticated account",
}


def answer(request: dict, now: float) -> str:
    config, account = load(), request.get("sasl_username", "").lower()
    if not config["enabled"] or "@" not in account:
        return "DUNNO"
    domain, sender = account.rsplit("@", 1)[1], request.get("sender", "").lower()
    count = max(1, int(request.get("recipient_count") or 1))
    db = connect()
    try:
        db.execute("BEGIN IMMEDIATE")
        reason = "own-domain" if config["own_domain"] and sender and sender.rsplit("@", 1)[-1] != domain else exceeded(db, config, account, domain, count, now)
        if reason:
            db.execute("INSERT INTO refused (at, account, domain, reason) VALUES (?, ?, ?, ?)", (now, account, domain, reason))
        else:
            db.execute("INSERT INTO sent VALUES (?, ?, ?, ?)", (now, account, domain, count))
        db.execute("COMMIT")
    finally:
        db.close()
    return REPLIES[reason] if reason else "DUNNO"


def serve() -> None:
    request = {}
    for line in sys.stdin:
        line = line.rstrip("\n")
        if line:
            name, _, value = line.partition("=")
            request[name] = value
            continue
        try:
            action = answer(request, time.time())
        except Exception as error:  # noqa: BLE001 — posta, limit denetimindeki hatadan etkilenmemeli
            print(f"panel-policy: {error}", file=sys.stderr)
            action = "DUNNO"
        print(f"action={action}\n", flush=True)
        request = {}


if __name__ == "__main__":
    serve()
