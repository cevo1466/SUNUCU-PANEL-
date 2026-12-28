"""Adres doğrulama ve engellenmesi sunucuyu ya da yöneticiyi kesecek adresler."""
import ipaddress
import json

from .core import GuardError, run

# https://www.cloudflare.com/ips/ (28 Aralık 2026). Bu adresler tek bir ziyaretçiyi değil,
# Cloudflare arkasındaki bütün siteleri taşır; hiçbir zaman engellenmez.
CLOUDFLARE = tuple(ipaddress.ip_network(item) for item in (
    "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
    "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
    "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
    "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"))
INTERNAL = tuple(ipaddress.ip_network(item) for item in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/3",
    "::/127", "fc00::/7", "fe80::/10", "ff00::/8"))


def network(value) -> str:
    """Tek adres veya CIDR; yazım tekleştirilir (10.0.0.5/8 → hata)."""
    text = str(value or "").strip()
    try:
        found = ipaddress.ip_network(text)
    except ValueError:
        try:
            suggestion = ipaddress.ip_network(text, strict=False)
        except ValueError:
            raise GuardError(f"Geçersiz IP adresi veya aralık: {text[:60]}") from None
        raise GuardError(f"Aralığın başlangıcı yanlış. Bunu mu demek istediniz: {suggestion}") from None
    mapped = getattr(found.network_address, "ipv4_mapped", None)
    if mapped and found.prefixlen >= 96:
        found = ipaddress.ip_network(f"{mapped}/{found.prefixlen - 96}")
    return str(found.network_address) if found.prefixlen == found.max_prefixlen else str(found)


def parse(value: str):
    return ipaddress.ip_network(value)


def overlaps(value: str, others) -> bool:
    mine = parse(value)
    return any(mine.version == other.version and mine.overlaps(other) for other in others)


def inside(address: str, networks) -> bool:
    if not address:
        return False
    try:
        single = ipaddress.ip_network(address)
    except ValueError:
        return False
    return any(single.version == parse(item).version and single.subnet_of(parse(item)) for item in networks)


def own() -> list:
    code, out, _ = run("ip", "-j", "address")
    if code:
        return []
    return [ipaddress.ip_network(item["local"]) for link in json.loads(out) for item in link.get("addr_info", []) if item.get("local")]


def ssh_peers() -> list:
    """Şu anda açık SSH bağlantılarının karşı ucu."""
    code, out, _ = run("ss", "-Htnp", "state", "established")
    peers = set()
    for line in out.splitlines() if not code else []:
        parts = line.split()
        if len(parts) >= 5 and '"sshd' in parts[-1]:
            host = parts[3].rsplit(":", 1)[0].strip("[]").split("%")[0].replace("::ffff:", "")
            peers.add(host)
    return sorted(peers)


def refuse_block(value: str, actor_ip: str = "") -> None:
    """Engellenmesi sunucuyu, paneli veya yöneticiyi kesecek adresi reddeder."""
    target = parse(value)
    if target.prefixlen < (8 if target.version == 4 else 19):
        raise GuardError("Bu aralık çok geniş. En çok /8 (IPv6'da /19) engellenebilir.")
    if overlaps(value, INTERNAL):
        raise GuardError("Bu adres sunucunun iç ağlarına ait; engellenemez.")
    if overlaps(value, own()):
        raise GuardError("Bu adres sunucunun kendisine ait; engellenemez.")
    if overlaps(value, CLOUDFLARE):
        raise GuardError("Bu adres Cloudflare'e ait. Engellerseniz Cloudflare arkasındaki bütün ziyaretçiler kesilir; ziyaretçiyi Cloudflare panelinden engelleyin.")
    if inside(actor_ip, [value]):
        raise GuardError("Bu aralık şu an kullandığınız adresi içeriyor; engellerseniz panele giremezsiniz.")
    if any(inside(peer, [value]) for peer in ssh_peers()):
        raise GuardError("Bu aralıktan açık bir SSH bağlantısı var; önce o oturumu kapatın.")
