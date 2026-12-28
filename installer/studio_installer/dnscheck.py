"""Küçük DNS istemcisi ve kurulum alan adının kayıt denetimi. Yalnız okur, kayıt değiştirmez."""
import ipaddress
import secrets
import socket
import struct
from concurrent.futures import ThreadPoolExecutor

TYPES = {"A": 1, "NS": 2, "CNAME": 5, "PTR": 12, "MX": 15, "TXT": 16, "AAAA": 28, "CAA": 257}
PUBLIC_RESOLVERS = ("1.1.1.1", "8.8.8.8")


class DnsError(Exception):
    """Sunucu yanıt vermedi ya da hata döndürdü; "kayıt yok" ile karıştırılmaz."""


def resolvers() -> list:
    found = []
    try:
        with open("/etc/resolv.conf", encoding="utf-8") as handle:
            for line in handle:
                parts = line.split()
                if len(parts) >= 2 and parts[0] == "nameserver" and "%" not in parts[1]:
                    found.append(parts[1])
    except OSError:
        pass
    return found[:3] + [ip for ip in PUBLIC_RESOLVERS if ip not in found]


def _encode(name: str) -> bytes:
    return b"".join(bytes([len(p)]) + p.encode("ascii") for p in name.rstrip(".").split(".")) + b"\0"


def _name(data: bytes, pos: int):
    labels, end, hops = [], None, 0
    while True:
        size = data[pos]
        if size & 0xC0 == 0xC0:
            hops += 1
            if hops > 20:
                raise ValueError("döngü")
            end = end if end is not None else pos + 2
            pos = struct.unpack("!H", data[pos:pos + 2])[0] & 0x3FFF
        elif size == 0:
            return ".".join(labels).lower(), end if end is not None else pos + 1
        else:
            labels.append(data[pos + 1:pos + 1 + size].decode("ascii", "replace"))
            pos += 1 + size


def _record(kind: int, data: bytes, pos: int, size: int):
    raw = data[pos:pos + size]
    if kind == TYPES["A"]:
        return str(ipaddress.IPv4Address(raw))
    if kind == TYPES["AAAA"]:
        return str(ipaddress.IPv6Address(raw))
    if kind in (TYPES["NS"], TYPES["PTR"], TYPES["CNAME"]):
        return _name(data, pos)[0]
    if kind == TYPES["MX"]:
        return f"{struct.unpack('!H', raw[:2])[0]} {_name(data, pos + 2)[0]}"
    if kind == TYPES["TXT"]:
        parts, at = [], 0
        while at < size:
            parts.append(raw[at + 1:at + 1 + raw[at]].decode("utf-8", "replace"))
            at += 1 + raw[at]
        return "".join(parts)
    if kind == TYPES["CAA"]:
        tag = raw[1]
        return f"{raw[0]} {raw[2:2 + tag].decode('ascii', 'replace')} {raw[2 + tag:].decode('utf-8', 'replace')}"
    return None


