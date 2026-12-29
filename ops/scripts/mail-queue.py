#!/usr/bin/env python3
"""ops/scripts/mail-queue.py list | log <kuyruk no> | deliveries | trace <alan adı> [adres] | act

Postfix kuyruğu ve teslimat günlüğü. İleti içeriği hiçbir komutta okunmaz.

  act   stdin: {"action": "retry|hold|release|delete", "items": [{"id": "...", "at": 1766900000}]}
"""
import json
import re
import sys
import time
from collections import deque
from pathlib import Path

from ctl_lib import Failure, Lock, main, need_domain, run

STATE = Path("/var/lib/panel-state")
SPOOL = Path("/var/spool/postfix")
LOCK = Lock(STATE / "log" / ".mail-queue.lock", "Kuyrukta başka bir işlem sürüyor; yeniden deneyin.")
SHOWN = 2000
MAX_ITEMS = 2000
ID = re.compile(r"^[0-9A-Za-z]{6,20}$")
FLAGS = {"hold": "-h", "release": "-H", "delete": "-d"}
DEFERRED = re.compile(r" postfix/[a-z]+\[\d+\]: ([0-9A-Za-z]{6,20}): to=.* status=deferred ")
SPAM = re.compile(r": ([0-9A-Za-z]{6,20}): milter-hold: ")
FROM = re.compile(r" postfix/qmgr\[\d+\]: ([0-9A-Za-z]{6,20}): from=<([^>]*)>, size=(\d+)")
DELIVERY = re.compile(r"^(\w{3} [ \d]\d [\d:]{8}) .* postfix/([a-z]+)\[\d+\]: ([0-9A-Za-z]{6,20}): to=<([^>]*)>,(?: orig_to=<[^>]*>,)? relay=(\S+), .*?dsn=([\d.]+), status=(\w+) \((.*)\)\s*$")
REJECT = re.compile(r"^(\w{3} [ \d]\d [\d:]{8}) .* postfix/[a-z/]*smtpd\[\d+\]: (?:NOQUEUE|[0-9A-Za-z]{6,20}): reject: \w+ from (\S+?): (.*?); from=<([^>]*)> to=<([^>]*)>")
MAX_DELIVERIES = 1000
UNITS = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}


def log_lines():
    for name in ("system.log.1", "system.log.0", "system.log"):
        path = STATE / "log" / name
        if path.exists():
            with open(path, encoding="utf-8", errors="replace") as handle:
                yield from handle


def queue() -> list:
    found = []
    for line in run("postqueue", "-j", timeout=30).stdout.splitlines():
        try:
            found.append(json.loads(line))
        except ValueError:
            continue
    return found


def lifetime() -> int:
    match = re.match(r"^(\d+)([smhdw]?)$", run("postconf", "-h", "maximal_queue_lifetime").stdout.strip())
    return int(match[1]) * UNITS[match[2] or "d"] if match else 0


def listing(_) -> dict:
    entries = queue()
    # Postfix ertelenen iletinin dosya tarihine bir sonraki denemenin zamanını yazar.
    following = {}
    for path in (SPOOL / "deferred").rglob("*"):
        try:
            if ID.match(path.name) and path.is_file():
                following[path.name] = path.stat().st_mtime
        except OSError:
            continue  # Bu arada teslim edildi.
    attempts, spam = {}, set()
    for line in log_lines():
        if match := DEFERRED.search(line):
            attempts[match[1]] = attempts.get(match[1], 0) + 1
        elif match := SPAM.search(line):
            spam.add(match[1])
    limit = lifetime()
    counts = {}
    for item in entries:
        counts[item["queue_name"]] = counts.get(item["queue_name"], 0) + 1
    entries.sort(key=lambda item: item["arrival_time"], reverse=True)
    return {
        "total": len(entries),
        "counts": counts,
        "messages": [{
            "id": item["queue_id"],
            "queue": item["queue_name"],
            "at": item["arrival_time"],
            "size": item["message_size"],
            "sender": item.get("sender", ""),
            "recipients": [{"address": one["address"], "reason": one.get("delay_reason", "")[:1000]} for one in item.get("recipients", [])[:50]],
            "recipient_count": len(item.get("recipients", [])),
            "attempts": attempts.get(item["queue_id"], 0),
            "next_at": following.get(item["queue_id"]) if item["queue_name"] == "deferred" else None,
            # Bekletmeyi yönetici değil spam filtresi mi istedi?
            "spam": item["queue_name"] == "hold" and item["queue_id"] in spam,
            "expires_at": item["arrival_time"] + limit if limit else None,
        } for item in entries[:SHOWN]],
    }


