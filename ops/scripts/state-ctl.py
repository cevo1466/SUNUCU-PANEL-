#!/usr/bin/env python3
"""ops/scripts/state-ctl.py key-status | key-show | key-saved | export | check | inspect | restore

Panel yedeğinin gizli bölümü: DNSSEC anahtarları ve güvenlik ayarları. `age` ile
(X25519, ChaCha20-Poly1305) şifrelenir; bozulmuş ya da oynanmış dosya açılmaz.

Yedek almak için yalnız AÇIK anahtar gerekir. Çözen anahtar (kurtarma anahtarı)
sunucuda yalnız root'un okuduğu bir dosyadadır ve hiçbir arşive yazılmaz; yönetici
onu başka yerde saklar. Kaybolursa bu bölüm başka sunucuda açılamaz.

  export   stdin: {"extra": {...}}  panelin eklediği bölüm (güvenlik duvarı kuralları)
  check    stdin: {"file"}  bu sunucunun anahtarıyla açılıyor mu
  inspect  stdin: {"file": "...", "key": "AGE-SECRET-KEY-..." | null}   hiçbir şeyi değiştirmez
  restore  stdin: inspect + {"actor_ip": "..."}
"""
import json
import re
import subprocess
import sys
import time
from pathlib import Path

from ctl_lib import Failure, Lock, main, read_json, run, write

HERE = Path(__file__).resolve().parent
ROOT = Path("/var/lib/panel-state")
STATE = ROOT / "recovery"
IDENTITY = STATE / "identity"
META = STATE / "meta.json"
LOCK = Lock(STATE / ".lock", "Ayar yedeği üzerinde başka bir işlem sürüyor; bitmesini bekleyin.")
KEY = re.compile(r"^AGE-SECRET-KEY-1[A-Z0-9]{58}$")
FORMAT = 1
MAX_FILE = 20 * 1024 * 1024
LABELS = {"dns": "DNSSEC anahtarları ve ikincil DNS", "access": "IP ve ülke kuralları", "waf": "WAF ayarları", "mail_limits": "Posta gönderim limitleri",
          "mail_relay": "SMTP aktarım ayarları", "spam": "Spam filtresi ayarları", "scan": "Zararlı yazılım tarama zamanı", "php": "PHP sürüm ve eklenti seçimleri", "firewall": "Güvenlik duvarı ve Fail2ban"}


# --- kurtarma anahtarı ---

def recipient_of(identity: str) -> str:
    return run("age-keygen", "-y", stdin=identity + "\n").stdout.strip()


def identity() -> str:
    """Anahtar yoksa üretilir. Bozuk anahtarın yerine sessizce yenisi konmaz."""
    if not IDENTITY.exists():
        made = next(line for line in run("age-keygen").stdout.splitlines() if KEY.match(line))
        write(IDENTITY, made + "\n", 0o600)
        write(META, json.dumps({"created_at": time.time(), "saved_at": None}), 0o600)
    text = IDENTITY.read_text().strip()
    if not KEY.match(text):
        raise Failure("Sunucudaki kurtarma anahtarı bozuk (/var/lib/panel-state/recovery/identity).")
    return text


def key_status(_) -> dict:
    meta = read_json(META, {})
    return {"exists": IDENTITY.exists(), "id": recipient_of(identity())[-8:] if IDENTITY.exists() else None,
            "created_at": meta.get("created_at"), "saved_at": meta.get("saved_at")}


def key_show(_) -> dict:
    return {"key": identity()}


def key_saved(_) -> dict:
    identity()
    write(META, json.dumps({**read_json(META, {}), "saved_at": time.time()}), 0o600)
    return key_status(_)


# --- toplama ---

def ask(script: str, command: str, data=None, timeout: int = 120):
    out = run(str(HERE / script), command, stdin=json.dumps(data) if data is not None else "", timeout=timeout).stdout
    return json.loads(out) if out.strip() else None


