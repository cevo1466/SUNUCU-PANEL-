"""Panelin güvenlik duvarı: kendi nftables tablosu.

UFW, firewalld ve Docker'ın kurallarına dokunulmaz. Tablo prerouting'de çalışır:
Docker'ın yayınladığı portlar da (site, posta, FTP) aynı kurala uyar; UFW onları
göremez. Kaynak doğrusu config.json'dur, çekirdekteki tablo ondan üretilir ve
tek işlemde değişir.
"""
import copy
import fcntl
import re
import secrets
import sys
import threading
import time

from . import addresses, network
from .core import PANEL_STATE, ROOT, STATE, GuardError, private_dir, read_json, run, write_json

TABLE = "studio_panel"
CONFIG = STATE / "firewall.json"
PENDING = STATE / "firewall-pending.json"
HISTORY = STATE / "firewall-history.json"
# Panelin hazırladığı ülke aralıkları (access-ctl.py lists); her satır burada yeniden doğrulanır.
COUNTRIES = PANEL_STATE / "access/lists"
ROLLBACK_UNIT = "studio-panel-guard-rollback"
EMPTY = {"revision": 0, "enabled": False, "strict": False, "blocks": [], "trusted": [], "ports": []}
MAX_ITEMS = 5000
KEEP_HISTORY, KEEP_SNAPSHOTS = 200, 30


class Lock:
    """Servis ile bağımsız geri dönüş zamanlayıcısı ayrı süreçlerdir; ikisi aynı anda kural değiştirmez."""

    def __init__(self):
        self.thread, self.depth, self.handle = threading.RLock(), 0, None

    def __enter__(self):
        self.thread.acquire()
        self.depth += 1
        if self.depth == 1:
            private_dir(STATE)
            self.handle = open(STATE / "firewall.lock", "w", encoding="utf-8")
            fcntl.flock(self.handle, fcntl.LOCK_EX)

    def __exit__(self, *_):
        self.depth -= 1
        if not self.depth:
            self.handle.close()
        self.thread.release()


lock = Lock()

# compose.yaml'daki hosting portları; katı kipte de açık kalır.
HOSTING = [("tcp", "80", "HTTP"), ("tcp", "443", "HTTPS"), ("tcp", "53", "DNS"), ("udp", "53", "DNS"), ("tcp", "21", "FTP"),
           ("tcp", "25", "SMTP"), ("tcp", "465", "SMTPS"), ("tcp", "587", "SMTP gönderim"), ("tcp", "993", "IMAPS"), ("tcp", "995", "POP3S"),
           ("tcp", "30000-30100", "FTP veri")]
# DHCP yanıtları: kesilirse sunucu IP adresini yitirebilir.
SYSTEM_UDP = ("68", "546")


def config() -> dict:
    return {**copy.deepcopy(EMPTY), **read_json(CONFIG, {})}


def pending():
    return read_json(PENDING, None)


# --- nft metni ---

def elements(rows, version: int) -> str:
    items = sorted({row["address"] for row in rows if addresses.parse(row["address"]).version == version})
    return f"elements = {{ {', '.join(items)} }}" if items else ""


def country(code: str) -> list:
    """Ülkenin aralıkları; dosya yoksa veya bozuksa boş."""
    try:
        return [{"address": str(addresses.parse(line))} for line in (COUNTRIES / f"{code}.txt").read_text().split()]
    except (OSError, ValueError):
        return []


def used_countries(conf: dict) -> list:
    return sorted({code for row in conf["ports"] for code in row.get("countries") or []})


def country_stamp(conf: dict) -> list:
    """Dosyaların değişme zamanı: ay başında veri yenilenince kurallar da yenilenir."""
    return [(code, path.stat().st_mtime if path.exists() else 0) for code in used_countries(conf) for path in [COUNTRIES / f"{code}.txt"]]


def port_rules(row: dict) -> list:
    match = f"{row['protocol']} dport {row['port']}"
    if row["access"] == "open":
        return [f"{match} accept"]
    rules = []
    for version, name in ((4, "ip"), (6, "ip6")):
        sources = [item for item in row["sources"] if addresses.parse(item).version == version]
        if sources:
            rules.append(f"{match} {name} saddr {{ {', '.join(sources)} }} accept")
        rules += [f"{match} {name} saddr @country_{code}{version} accept" for code in row.get("countries") or []]
    return [*rules, f"{match} counter name closed_ports drop"]


