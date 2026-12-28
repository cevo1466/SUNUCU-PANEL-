#!/usr/bin/env python3
"""ops/scripts/mail-queue.py list | log <kuyruk no> | act

Postfix kuyruğu. İleti içeriği hiçbir komutta okunmaz.

  act   stdin: {"action": "retry|hold|release|delete", "items": [{"id": "...", "at": 1766900000}]}
"""
import json
import re
import sys
from pathlib import Path

from ctl_lib import Failure, Lock, main, run

STATE = Path("/var/lib/panel-state")
SPOOL = Path("/var/spool/postfix")
LOCK = Lock(STATE / "log" / ".mail-queue.lock", "Kuyrukta başka bir işlem sürüyor; yeniden deneyin.")
SHOWN = 2000
MAX_ITEMS = 2000
ID = re.compile(r"^[0-9A-Za-z]{6,20}$")
FLAGS = {"hold": "-h", "release": "-H", "delete": "-d"}
DEFERRED = re.compile(r" postfix/[a-z]+\[\d+\]: ([0-9A-Za-z]{6,20}): to=.* status=deferred ")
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
    attempts = {}
    for line in log_lines():
        if match := DEFERRED.search(line):
            attempts[match[1]] = attempts.get(match[1], 0) + 1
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
            "expires_at": item["arrival_time"] + limit if limit else None,
        } for item in entries[:SHOWN]],
    }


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
    if ids and action == "retry":
        for entry in ids:
            run("postqueue", "-i", entry, check=False)
    elif ids:
        run("postsuper", FLAGS[action], "-", stdin="".join(f"{entry}\n" for entry in ids), timeout=120)
    return {"done": len(ids), "gone": len(items) - len(ids)}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"list": listing, "log": log}, {"act": act}, LOCK))