def collect() -> dict:
    waf = ask("waf-ctl.py", "status") if any((ROOT / "waf").glob("sites/*.conf")) else {"sites": {}}
    access = read_json(ROOT / "access/policies.json", None)
    parts = {
        "dns": ask("zone-ctl.py", "export"),
        "access": {"sites": access.get("sites") or {}, "panel": access.get("panel")} if access else None,
        "waf": {name: {"mode": item["mode"], "exceptions": item["exceptions"]} for name, item in (waf.get("sites") or {}).items()},
        "mail_limits": read_json(ROOT / "mail-limits/config.json", None),
        "mail_relay": read_json(Path("/etc/postfix/panel-relay/relay.json"), None),
        "spam": read_json(ROOT / "spam/config.json", None),
        "scan": read_json(ROOT / "scan/schedule.json", None),
        "php": read_json(ROOT / "php/php.json", None),
    }
    return {name: value for name, value in parts.items() if value}


def export(_) -> dict:
    parts = collect()
    extra = json.loads(sys.stdin.read(MAX_FILE) or "{}").get("extra")
    if isinstance(extra, dict) and extra:
        parts["firewall"] = extra
    who = recipient_of(identity())
    plain = json.dumps({"format": FORMAT, "created_at": time.time(), "parts": parts})
    sealed = run("age", "-a", "-r", who, stdin=plain).stdout
    zones = (parts.get("dns") or {}).get("zones") or {}
    return {"file": sealed, "key_id": who[-8:], "parts": [LABELS[name] for name in parts], "dnssec": sorted(name for name, item in zones.items() if item["signed"])}


# --- açma ---

def opened(data: dict) -> tuple:
    text, key = data.get("file"), re.sub(r"\s", "", str(data.get("key") or "")).upper()
    if not isinstance(text, str) or not text.startswith("-----BEGIN AGE ENCRYPTED FILE-----"):
        raise Failure("Bu yedekte şifreli ayar bölümü yok ya da dosya bozulmuş.")
    if key and not KEY.match(key):
        raise Failure("Kurtarma anahtarı AGE-SECRET-KEY-1 ile başlayan 74 karakterlik metin olmalı.")
    if not key and not IDENTITY.exists():
        raise Failure("Bu sunucuda kurtarma anahtarı yok. Yedeğin alındığı sunucudan sakladığınız anahtarı girin.")
    key = key or identity()
    # Anahtar komut satırına yazılmaz: süreç listesinde görünürdü.
    held = STATE / f".open-{time.time_ns()}"
    write(held, key + "\n", 0o600)
    try:
        done = subprocess.run(["age", "-d", "-i", str(held)], input=text.encode(), capture_output=True, timeout=60)
    finally:
        held.unlink(missing_ok=True)
    if done.returncode != 0:
        if b"no identity matched" in done.stderr:
            raise Failure("Kurtarma anahtarı bu yedeğe ait değil.")
        raise Failure("Şifreli ayar bölümü açılamadı: dosya bozulmuş ya da değiştirilmiş.")
    found = json.loads(done.stdout)
    if found.get("format") != FORMAT:
        raise Failure("Bu yedek daha yeni bir panel sürümüyle alınmış. Önce paneli güncelleyin.")
    return found, key


def request() -> dict:
    data = json.loads(sys.stdin.read(MAX_FILE))
    if not isinstance(data, dict):
        raise Failure("İstek okunamadı.")
    return data


def check(_) -> dict:
    found, _key = opened(request())
    return {"parts": [LABELS[name] for name in found["parts"] if name in LABELS]}


def inspect(_) -> dict:
    found, _key = opened(request())
    parts = found["parts"]
    return {"created_at": found["created_at"], "parts": [LABELS[name] for name in parts if name in LABELS],
            "dns": ask("zone-ctl.py", "restore", {**parts["dns"], "dry": True}, 300) if parts.get("dns") else None}


