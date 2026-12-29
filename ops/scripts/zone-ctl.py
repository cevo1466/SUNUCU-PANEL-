#!/usr/bin/env python3
"""ops/scripts/zone-ctl.py status | zone <alan adı> | dnssec-enable|dnssec-disable|dnssec-rollover <alan adı>
                         | primary | pairing | join | leave | sync | check | export | restore

BIND'in panelden yönetilen ileri ayarları: DNSSEC ve ikincil DNS. Bölge içeriği
deploy-zone.sh'in işidir.

DNSSEC   Anahtarları ve imzaları BIND üretir ve yeniler (dnssec-policy). Üst bölgedeki DS
         kaydını yalnız alan adı firması yazabilir; orada görülmeden zincir tamam sayılmaz.
İkincil  Bölge listesi katalog bölgesiyle (RFC 9432), aktarım TSIG anahtarıyla gider;
         yeni alan adı ikincil sunucuda ayrıca açılmaz.

  primary  stdin: {"secondaries": [{"name": "ns2.ornek.com", "ip": "203.0.113.20"}]}
  pairing  stdin: {"ip": "<bu sunucunun genel IP'si>"}
  join     stdin: {"code": "<birincil sunucunun verdiği eşleştirme kodu>"}
  sync     bölge eklenip silinince katalog yenilenir
  check    saatlik: DS kaydının durumunu ölçer, BIND'e bildirir
  export   state-ctl.py için: imza anahtarları ve aktarım ayarı. Çıktısı GİZLİDİR.
  restore  stdin: export çıktısı. Anahtarı yalnız DS zinciri bozulmayacaksa değiştirir.
"""
import base64
import calendar
import hashlib
import ipaddress
import json
import re
import secrets
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from ctl_lib import DOMAIN, Failure, Lock, main, need_domain, read_json, run, write

BIND = Path("/etc/bind")
MAIN = BIND / "named.conf"
ZONES_CONF = BIND / "named.conf.local"
OPTIONS = BIND / "panel-options.conf"
EXTRA = BIND / "panel-extra.conf"
ZONES = BIND / "zones"
SIGNED = BIND / "signed"
KEYS = BIND / "keys"
SECONDARY = BIND / "secondary"
CATALOG_FILE = BIND / "catalog.zone"
STATE = Path("/var/lib/panel-state/dns")
CONFIG = STATE / "config.json"
# Panel, bölge dosyasına yazacağı NS adlarını buradan okur; gizli bilgi içermez.
NAMES = Path("/var/lib/panel-state/dns-secondaries.json")
DS_STATE = STATE / "ds.json"
LOCK = Lock(STATE / ".lock", "DNS ayarında başka bir işlem sürüyor; yeniden deneyin.")
CATALOG = "catalog.panel.invalid"
KEY = "panel-xfer"
MAX_SECONDARIES = 5
NO_TRANSFER = "allow-transfer { none; };"
DEFAULTS = {"secret": None, "secondaries": [], "primary": None}
POLICY = """dnssec-policy "panel" {
  keys {
    ksk key-directory lifetime unlimited algorithm ecdsap256sha256;
    zsk key-directory lifetime P90D algorithm ecdsap256sha256;
  };
  max-zone-ttl P1D;
};
"""


def config() -> dict:
    return {**DEFAULTS, **read_json(CONFIG, {})}


# --- named.conf ---

def block(domain: str, signed: bool) -> str:
    """Düz biçim deploy-zone.sh'in yazdığıyla aynıdır."""
    if not signed:
        return f'zone "{domain}" {{\n    type master;\n    file "{ZONES}/{domain}.zone";\n}};\n'
    return (f'zone "{domain}" {{\n    type master;\n    file "{SIGNED}/{domain}.zone";\n    dnssec-policy "panel";\n    inline-signing yes;\n'
            f'    key-directory "{KEYS}";\n}};\n')


def local_zones() -> dict:
    """Alan adı -> DNSSEC açık mı? Yönetici elle yazdığı bölgeler de sayılır."""
    text = ZONES_CONF.read_text() if ZONES_CONF.exists() else ""
    return {name.lower(): "dnssec-policy" in body for name, body in re.findall(r'^zone "([^"]+)" \{(.*?)^\};', text, re.M | re.S) if re.search(r"type\s+(master|primary)", body)}


