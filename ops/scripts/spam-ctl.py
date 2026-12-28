#!/usr/bin/env python3
"""ops/scripts/spam-ctl.py status | install | save | remove

Gelen posta için spam filtresi (Rspamd). İç Docker'da çalışır ve yalnız 25 numaralı
porttan gelen iletilere bakar; giden posta ve site gönderimleri bundan geçmez.

Rspamd kapanırsa Postfix iletileri denetimsiz kabul eder (milter_default_action),
yani posta durmaz. Hiçbir ileti silinmez veya reddedilmez: puanı yüksek olan Postfix'in
bekletme kuyruğuna alınır ve oradan bırakılır ya da silinir (mail-queue.py).

  install|save   stdin: DEFAULTS biçiminde ayarlar
"""
import json
import re
import shutil
import sys
import time
from pathlib import Path

from ctl_lib import DOMAIN, Failure, Lock, main, read_json, run, write

STATE = Path("/var/lib/panel-state/spam")
CONFIG = STATE / "config.json"
JOB = STATE / "job.json"
LOCAL = STATE / "local.d"
DATA = STATE / "data"
LOCK = Lock(STATE / ".lock", "Spam filtresinde başka bir işlem sürüyor; bitmesini bekleyin.")
IMAGE = "rspamd/rspamd:4.0.1@sha256:420ff124aaa35486d628af955831f9764831290ccc59914018e75dedad88cc3f"
NAME = "panel-rspamd"
UID = 11333
MEMORY_MB = 512
NEED_MB = 700
MILTER = "inet:127.0.0.1:11332"
OUTGOING = ("submission/inet", "smtps/inet")
# Kara liste sorguları varsayılan kapalıdır: listelerin çoğu ticari kullanımda ücretlidir
# ve sorgu, gönderenin adresini üçüncü tarafa bildirir.
DEFAULTS = {"mark": 6, "hold": 12, "lookups": False, "allow": [], "deny": []}
ADDRESS = re.compile(r"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9.-]{3,253}$")
MAX_LIST = 2000
SHOWN = 200


def job(state: str, error: str = "") -> None:
    write(JOB, json.dumps({"state": state, "error": error, "at": time.time()}), 0o600)


def clean(data: dict) -> dict:
    marks = {name: data.get(name) for name in ("mark", "hold")}
    if not all(type(value) in (int, float) and 1 <= value <= 100 for value in marks.values()) or marks["mark"] >= marks["hold"]:
        raise Failure("Puanlar 1 ile 100 arasında, işaretleme puanı da karantina puanından küçük olmalı.")
    lists = {}
    for name in ("allow", "deny"):
        items = [str(item).strip().lower() for item in data.get(name) or [] if str(item).strip()]
        if len(items) > MAX_LIST:
            raise Failure(f"Bir listeye en çok {MAX_LIST} satır yazılabilir.")
        for item in items:
            if not (DOMAIN.match(item) or (name == "deny" and ADDRESS.match(item))):
                raise Failure(f"Geçersiz satır: {item[:80]}. " + ("İzin listesine yalnız alan adı yazılır." if name == "allow" else "Alan adı veya adres yazın."))
        lists[name] = sorted(set(items))
    return {**marks, "lookups": data.get("lookups") is True, **lists}