def render(conf: dict, counters=None) -> str:
    counters = counters or {}
    now = time.time()
    blocks = [row for row in conf["blocks"] if not row["expires_at"] or row["expires_at"] > now]
    trusted = conf["trusted"]
    sets = "".join(f"""
  set {name}{version} {{
    type ipv{version}_addr
    flags interval
    auto-merge
    {elements(rows, version)}
  }}""" for name, rows in (("trusted", trusted), ("blocked", blocks), *((f"country_{code}", country(code)) for code in used_countries(conf))) for version in (4, 6))
    inner = '\n    '.join(["iifname \"lo\" accept", *(f'iifname "{name}" accept' for name in ("docker*", "br-*", "veth*"))])
    trust = "ip saddr @trusted4 accept\n    ip6 saddr @trusted6 accept"
    # Kullanıcının port kararı hosting listesinden önce gelir: kapatılan port katı kipte de kapalıdır.
    ports = [line for row in conf["ports"] for line in port_rules(row)]
    if conf["strict"]:
        ports += [f"{protocol} dport {port} accept" for protocol, port, _ in [*HOSTING, *(("tcp", item, "SSH") for item in network.ssh_ports())]]
        ports += [f"udp dport {port} accept" for port in SYSTEM_UDP]
        ports.append("meta l4proto { tcp, udp } counter name closed_ports drop")
    body = "\n    ".join(ports)

    def counter(name: str) -> str:
        packets, size = counters.get(name, (0, 0))
        return f"counter {name} {{ packets {packets} bytes {size} }}"

    return f"""table inet {TABLE}
delete table inet {TABLE}
table inet {TABLE} {{
  {counter('blocked_addresses')}
  {counter('closed_ports')}{sets}
  chain addresses {{
    type filter hook prerouting priority -300; policy accept;
    {inner}
    {trust}
    ip saddr @blocked4 counter name blocked_addresses drop
    ip6 saddr @blocked6 counter name blocked_addresses drop
  }}
  chain ports {{
    type filter hook prerouting priority -150; policy accept;
    {inner}
    ct state != new accept
    fib daddr type != local accept
    {trust}
    {body}
  }}
}}
"""


def read_counters() -> dict:
    code, out, _ = run("nft", "list", "counters", "table", "inet", TABLE)
    found = re.findall(r"counter (\w+) \{\s*packets (\d+) bytes (\d+)", out) if code == 0 else []
    return {name: (int(packets), int(size)) for name, packets, size in found}


def active() -> bool:
    return run("nft", "list", "table", "inet", TABLE)[0] == 0


loaded_countries = []


def load(conf: dict) -> None:
    """Çekirdekteki tabloyu yapılandırmaya eşitler. nft dosyayı ya bütünüyle uygular ya hiç."""
    global loaded_countries
    loaded_countries = country_stamp(conf)
    if not conf["enabled"]:
        if active():
            code, _, err = run("nft", "delete", "table", "inet", TABLE)
            if code:
                raise GuardError(f"Güvenlik duvarı kapatılamadı: {err.strip()[:300]}", 500)
        return
    text = render(conf, read_counters())
    code, _, err = run("nft", "-c", "-f", "-", stdin=text)
    if not code:
        code, _, err = run("nft", "-f", "-", stdin=text)
    if code:
        raise GuardError(f"Kurallar uygulanamadı, önceki kurallar çalışıyor: {err.strip()[:300]}", 500)


# --- değişiklik ---

def clean_port(value) -> str:
    match = re.fullmatch(r"(\d{1,5})(?:-(\d{1,5}))?", str(value or "").replace(" ", ""))
    first, last = (int(match[1]), int(match[2] or match[1])) if match else (0, 0)
    if not 1 <= first <= last <= 65535:
        raise GuardError("Port 1-65535 arasında bir sayı veya 3000-3010 gibi bir aralık olmalı.")
    return str(first) if first == last else f"{first}-{last}"


def spans(port: str) -> range:
    first, _, last = port.partition("-")
    return range(int(first), int(last or first) + 1)


def note(value) -> str:
    return re.sub(r"[\x00-\x1f\x7f]", " ", str(value or "")).strip()[:200]


