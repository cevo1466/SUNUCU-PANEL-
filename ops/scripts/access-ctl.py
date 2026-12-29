#!/usr/bin/env python3
"""access-ctl.py <komut>: IP ve ülke bazlı erişim kuralları; root ile çalışır (root.sh üzerinden).

  status                  kurallar, ülke verisinin tarihi
  site                    stdin {"domain", "policy"}: bir sitenin kuralı (policy null ise kaldırır)
  panel                   stdin {"policy"}: panel girişinin kuralı
  panel-check <ip>        bu adres panele girebilir mi
  panel-off               panel giriş kuralını kapatır (dışarıda kalan yönetici sunucuda çalıştırır)
  test                    stdin {"policy", "ip"}: kaydetmeden dener
  lists <TR> [DE...]      güvenlik duvarının okuyacağı ülke aralıklarını hazırlar
  countries <ip>...       adreslerin ülkeleri
  stats                   geri çevrilen istekler
  update | import | due   ülke verisini indirir, stdin'den yükler (csv.gz), eskidiyse yeniler
  forget <alan adı>       silinen sitenin kuralını kaldırır

Kural: {"countries": "any" | "only" | "except", "codes": ["TR"], "allow": [adres], "deny": [adres]}.
Yazılı adres ülkeden önce gelir; iki listede birden kapsanan adreste dar aralık geçerlidir.
Ülke verisi: DB-IP IP to Country Lite, CC BY 4.0 (https://db-ip.com). Konum yaklaşıktır.
"""
import csv
import datetime
import gzip
import hashlib
import io
import ipaddress
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from pathlib import Path

from ctl_lib import Failure, Lock, main, need_domain, read_json, run, write

HERE = Path(__file__).resolve().parent
STATE = Path("/var/lib/panel-state/access")
POLICIES = STATE / "policies.json"
DATA = STATE / "geo"  # v4.bin, v6.bin, info.json
LISTS = STATE / "lists"  # TR.txt: güvenlik servisi de okur
VHOSTS = Path("/etc/nginx/conf.d")
# "+" ile başlar: Nginx dosyaları ada göre okur, günlük biçimi onu kullanan her siteden önce tanımlanmalı.
HTTP_CONF, SITES = VHOSTS / "+studio-access.conf", VHOSTS / "access"
LOG = "/var/log/nginx/studio-access.log"
URL = "https://download.db-ip.com/free/dbip-country-lite-{:%Y-%m}.csv.gz"
MAX_AGE = 35 * 86400
RECORD = {4: 4, 6: 16}
LOCK = Lock(STATE / ".lock", "Erişim kurallarında başka bir işlem sürüyor; bitmesini bekleyin.")
CODE = re.compile(r"^[A-Z]{2}$")
# https://www.cloudflare.com/ips/ (28 Aralık 2026). Buradan gelen istekte ziyaretçinin adresi X-Forwarded-For'dadır.
CLOUDFLARE = ("173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 "
              "197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 "
              "2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32").split()


# --- ülke verisi ---

def info() -> dict:
    return read_json(DATA / "info.json", {})


def store(packed: bytes, month: str) -> dict:
    """Dosyayı doğrular, aranabilir hale getirir; bozuksa eldeki veri kalır."""
    rows = {4: [], 6: []}
    try:
        for start, end, code in csv.reader(io.TextIOWrapper(gzip.GzipFile(fileobj=io.BytesIO(packed)), encoding="ascii")):
            first, last = ipaddress.ip_address(start), ipaddress.ip_address(end)
            if not CODE.match(code) or first > last or first.version != last.version:
                raise ValueError(code)
            rows[first.version].append(first.packed + last.packed + code.encode())
    except (ValueError, OSError, EOFError) as error:
        raise Failure("Ülke dosyası okunamadı veya beklenen biçimde değil.") from error
    if len(rows[4]) < 1000 or len(rows[6]) < 1000:
        raise Failure("Ülke dosyası eksik görünüyor; eldeki veri değiştirilmedi.")
    DATA.mkdir(parents=True, exist_ok=True)
    for version, items in rows.items():
        temp = DATA / f"v{version}.new"
        temp.write_bytes(b"".join(sorted(items)))
        os.replace(temp, DATA / f"v{version}.bin")
    write(DATA / "info.json", json.dumps({"month": month, "at": time.time(), "ranges": len(rows[4]) + len(rows[6])}))
    for path in LISTS.glob("*.txt"):
        build_list(path.stem)
    if info() and used_codes():
        publish()
    return info()