def configure(config: dict) -> None:
    deny = config["deny"]
    files = {
        # Reddetme yerine bekletme: yanlış yakalanan ileti kaybolmaz.
        "worker-proxy.inc": 'upstream "local" { self_scan = yes; }\nquarantine_on_reject = true;\n',
        # Yönetim ucu müşteri sitelerinden de görünen ağa açılmaz; yalnız konteynerin içinden okunur.
        "worker-controller.inc": 'bind_socket = "127.0.0.1:11334";\n',
        "worker-normal.inc": "enabled = false;\n",
        "options.inc": 'local_addrs = ["127.0.0.0/8", "::1"];\n',
        "actions.conf": f"reject = {config['hold']};\nrewrite_subject = {config['mark']};\nadd_header = null;\ngreylist = null;\nsubject = \"[SPAM] %s\";\n",
        # İletilerin özetini dış sunucuya yollar.
        "fuzzy_check.conf": "enabled = false;\n",
        **{name: f"enabled = {str(config['lookups']).lower()};\n" for name in ("rbl.conf", "asn.conf")},
        # Gönderen adresi kolayca taklit edilir; izin yalnız SPF veya DKIM de tutuyorsa işler.
        "whitelist.conf": "rules {\n" + "".join(
            f'  "PANEL_ALLOW_{kind.upper()}" {{ valid_{kind} = true; domains = ["/etc/rspamd/local.d/panel_allow.map"]; score = -20.0; }}\n' for kind in ("spf", "dkim")) + "}\n",
        "multimap.conf": "".join(
            f'PANEL_DENY_{name} {{ type = "from"; {rule}map = "/etc/rspamd/local.d/panel_deny_{name.lower()}.map"; score = 100.0; }}\n'
            for name, rule in (("DOMAIN", 'filter = "email:domain"; '), ("ADDRESS", ""))),
        "panel_allow.map": "".join(f"{item}\n" for item in config["allow"]),
        "panel_deny_domain.map": "".join(f"{item}\n" for item in deny if "@" not in item),
        "panel_deny_address.map": "".join(f"{item}\n" for item in deny if "@" in item),
    }
    for name, text in files.items():
        write(LOCAL / name, text)
    LOCAL.chmod(0o755)


def test_config() -> None:
    done = run("docker", "run", "--rm", "--network", "none", "-v", f"{LOCAL}:/etc/rspamd/local.d:ro", "--entrypoint", "rspamadm", IMAGE, "configtest", check=False, timeout=90)
    if "syntax OK" not in done.stdout + done.stderr:
        raise Failure("Rspamd ayarı kabul etmedi: " + ((done.stderr or done.stdout).strip().splitlines() or [""])[-1][:300])


def start() -> None:
    DATA.mkdir(mode=0o700, exist_ok=True)
    shutil.chown(DATA, UID, UID)
    # Aynı konteyner yeniden başlatılır: son taramalar ve karantinadaki iletilerin puanı onun günlüğündedir.
    same = run("docker", "inspect", "-f", "{{.Config.Image}}", NAME, check=False)
    if same.returncode == 0 and same.stdout.strip() == IMAGE:
        run("docker", "restart", "-t", "5", NAME, timeout=60)
    else:
        run("docker", "rm", "-f", NAME, check=False)
        run("docker", "run", "-d", "--name", NAME, "--restart", "unless-stopped", "--publish", "127.0.0.1:11332:11332",
            "--memory", f"{MEMORY_MB}m", "--memory-swap", f"{MEMORY_MB}m", "--cpus", "1", "--pids-limit", "100", "--log-opt", "max-size=5m", "--log-opt", "max-file=2",
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "-v", f"{LOCAL}:/etc/rspamd/local.d:ro", "-v", f"{DATA}:/var/lib/rspamd", IMAGE)
    for _ in range(60):
        if ask("/stat") is not None:
            return
        time.sleep(1)
    log = run("docker", "logs", "--tail", "5", NAME, check=False)
    raise Failure("Rspamd 60 saniyede hazır olmadı: " + (log.stdout + log.stderr).strip()[-300:])


# İmajda curl yoktur; yönetim ucu da bilerek yalnız konteynerin içinden açıktır.
FETCH = """use IO::Socket::INET; my $s = IO::Socket::INET->new(PeerAddr => "127.0.0.1:11334", Timeout => 5) or exit 1;
print $s "GET $ARGV[0] HTTP/1.0\\r\\n\\r\\n"; local $/; my $r = <$s>; $r =~ s/^HTTP\\S+ 200.*?\\r\\n\\r\\n//s or exit 1; print $r;"""


def ask(path: str):
    done = run("docker", "exec", NAME, "perl", "-e", FETCH, path, check=False, timeout=15)
    if done.returncode != 0:
        return None
    # Hiç ileti taranmamışken ortalamalar "nan" yazılır; bu geçerli JSON değildir.
    return json.loads(re.sub(r"(?<=[:,\[])\s*-?nan\b", "null", done.stdout))


def milters() -> list:
    return [item for item in re.split(r"[,\s]+", run("postconf", "-h", "smtpd_milters").stdout.strip()) if item]