def expiry(data: dict):
    minutes = data.get("minutes")
    if minutes in (None, "", 0):
        return None
    if not isinstance(minutes, int) or not 1 <= minutes <= 525600:
        raise GuardError("Süre 1 dakika ile 1 yıl arasında olmalı.")
    return time.time() + minutes * 60


def new_row(actor: dict, **fields) -> dict:
    return {"id": secrets.token_hex(6), **fields, "created_at": time.time(), "actor": actor["name"]}


def find(rows: list, key) -> dict:
    for row in rows:
        if row["id"] == key:
            return row
    raise GuardError("Kural bulunamadı; sayfayı yenileyin.", 404)


def guard_ports(conf: dict, actor: dict) -> None:
    """SSH ve panel portu kapatılamaz; sınırlandırılıyorsa yönetici listede olmalı."""
    ssh = set(network.ssh_ports())
    peers = addresses.ssh_peers()
    for row in conf["ports"]:
        if row["protocol"] != "tcp" or row["access"] == "open":
            continue
        trusted = [*row["sources"], *(item["address"] for item in conf["trusted"])]
        hit = spans(row["port"])
        if any(int(port) in hit for port in ssh):
            if not trusted:
                raise GuardError("SSH portu kapatılamaz. Yalnız belirli adreslere açmak için adres yazın.")
            missing = [peer for peer in peers if not addresses.inside(peer, trusted)]
            if missing:
                raise GuardError(f"Şu an SSH ile bağlı olan {missing[0]} listede yok; kural bağlantıyı bir daha açtırmazdı.")
        if 80 in hit or 443 in hit:
            if not trusted:
                raise GuardError("80 ve 443 kapatılamaz: siteler, panel ve sertifika yenileme bu portları kullanır.")
            # Tünelden veya Cloudflare'den gelen yöneticinin adresi burada görülmez.
            if actor["ip"] and not addresses.inside(actor["ip"], trusted):
                raise GuardError("Kendi adresiniz listede yok; panele bir daha giremezdiniz.")


