#!/usr/bin/env python3
"""Fail2ban kalıplarını gerçek günlük satırlarıyla, engeli gerçek çekirdekte sınar.

    sudo python3 tests/guard/fail2ban.py        # fail2ban kurulu olmalı

Ayrı bağlama ve ağ alanında çalışır; makinenin /etc/fail2ban klasörüne yazmaz.
"""
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if os.environ.get("GUARD_NS") != "1":
    base = tempfile.mkdtemp(prefix="guard-")
    os.environ.update(GUARD_NS="1", STUDIO_GUARD_STATE=f"{base}/state", STUDIO_GUARD_PANEL_STATE=f"{base}/panel")
    os.execvp("unshare", ["unshare", "-n", "-m", sys.executable, __file__])

sys.path.insert(0, str(ROOT / "guard"))
from studio_guard import addresses, core, fail2ban, firewall, logins, network  # noqa: E402

STAMP = "Dec 28 14:23:24 786ace771814 "
# Panel konteynerinin gerçekten yazdığı satırlar. 9.9.9.9 saldırganın kullanıcı adına yazdığı sahte adrestir.
LINES = {
    "mail": [
        "mail.warn postfix/smtpd[1767]: warning: unknown[172.30.90.1]: SASL PLAIN authentication failed: (reason unavailable), sasl_username=yok@ornek.test",
        "mail.info dovecot: imap-login: Login aborted: Connection closed (auth failed, 1 attempts in 6 secs) (auth_failed): user=<yok@ornek.test>, method=PLAIN, rip=172.30.90.1, lip=172.30.90.10, TLS: Connection closed, session=<Qwr5arJjtL2sHloB>",
        "mail.info dovecot: pop3-login: Login aborted: Connection closed (auth failed, 1 attempts in 6 secs) (auth_failed): user=<yok@ornek.test>, method=PLAIN, rip=172.30.90.1, lip=172.30.90.10, TLS: Connection closed, session=<PedUa7JjnJmsHloB>",
        "mail.info dovecot: imap-login: Login aborted: Connection closed (auth failed, 1 attempts in 2 secs) (auth_failed): user=<a>, method=PLAIN, rip=9.9.9.9, lip=1>, method=PLAIN, rip=172.30.90.1, lip=172.30.90.10, TLS: Connection closed, session=<XY4DbLJjAOasHloB>",
        "mail.info dovecot: imap-login: Login aborted: Connection closed (auth failed, 1 attempts in 2 secs) (auth_failed): user=<a>, method=PLAIN, rip=9.9.9.9, lip=1.1.1.1, session=<x>>, method=PLAIN, rip=172.30.90.1, lip=172.30.90.10, session=<XY4DbLJjAOasHloB>",
        "mail.warn postfix/smtpd[1786]: warning: unknown[172.30.90.1]: SASL PLAIN authentication failed: (reason unavailable), sasl_username=x[9.9.9.9]: SASL PLAIN authentication failed",
    ],
    "ftp": [
        "ftp.warn pure-ftpd: (?@172.30.90.1) [WARNING] Authentication failed for user [yok]",
        "ftp.warn pure-ftpd: (?@172.30.90.1) [WARNING] Authentication failed for user [x@9.9.9.9) [WARNING] Authentication failed for user]",
    ],
}
QUIET = ["mail.info postfix/smtpd[1786]: disconnect from unknown[172.30.90.1] ehlo=2 starttls=1 auth=0/1 commands=3/4",
         "mail.info dovecot: imap-login: Logged in: user=<a@ornek.test>, method=PLAIN, rip=172.30.90.1, lip=172.30.90.10, mpid=1, TLS, session=<abc>",
         "ftp.info pure-ftpd: (a@172.30.90.1) [INFO] a is now logged in"]
NGINX = '{ip} - {user} [28/Dec/2026:14:23:24 +0000] "{request} HTTP/2.0" {status} 512 "-" "Mozilla/5.0" "-"'
passed = failed = 0


def check(name, condition):
    global passed, failed
    passed, failed = passed + bool(condition), failed + (not condition)
    print(f"  {'✓' if condition else '✗'} {name}", flush=True)