def apply(changes: dict) -> None:
    """Dosyaları birlikte yazar; BIND kabul etmezse hepsini eski haline döndürür."""
    before = {path: path.read_text() if path.exists() else None for path in changes}

    def put(files: dict) -> None:
        for path, text in files.items():
            if text is None:
                path.unlink(missing_ok=True)
            else:
                write(path, text, 0o640)
                shutil.chown(path, "root", "named")
    put(changes)
    done = run("named-checkconf", str(MAIN), check=False)
    if done.returncode == 0:
        done = run("rndc", "reconfig", check=False)
    if done.returncode != 0:
        put(before)
        run("rndc", "reconfig", check=False)
        raise Failure("BIND yeni ayarı kabul etmedi, eskisi geri yüklendi: " + (done.stdout + done.stderr).strip()[-300:])


def with_includes() -> dict:
    """named.conf'a panelin iki dosyasını bir kez bağlar. Elle değiştirilmiş aktarım ayarına dokunulmaz."""
    text, found = MAIN.read_text(), {}
    if str(OPTIONS) not in text:
        if text.count(NO_TRANSFER) != 1:
            raise Failure("named.conf elle değiştirilmiş; ikincil DNS ayarı ona güvenle eklenemiyor.")
        text = text.replace(NO_TRANSFER, f'include "{OPTIONS}";')
        found[OPTIONS] = NO_TRANSFER + "\n"
    if str(EXTRA) not in text:
        text = text.rstrip("\n") + f'\ninclude "{EXTRA}";\n'
        found[EXTRA] = POLICY
    return {**found, MAIN: text} if found else {}


def render(data: dict) -> dict:
    """Aktarım, bildirim ve katalog ayarı."""
    options, extra = NO_TRANSFER + "\n", POLICY
    if data["secret"] or data["primary"]:
        secret = (data["primary"] or data)["secret"]
        extra += f'key "{KEY}" {{ algorithm hmac-sha256; secret "{secret}"; }};\n'
    if data["primary"]:
        address = data["primary"]["ip"]
        SECONDARY.mkdir(exist_ok=True)
        shutil.chown(SECONDARY, "root", "named")
        SECONDARY.chmod(0o770)
        options += (f'allow-notify {{ key "{KEY}"; }};\ncatalog-zones {{\n  zone "{CATALOG}" default-primaries {{ {address} key "{KEY}"; }} zone-directory "{SECONDARY}" min-update-interval 5;\n}};\n')
        extra += f'zone "{CATALOG}" {{ type secondary; primaries {{ {address} key "{KEY}"; }}; file "{SECONDARY}/catalog.db"; allow-query {{ 127.0.0.1; }}; allow-transfer {{ key "{KEY}"; }}; }};\n'
    elif data["secondaries"]:
        targets = " ".join(f'{item["ip"]} key "{KEY}";' for item in data["secondaries"])
        options = f'allow-transfer {{ key "{KEY}"; }};\nnotify explicit;\nalso-notify {{ {targets} }};\n'
        extra += f'zone "{CATALOG}" {{ type master; file "{CATALOG_FILE}"; allow-query {{ 127.0.0.1; key "{KEY}"; }}; }};\n'
    return {OPTIONS: options, EXTRA: extra}


def catalog_text(zones: list, serial: int) -> str:
    rows = [f'{hashlib.sha1(name.encode()).hexdigest()}.zones IN PTR {name}.' for name in sorted(zones)]
    return f'$TTL 60\n@ IN SOA invalid. invalid. ( {serial} 60 60 1209600 60 )\n@ IN NS invalid.\nversion IN TXT "2"\n' + "".join(f"{row}\n" for row in rows)


def write_catalog() -> bool:
    """Liste değiştiyse yazar. Seri numarası yalnız o zaman artar."""
    old = CATALOG_FILE.read_text() if CATALOG_FILE.exists() else ""
    serial = int(match[1]) if (match := re.search(r"\( (\d+) ", old)) else 0
    zones = list(local_zones())
    if old == catalog_text(zones, serial):
        return False
    write(CATALOG_FILE, catalog_text(zones, max(serial + 1, int(time.time()))), 0o640)
    shutil.chown(CATALOG_FILE, "root", "named")
    return True


# --- ölçüm ---