def country(address) -> str:
    """Adresin ülkesi; bilinmiyorsa boş."""
    address = getattr(address, "ipv4_mapped", None) or address
    width = RECORD[address.version]
    size, key = 2 * width + 2, address.packed
    try:
        with open(DATA / f"v{address.version}.bin", "rb") as handle:
            low, high = 0, os.fstat(handle.fileno()).st_size // size
            while low < high:
                middle = (low + high) // 2
                handle.seek(middle * size)
                if handle.read(width) <= key:
                    low = middle + 1
                else:
                    high = middle
            if not low:
                return ""
            handle.seek((low - 1) * size)
            row = handle.read(size)
    except FileNotFoundError:
        return ""
    code = row[2 * width:].decode()
    return code if key <= row[width:2 * width] and code != "ZZ" else ""


def build_list(code: str) -> None:
    networks = []
    for version, width in RECORD.items():
        size, wanted, blob = 2 * width + 2, code.encode(), (DATA / f"v{version}.bin").read_bytes()
        found = [blob[at:at + size] for at in range(0, len(blob), size) if blob[at + size - 2:at + size] == wanted]
        networks += ipaddress.collapse_addresses(net for row in found for net in ipaddress.summarize_address_range(
            ipaddress.ip_address(row[:width]), ipaddress.ip_address(row[width:2 * width])))
    if not networks:
        raise Failure(f"{code} için ülke verisinde kayıt yok.")
    write(LISTS / f"{code}.txt", "".join(f"{net}\n" for net in networks))


def need_lists(codes) -> None:
    if codes and not info():
        raise Failure("Ülke verisi henüz indirilmedi. Önce veriyi indirin.")
    for code in codes:
        if not (LISTS / f"{code}.txt").exists():
            build_list(code)


# --- kurallar ---

def clean_policy(value):
    if value is None:
        return None
    if not isinstance(value, dict) or value.get("countries") not in ("any", "only", "except"):
        raise Failure("Kural okunamadı.")
    codes = sorted({str(code) for code in value.get("codes") or []}) if value["countries"] != "any" else []
    if any(not CODE.match(code) for code in codes) or len(codes) > 60:
        raise Failure("Ülke kodu iki harfli olmalı; en çok 60 ülke seçilebilir.")
    if value["countries"] == "except" and not codes:
        raise Failure("Kapatılacak en az bir ülke seçin.")
    lists = {}
    for key in ("allow", "deny"):
        found = set()
        for item in value.get(key) or []:
            try:
                net = ipaddress.ip_network(str(item).strip())
            except ValueError:
                raise Failure(f"Geçersiz IP adresi veya aralık: {str(item)[:60]}") from None
            found.add(str(net))
        if len(found) > 1000:
            raise Failure("Bir kurala en çok 1000 adres yazılabilir.")
        lists[key] = sorted(found)
    both = set(lists["allow"]) & set(lists["deny"])
    if both:
        raise Failure(f"{min(both)} hem izin verilen hem engellenen listesinde.")
    if value["countries"] == "only" and not codes and not lists["allow"]:
        raise Failure("İzin verilecek en az bir ülke veya adres yazın; aksi halde kimse giremez.")
    if value["countries"] == "any" and not lists["deny"]:
        raise Failure("Bu kural kimseyi etkilemez. Ülke seçin veya engellenecek adres yazın.")
    return {"countries": value["countries"], "codes": codes, **lists}


def allowed(policy, text: str) -> dict:
    """Nginx'in vereceği kararın aynısı."""
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        raise Failure("Geçersiz IP adresi.") from None
    address = getattr(address, "ipv4_mapped", None) or address
    code = country(address)
    best, verdict = -1, None
    for key, answer in (("allow", True), ("deny", False)):
        for item in policy[key]:
            net = ipaddress.ip_network(item)
            if net.version == address.version and address in net and net.prefixlen > best:
                best, verdict = net.prefixlen, answer
    if verdict is None:
        verdict = {"any": True, "only": code in policy["codes"], "except": code not in policy["codes"]}[policy["countries"]]
    return {"allowed": verdict, "country": code}


def policies() -> dict:
    return {"sites": {}, "panel": None, **read_json(POLICIES, {})}


def used_codes() -> list:
    return sorted({code for policy in policies()["sites"].values() for code in policy["codes"]})


# --- Nginx ---

def key_of(domain: str) -> str:
    return hashlib.sha256(domain.encode()).hexdigest()[:10]


