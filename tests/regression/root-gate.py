"""Panel kullanıcısının root kapısını kötü niyetli girdilerle zorlar (konteynerde, panel kullanıcısıyla çalışır).

Beklenen: her çağrı hata koduyla biter ve hiçbiri iz bırakmaz. Değişmezliği çağıran test (root-gate.sh) ölçer.
"""
import json, subprocess, sys

ROOT = "/opt/panel-template/ops/scripts/root.sh"
VICTIM = sys.argv[1]
MARK = "/tmp/kapi-izi"
# Yol kaçışı, seçenek enjeksiyonu, kabuk karakterleri, satır sonu, mutlak yol, boş ve aşırı uzun değer.
HOSTILE = ["../../etc", f"{VICTIM}/../../etc", "/etc/passwd", "--help", "-rf", f"x.test;touch {MARK}", f"$(touch {MARK})",
           f"`touch {MARK}`", f"x.test\ntouch {MARK}", f"x.test|touch {MARK}", "*", "", ".", "..", "a" * 300 + ".test", "x.test\\", "ğ.test/../.."]
bad = []
count = 0


def call(args, stdin=""):
    global count
    count += 1
    try:
        done = subprocess.run(["sudo", "-n", ROOT, *args], input=stdin, capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired:
        bad.append(f"ZAMAN AŞIMI {args[:2]} {args[2:]!r:.80} {stdin[:80]!r}")
        return
    if done.returncode == 0:
        bad.append(f"KABUL EDİLDİ {args!r:.160} {stdin[:120]!r} → {done.stdout[:120]!r}")


# 1) Alan adını argümanla alan betikler: "{}" kötü değerin geldiği yerdir.
SHELL = {
    "deploy-vhost.sh": [["{}"]], "remove-vhost.sh": [["{}"]], "pause-vhost.sh": [["{}", "pause"], ["{}", "resume"], [VICTIM, "{}"]],
    "deploy-zone.sh": [["{}"]], "ssl-issue.sh": [["{}"]],
    "ssl-custom.sh": [[c, "{}"] for c in ("csr", "install", "info", "pending")] + [["{}", VICTIM]],
    "ssl-backup.sh": [["export", "{}"], ["import", "{}"], ["{}", VICTIM]],
    "site-user.sh": [["{}", VICTIM]] + [[c, "{}"] for c in ("create", "remove", "status")],
    "redis-ctl.sh": [["create", "{}", "64"], ["create", VICTIM, "{}"], ["password", "{}"], ["memory", "{}", "64"], ["remove", "{}"], ["stats", "{}"], ["{}", VICTIM]],
    "mail-ctl.sh": [["{}"], ["restart", "{}"]], "ftp-ctl.sh": [["{}"]], "dns-ctl.sh": [["{}"]],
    "service-ctl.sh": [["{}"], ["restart", "{}"]], "server-log.sh": [["{}"], ["site", "{}", "access"], ["site", VICTIM, "{}"]],
    "site-files.py": [["index", "{}"], ["import", "{}"], ["database", "{}"], ["{}", VICTIM]],
    "migrate-read.py": [["read", "{}"], ["{}", VICTIM]],
}
for script, shapes in SHELL.items():
    for shape in shapes:
        for value in HOSTILE:
            call([script, *[value if part == "{}" else part for part in shape]], "{}\n")

# 2) JSON alan betikler: hedefi belirten her alana aynı kötü değer yazılır.
KEYS = ("domain", "path", "id", "name", "account", "mailbox", "source", "target", "host", "folder", "file", "to", "from", "site", "version", "queue_id")
JSON = {
    "php-ctl.py": ["version", "extension"], "waf-ctl.py": ["site", "site-undo"], "scan-ctl.py": ["report", "scan", "quarantine", "restore", "purge", "schedule"],
    "mail-queue.py": ["act"], "zone-ctl.py": ["zone", "dnssec-enable", "dnssec-disable", "dnssec-rollover", "primary", "join"],
    "access-ctl.py": ["site", "panel", "lists"], "state-ctl.py": ["inspect", "check", "restore"], "mail-rules.py": ["sync", "relay", "relay-test", "relay-restore"],
    "imap-import.py": ["check", "start", "stop"], "wp-ctl.py": ["find", "run", "copy", "dump", "load", "keep", "restore", "offline", "test-open"],
    "diagnose.py": ["site", "dnssec"], "quota-ctl.py": ["apply"], "limits-ctl.py": ["apply"],
}
for script, commands in JSON.items():
    for command in commands:
        for value in HOSTILE:
            call([script, command], json.dumps({key: value for key in KEYS} | {"projects": [{"id": value, "kb": value, "inodes": value, "domains": [value]}], "users": value,
                                                "args": [value], "ids": [value], "action": value, "domains": value, "mode": value,
                                                                                         "policy": value, "zones": {value: {}}}))
        # "relay" için null geçerlidir: aktarımı kapatır.
        for text in ("", "[]", *([] if command == "relay" else ["null"]), '"x"', "{", '{"domain": {"$ne": 1}}', '{"domain": ["' + VICTIM + '"]}'):
            call([script, command], text)
    for value in HOSTILE:
        call([script, value], "{}")

for value in HOSTILE:
    call(["zone-ctl.py", "restore"], json.dumps({"zones": {value: {}}}))

    call(["quota-ctl.py", "measure"], json.dumps({"domains": [value]}))
    call(["limits-ctl.py", "apply"], json.dumps({"accounts": [{"id": 1, "cpu": 50, "sites": [value]}], "sites": {}}))
    call(["limits-ctl.py", "apply"], json.dumps({"accounts": [{"id": value, "cpu": 50, "sites": []}], "sites": {}}))
    call(["limits-ctl.py", "apply"], json.dumps({"accounts": [{"id": 1, "cpu": value, "sites": []}], "sites": {}}))
    call(["limits-ctl.py", "apply"], json.dumps({"accounts": [], "sites": {value: {"entry": 1}}}))

# 3) Kapının kendisi: listede olmayan işlem, yol ve port.
for value in HOSTILE + ["ctl_lib.py", "root.sh", "sh", "bash", "./deploy-vhost.sh", "../scripts/deploy-vhost.sh", "deploy-vhost.sh "]:
    call([value])
for port in ("22", "1", "3306", "3000;id", "-1", "", "99999", "3000 22"):
    call(["port-kill", port]); call(["port-pids", port])
call(["system-containers", "x"])

print(json.dumps({"calls": count, "bad": bad}, ensure_ascii=False))