def dig(server, name: str, kind: str, *extra) -> list:
    """Yanıt satırları: [ad, ttl, tür, değer]. Ulaşılamayan veya hata dönen sunucuda None."""
    target = [f"@{server}"] if server else []
    done = run("dig", *target, name, kind, "+time=3", "+tries=1", "+noall", "+comments", "+answer", "+authority", *extra, check=False, timeout=15)
    if done.returncode != 0 or not re.search(r"status: (NOERROR|NXDOMAIN)", done.stdout):
        return None
    rows = []
    for line in done.stdout.splitlines():
        parts = line.split(None, 4)
        if line and not line.startswith(";") and len(parts) == 5:
            rows.append((parts[0].rstrip(".").lower(), int(parts[1]), parts[3], parts[4]))
    return rows


def resolve(name: str) -> list:
    try:
        ipaddress.ip_address(name)
        return [name]
    except ValueError:
        return [row[3] for row in dig(None, name, "A") or [] if row[2] == "A"]


def serial_at(server: str, domain: str):
    rows = dig(server, domain, "SOA", "+norecurse")
    return next((int(row[3].split()[2]) for row in rows or [] if row[2] == "SOA" and row[0] == domain), None)


def published_ns(domain: str) -> list:
    """Bölgenin kendi içinde yazan yetkili sunucular."""
    return sorted(row[3].rstrip(".").lower() for row in dig("127.0.0.1", domain, "NS", "+norecurse") or [] if row[2] == "NS" and row[0] == domain)


def parent_servers(domain: str) -> list:
    parent = domain
    while "." in parent:
        parent = parent.split(".", 1)[1]
        names = [row[3].rstrip(".") for row in dig(None, parent, "NS") or [] if row[2] == "NS" and row[0] == parent]
        if names:
            return [address for name in names[:3] for address in resolve(name)[:1]]
    return []


def parent_view(domain: str) -> dict:
    """Üst bölgenin yetkili sunucularındaki DS ve NS kayıtları; önbelleğe güvenilmez."""
    servers = parent_servers(domain)
    seen, delegation = [], set()
    for server in servers:
        rows = dig(server, domain, "DS", "+norecurse")
        if rows is None:
            continue
        seen.append({(normal_ds(row[3]), row[1]) for row in rows if row[2] == "DS" and row[0] == domain})
        delegation |= {row[3].rstrip(".").lower() for row in dig(server, domain, "NS", "+norecurse") or [] if row[2] == "NS" and row[0] == domain}
    if not seen:
        return {"reachable": False, "ds": [], "partial": False, "ttl": 0, "ns": []}
    texts = [{text for text, _ in found} for found in seen]
    return {"reachable": True, "ds": sorted(set.intersection(*texts)), "partial": any(item != texts[0] for item in texts),
            "ttl": max((ttl for found in seen for _, ttl in found), default=0), "ns": sorted(delegation)}


def normal_ds(text: str) -> str:
    tag, algorithm, digest_type, digest = text.split(None, 3)
    return f"{tag} {algorithm} {digest_type} {digest.replace(' ', '').upper()}"


# --- DNSSEC ---

def key_tag(rdata: bytes) -> int:
    """RFC 4034 ek B."""
    total = sum(byte if index % 2 else byte << 8 for index, byte in enumerate(rdata))
    return (total + (total >> 16 & 0xFFFF)) & 0xFFFF


def state_time(state: dict, name: str):
    """BIND durum dosyasındaki UTC zaman (20261229155513 (...))."""
    match = re.match(r"\d{14}\b", state.get(name, ""))
    return calendar.timegm(time.strptime(match[0], "%Y%m%d%H%M%S")) if match else None


def signing_keys(domain: str) -> list:
    """Bölgenin KSK'ları, anahtar dosyalarından; yanıttan değil."""
    found = []
    for path in sorted(KEYS.glob(f"K{domain}.+*.key")):
        row = next((line.split() for line in path.read_text().splitlines() if line and not line.startswith(";")), None)
        if not row or "DNSKEY" not in row:
            continue
        flags, protocol, algorithm, *key = row[row.index("DNSKEY") + 1:]
        if flags != "257":
            continue
        rdata = int(flags).to_bytes(2, "big") + bytes([int(protocol), int(algorithm)]) + base64.b64decode("".join(key))
        wire = b"".join(bytes([len(label)]) + label.encode() for label in domain.split(".")) + b"\0"
        state = dict(re.findall(r"^(\w+): (.+)$", (path.with_suffix(".state")).read_text(), re.M)) if path.with_suffix(".state").exists() else {}
        # "Removed" yalnız planlanan andır; BIND, yeni DS görülene kadar eski anahtarı tutar.
        if state.get("GoalState") == state.get("DNSKEYState") == "hidden":
            continue
        tag = key_tag(rdata)
        found.append({"tag": tag, "ds": f"{tag} {algorithm} 2 {hashlib.sha256(wire + rdata).hexdigest().upper()}", "ready_at": state_time(state, "PublishCDS"),
                      "goal": state.get("GoalState"), "ds_state": state.get("DSState")})
    return found