def http_text(sites: dict) -> str:
    """Bütün sitelerin ortak bölümü. Sertifika doğrulaması hiçbir kurala takılmaz."""
    if not sites:
        return ""
    trusted = "".join(f"  proxy {net};\n" for net in CLOUDFLARE)
    codes = sorted({code for policy in sites.values() for code in policy["codes"]})
    out = ["# access-ctl.py üretir; elle değiştirmeyin.",
           "log_format studio_access escape=json '{\"at\":\"$time_iso8601\",\"host\":\"$server_name\",\"ip\":\"$remote_addr\",\"via\":\"$http_x_forwarded_for\"}';"]
    if codes:
        rows = "".join(f"  {line} {code};\n" for code in codes for line in (LISTS / f"{code}.txt").read_text().split())
        out.append(f"geo $studio_country {{\n  default -;\n{trusted}{rows}}}")
    for domain, policy in sorted(sites.items()):
        key = key_of(domain)
        rows = "".join(f"  {net} {answer};\n" for answer, name in (("1", "allow"), ("2", "deny")) for net in policy[name])
        out.append(f"geo $studio_ip_{key} {{\n  default 0;\n{trusted}{rows}}}")
        listed, other = {"any": ("1", "1"), "only": ("1", "2"), "except": ("2", "1")}[policy["countries"]]
        source = "$studio_country" if policy["codes"] else '"-"'
        out.append(f"map {source} $studio_land_{key} {{\n  default {other};\n" + "".join(f"  {code} {listed};\n" for code in policy["codes"]) + "}")
        out.append(f'map "$studio_ip_{key}$studio_land_{key}$uri" $studio_deny_{key} {{\n  default 0;\n'
                   f'  "~^(?:2.|02)/\\.well-known/acme-challenge/" 0;\n  "~^(?:2.|02)" 1;\n}}')
    return "\n".join(out) + "\n"


def site_text(domain: str) -> str:
    flag = f"$studio_deny_{key_of(domain)}"
    return f"access_log {LOG} studio_access if={flag};\nif ({flag}) {{ return 403; }}\n"


def connect(domain: str):
    """Bu sürümden önce yayınlanmış siteye kural satırını ekler; değiştirdiyse eski metni döner."""
    vhost = VHOSTS / f"{domain}.conf"
    if not vhost.exists():
        raise Failure("Bu alan adı yayında değil.")
    text, line = vhost.read_text(), f"include {SITES}/{domain}.conf*;"
    if line in text:
        return None
    new = re.sub(rf"^( *)(access_log /var/log/nginx/{re.escape(domain)}\.access\.log;)$", rf"\1{line}\n\1\2", text, flags=re.M)
    if new == text:
        raise Failure("Sitenin Nginx ayarında kuralın bağlanacağı yer bulunamadı; yayın ayarını panelden yeniden uygulayın.")
    vhost.write_text(new)
    return text


def reload_nginx() -> None:
    run("docker", "exec", "proxy-server", "nginx", "-t")
    run(str(HERE / "nginx-reload.sh"))


def publish() -> None:
    """Kayıtlı kuralları Nginx'e yazar. Önce ortak bölüm: site dosyası onun değişkenini kullanır."""
    sites = policies()["sites"]
    text = http_text(sites)
    before = {path: path.read_text() for path in [HTTP_CONF, *SITES.glob("*.conf")] if path.exists()}
    after = {SITES / f"{domain}.conf": site_text(domain) for domain in sites} | ({HTTP_CONF: text} if text else {})
    if before == after:
        return

    def put(files: dict) -> None:
        for path in {*before, *after} - set(files):
            path.unlink(missing_ok=True)
        for path, content in files.items():
            write(path, content)

    put(after)
    try:
        reload_nginx()
    except Failure:
        put(before)
        raise


def set_site(domain: str, policy) -> None:
    saved = policies()
    old = json.dumps(saved)
    if policy is None:
        if not saved["sites"].pop(domain, None):
            return
    else:
        need_lists(policy["codes"])
        saved["sites"][domain] = policy
    vhost = connect(domain) if policy else None
    write(POLICIES, json.dumps(saved))
    try:
        publish()
    except Failure:
        write(POLICIES, old)
        if vhost is not None:
            (VHOSTS / f"{domain}.conf").write_text(vhost)
        raise


# --- komutlar ---

def request() -> dict:
    data = json.loads(sys.stdin.read(400_000))
    if not isinstance(data, dict):
        raise Failure("İstek okunamadı.")
    return data