def _ask(server: str, packet: bytes, timeout: float) -> bytes:
    family = socket.AF_INET6 if ":" in server else socket.AF_INET
    with socket.socket(family, socket.SOCK_DGRAM) as sock:
        sock.settimeout(timeout)
        sock.connect((server, 53))
        sock.send(packet)
        while True:
            data = sock.recv(4096)
            if data[:2] == packet[:2]:
                break
    if not data[2] & 2:
        return data
    # Yanıt kesildi: aynı soru TCP ile sorulur.
    with socket.create_connection((server, 53), timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(struct.pack("!H", len(packet)) + packet)
        reader = sock.makefile("rb")
        size = struct.unpack("!H", reader.read(2))[0]
        return reader.read(size)


def query(name: str, kind: str, servers=None, timeout: float = 2.5) -> list:
    """Kayıt değerleri; kayıt yoksa boş liste. Yanıt alınamazsa DnsError."""
    packet = struct.pack("!HHHHHH", secrets.randbits(16), 0x0100, 1, 0, 0, 0) + _encode(name) + struct.pack("!HH", TYPES[kind], 1)
    last = "yanıt yok"
    for server in servers or resolvers():
        try:
            data = _ask(server, packet, timeout)
            code = data[3] & 15
            if code == 3:
                return []
            if code:
                last = f"rcode {code}"
                continue
            questions, answers = struct.unpack("!HH", data[4:8])
            pos = 12
            for _ in range(questions):
                pos = _name(data, pos)[1] + 4
            values = []
            for _ in range(answers):
                pos = _name(data, pos)[1]
                rtype, _, _, size = struct.unpack("!HHIH", data[pos:pos + 10])
                pos += 10
                if rtype == TYPES[kind]:
                    values.append(_record(rtype, data, pos, size))
                pos += size
            return sorted(v for v in values if v is not None)
        except (OSError, ValueError, IndexError, struct.error) as err:
            last = str(err) or type(err).__name__
    raise DnsError(last)


def wanted_records(config: dict, names: dict) -> list:
    """Alan adı sağlayıcısına girilecek kayıtlar. TTL bir öneridir."""
    base, ip = config["domain"], config["public_ip"]
    rows = [
        {"id": "panel_a", "type": "A", "name": names["panel"], "value": ip, "ttl": 3600, "need": "required"},
        {"id": "mail_a", "type": "A", "name": names["mail"], "value": ip, "ttl": 3600, "need": "mail"},
        {"id": "mx", "type": "MX", "name": base, "value": names["mail"], "priority": 10, "ttl": 3600, "need": "mail"},
        {"id": "spf", "type": "TXT", "name": base, "value": f"v=spf1 a mx ip4:{ip} ~all", "ttl": 3600, "need": "mail"},
        {"id": "dmarc", "type": "TXT", "name": f"_dmarc.{base}", "value": "v=DMARC1; p=none; sp=none; aspf=r;", "ttl": 3600, "need": "mail"},
    ]
    if config["dns_provider"] == "local":
        for key in ("primary_ns", "secondary_ns"):
            if names[key]:
                rows.append({"id": f"{key}_ns", "type": "NS", "name": base, "value": names[key], "ttl": 86400, "need": "registrar"})
        if names["primary_ns"].endswith(f".{base}"):
            rows.append({"id": "primary_ns_a", "type": "A", "name": names["primary_ns"], "value": ip, "ttl": 86400, "need": "registrar"})
    return rows


def check(config: dict, names: dict) -> dict:
    """Her kaydın durumu: ok | missing | different | unknown."""
    base, ip = config["domain"], config["public_ip"]
    rows = wanted_records(config, names)
    servers = resolvers()
    asks = {(r["name"], r["type"]) for r in rows}
    asks |= {(base, "CAA"), (names["panel"], "AAAA"), (names["mail"], "AAAA"), (base, "NS")}
    reverse = ipaddress.ip_address(ip).reverse_pointer
    asks.add((reverse, "PTR"))

    def ask(key):
        try:
            return key, query(key[0], key[1], servers)
        except DnsError:
            return key, None

    with ThreadPoolExecutor(max_workers=8) as pool:
        got = dict(pool.map(ask, asks))

    for row in rows:
        found = got[(row["name"], row["type"])]
        if row["id"] == "spf" and found is not None:
            found = [v for v in found if v.lower().startswith("v=spf1")]
        if row["id"] == "dmarc" and found is not None:
            found = [v for v in found if v.lower().startswith("v=dmarc1")]
        row["found"] = (found or [])[:4]
        wanted = f"{row['priority']} {row['value']}" if row["type"] == "MX" else row["value"]
        if found is None:
            row["status"] = "unknown"
        elif not found:
            row["status"] = "missing"
        elif row["id"] == "dmarc":
            row["status"] = "ok"
        elif row["id"] == "spf":
            row["status"] = "ok" if len(found) == 1 and (f"ip4:{ip}" in found[0].split() or "mx" in found[0].split()) else "different"
        elif row["type"] == "MX":
            row["status"] = "ok" if any(v.split()[-1] == row["value"] for v in found) else "different"
        elif row["type"] == "NS":
            row["status"] = "ok" if row["value"] in found else "different"
        else:
            row["status"] = "ok" if found == [wanted] else "different"

    return {"records": rows, "extra": _extra(base, ip, names, got, reverse), "ssl": _ssl(base, ip, names, got)}


def _extra(base, ip, names, got, reverse) -> list:
    ptr = got[(reverse, "PTR")]
    extra = [{
        "id": "ptr", "name": ip, "value": names["mail"], "found": (ptr or [])[:4],
        "status": "unknown" if ptr is None else "ok" if names["mail"] in ptr else "different" if ptr else "missing",
    }]
    caa = got[(base, "CAA")]
    issuers = [v.split(" ", 2)[2].split(";")[0].strip().lower() for v in caa or [] if " issue " in f" {v} "]
    extra.append({
        "id": "caa", "name": base, "value": "letsencrypt.org", "found": (caa or [])[:4],
        "status": "unknown" if caa is None else "ok" if not issuers or "letsencrypt.org" in issuers else "different",
    })
    for host in (names["panel"], names["mail"]):
        found = got[(host, "AAAA")]
        # Panel IPv4 yayınlar; AAAA kaydı ziyaretçiyi ve sertifika denetimini başka yere götürür.
        extra.append({"id": "aaaa", "name": host, "value": "", "found": (found or [])[:4],
                      "status": "unknown" if found is None else "different" if found else "ok"})
    return extra


def _ssl(base, ip, names, got) -> dict:
    a = got[(names["panel"], "A")]
    if a is None:
        return {"status": "unknown", "reason": "ssl_unknown"}
    if a != [ip]:
        return {"status": "missing" if not a else "different", "reason": "ssl_dns"}
    if got[(names["panel"], "AAAA")]:
        return {"status": "different", "reason": "ssl_aaaa"}
    caa = [v for v in got[(base, "CAA")] or [] if " issue " in f" {v} "]
    if caa and not any("letsencrypt.org" in v for v in caa):
        return {"status": "different", "reason": "ssl_caa"}
    return {"status": "ok", "reason": "ssl_ready"}