def chain(domain: str, view: dict, keys: list) -> str:
    """unknown | waiting | mismatch | partial | complete. Yalnız ölçülen duruma göre."""
    if not view["reachable"]:
        return "unknown"
    ours = {key["ds"] for key in keys}
    if not view["ds"]:
        return "partial" if view["partial"] else "waiting"
    if not ours & set(view["ds"]):
        return "mismatch"
    return "partial" if view["partial"] else "complete"


def remember(domain: str, view: dict) -> None:
    if view["reachable"] and (view["ds"] or view["partial"]):
        state = read_json(DS_STATE, {})
        state[domain] = {"seen_at": time.time(), "ttl": max(view["ttl"], 3600)}
        write(DS_STATE, json.dumps(state), 0o600)


def report(domain: str, view: dict, keys: list) -> None:
    """BIND üst bölgeyi kendisi sormaz; DS'in yayınlandığını veya kalktığını biz söyleriz."""
    if not view["reachable"] or view["partial"]:
        return
    for key in keys:
        present = key["ds"] in view["ds"]
        if present and key["goal"] == "omnipresent" and key["ds_state"] == "rumoured":
            run("rndc", "dnssec", "-checkds", "-key", str(key["tag"]), "published", domain, check=False)
        elif not present and key["goal"] == "hidden" and key["ds_state"] in ("unretentive", "omnipresent"):
            run("rndc", "dnssec", "-checkds", "-key", str(key["tag"]), "withdrawn", domain, check=False)


def need_zone(args) -> str:
    domain = need_domain(args[0] if args else "")
    if domain not in local_zones():
        raise Failure(f"{domain} bu sunucunun DNS'inde yayında değil. Önce DNS sayfasından yerel DNS'e uygulayın.")
    return domain


def replace_block(domain: str, signed: bool) -> str:
    text = ZONES_CONF.read_text()
    if block(domain, not signed) not in text:
        raise Failure(f"{domain} bölgesinin ayarı elle değiştirilmiş; panel ona dokunmaz.")
    return text.replace(block(domain, not signed), block(domain, signed))


def dnssec_enable(args) -> dict:
    domain = need_zone(args)
    if local_zones()[domain]:
        return {"ok": True}
    for folder in (SIGNED, KEYS):
        folder.mkdir(exist_ok=True)
        shutil.chown(folder, "root", "named")
        folder.chmod(0o770)
    link = SIGNED / f"{domain}.zone"
    link.unlink(missing_ok=True)
    # BIND imzalı kopyayı kaynağın yanına yazar; kaynak klasörü ona kapalı kalır.
    link.symlink_to(ZONES / f"{domain}.zone")
    apply({**with_includes(), ZONES_CONF: replace_block(domain, True)})
    for _ in range(20):
        if any(row[2] == "DNSKEY" for row in dig("127.0.0.1", domain, "DNSKEY", "+norecurse") or []):
            return {"ok": True}
        time.sleep(0.5)
    apply({ZONES_CONF: replace_block(domain, False)})
    raise Failure("BIND bölgeyi 10 saniyede imzalayamadı, DNSSEC kapalı bırakıldı.")


def dnssec_disable(args) -> dict:
    """DS üst bölgede dururken imzayı kaldırmak alan adını doğrulama yapan herkes için erişilmez kılar."""
    domain = need_zone(args)
    if not local_zones()[domain]:
        return {"ok": True}
    view = parent_view(domain)
    remember(domain, view)
    if view["ds"] or view["partial"]:
        raise Failure("DS kaydı hâlâ üst bölgede. Önce alan adı firmanızda DS kaydını silin; yoksa alan adı açılmaz hale gelir.")
    if not view["reachable"]:
        raise Failure("Üst bölge sorgulanamadı; DS kaydının silindiği doğrulanmadan DNSSEC kapatılmaz.")
    last = read_json(DS_STATE, {}).get(domain)
    if last and (left := last["seen_at"] + last["ttl"] - time.time()) > 0:
        raise Failure(f"DS kaydı silinmiş, ama eski kopyası çözümleyicilerde {int(left // 60) + 1} dakika daha geçerli olabilir. O zaman yeniden deneyin.")
    apply({ZONES_CONF: replace_block(domain, False)})
    run("rndc", "reload", domain, check=False)
    # Anahtarlar kalır: yeniden açılırsa aynı DS geçerli olur.
    for path in SIGNED.glob(f"{domain}.zone*"):
        path.unlink(missing_ok=True)
    return {"ok": True}