def change(conf: dict, kind: str, data: dict, actor: dict):
    """(yeni yapılandırma, özet, uyarılar, onay gerekir mi). Girdi conf değişmez."""
    new = copy.deepcopy(conf)
    warnings = []
    risky = False
    if kind == "enable":
        new["enabled"], risky, summary = True, True, "Güvenlik duvarı açıldı"
        # Kapalıyken eklenmiş engeller bugünkü duruma göre yeniden denetlenir.
        for row in new["blocks"]:
            addresses.refuse_block(row["address"], actor["ip"])
    elif kind == "disable":
        new["enabled"], summary = False, "Güvenlik duvarı kapatıldı"
    elif kind == "strict":
        new["strict"] = data.get("on") is True
        risky = new["strict"]
        summary = "Yalnız gerekli portlar açık bırakıldı" if new["strict"] else "Katı kip kapatıldı"
    elif kind == "block_add":
        target = addresses.network(data.get("address"))
        addresses.refuse_block(target, actor["ip"])
        if any(row["address"] == target for row in new["trusted"]):
            raise GuardError("Bu adres güvenilir listesinde. Önce oradan çıkarın.")
        if any(addresses.inside(row["address"], [target]) for row in new["trusted"]):
            warnings.append("Aralığın içindeki güvenilir adresler engellenmez.")
        expires = expiry(data)
        new["blocks"] = [row for row in new["blocks"] if row["address"] != target]
        new["blocks"].append(new_row(actor, address=target, note=note(data.get("note")), expires_at=expires))
        parsed = addresses.parse(target)
        risky = parsed.prefixlen < (24 if parsed.version == 4 else 48)
        summary = f"{target} engellendi" + (f" ({data['minutes']} dakika)" if expires else "")
    elif kind == "block_remove":
        row = find(new["blocks"], data.get("id"))
        new["blocks"].remove(row)
        summary = f"{row['address']} engeli kaldırıldı"
    elif kind == "trust_add":
        target = addresses.network(data.get("address"))
        parsed = addresses.parse(target)
        if parsed.prefixlen < (16 if parsed.version == 4 else 32):
            raise GuardError("Güvenilir aralık en çok /16 (IPv6'da /32) olabilir.")
        new["trusted"] = [row for row in new["trusted"] if row["address"] != target]
        new["trusted"].append(new_row(actor, address=target, note=note(data.get("note"))))
        if any(addresses.inside(row["address"], [target]) for row in new["blocks"]):
            warnings.append("Bu aralığın içindeki engeller geçersiz kalır; güvenilir liste önce gelir.")
        summary = f"{target} güvenilir listesine eklendi"
    elif kind == "trust_remove":
        row = find(new["trusted"], data.get("id"))
        new["trusted"].remove(row)
        risky = addresses.inside(actor["ip"], [row["address"]])
        summary = f"{row['address']} güvenilir listesinden çıkarıldı"
    elif kind == "port_set":
        protocol, access = data.get("protocol"), data.get("access")
        if protocol not in ("tcp", "udp") or access not in ("open", "limited", "closed"):
            raise GuardError("Protokol veya erişim seçimi geçersiz.")
        port = clean_port(data.get("port"))
        sources = sorted({addresses.network(item) for item in data.get("sources") or []}) if access == "limited" else []
        codes = sorted({str(code) for code in data.get("countries") or []}) if access == "limited" else []
        if codes:
            if any(not re.fullmatch(r"[A-Z]{2}", code) for code in codes) or len(codes) > 20:
                raise GuardError("Ülke kodu iki harfli olmalı; en çok 20 ülke seçilebilir.")
            # Yönetim portlarında yanlış bir konum kaydı yöneticiyi dışarıda bırakırdı; 25'e bütün posta sunucuları bağlanır.
            closed = [port for port in (*network.ssh_ports(), 25, 80, 443) if protocol == "tcp" and int(port) in spans(clean_port(data.get("port")))]
            if closed:
                raise GuardError(f"{closed[0]} portu ülkeye göre sınırlandırılamaz; FTP ve posta kutusu portları içindir.")
            missing = next((code for code in codes if not country(code)), None)
            if missing:
                raise GuardError(f"{missing} için ülke verisi hazır değil. Erişim kuralları sayfasından ülke verisini indirin.")
        if access == "limited" and not sources and not codes:
            raise GuardError("İzin verilecek en az bir adres veya ülke yazın.")
        clash = next((row for row in new["ports"] if row["protocol"] == protocol and row["port"] != port
                      and set(spans(row["port"])) & set(spans(port))), None)
        if clash:
            raise GuardError(f"{protocol.upper()} {clash['port']} için ayrı bir kural var; önce onu değiştirin.")
        new["ports"] = [row for row in new["ports"] if (row["protocol"], row["port"]) != (protocol, port)]
        new["ports"].append(new_row(actor, protocol=protocol, port=port, access=access, sources=sources, countries=codes, note=note(data.get("note"))))
        hosting = [label for proto, item, label in HOSTING if proto == protocol and access != "open" and set(spans(item)) & set(spans(port))]
        if hosting:
            warnings.append(f"Bu port hosting servisine ait ({', '.join(hosting)}); ziyaretçiler ve müşteriler etkilenir.")
        risky = access != "open"
        summary = f"{protocol.upper()} {port}: " + {"open": "herkese açık", "closed": "kapalı", "limited": "yalnız " + " ve ".join([*([f"{len(sources)} adrese"] if sources else []), *([", ".join(codes)] if codes else [])]) + " açık"}[access]
    elif kind == "port_remove":
        row = find(new["ports"], data.get("id"))
        new["ports"].remove(row)
        risky = new["strict"] and row["access"] == "open"
        summary = f"{row['protocol'].upper()} {row['port']} kuralı kaldırıldı"
    elif kind == "import":
        new, risky, summary = imported(conf, data.get("rules"), actor), True, "Kurallar dosyadan yüklendi"
    elif kind == "revert":
        entry = next((item for item in read_json(HISTORY, []) if item["revision"] == data.get("revision") and item.get("config")), None)
        if not entry:
            raise GuardError("Bu sürüm artık saklanmıyor.", 404)
        new = {**copy.deepcopy(EMPTY), **entry["config"], "revision": conf["revision"]}
        for row in new["blocks"]:
            addresses.refuse_block(row["address"], actor["ip"])
        risky, summary = True, f"{entry['revision']} numaralı kurallara dönüldü"
    else:
        raise GuardError("Bilinmeyen işlem.")
    if len(new["blocks"]) > MAX_ITEMS or len(new["trusted"]) > 500 or len(new["ports"]) > 200:
        raise GuardError(f"En çok {MAX_ITEMS} engel, 500 güvenilir adres ve 200 port kuralı saklanabilir.")
    guard_ports(new, actor)
    if not new["enabled"]:
        risky = False
        if kind != "disable":
            warnings.append("Güvenlik duvarı kapalı: kural kaydedilir ama uygulanmaz.")
    return new, summary, warnings, risky


