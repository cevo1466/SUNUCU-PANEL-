"""Kurulum ayarlarının tek doğrulama kaynağı: web, terminal ve dosyadan kurulum bunu kullanır.

Hatalar metin değil koddur; metinleri installer/i18n altındadır.
"""
import ipaddress
import re
import secrets
from pathlib import Path

RESERVED_USERS = {
    "root", "daemon", "bin", "sys", "sync", "mail", "ftp", "www-data", "mysql", "postgres", "redis", "named",
    "opendkim", "postfix", "dovecot", "docker", "nobody",
}
DOMAIN = re.compile(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,63}")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
HOSTNAME = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*")
DNS_PROVIDERS = ("local", "cloudflare", "external")

# Panelin çekirdeği tek imajdır; bu servisler ayrı ayrı kapatılamaz.
CORE_SERVICES = {
    "nginx": "1.31", "php": "8.4", "mariadb": "11.8", "postgresql": "16", "redis": "8.8", "bind": "9.20", "postfix": "3.11",
    "dovecot": "2.4", "opendkim": "2.11", "webmail": "", "ftp": "Pure-FTPd 1.0", "adminer": "5",
}
# Gerçekten bağımsız açılıp kapanabilen bölümler: apps, backups, security, fail2ban.
PROFILES = {
    "hosting": {"apps": False, "backups": False},
    "apps": {"apps": True, "backups": False},
    "full": {"apps": True, "backups": True},
}

DEFAULTS = {
    "panel_name": "Katvo",
    "container_name": "core-panel",
    "shell_user": "devuser",
    "public_ip": "",
    "hostname": "",
    "timezone": "",
    "swap": True,
    "domain": "",
    "dns_provider": "local",
    "dns_primary_ns": "",
    "dns_secondary_ns": "",
    "admin_email": "",
    "admin_user": "admin",
    "profile": "hosting",
    "apps": False,
    "backups": False,
    "security": True,
    "fail2ban": True,
}
# Diske ve tarayıcıya geri yazılmayan alanlar.
SECRET_FIELDS = ("admin_password", "cloudflare_token")
STEPS = {
    "server": ("panel_name", "container_name", "shell_user", "public_ip", "hostname", "timezone", "swap"),
    "domain": ("domain", "dns_provider", "dns_primary_ns", "dns_secondary_ns"),
    "admin": ("admin_user", "admin_email"),
    "services": ("profile", "apps", "backups"),
    "security": ("security", "fail2ban"),
}


def clean_domain(value: str) -> str:
    """Adres çubuğundan yapıştırılan değeri alan adına indirger."""
    value = re.sub(r"^[a-z]+://", "", value.strip().lower())
    value = re.split(r"[/?#:]", value, maxsplit=1)[0].rstrip(".")
    return value[4:] if value.startswith("www.") else value


def display_name(value: str) -> str:
    """Eski kurulumdaki varsayılan adı, ortam dosyasını değiştirmeden göster."""
    return DEFAULTS["panel_name"] if value == "Studio Panel" else value


def normalize(raw: dict) -> dict:
    """Bilinmeyen alanı atar, metinleri kırpar, eksikleri varsayılanla doldurur."""
    config = dict(DEFAULTS)
    for key, default in DEFAULTS.items():
        if key not in raw or raw[key] is None:
            continue
        value = raw[key]
        if isinstance(default, bool):
            config[key] = value is True or str(value).strip().lower() in ("1", "true", "yes", "evet", "on")
        else:
            config[key] = str(value).strip()[:300]
    for key in ("domain", "dns_primary_ns", "dns_secondary_ns"):
        config[key] = clean_domain(config[key])
    config["panel_name"] = display_name(config["panel_name"])
    config["hostname"] = config["hostname"].lower()
    if config["profile"] in PROFILES:
        config.update(PROFILES[config["profile"]])
    config["fail2ban"] = config["fail2ban"] and config["security"]
    if config["domain"]:
        config["dns_primary_ns"] = config["dns_primary_ns"] or f"ns1.{config['domain']}"
    else:
        config["dns_primary_ns"] = config["dns_secondary_ns"] = ""
    return config


def is_domain(value: str) -> bool:
    if len(value) > 253 or not DOMAIN.fullmatch(value):
        return False
    return value != "example.com" and not value.endswith((".example.com", ".example", ".invalid", ".test", ".localhost"))


def is_ipv4(value: str) -> bool:
    try:
        return str(ipaddress.IPv4Address(value)) == value
    except ValueError:
        return False


def timezones() -> list:
    root = Path("/usr/share/zoneinfo")
    try:
        lines = (root / "tzdata.zi").read_text(encoding="utf-8").splitlines()
    except OSError:
        lines = []
    names = {line.split()[1] for line in lines if line.startswith("Z ")}
    names |= {line.split()[2] for line in lines if line.startswith("L ")}
    if not names and root.is_dir():
        names = {str(p.relative_to(root)) for p in root.rglob("*") if p.is_file() and p.read_bytes()[:4] == b"TZif"}
    return sorted(n for n in names if (n == "UTC" or "/" in n) and not n.startswith(("posix/", "right/", "Etc/")))