def dnssec_rollover(args) -> dict:
    domain = need_zone(args)
    keys = [key for key in signing_keys(domain) if key["goal"] == "omnipresent"]
    if not local_zones()[domain] or not keys:
        raise Failure("Bu alan adında DNSSEC açık değil.")
    if len(signing_keys(domain)) > 1:
        raise Failure("Bir anahtar değişimi zaten sürüyor.")
    if chain(domain, parent_view(domain), keys) != "complete":
        raise Failure("Anahtar yalnız DS kaydı üst bölgede doğrulanmışken değiştirilir.")
    if keys[0]["ds_state"] != "omnipresent":
        # Erken başlarsa BIND, DS'i hâlâ üst bölgede duran anahtarı kullanılmıyor sanıp kaldırır.
        raise Failure("DS kaydı doğrulandı, ama eski yanıtların çözümleyicilerden düşmesi bekleniyor (en çok iki gün). Sonra yeniden deneyin.")
    run("rndc", "dnssec", "-rollover", "-key", str(keys[0]["tag"]), domain)
    return {"ok": True}


# --- ikincil DNS ---

def public_ip(value) -> str:
    try:
        address = ipaddress.ip_address(str(value).strip())
    except ValueError:
        raise Failure(f"Geçersiz IP adresi: {str(value)[:60]}") from None
    if address.version != 4 or address.is_loopback or address.is_unspecified or address.is_multicast:
        raise Failure("İkincil DNS için sunucunun genel IPv4 adresi gerekir.")
    return str(address)


def primary(_) -> dict:
    data, items = config(), json.loads(sys.stdin.read(20_000)).get("secondaries")
    if data["primary"]:
        raise Failure("Bu sunucu başka bir sunucunun ikincili. Önce o bağlantıyı kaldırın.")
    if not isinstance(items, list) or len(items) > MAX_SECONDARIES:
        raise Failure(f"En çok {MAX_SECONDARIES} ikincil sunucu eklenebilir.")
    found = []
    for item in items:
        name = str(item.get("name", "")).strip().rstrip(".").lower()
        if not DOMAIN.match(name):
            raise Failure("İkincil sunucunun adı ns2.ornek.com biçiminde olmalı.")
        found.append({"name": name, "ip": public_ip(item.get("ip"))})
    if len({item["ip"] for item in found}) != len(found):
        raise Failure("Aynı IP adresi iki kez yazılmış.")
    data["secondaries"] = found
    # Liste boşalınca anahtar da gider: çıkarılan sunucu eskisiyle bağlanamaz.
    data["secret"] = (data["secret"] or base64.b64encode(secrets.token_bytes(32)).decode()) if found else None
    write_catalog()
    apply({**with_includes(), **render(data)})
    write(CONFIG, json.dumps(data), 0o600)
    write(NAMES, json.dumps([item["name"] for item in found]), 0o644)
    return {"ok": True}


def pairing(_) -> dict:
    data = config()
    if not data["secondaries"]:
        raise Failure("Önce ikincil sunucuyu ekleyin.")
    return {"code": base64.urlsafe_b64encode(json.dumps({"v": 1, "ip": public_ip(json.loads(sys.stdin.read(200)).get("ip")), "secret": data["secret"]}).encode()).decode()}


def join(_) -> dict:
    data = config()
    if data["secondaries"]:
        raise Failure("Bu sunucunun kendi ikincili var; aynı anda ikincil olamaz.")
    try:
        code = json.loads(base64.urlsafe_b64decode(str(json.loads(sys.stdin.read(5_000))["code"]).strip()))
        if code["v"] != 1 or len(base64.b64decode(code["secret"], validate=True)) != 32:
            raise ValueError
        peer = {"ip": public_ip(code["ip"]), "secret": code["secret"]}
    except (ValueError, KeyError, TypeError):
        raise Failure("Eşleştirme kodu geçersiz. Kodu birincil sunucudan yeniden kopyalayın.") from None
    # Kod yanlış sunucuya aitse veya 53 numaralı port kapalıysa hiçbir şey değişmez.
    answer = run("dig", f"@{peer['ip']}", CATALOG, "SOA", "+time=5", "+tries=1", "+tcp", "-y", f"hmac-sha256:{KEY}:{peer['secret']}", check=False, timeout=20)
    if answer.returncode != 0:
        raise Failure(f"{peer['ip']} adresine 53 numaralı porttan (TCP) ulaşılamadı.")
    if "status: NOERROR" not in answer.stdout or "TSIG" not in answer.stdout:
        raise Failure("Birincil sunucu bu kodu kabul etmedi. Kodu yeniden alın.")
    data["primary"] = peer
    apply({**with_includes(), **render(data)})
    write(CONFIG, json.dumps(data), 0o600)
    return {"ok": True}