def imported(conf: dict, rules, actor: dict) -> dict:
    """Dışa aktarılan dosya. Her satır elle eklenmiş gibi yeniden doğrulanır; açık/kapalı durumu değişmez."""
    if not isinstance(rules, dict) or not all(isinstance(rules.get(key, []), list) for key in ("blocks", "trusted", "ports")):
        raise GuardError("Dosya bu panelin dışa aktardığı biçimde değil.")
    draft = {**copy.deepcopy(EMPTY), "revision": conf["revision"], "enabled": False}
    now = time.time()
    for kind, key in (("trust_add", "trusted"), ("block_add", "blocks"), ("port_set", "ports")):
        for index, row in enumerate(rules.get(key, [])[:MAX_ITEMS + 1], 1):
            if not isinstance(row, dict):
                raise GuardError(f"{key} {index}. satır okunamadı.")
            row = dict(row)
            expires = row.get("expires_at")
            if isinstance(expires, (int, float)):
                if expires <= now:
                    continue
                row["minutes"] = max(1, int((expires - now) / 60))
            try:
                draft = change(draft, kind, row, actor)[0]
            except GuardError as err:
                raise GuardError(f"{key} {index}. satır: {err}") from None
    return {**draft, "enabled": conf["enabled"], "strict": conf["strict"]}


# --- uygulama, onay, geri dönüş ---

def record(conf: dict, summary: str, actor: dict) -> None:
    history = read_json(HISTORY, [])
    history.insert(0, {"revision": conf["revision"], "at": time.time(), "actor": actor["name"], "ip": actor["ip"], "summary": summary, "config": conf})
    for item in history[KEEP_SNAPSHOTS:]:
        item.pop("config", None)
    write_json(HISTORY, history[:KEEP_HISTORY])


def preview(kind: str, data: dict, actor: dict) -> dict:
    with lock:
        conf = config()
        new, summary, warnings, risky = change(conf, kind, data, actor)
        if new["enabled"]:
            code, _, err = run("nft", "-c", "-f", "-", stdin=render(new))
            if code:
                raise GuardError(f"Kurallar geçersiz: {err.strip()[:300]}")
        return {"summary": summary, "warnings": warnings, "needs_confirm": risky, "revision": conf["revision"],
                "before": render(conf) if conf["enabled"] else "", "after": render(new) if new["enabled"] else ""}


def apply(kind: str, data: dict, actor: dict, revision=None, seconds: int = 120) -> dict:
    with lock:
        if pending():
            raise GuardError("Onay bekleyen bir değişiklik var. Önce onu onaylayın veya geri alın.", 409)
        conf = config()
        if revision is not None and revision != conf["revision"]:
            raise GuardError("Kurallar bu arada değişti. Sayfayı yenileyip tekrar deneyin.", 409)
        new, summary, _, risky = change(conf, kind, data, actor)
        new["revision"] = conf["revision"] + 1
        if not risky:
            load(new)
            write_json(CONFIG, new)
            record(new, summary, actor)
            return {"applied": True, "summary": summary, "pending": None}
        seconds = min(600, max(30, int(seconds)))
        waiting = {"token": secrets.token_hex(16), "deadline": time.time() + seconds, "summary": summary, "actor": actor, "config": new}
        # Sıra önemli: geri dönüş kurulmadan yeni kural uygulanmaz.
        write_json(PENDING, waiting)
        try:
            schedule_rollback(waiting["token"], seconds)
            load(new)
        except BaseException:
            PENDING.unlink(missing_ok=True)
            cancel_rollback()
            load(conf)
            raise
        return {"applied": True, "summary": summary, "pending": public_pending(waiting)}