def matches(jail, lines):
    with tempfile.NamedTemporaryFile("w", suffix=".log") as handle:
        handle.write("\n".join(STAMP + line for line in lines) + "\n")
        handle.flush()
        out = core.run("fail2ban-regex", "--print-all-matched", "-v", handle.name, str(fail2ban.ETC / f"filter.d/studio-{jail}.conf"))[1]
    return int(re.search(r"Lines: \d+ lines, \d+ ignored, (\d+) matched", out)[1]), out


def wait(condition, seconds=15):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            return True
        time.sleep(0.3)
    return False


def bans(name):
    return next(jail for jail in fail2ban.status()["jails"] if jail["name"] == name)


def main():
    if not fail2ban.installed():
        sys.exit("fail2ban kurulu değil: sudo apt-get install fail2ban")
    work = tempfile.mkdtemp(prefix="f2b-")
    for script in (f"cp -a /etc/fail2ban {work}/etc && rm -f {work}/etc/jail.d/* && mount --bind {work}/etc /etc/fail2ban", "mount -t tmpfs tmpfs /run", "mkdir -p /run/fail2ban", "ip link set lo up",
                   f"mkdir -p {work}/lib && mount --bind {work}/lib /var/lib/fail2ban"):
        subprocess.run(script, shell=True, check=True)
    core.private_dir(core.STATE)
    network.ssh_ports = lambda: ["22"]
    addresses.ssh_peers = lambda: []
    conf = fail2ban.settings()
    # Bu ortamda journald olmayabilir; SSH jail'i sanal sunucuda sınanır.
    conf["jails"]["ssh"]["enabled"] = False
    conf["jails"]["web"]["enabled"] = True
    core.write_json(fail2ban.SETTINGS, conf)
    for path in (core.LOG_DIR / "logins.log", core.PANEL_STATE / "log/system.log"):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    subprocess.Popen(["fail2ban-server", "-xf", "start"], stdout=open(f"{work}/server.log", "w"), stderr=subprocess.STDOUT)
    check("fail2ban açıldı", wait(fail2ban.running))
    fail2ban.activate()

    print("» kalıplar")
    for jail, lines in LINES.items():
        count, out = matches(jail, lines)
        check(f"{jail}: {len(lines)} gerçek hata satırının hepsi", count == len(lines))
        check(f"{jail}: sahte adres değil, gerçek adres okunur", "172.30.90.1" in out and not re.search(r"^\|\s+9\.9\.9\.9 ", out, re.M))
        check(f"{jail}: normal satırlar sayılmaz", matches(jail, QUIET)[0] == 0)
    sample = lambda request, status, ip="198.51.100.7", user="-": logins.classify(NGINX.format(ip=ip, user=user, request=request, status=status))
    check("WordPress'te yalnız başarısız giriş sayılır", sample("POST /wp-login.php", 200) == ("wordpress", "198.51.100.7") and sample("POST /blog/xmlrpc.php", 200)
          and not sample("POST /wp-login.php", 302) and not sample("GET /wp-login.php", 200))
    check("tarama yalnız bilinen yollarda sayılır", sample("GET /.env", 404) and sample("GET /.git/config", 403) and not sample("GET /yok.html", 404) and not sample("GET /.env", 200))
    check("istemcinin yazdığı ad adresi değiştiremez", sample("POST /wp-login.php", 200, user='9.9.9.9 - - [x] ')[1] == "198.51.100.7")

    print("» engelleme")
    states = {jail["name"]: jail["active"] for jail in fail2ban.status()["jails"]}
    check("açık jail'ler çalışıyor, kapalı olan yok", states == {"ssh": False, "mail": True, "ftp": True, "panel": True, "wordpress": True, "web": True})
    for _ in range(5):
        logins.add("panel", "198.51.100.7")
        logins.add("panel", "104.16.1.1")
    check("5 hatalı panel girişi engellenir", wait(lambda: [row["address"] for row in bans("panel")["banned"]] == ["198.51.100.7"]))
    time.sleep(1)
    check("Cloudflare adresi engellenmez", "104.16.1.1" not in str(bans("panel")["banned"]))
    row = bans("panel")["banned"][0]
    check("engelin başlangıcı ve bitişi görünür", 3500 < row["until"] - row["since"] <= 3700)
    check("engel çekirdekte de var görünür", wait(lambda: bans("panel")["unenforced"] == []))
    core.run("nft", "flush", "set", "inet", fail2ban.BAN_TABLE, "ban_panel4")
    check("çekirdekten silinen engel fark edilir", bans("panel")["unenforced"] == ["198.51.100.7"])
    core.run("nft", "add", "element", "inet", fail2ban.BAN_TABLE, "ban_panel4", "{ 198.51.100.7 }")
    # Fail2ban önce listeye yazar, çekirdekteki kuralı hemen ardından kurar.
    wait(lambda: "198.51.100.7" in core.run("nft", "list", "table", "inet", fail2ban.BAN_TABLE)[1])
    table = core.run("nft", "list", "table", "inet", fail2ban.BAN_TABLE)[1]
    check("engel prerouting'de ve yalnız ilgili portlarda", "hook prerouting" in table and re.search(r"tcp dport \{ 80, 443 \} ip saddr @ban_panel4", table) and "198.51.100.7" in table)
    with (core.PANEL_STATE / "log/system.log").open("a") as handle:
        for _ in range(5):
            handle.write(time.strftime("%b %d %H:%M:%S ", time.gmtime()) + "786ace771814 " + LINES["mail"][3].replace("172.30.90.1,", "198.51.100.8,") + "\n")
    check("posta günlüğünden engelleme", wait(lambda: [row["address"] for row in bans("mail")["banned"]] == ["198.51.100.8"]))
    logins.add("wordpress", "2001:db8::7")
    fail2ban.ban("wordpress", "2001:db8::7", "")
    check("elle IPv6 engeli", wait(lambda: "2001:db8::7" in str(bans("wordpress")["banned"])))
    fail2ban.unban("panel", "198.51.100.7")
    check("engel kaldırılır", not bans("panel")["banned"] and "198.51.100.7" not in core.run("nft", "list", "set", "inet", fail2ban.BAN_TABLE, "ban_panel4")[1])

    print("» ayarlar")
    fail2ban.save("mail", {"enabled": True, "maxretry": 3, "findtime": 900, "bantime": 7200})
    check("eşik değişikliği uygulanır", core.run("fail2ban-client", "get", "studio-mail", "maxretry")[1].strip() == "3")
    check("ayar değişince engeller kalır", wait(lambda: "198.51.100.8" in str(bans("mail")["banned"])))
    firewall.write_json(firewall.CONFIG, {"trusted": [{"id": "a", "address": "198.51.100.0/24", "note": ""}]})
    fail2ban.refresh()
    for _ in range(9):
        logins.add("panel", "198.51.100.9")
    time.sleep(3)
    check("güvenilir liste fail2ban'da da geçerli", not bans("panel")["banned"])
    try:
        fail2ban.save("mail", {"enabled": True, "maxretry": 0, "findtime": 900, "bantime": 7200})
        check("geçersiz eşik reddedilir", False)
    except core.GuardError:
        check("geçersiz eşik reddedilir", True)
    good = (fail2ban.ETC / "jail.d/studio-panel.local").read_text()
    original, fail2ban.jail_text = fail2ban.jail_text, lambda conf: "[studio-mail]\nenabled = true\nfilter = yok-boyle\n"
    try:
        fail2ban.activate()
        broken = False
    except core.GuardError:
        broken = True
    fail2ban.jail_text = original
    check("bozuk ayar geri alınır, fail2ban çalışmayı sürdürür", broken and (fail2ban.ETC / "jail.d/studio-panel.local").read_text() == good and bans("mail")["active"])
    fail2ban.uninstall_files()
    check("modül kaldırılınca panelin dosyaları ve tablosu kalkar", not (fail2ban.ETC / "jail.d/studio-panel.local").exists()
          and core.run("nft", "list", "table", "inet", fail2ban.BAN_TABLE)[0] != 0 and fail2ban.running())
    core.run("fail2ban-client", "stop")


main()
print(f"\nguard-fail2ban: {passed} geçti, {failed} kaldı")
sys.exit(1 if failed else 0)