def leave(_) -> dict:
    data = config()
    if not data["primary"]:
        return {"ok": True}
    data["primary"] = None
    apply(render(data))
    write(CONFIG, json.dumps(data), 0o600)
    shutil.rmtree(SECONDARY, ignore_errors=True)
    return {"ok": True}


def sync(_) -> None:
    if config()["secondaries"] and write_catalog():
        run("rndc", "reload", CATALOG, check=False)


# --- durum ---

def status(_) -> dict:
    data, zones = config(), local_zones()
    result = {"role": "secondary" if data["primary"] else "primary" if data["secondaries"] else "single", "secondaries": [], "primary_ip": (data["primary"] or {}).get("ip"), "received": [],
              "running": run("rndc", "status", check=False).returncode == 0, "zones": [{"domain": name, "dnssec": signed} for name, signed in sorted(zones.items())]}
    names = list(zones)
    with ThreadPoolExecutor(8) as pool:
        for item in data["secondaries"]:
            pairs = list(pool.map(lambda name: (serial_at("127.0.0.1", name), serial_at(item["ip"], name)), names[:200]))
            behind = [name for name, (here, there) in zip(names, pairs) if there != here]
            missing = [name for name, found in zip(names, pool.map(published_ns, names[:200])) if item["name"] not in found]
            result["secondaries"].append({**item, "unlisted": len(missing), "reachable": not names or any(there is not None for _, there in pairs), "in_sync": len(pairs) - len(behind), "total": len(pairs), "behind": behind[:20]})
    if data["primary"]:
        rows = run("dig", "@127.0.0.1", CATALOG, "SOA", "+short", "+time=2", "+tries=1", check=False).stdout.strip()
        result["primary_reachable"] = bool(rows)
        # Katalogdan gelen bölgelerin dosyası __catz__ ile başlar; listeyi BIND'in kendisi tutar.
        dump = run("dig", "@127.0.0.1", CATALOG, "AXFR", "+time=2", "+tries=1", "-y", f"hmac-sha256:{KEY}:{data['primary']['secret']}", check=False).stdout
        received = sorted(set(re.findall(r"\sPTR\s+(\S+)\.$", dump, re.M)))
        result["received"] = [{"domain": name, "serial": serial_at("127.0.0.1", name)} for name in received]
    return result


def zone(args) -> dict:
    domain = need_zone(args)
    signed, data = local_zones()[domain], config()
    view, here = parent_view(domain), serial_at("127.0.0.1", domain)
    published = published_ns(domain)
    servers = []
    for name in sorted(set(published) | set(view["ns"])):
        address = next(iter(resolve(name)), None)
        servers.append({"name": name, "ip": address, "serial": serial_at(address, domain) if address else None, "delegated": name in view["ns"] if view["reachable"] else None, "published": name in published})
    keys = signing_keys(domain) if signed else []
    if signed:
        remember(domain, view)
        report(domain, view, keys)
    return {"domain": domain, "serial": here, "parent_reachable": view["reachable"], "servers": servers, "secondaries": [{**item, "serial": serial_at(item["ip"], domain)} for item in data["secondaries"]],
            "dnssec": {"enabled": signed, "chain": chain(domain, view, keys) if signed else ("stale" if view["ds"] else "off"), "parent_ds": view["ds"],
                       "keys": [{"tag": key["tag"], "ds": key["ds"], "ready_at": key["ready_at"], "retiring": key["goal"] == "hidden", "at_parent": key["ds"] in view["ds"] if view["reachable"] else None} for key in keys]}}


def check(_) -> dict:
    result = {"problems": []}
    for domain, signed in local_zones().items():
        if signed:
            view, keys = parent_view(domain), signing_keys(domain)
            remember(domain, view)
            report(domain, view, keys)
            if chain(domain, view, keys) == "mismatch":
                result["problems"].append({"domain": domain, "problem": "ds-mismatch"})
    sync(None)
    write(STATE / "check.json", json.dumps({**result, "at": time.time()}), 0o600)
    return result


