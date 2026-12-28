"""Fail2ban: panelin kendi jail'leri, engel listesi ve ayarları.

Sunucuda önceden kurulu fail2ban'ın dosyaları değiştirilmez; panelinkiler ayrı
dosyadadır (jail.d/studio-panel.local). Engeller prerouting'de uygulanır, çünkü
paketin hazır kuralları Docker'ın yayınladığı posta ve FTP portlarını kapsamaz.
"""
import re
import time
from pathlib import Path

from . import addresses, firewall, jobs, network
from .core import LOG_DIR, PANEL_STATE, STATE, GuardError, have, read_json, run, write_atomic, write_json

ETC = Path("/etc/fail2ban")
SETTINGS = STATE / "fail2ban.json"
BAN_TABLE = "studio_panel_bans"
PREFIX = "studio-"
FIELDS = {"maxretry": (2, 100, 5), "findtime": (60, 86400, 600), "bantime": (60, 2592000, 3600)}
JAILS = {
    "ssh": {"label": "SSH", "ports": "", "log": None},
    "mail": {"label": "E-posta (SMTP, IMAP, POP3)", "ports": "25,465,587,993,995", "log": "system.log"},
    "ftp": {"label": "FTP", "ports": "21,30000-30100", "log": "system.log"},
    "panel": {"label": "Panel girişi", "ports": "80,443", "log": "guard"},
    "wordpress": {"label": "WordPress girişi", "ports": "80,443", "log": "guard"},
    "web": {"label": "Web taramaları", "ports": "80,443", "log": "guard"},
}
# Web taraması yanlış alarma en açık olan; yönetici isterse açar.
DEFAULT_OFF = {"web"}
# Günlükte kullanıcının yazdığı metin adresten önce gelebilir; kalıplar satır başına
# bağlıdır ki uydurma bir kullanıcı adı başkasını engelletmesin.
PREFIX_LINE = r"^\s*\S+ (?:\w+\.\w+ )?"
FILTERS = {
    "mail": [PREFIX_LINE + r"postfix/(?:submission/|smtps/)?smtpd\[\d+\]: warning: [^\[\]]*\[<HOST>\]: SASL \S+ authentication failed",
             # Kullanıcı adı satırda adresten önce ve olduğu gibi yazılır: adres yalnız satır sonundan geriye doğru okunur.
             PREFIX_LINE + r"dovecot(?:\[\d+\])?: (?:imap|pop3)-login: [^<>]*\(auth failed[^<>]*: user=<.*>, (?:method=[\w-]+, )?"
                           r"rip=<HOST>, lip=[\da-fA-F.:]+(?:, [^<>]*)?(?:, session=<[^<>\s]+>)?$"],
    "ftp": [PREFIX_LINE + r"pure-ftpd(?:\[\d+\])?: \([^@()\s]*@<HOST>\) \[WARNING\] Authentication failed for user"],
    "panel": [r"^\s*panel <HOST>$"],
    "wordpress": [r"^\s*wordpress <HOST>$"],
    "web": [r"^\s*web <HOST>$"],
}


def settings() -> dict:
    saved = read_json(SETTINGS, {})
    jails = {name: {"enabled": name not in DEFAULT_OFF, **{field: spec[2] for field, spec in FIELDS.items()}, **saved.get("jails", {}).get(name, {})}
             for name in JAILS}
    return {"managed": saved.get("managed", False), "jails": jails}


def ignored() -> list:
    """Hiç engellenmeyecekler: iç ağlar, sunucunun kendisi, Cloudflare ve güvenilir liste."""
    nets = {str(item) for item in (*addresses.INTERNAL, *addresses.CLOUDFLARE, *addresses.own()) if str(item) not in ("224.0.0.0/3", "0.0.0.0/8")}
    return sorted(nets) + [row["address"] for row in firewall.config()["trusted"]]