def restore(_) -> dict:
    data = request()
    found, key = opened(data)
    parts, done, notes, failed = found["parts"], [], [], []

    def attempt(name: str, work) -> None:
        if not parts.get(name):
            return
        try:
            message = work(parts[name])
            if message is not False:
                (notes if message else done).append(f"{LABELS[name]}: {message}" if message else LABELS[name])
        except (Failure, ValueError, KeyError, TypeError, AttributeError) as error:
            failed.append({"name": LABELS[name], "error": str(error) or "Yedekteki bölüm okunamadı."})

    dns = None

    def put_dns(part):
        nonlocal dns
        dns = ask("zone-ctl.py", "restore", part, 600)
        for row in dns["zones"]:
            if row["action"] == "install":
                done.append(f"{row['domain']} DNSSEC anahtarı")
            elif row["action"] == "failed":
                failed.append({"name": f"{row['domain']} DNSSEC", "error": row["why"]})
            elif row["action"] != "keep":
                notes.append(f"{row['domain']} DNSSEC: {row['why']}")
        for name in dns["broken"]:
            notes.append(f"{name}: üst bölgede DS kaydı var ama bu sunucuda ona uyan anahtar yok. Alan adı firmanızda DS kaydını silin ya da anahtarı içeren yedeği yükleyin; o zamana dek alan adı bazı ziyaretçilere açılmaz.")
        return dns["transfer"]["why"] if dns["transfer"] else False

    def put_access(part):
        codes = sorted({code for policy in [*part["sites"].values(), part.get("panel")] if policy for code in policy["codes"]})
        if codes and not ask("access-ctl.py", "status").get("geo"):
            return "ülke verisi indirilmediği için atlandı. Güvenlik Merkezi'nden ülke verisini indirip bu işlemi yineleyin."
        missed = []
        for domain, policy in part["sites"].items():
            try:
                ask("access-ctl.py", "site", {"domain": domain, "policy": policy})
            except Failure:
                missed.append(domain)
        if part.get("panel"):
            answer = ask("access-ctl.py", "test", {"policy": part["panel"], "ip": data.get("actor_ip") or "0.0.0.0"})
            if not answer["allowed"]:
                missed.append("panel girişi (şu anki adresinizi dışarıda bırakırdı)")
            else:
                ask("access-ctl.py", "panel", {"policy": part["panel"]})
        return f"uygulanamayanlar: {', '.join(missed)}" if missed else None

    def put_waf(part):
        missed = []
        for domain, item in part.items():
            try:
                ask("waf-ctl.py", "site", {"domain": domain, **item})
            except Failure:
                missed.append(domain)
        return f"uygulanamayanlar: {', '.join(missed)}" if missed else None if ask("waf-ctl.py", "status").get("installed") else "ayarlar kaydedildi; modül kurulu değil, Güvenlik Merkezi'nden kurunca etkinleşir."

    def put_spam(part):
        if not (ROOT / "spam/config.json").exists():
            return "filtre bu sunucuda kurulu değil. Kurduktan sonra bu işlemi yineleyin."
        ask("spam-ctl.py", "save", part, 300)

    def put_php(part):
        run(str(HERE / "php-ctl.py"), "apply", stdin=json.dumps(part), timeout=600)

    attempt("dns", put_dns)
    attempt("access", put_access)
    attempt("waf", put_waf)
    attempt("mail_limits", lambda part: ask("mail-limits.py", "save", part) and None)
    attempt("mail_relay", lambda part: ask("mail-rules.py", "relay-restore", part) and None)
    attempt("spam", put_spam)
    attempt("scan", lambda part: ask("scan-ctl.py", "schedule", part) and None)
    attempt("php", put_php)
    # Yeni sunucuda yönetici henüz kendi anahtarını saklamadıysa eskisi sürer: elinde tek anahtar olur.
    if data.get("key") and key != identity() and not read_json(META, {}).get("saved_at"):
        write(IDENTITY, key + "\n", 0o600)
        write(META, json.dumps({"created_at": found["created_at"], "saved_at": time.time()}), 0o600)
        notes.append("Girdiğiniz kurtarma anahtarı bundan sonra bu sunucunun yedeklerinde de kullanılacak.")
    return {"restored": done, "notes": notes, "failed": failed, "firewall": parts.get("firewall"), "dns": dns}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"key-status": key_status, "inspect": inspect, "check": check}, {"key-show": key_show, "key-saved": key_saved, "export": export, "restore": restore}, LOCK))