# --- yedek ---

KEY_FILE = re.compile(r"^K(?P<domain>[a-z0-9.-]+)\.\+013\+\d{5}\.(?:key|private|state)$")


def key_files(domain: str) -> dict:
    return {path.name: path.read_text() for path in sorted(KEYS.glob(f"K{domain}.+*")) if KEY_FILE.match(path.name)}


def ds_of(files: dict, domain: str) -> set:
    """Yedekteki KSK'ların DS değerleri; dosya diske yazılmadan hesaplanır."""
    found = set()
    for name, text in files.items():
        row = next((line.split() for line in text.splitlines() if line and not line.startswith(";")), []) if name.endswith(".key") else []
        if "DNSKEY" not in row or row[row.index("DNSKEY") + 1] != "257" or name[:-4] + ".private" not in files:
            continue
        flags, protocol, algorithm, *key = row[row.index("DNSKEY") + 1:]
        rdata = int(flags).to_bytes(2, "big") + bytes([int(protocol), int(algorithm)]) + base64.b64decode("".join(key))
        wire = b"".join(bytes([len(label)]) + label.encode() for label in domain.split(".")) + b"\0"
        found.add(f"{key_tag(rdata)} {algorithm} 2 {hashlib.sha256(wire + rdata).hexdigest().upper()}")
    return found


def export(_) -> dict:
    zones = local_zones()
    # DNSSEC'i kapatılmış bölgenin anahtarı da saklanır: yeniden açılınca aynı DS geçerli olur.
    found = {domain: {"signed": signed, "files": files} for domain, signed in zones.items() if (files := key_files(domain)) or signed}
    return {"zones": found, "transfer": config(), "ds": read_json(DS_STATE, {})}


def clean_keys(domain: str, item) -> dict:
    files = item.get("files") if isinstance(item, dict) else None
    if not isinstance(files, dict) or len(files) > 60:
        raise Failure(f"{domain}: yedekteki anahtar listesi okunamadı.")
    for name, text in files.items():
        match = KEY_FILE.match(str(name))
        if not match or match["domain"] != domain or not isinstance(text, str) or len(text) > 8192:
            raise Failure(f"{domain}: yedekte beklenmeyen anahtar dosyası.")
    return files


def install_keys(domain: str, files: dict) -> None:
    """Var olan anahtarlar silinmez, kenara konur. BIND bölgeyi imzalamazsa eski hâl geri gelir."""
    was_signed, old, aside = local_zones()[domain], key_files(domain), KEYS / f"degisen-{int(time.time())}-{domain}"

    def stop() -> None:
        if local_zones()[domain]:
            apply({ZONES_CONF: replace_block(domain, False)})
        for path in SIGNED.glob(f"{domain}.zone*"):
            path.unlink(missing_ok=True)
        for name in key_files(domain):
            (KEYS / name).unlink(missing_ok=True)

    def put(items: dict) -> None:
        for name, text in items.items():
            write(KEYS / name, text, 0o640 if name.endswith(".key") else 0o600)
            shutil.chown(KEYS / name, "named", "named")

    KEYS.mkdir(exist_ok=True)
    shutil.chown(KEYS, "root", "named")
    KEYS.chmod(0o770)
    if old:
        aside.mkdir(mode=0o700)
        for name, text in old.items():
            write(aside / name, text, 0o600)
    stop()
    try:
        put(files)
        dnssec_enable([domain])
        if not ds_of(files, domain) & {key["ds"] for key in signing_keys(domain)}:
            raise Failure("BIND yedekteki anahtarı kullanmadı.")
    except Failure:
        stop()
        put(old)
        if was_signed:
            dnssec_enable([domain])
        raise