def stamp(text: str, now: float) -> float:
    """Günlükte yıl yazmaz; gelecekte kalan tarih geçen yıldandır."""
    year = time.localtime(now).tm_year
    for candidate in (year, year - 1):
        try:
            at = time.mktime(time.strptime(f"{candidate} {text}", "%Y %b %d %H:%M:%S"))
        except ValueError:
            continue  # 29 Şubat
        if at <= now + 86400:
            return at
    return now


def deliveries(_) -> dict:
    """Son teslimat denemeleri ve kabul edilmeyen iletiler, en yenisi önce."""
    now, senders, found = time.time(), {}, deque(maxlen=MAX_DELIVERIES)
    for line in log_lines():
        if match := FROM.search(line):
            senders[match[1]] = (match[2], int(match[3]))
        elif match := DELIVERY.search(line):
            at, agent, entry, recipient, relay, code, state, reason = match.groups()
            sender, size = senders.get(entry, (None, None))
            found.append({"at": stamp(at, now), "id": entry, "direction": "out" if agent in ("smtp", "error") else "in", "sender": sender, "recipient": recipient, "size": size,
                          "relay": relay if agent == "smtp" and relay != "none" else "", "state": state, "code": code, "reason": reason[:500]})
        elif match := REJECT.search(line):
            at, client, reason, sender, recipient = match.groups()
            found.append({"at": stamp(at, now), "id": "", "direction": "in", "sender": sender, "recipient": recipient, "size": None, "relay": client, "state": "rejected", "code": "", "reason": reason[:500]})
    return {"deliveries": list(reversed(found))}


def trace(args) -> dict:
    """Bir alan adının iletileri: sırada bekleyenler ve son denemeler. Başka müşterinin iletisi görünmez."""
    domain = need_domain(args[0] if args else "")
    address = args[1].lower() if len(args) > 1 else None

    def mine(*parties) -> bool:
        found = [str(party or "").lower() for party in parties]
        return any(party.endswith(f"@{domain}") for party in found) and (address is None or address in found)
    waiting = []
    for item in queue():
        for one in item.get("recipients", []):
            if mine(item.get("sender"), one["address"]):
                waiting.append({"id": item["queue_id"], "at": item["arrival_time"], "sender": item.get("sender", ""), "recipient": one["address"], "queue": item["queue_name"], "reason": one.get("delay_reason", "")[:500]})
    return {"waiting": waiting[:500], "deliveries": [row for row in deliveries(None)["deliveries"] if mine(row["sender"], row["recipient"])][:500]}


def mask(line: str) -> str:
    """Adresin yalnız ilk harfi ve alan adı görünür."""
    return re.sub(r"([\w.+%-])[\w.+%-]*@", r"\1***@", line)


def log(args) -> dict:
    if not args or not ID.match(args[0]):
        raise Failure("Geçersiz kuyruk numarası.")
    wanted = f": {args[0]}: "
    return {"lines": [mask(line.rstrip("\n"))[:1000] for line in log_lines() if wanted in line][-200:]}


def act(_) -> dict:
    data = json.loads(sys.stdin.read(1_000_000))
    action, items = data.get("action"), data.get("items")
    if action != "retry" and action not in FLAGS:
        raise Failure("Geçersiz işlem.")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS or not all(ID.match(str(item.get("id"))) for item in items):
        raise Failure("Geçersiz ileti listesi.")
    # Postfix numaraları yeniden kullanır: ekranda görülenle aynı ileti olduğu geliş zamanından anlaşılır.
    present = {item["queue_id"]: item["arrival_time"] for item in queue()}
    ids = [item["id"] for item in items if present.get(item["id"]) == item.get("at")]
    if ids and action != "retry":
        run("postsuper", FLAGS[action], "-", stdin="".join(f"{entry}\n" for entry in ids), timeout=120)
    # Bırakılan ileti de beklemeden denenir; yoksa Postfix'in bir sonraki kuyruk turuna kalır.
    if action in ("retry", "release"):
        for entry in ids:
            run("postqueue", "-i", entry, check=False)
    return {"done": len(ids), "gone": len(items) - len(ids)}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"list": listing, "log": log, "deliveries": deliveries, "trace": trace}, {"act": act}, LOCK))