def status(_) -> dict:
    return {**policies(), "geo": info() or None, "lists": sorted(path.stem for path in LISTS.glob("*.txt"))}


def site(_) -> dict:
    data = request()
    if "policy" not in data:
        raise Failure("Erişim kuralı eksik.")
    set_site(need_domain(data.get("domain")), clean_policy(data["policy"]))
    return {"ok": True}


def panel(_) -> dict:
    data = request()
    if "policy" not in data:  # Eksik alan "kısıtlama yok" sayılmaz; kural ancak açıkça null verilerek kaldırılır.
        raise Failure("Erişim kuralı eksik.")
    policy = clean_policy(data["policy"])
    if policy and policy["codes"] and not info():
        raise Failure("Ülke verisi henüz indirilmedi. Önce veriyi indirin.")
    write(POLICIES, json.dumps({**policies(), "panel": policy}))
    return {"ok": True}


def panel_off(_) -> dict:
    write(POLICIES, json.dumps({**policies(), "panel": None}))
    return {"ok": True}


def panel_check(args) -> dict:
    policy = policies()["panel"]
    return allowed(policy, args[0] if args else "") if policy else {"allowed": True, "country": ""}


def test(_) -> dict:
    data = request()
    policy = clean_policy(data.get("policy"))
    if policy["codes"] and not info():
        raise Failure("Ülke verisi henüz indirilmedi. Önce veriyi indirin.")
    return allowed(policy, str(data.get("ip")))


def lists(args) -> dict:
    if not args or any(not CODE.match(code) for code in args):
        raise Failure("Ülke kodu iki harfli olmalı.")
    need_lists(args)
    return {"ok": True}


def countries(args) -> dict:
    return {item: country(ipaddress.ip_address(item)) for item in args[:500]}


def stats(_) -> dict:
    """Son kayıtlardan: site başına geri çevrilen istek ve en çok deneyen adresler."""
    text = run("docker", "exec", "proxy-server", "sh", "-c", f"cat {LOG}.1 {LOG} 2>/dev/null | tail -n 50000", check=False).stdout
    hosts, addresses, first = Counter(), Counter(), None
    trusted = [ipaddress.ip_network(item) for item in CLOUDFLARE]
    for line in text.splitlines():
        try:
            row = json.loads(line)
            address = ipaddress.ip_address(row["ip"])
            if any(address.version == net.version and address in net for net in trusted):
                address = ipaddress.ip_address(row["via"].split(",")[-1].strip())
        except (ValueError, KeyError, AttributeError):
            continue
        first = first or row["at"]
        hosts[row["host"]] += 1
        addresses[(row["host"], str(address))] += 1
    return {"since": first, "sites": dict(hosts), "top": [{"domain": host, "ip": ip, "count": count, "country": country(ipaddress.ip_address(ip))}
                                                         for (host, ip), count in addresses.most_common(20)]}


def update(_) -> dict:
    today = datetime.date.today()
    # Ayın ilk günlerinde yeni dosya henüz çıkmamış olabilir.
    for month in (today, today.replace(day=1) - datetime.timedelta(days=1)):
        try:
            with urllib.request.urlopen(urllib.request.Request(URL.format(month), headers={"User-Agent": "studio-panel"}), timeout=90) as answer:
                return store(answer.read(64 * 1024 * 1024), f"{month:%Y-%m}")
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise Failure(f"DB-IP dosyayı vermedi (HTTP {error.code}).") from None
        except (urllib.error.URLError, OSError):
            raise Failure("DB-IP sunucusuna ulaşılamadı. Sunucunun dışarıya HTTPS bağlantısını denetleyin.") from None
    raise Failure("DB-IP'de bu ay ve geçen ay için dosya bulunamadı.")


def load(_) -> dict:
    return store(sys.stdin.buffer.read(64 * 1024 * 1024), f"{datetime.date.today():%Y-%m}")


def due(_) -> dict:
    found = info()
    if not found or time.time() - found["at"] < MAX_AGE or not (list(LISTS.glob("*.txt")) or (policies()["panel"] or {}).get("codes")):
        return {"changed": False}
    update(_)
    return {"changed": True}


def forget(args) -> dict:
    set_site(need_domain(args[0] if args else ""), None)
    return {"ok": True}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"status": status, "panel-check": panel_check, "test": test, "countries": countries, "stats": stats},
                  {"site": site, "panel": panel, "panel-off": panel_off, "lists": lists, "update": update, "import": load, "due": due, "forget": forget}, LOCK))