def is_timezone(value: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+){0,2}", value)) \
        and (Path("/usr/share/zoneinfo") / value).is_file()


def _domain_error(value: str):
    if not is_domain(value):
        return "domain_invalid"
    # Panel adresi kendiliğinden panel.<alan adı> olur; panel.panel.… açılmasın.
    # mail.com.tr gibi adlar gerçek alan adıdır, önek değildir.
    prefix, _, rest = value.partition(".")
    if prefix in ("panel", "mail") and "." in rest and len(rest.split(".")[0]) > 3:
        return "domain_prefix"
    return None


def validate(config: dict, step: str = "") -> dict:
    """{alan: hata kodu}; boş sözlük geçerli demektir. step verilirse yalnız o adımın alanları."""
    errors = {}

    def need(field: str, valid: bool, code: str) -> None:
        if not valid:
            errors[field] = code

    c = config
    need("panel_name", 2 <= len(c["panel_name"]) <= 60 and all(ch.isalnum() or ch in " _-" for ch in c["panel_name"]), "panel_name")
    need("container_name", bool(re.fullmatch(r"[a-z][a-z0-9_-]{1,49}", c["container_name"])), "container_name")
    need("shell_user", bool(re.fullmatch(r"[a-z][a-z0-9_-]{1,31}", c["shell_user"])), "shell_user")
    if c["shell_user"] in RESERVED_USERS:
        errors["shell_user"] = "shell_user_reserved"
    need("public_ip", is_ipv4(c["public_ip"]), "public_ip")
    need("hostname", not c["hostname"] or (len(c["hostname"]) <= 253 and bool(HOSTNAME.fullmatch(c["hostname"]))), "hostname")
    need("timezone", not c["timezone"] or is_timezone(c["timezone"]), "timezone")
    if c["domain"]:
        code = _domain_error(c["domain"])
        if code:
            errors["domain"] = code
        need("dns_primary_ns", is_domain(c["dns_primary_ns"]), "nameserver")
        need("dns_secondary_ns", not c["dns_secondary_ns"] or is_domain(c["dns_secondary_ns"]), "nameserver")
        if c["dns_secondary_ns"] and c["dns_secondary_ns"] == c["dns_primary_ns"]:
            errors["dns_secondary_ns"] = "nameserver_same"
    need("dns_provider", c["dns_provider"] in DNS_PROVIDERS, "choice")
    need("admin_user", bool(re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{2,31}", c["admin_user"])), "admin_user")
    need("admin_email", len(c["admin_email"]) <= 254 and bool(EMAIL.fullmatch(c["admin_email"])), "admin_email")
    need("profile", c["profile"] in PROFILES or c["profile"] == "custom", "choice")
    if step:
        return {key: code for key, code in errors.items() if key in STEPS[step]}
    return errors


def password_error(password) -> str:
    """Kabul edilemeyen parola için hata kodu, yoksa boş metin."""
    if not isinstance(password, str) or not password:
        return "password_empty"
    if len(password) > 256 or any(ord(ch) < 32 or ord(ch) == 127 for ch in password):
        return "password_chars"
    return ""


COMMON_PASSWORDS = {"password", "parola", "sifre", "admin", "studio", "panel", "qwerty", "123456", "abc123", "letmein", "welcome"}


def password_strength(password: str, *names: str) -> int:
    """0 zayıf, 1 orta, 2 güçlü. Zayıf parola ancak açıkça onaylanırsa kabul edilir."""
    lowered = password.lower()
    known = [w for w in (*COMMON_PASSWORDS, *(n.lower() for n in names if len(n) >= 3)) if w in lowered]
    length = len(password) - sum(len(w) for w in known)
    kinds = sum(bool(re.search(p, password)) for p in (r"[a-z]", r"[A-Z]", r"[0-9]", r"[^A-Za-z0-9]"))
    if length < 8 or len(set(password)) < 6:
        return 0
    if length >= 16 or (length >= 12 and kinds >= 3):
        return 2
    return 1 if length >= 10 or kinds >= 3 else 0


def generate_password() -> str:
    """Birbirine benzeyen karakterler yok; elle yazılabilir."""
    alphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "-".join("".join(secrets.choice(alphabet) for _ in range(5)) for _ in range(4))


def hosts(config: dict) -> dict:
    """Kurulumun kullandığı adlar; alan adı yoksa sertifika istenmeyen .invalid adları."""
    base = config["domain"] or "panel.invalid"
    return {
        "panel": f"panel.{base}" if config["domain"] else base,
        "mail": f"mail.{base}",
        "primary_ns": config["dns_primary_ns"] or f"ns1.{base}",
        "secondary_ns": config["dns_secondary_ns"],
        "hostmaster": f"hostmaster@{base}",
    }