# Noktalı virgülün önünde boşluk olmamalı: fail2ban " ;" sonrasını açıklama sayıp keser.
ACTION = f"""# Studio Panel üretir (guard/studio_guard/fail2ban.py); elle değiştirmeyin.
[Definition]
actionstart = nft add table inet {BAN_TABLE}
              nft add chain inet {BAN_TABLE} bans '{{ type filter hook prerouting priority -299; policy accept; }}'
              nft add set inet {BAN_TABLE} <set>4 '{{ type ipv4_addr; }}'
              nft add set inet {BAN_TABLE} <set>6 '{{ type ipv6_addr; }}'
              nft add rule inet {BAN_TABLE} bans tcp dport '{{ <port> }}' ip saddr @<set>4 counter drop
              nft add rule inet {BAN_TABLE} bans tcp dport '{{ <port> }}' ip6 saddr @<set>6 counter drop
actionstop = nft -a list chain inet {BAN_TABLE} bans | sed -n '/@<set>[46] /s/.*# handle //p' | xargs -r -n1 nft delete rule inet {BAN_TABLE} bans handle
             nft delete set inet {BAN_TABLE} <set>4
             nft delete set inet {BAN_TABLE} <set>6
actioncheck = nft list set inet {BAN_TABLE} <set><family>
actionban = nft add element inet {BAN_TABLE} <set><family> '{{ <ip> }}'
actionunban = nft delete element inet {BAN_TABLE} <set><family> '{{ <ip> }}'
[Init]
family = 4
[Init?family=inet6]
family = 6
"""


def jail_text(conf: dict) -> str:
    ssh = ",".join(network.ssh_ports())
    out = ["# Studio Panel üretir; panelden değiştirin: Güvenlik Merkezi > Fail2ban", "[DEFAULT]", f"ignoreip = {' '.join(ignored())}", ""]
    if conf["jails"]["ssh"]["enabled"]:
        # Paketin aynı işi yapan jail'i iki kez engellemesin; Docker portlarını görmediği için panelinki kullanılır.
        out += ["[sshd]", "enabled = false", ""]
    for name, spec in JAILS.items():
        jail = conf["jails"][name]
        out += [f"[{PREFIX}{name}]", f"enabled = {'true' if jail['enabled'] else 'false'}", *(f"{field} = {jail[field]}" for field in FIELDS),
                "bantime.increment = true", "bantime.maxtime = 2592000", f"port = {spec['ports'] or ssh}",
                f"action = studio-panel[name={name}, set=ban_{name}, port=\"%(port)s\"]"]
        if name == "ssh":
            out += ["filter = sshd", "backend = systemd"]
        elif spec["log"] == "guard":
            out += [f"filter = {PREFIX}{name}", "backend = polling", f"logpath = {LOG_DIR / 'logins.log'}"]
        else:
            # Konteynerin günlüğü UTC yazar; sunucunun saat dilimi farklı olabilir.
            out += [f"filter = {PREFIX}{name}", "backend = polling", "logtimezone = UTC", f"logpath = {PANEL_STATE / 'log' / spec['log']}"]
        out.append("")
    return "\n".join(out)


def files(conf: dict) -> dict:
    found = {ETC / "jail.d/studio-panel.local": jail_text(conf), ETC / "action.d/studio-panel.conf": ACTION}
    for name, patterns in FILTERS.items():
        found[ETC / f"filter.d/{PREFIX}{name}.conf"] = "# Studio Panel üretir\n[Definition]\nfailregex = " + "\n            ".join(patterns) + "\nignoreregex =\n"
    return found


def installed() -> bool:
    return have("fail2ban-client")


def running() -> bool:
    return run("fail2ban-client", "ping")[0] == 0


def write(conf: dict) -> None:
    """Yazar, denetler, yükler. Hata olursa önceki dosyalar geri konur; fail2ban ayarsız kalmaz."""
    if not installed():
        raise GuardError("Fail2ban kurulu değil.", 409)
    for folder in ("jail.d", "action.d", "filter.d"):
        (ETC / folder).mkdir(parents=True, exist_ok=True)
    for path in (LOG_DIR / "logins.log", PANEL_STATE / "log/system.log"):
        # İzlenecek dosya yoksa fail2ban hiç açılmaz.
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch(exist_ok=True)
    targets = files(conf)
    before = {path: path.read_text(encoding="utf-8") if path.exists() else None for path in targets}
    for path, content in targets.items():
        write_atomic(path, content, 0o644)
    code, out, err = run("fail2ban-client", "-t", timeout=60)
    if not code:
        code, out, err = run("fail2ban-client", "reload", timeout=60) if running() else run("systemctl", "enable", "--now", "fail2ban", timeout=60)
    if code:
        for path, content in before.items():
            path.unlink(missing_ok=True) if content is None else write_atomic(path, content, 0o644)
        if running():
            run("fail2ban-client", "reload", timeout=60)
        raise GuardError(f"Fail2ban ayarı uygulanamadı, önceki ayar geri kondu: {(err or out).strip()[-300:]}", 500)