def attach(on: bool) -> None:
    others = [item for item in milters() if item != MILTER]
    run("postconf", "-e", f"smtpd_milters = {', '.join(others + ([MILTER] if on else []))}")
    for service in OUTGOING:
        if on:
            run("postconf", "-P", f"{service}/smtpd_milters={','.join(others)}")
        else:
            run("postconf", "-PX", f"{service}/smtpd_milters", check=False)
    run("postfix", "check")
    run("postfix", "reload")


def apply(config: dict) -> None:
    before = read_json(CONFIG, None)
    configure(config)
    try:
        test_config()
        start()
    except Failure:
        if before:
            configure(before)
            start()
        raise
    write(CONFIG, json.dumps(config), 0o600)
    if MILTER not in milters():
        attach(True)


def read_input() -> dict:
    return clean({**DEFAULTS, **json.loads(sys.stdin.read(1_000_000))})


def install(_) -> None:
    config = read_input()
    job("running")
    try:
        free = int(re.search(r"^MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text(), re.M).group(1)) // 1024
        if free < NEED_MB:
            raise Failure(f"Spam filtresi {NEED_MB} MB boş bellek ister, şu an {free} MB var.")
        if run("docker", "image", "inspect", IMAGE, check=False).returncode != 0:
            run("docker", "pull", "-q", IMAGE, timeout=1200)
        apply(config)
    except BaseException as error:
        job("failed", str(error) if isinstance(error, Failure) else "Beklenmeyen hata; panel günlüğüne bakın.")
        raise
    job("done")


def save(_) -> dict:
    if not CONFIG.exists():
        raise Failure("Spam filtresi kurulu değil.")
    apply(read_input())
    return {"ok": True}


def remove(_) -> dict:
    """Bekletilen iletiler Postfix'in kuyruğundadır, kaldırınca silinmez."""
    attach(False)
    run("docker", "rm", "-f", NAME, check=False)
    run("docker", "rmi", IMAGE, check=False)
    for path in (LOCAL, DATA):
        shutil.rmtree(path, ignore_errors=True)
    CONFIG.unlink(missing_ok=True)
    JOB.unlink(missing_ok=True)
    return {"ok": True}


TASK = re.compile(r"^(\S+ \S+) .*rspamd_task_write_log: .*?qid: <([^>]*)>, ip: ([^,]*), (?:from: <([^>]*)>, )?\(default: \S+ \(([^)]*)\): "
                  r"\[(-?[\d.]+)/[^\]]*\] \[(.*?)\]\), len: (\d+).*?(?:, rcpts: <([^>]*)>|$)")


def recent() -> list:
    """Son taramalar, en yenisi önce. Günlükte konu ve içerik yoktur."""
    done, found = run("docker", "logs", "--tail", "5000", NAME, check=False), []
    for line in reversed((done.stdout + done.stderr).splitlines()):
        if len(found) == SHOWN:
            break
        if match := TASK.match(line):
            at, entry, ip, sender, action, score, symbols, size, recipients = match.groups()
            reasons = [(name, float(value)) for name, value in re.findall(r"([A-Z][A-Z0-9_]+)\((-?[\d.]+)\)", symbols)]
            found.append({"at": at.replace(" ", "T") + "Z", "id": entry, "ip": ip, "sender": sender or "", "recipients": recipients.split(",")[:10] if recipients else [],
                          "score": float(score), "action": action, "size": int(size),
                          "reasons": [{"name": name, "score": value} for name, value in sorted(reasons, key=lambda item: -item[1]) if value > 0][:12]})
    return found


def status(_) -> dict:
    config, last = read_json(CONFIG, None), read_json(JOB, None)
    if last and last["state"] == "running" and not LOCK.held():
        last = {**last, "state": "failed", "error": "Kurulum yarıda kesildi."}
    result = {"installed": config is not None, "config": config or DEFAULTS, "job": last, "running": False, "attached": MILTER in milters(), "stats": None, "recent": []}
    if not config:
        return result
    stats = ask("/stat")
    if stats is None:
        return result
    result["running"] = True
    result["stats"] = {"scanned": stats.get("scanned", 0), "actions": stats.get("actions", {})}
    result["recent"] = recent()
    return result


if __name__ == "__main__":
    sys.exit(main(__doc__, {"status": status}, {"install": install, "save": save, "remove": remove}, LOCK))