def plan_zone(domain: str, item: dict) -> dict:
    """Yedekteki anahtar kurulmalı mı? action: install | keep | wait | manual"""
    files, zones = clean_keys(domain, item), local_zones()
    if domain not in zones:
        return {"action": "wait", "why": "Alan adı bu sunucunun DNS'inde henüz yok. Alan adını geri yükledikten sonra bu işlemi yineleyin."}
    saved = ds_of(files, domain)
    if not saved:
        return {"action": "manual", "why": "Yedekte bu alan adının kullanılabilir imza anahtarı yok."}
    view, current = parent_view(domain), {key["ds"] for key in signing_keys(domain)} if zones[domain] else set()
    parent = set(view["ds"])
    if zones[domain] and saved & current:
        return {"action": "keep", "why": "Aynı anahtar zaten kullanılıyor."}
    if not view["reachable"]:
        return {"action": "manual", "why": "Üst bölge sorgulanamadı; hangi anahtarın geçerli olduğu bilinmeden mevcut anahtar değiştirilmedi."} if zones[domain] else \
            {"action": "install", "why": "Üst bölge sorgulanamadı; imzasız bölge yedekteki anahtarla imzalanır."} if item.get("signed") else \
            {"action": "keep", "why": "Yedek alındığında DNSSEC kapalıydı."}
    if parent & saved:
        return {"action": "install", "why": "Üst bölgedeki DS kaydı yedekteki anahtara ait."}
    if parent & current:
        return {"action": "keep", "why": "Üst bölgedeki DS kaydı bu sunucudaki anahtara ait; değiştirmek alan adını erişilmez kılardı."}
    if parent:
        return {"action": "manual", "why": "Üst bölgedeki DS kaydı ne yedekteki ne de bu sunucudaki anahtara uyuyor. DS kaydını alan adı firmanızdan düzeltin."}
    if zones[domain]:
        return {"action": "keep", "why": "Üst bölgede DS yok; mevcut anahtarla devam edilir."}
    return {"action": "install", "why": "Üst bölgede DS yok; bölge yedekteki anahtarla imzalanır."} if item.get("signed") else {"action": "keep", "why": "Yedek alındığında DNSSEC kapalıydı."}


def restore(_) -> dict:
    data = json.loads(sys.stdin.read(4_000_000))
    dry, zones, result = data.get("dry") is True, data.get("zones") or {}, {"zones": [], "transfer": None, "broken": []}
    if not isinstance(zones, dict):
        raise Failure("Yedekteki DNS bölümü okunamadı.")
    for domain, item in sorted(zones.items()):
        domain = need_domain(domain)
        row = {"domain": domain, **plan_zone(domain, item)}
        if row["action"] == "install" and not dry:
            try:
                install_keys(domain, clean_keys(domain, item))
            except Failure as error:
                row.update(action="failed", why=str(error))
        result["zones"].append(row)
    transfer, here = data.get("transfer") or {}, config()
    if transfer.get("secondaries") or transfer.get("primary"):
        if here["secondaries"] or here["primary"]:
            result["transfer"] = {"action": "keep", "why": "Bu sunucuda ikincil DNS zaten kurulu; değiştirilmedi."}
        elif transfer.get("primary"):
            result["transfer"] = {"action": "manual", "why": "Yedek alındığında bu sunucu ikincildi. Birincilden yeni eşleştirme kodu alıp yeniden bağlayın."}
        else:
            result["transfer"] = {"action": "install", "why": "İkincil sunucu listesi ve aktarım anahtarı yüklenir; ikincil sunucular yeniden eşleştirme istemez."}
            if not dry:
                items = [{"name": str(item["name"]), "ip": public_ip(item["ip"])} for item in transfer["secondaries"][:MAX_SECONDARIES] if DOMAIN.match(str(item["name"]))]
                if len(base64.b64decode(str(transfer.get("secret")), validate=True)) != 32:
                    raise Failure("Yedekteki aktarım anahtarı bozuk.")
                saved = {**DEFAULTS, "secret": transfer["secret"], "secondaries": items}
                write_catalog()
                apply({**with_includes(), **render(saved)})
                write(CONFIG, json.dumps(saved), 0o600)
                write(NAMES, json.dumps([item["name"] for item in items]), 0o644)
    # Anahtarı yedekte olmayan ama DS'i üst bölgede duran alan adı: doğrulama yapan çözümleyiciler onu açamaz.
    for domain, signed in local_zones().items():
        view = parent_view(domain)
        if view["ds"] and not {key["ds"] for key in (signing_keys(domain) if signed else [])} & set(view["ds"]):
            row = next((item for item in result["zones"] if item["domain"] == domain), None)
            if not (dry and row and row["action"] == "install"):
                result["broken"].append(domain)
    return result


if __name__ == "__main__":
    sys.exit(main(__doc__, {"status": status, "zone": zone, "pairing": pairing, "export": export}, {
        "dnssec-enable": dnssec_enable, "dnssec-disable": dnssec_disable, "dnssec-rollover": dnssec_rollover,
        "primary": primary, "join": join, "leave": leave, "sync": sync, "check": check, "restore": restore}, LOCK))