def save(name: str, data: dict) -> dict:
    if name not in JAILS:
        raise GuardError("Bilinmeyen servis.")
    conf = settings()
    jail = {"enabled": data.get("enabled") is True}
    for field, (low, high, _) in FIELDS.items():
        value = data.get(field)
        if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
            raise GuardError({"maxretry": "Deneme sayısı 2-100", "findtime": "İzleme süresi 1 dakika - 1 gün", "bantime": "Engel süresi 1 dakika - 30 gün"}[field] + " arasında olmalı.")
        jail[field] = value
    conf["jails"][name] = jail
    conf["managed"] = True
    write(conf)
    write_json(SETTINGS, conf)
    return conf["jails"][name]


def activate() -> None:
    conf = settings()
    conf["managed"] = True
    write(conf)
    write_json(SETTINGS, conf)


def install() -> None:
    if not installed():
        jobs.package("fail2ban")
    activate()


def refresh() -> None:
    """Güvenilir liste değişince istisnalar da yenilenir."""
    if settings()["managed"] and installed():
        write(settings())


def banned(jail: str) -> list:
    code, out, _ = run("fail2ban-client", "get", jail, "banip", "--with-time")
    rows = []
    for line in out.splitlines() if not code else []:
        match = re.match(r"(\S+)\s+(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \+ (-?\d+) = (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)", line)
        if match:
            start = time.mktime(time.strptime(match[2], "%Y-%m-%d %H:%M:%S"))
            rows.append({"address": match[1], "since": start, "until": None if int(match[3]) < 0 else start + int(match[3])})
    return rows


def number(text: str, label: str) -> int:
    match = re.search(label + r":\s*(\d+)", text)
    return int(match[1]) if match else 0


def unenforced(rows: list, name: str, table: str) -> list:
    """Fail2ban'ın listesinde olup çekirdekteki kümede bulunmayanlar: kağıt üstünde kalan engel."""
    body = re.search(rf"set ban_{name}4 \{{.*?\n\t\}}.*?set ban_{name}6 \{{.*?\n\t\}}", table, re.S)
    live = set(re.findall(r"[0-9a-f.:]{3,}", body[0])) if body else set()
    return [row["address"] for row in rows if row["address"] not in live]


def status() -> dict:
    conf = settings()
    result = {"installed": installed(), "running": False, "managed": conf["managed"], "version": None, "jails": [], "other_jails": []}
    if not result["installed"]:
        return result
    result["version"] = run("fail2ban-client", "version")[1].strip() or None
    result["running"] = running()
    live = set()
    table = run("nft", "list", "table", "inet", BAN_TABLE)[1]
    if result["running"]:
        found = re.search(r"Jail list:\s*(.+)", run("fail2ban-client", "status")[1])
        live = {item.strip() for item in found[1].split(",") if item.strip()} if found else set()
    for name, spec in JAILS.items():
        jail = PREFIX + name
        text = run("fail2ban-client", "status", jail)[1] if jail in live else ""
        rows = banned(jail) if jail in live else []
        result["jails"].append({"name": name, "label": spec["label"], **conf["jails"][name], "active": jail in live,
                                "failed_now": number(text, "Currently failed"), "failed_total": number(text, "Total failed"),
                                "banned_total": number(text, "Total banned"), "banned": rows, "unenforced": unenforced(rows, name, table)})
    result["other_jails"] = [{"name": jail, "banned": banned(jail)} for jail in sorted(live) if not jail.startswith(PREFIX)]
    return result


def unban(jail: str, address: str) -> None:
    target = addresses.network(address)
    name = PREFIX + jail if jail in JAILS else jail
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", name):
        raise GuardError("Geçersiz servis adı.")
    code, out, err = run("fail2ban-client", "set", name, "unbanip", target)
    if code:
        raise GuardError(f"Engel kaldırılamadı: {(err or out).strip()[:200]}", 500)
    if out.strip() == "0":
        raise GuardError("Bu adres artık engelli değil.", 404)


def ban(jail: str, address: str, actor_ip: str) -> None:
    target = addresses.network(address)
    addresses.refuse_block(target, actor_ip)
    if jail not in JAILS:
        raise GuardError("Bilinmeyen servis.")
    code, out, err = run("fail2ban-client", "set", PREFIX + jail, "banip", target)
    if code or out.strip() == "0":
        raise GuardError(f"Engellenemedi: {(err or out).strip()[:200] or 'adres istisna listesinde'}", 500)


def uninstall_files() -> None:
    """Modül kapatılınca yalnız panelin yazdığı dosyalar kalkar; paket ve diğer jail'ler kalır."""
    if not (ETC / "jail.d/studio-panel.local").exists():
        return
    for path in files(settings()):
        path.unlink(missing_ok=True)
    if running():
        run("fail2ban-client", "reload", timeout=60)
    run("nft", "delete", "table", "inet", BAN_TABLE)