def confirm(token: str) -> dict:
    with lock:
        waiting = pending()
        if not waiting or not secrets.compare_digest(waiting["token"], str(token)):
            raise GuardError("Onaylanacak değişiklik yok; süre dolduğu için eski kurallara dönülmüş olabilir.", 409)
        write_json(CONFIG, waiting["config"])
        PENDING.unlink(missing_ok=True)
        cancel_rollback()
        record(waiting["config"], waiting["summary"], waiting["actor"])
        return {"confirmed": True, "summary": waiting["summary"]}


def rollback(token=None, reason: str = "geri alındı") -> dict:
    with lock:
        waiting = pending()
        if not waiting or (token is not None and token != waiting["token"]):
            return {"rolled_back": False}
        conf = config()
        load(conf)
        PENDING.unlink(missing_ok=True)
        cancel_rollback()
        history = read_json(HISTORY, [])
        history.insert(0, {"revision": conf["revision"], "at": time.time(), "actor": waiting["actor"]["name"], "ip": waiting["actor"]["ip"],
                           "summary": f"{waiting['summary']}: {reason}"})
        write_json(HISTORY, history[:KEEP_HISTORY])
        return {"rolled_back": True}


def schedule_rollback(token: str, seconds: int) -> None:
    """Servisin kendisi de ölse kuralları geri alan bağımsız zamanlayıcı."""
    if not network.systemd():
        return
    code, _, err = run("systemd-run", f"--unit={ROLLBACK_UNIT}", f"--on-active={seconds}", "--timer-property=AccuracySec=1s", "--collect",
                       sys.executable, "-I", str(ROOT / "guard/run.py"), "rollback", token)
    if code:
        raise GuardError(f"Otomatik geri dönüş kurulamadı, değişiklik uygulanmadı: {err.strip()[:200]}", 500)


def cancel_rollback() -> None:
    if network.systemd():
        run("systemctl", "stop", f"{ROLLBACK_UNIT}.timer")


def public_pending(waiting):
    return waiting and {"token": waiting["token"], "seconds": max(0, round(waiting["deadline"] - time.time())), "summary": waiting["summary"], "actor": waiting["actor"]["name"]}


def restore() -> None:
    """Açılışta: yalnız onaylanmış kurallar yüklenir."""
    with lock:
        waiting = pending()
        if waiting and waiting["deadline"] > time.time() and active():
            return
        if waiting:
            rollback(reason="onaylanmadığı için geri alındı")
        load(config())


def tick() -> None:
    """Süresi dolan onay ve engeller."""
    with lock:
        now = time.time()
        waiting = pending()
        if waiting:
            if waiting["deadline"] <= now:
                rollback(waiting["token"], "onaylanmadığı için geri alındı")
            return
        conf = config()
        expired = [row for row in conf["blocks"] if row["expires_at"] and row["expires_at"] <= now]
        if expired:
            conf["blocks"] = [row for row in conf["blocks"] if row not in expired]
            conf["revision"] += 1
            load(conf)
            write_json(CONFIG, conf)
            names = ", ".join(row["address"] for row in expired[:3]) + (f" ve {len(expired) - 3} adres daha" if len(expired) > 3 else "")
            record(conf, f"{names}: engel süresi doldu", {"name": "Zamanlayıcı", "ip": ""})
        elif conf["enabled"] and (country_stamp(conf) != loaded_countries or not active()):
            # Ülke verisi yenilendi ya da başka bir araç "nft flush ruleset" çalıştırdı.
            load(conf)


def status() -> dict:
    with lock:
        waiting = pending()
        # Onay beklenirken çekirdekte yeni kurallar çalışır; ekranda da onlar görünür.
        conf = waiting["config"] if waiting else config()
        counters = read_counters()
        return {
            **conf, "active": active(), "pending": public_pending(waiting),
            "counters": {name: value[0] for name, value in counters.items()},
            "listening": network.listening(), "ssh_ports": network.ssh_ports(), "ssh_peers": addresses.ssh_peers(),
            "hosting": [{"protocol": protocol, "port": port, "label": label} for protocol, port, label in HOSTING],
            "others": network.other_firewalls(),
            "history": [{key: value for key, value in item.items() if key != "config"} | {"restorable": "config" in item}
                        for item in read_json(HISTORY, [])[:50]],
        }


def export() -> dict:
    conf = config()
    return {"format": "studio-panel-firewall", "version": 1, "blocks": conf["blocks"], "trusted": conf["trusted"], "ports": conf["ports"]}
