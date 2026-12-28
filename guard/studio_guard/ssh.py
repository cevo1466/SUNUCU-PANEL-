"""SSH durumu, oturumlar, giriş geçmişi ve yetkili anahtarlar."""
import json
import pwd
import re
import tempfile
import time

from . import network
from .core import GuardError, run

KEY = re.compile(r"(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{40,2000}(?: [^\r\n]{0,200})?")
SETTINGS = ("port", "permitrootlogin", "passwordauthentication", "pubkeyauthentication", "kbdinteractiveauthentication", "maxauthtries")
READ = 'cat "$HOME/.ssh/authorized_keys" 2>/dev/null || true'
WRITE = 'umask 077; mkdir -p "$HOME/.ssh" && cat > "$HOME/.ssh/authorized_keys.new" && mv "$HOME/.ssh/authorized_keys.new" "$HOME/.ssh/authorized_keys"'


def settings() -> dict:
    code, out, _ = run("/usr/sbin/sshd", "-T")
    found = dict(line.split(" ", 1) for line in out.splitlines() if " " in line) if code == 0 else {}
    return {key: found.get(key) for key in SETTINGS}


def accounts() -> list:
    """Kabuğu açık hesaplar: root ve normal kullanıcılar."""
    return [entry for entry in pwd.getpwall()
            if (entry.pw_uid == 0 and entry.pw_name == "root") or (1000 <= entry.pw_uid < 60000 and not re.search(r"(nologin|false)$", entry.pw_shell))]


def account(name: str):
    for entry in accounts():
        if entry.pw_name == name:
            return entry
    raise GuardError("Bu hesap yönetilemez.")


def as_user(entry, script: str, stdin=None):
    """Kullanıcının klasörüne root yetkisiyle dokunulmaz: oradaki bir bağ başka dosyaya götürebilirdi."""
    return run("runuser", "-u", entry.pw_name, "--", "env", f"HOME={entry.pw_dir}", "sh", "-c", script, stdin=stdin)


def fingerprint(line: str):
    with tempfile.NamedTemporaryFile("w", suffix=".pub") as handle:
        handle.write(line + "\n")
        handle.flush()
        code, out, _ = run("ssh-keygen", "-lf", handle.name)
    parts = out.split()
    return {"bits": int(parts[0]), "fingerprint": parts[1], "type": parts[-1].strip("()")} if code == 0 and len(parts) >= 3 else None


def keys(entry) -> list:
    rows = []
    for line in as_user(entry, READ)[1].splitlines():
        match = KEY.search(line)
        if line.lstrip().startswith("#") or not match:
            continue
        info = fingerprint(match[0])
        if info:
            words = match[0].split(" ", 2)
            rows.append({"user": entry.pw_name, "label": words[2] if len(words) > 2 else "", "options": bool(line[:match.start()].strip()), **info})
    return rows


def key_add(user: str, text: str, label: str) -> dict:
    entry = account(user)
    line = str(text or "").strip()
    if "PRIVATE KEY" in line:
        raise GuardError("Bu bir özel anahtar. Yalnız .pub uzantılı açık anahtarı yapıştırın ve bu özel anahtarı artık kullanmayın.")
    if not KEY.fullmatch(line):
        raise GuardError("Geçersiz anahtar. 'ssh-ed25519 AAAA…' ile başlayan tek satırı yapıştırın.")
    info = fingerprint(line)
    if not info:
        raise GuardError("Anahtar okunamadı.")
    if info["type"] == "RSA" and info["bits"] < 2048:
        raise GuardError("RSA anahtarı en az 2048 bit olmalı.")
    if any(row["fingerprint"] == info["fingerprint"] for row in keys(entry)):
        raise GuardError("Bu anahtar zaten ekli.", 409)
    label = re.sub(r"[^\w .@-]", "", str(label or ""))[:80].strip()
    words = line.split(" ", 2)
    current = as_user(entry, READ)[1]
    content = current + ("" if not current or current.endswith("\n") else "\n") + " ".join([words[0], words[1], label or (words[2] if len(words) > 2 else "")]).strip() + "\n"
    code, _, err = as_user(entry, WRITE, content)
    if code:
        raise GuardError(f"Anahtar yazılamadı: {err.strip()[:200]}", 500)
    return {**info, "user": user}


def key_remove(user: str, wanted: str) -> None:
    entry = account(user)
    rows = keys(entry)
    if not any(row["fingerprint"] == wanted for row in rows):
        raise GuardError("Anahtar bulunamadı; sayfayı yenileyin.", 404)
    if len(rows) == 1 and settings()["passwordauthentication"] == "no":
        raise GuardError("Bu hesabın son anahtarı ve parolayla giriş kapalı; silerseniz bu hesapla SSH girişi yapılamaz.")
    kept = []
    for line in as_user(entry, READ)[1].splitlines():
        match = KEY.search(line)
        info = fingerprint(match[0]) if match and not line.lstrip().startswith("#") else None
        if not info or info["fingerprint"] != wanted:
            kept.append(line)
    code, _, err = as_user(entry, WRITE, "\n".join(kept) + ("\n" if kept else ""))
    if code:
        raise GuardError(f"Anahtar silinemedi: {err.strip()[:200]}", 500)


def sessions() -> list:
    code, out, _ = run("loginctl", "list-sessions", "--no-legend")
    rows = []
    for line in out.splitlines() if not code else []:
        key = line.split()[0]
        found = dict(item.split("=", 1) for item in run("loginctl", "show-session", key, "-p", "Name", "-p", "RemoteHost", "-p", "Remote", "-p", "Timestamp",
                                                        "-p", "TTY", "-p", "Service", "-p", "State", "-p", "Leader")[1].splitlines() if "=" in item)
        if found.get("Remote") == "yes":
            rows.append({"id": key, "user": found["Name"], "address": found.get("RemoteHost", ""), "tty": found.get("TTY", ""), "since": found.get("Timestamp", ""), "state": found.get("State", "")})
    return rows


def session_close(key: str) -> None:
    if key not in {row["id"] for row in sessions()}:
        raise GuardError("Oturum zaten kapanmış.", 404)
    code, _, err = run("loginctl", "terminate-session", key)
    if code:
        raise GuardError(f"Oturum kapatılamadı: {err.strip()[:200]}", 500)


def history(days: int = 7) -> dict:
    """Son girişler ve başarısız denemeler. available=False: günlük okunamadı."""
    code, out, _ = run("journalctl", "-t", "sshd", "-t", "sshd-session", "-o", "json", "--output-fields=MESSAGE", "--since", f"-{days}d", "-n", "20000", timeout=40)
    if code:
        return {"available": False, "logins": [], "failures": [], "failed_total": 0}
    logins, failures, total = [], {}, 0
    for line in out.splitlines():
        try:
            row = json.loads(line)
            message, at = str(row.get("MESSAGE", "")), int(row["__REALTIME_TIMESTAMP"]) / 1e6
        except (ValueError, KeyError):
            continue
        ok = re.match(r"Accepted (\S+) for (\S+) from (\S+) port \d+", message)
        bad = re.match(r"Failed \S+ for (?:invalid user )?(.*) from (\S+) port \d+(?: ssh2)?$", message) or re.match(r"(Invalid user) .* from (\S+) port \d+$", message)
        if ok:
            logins.append({"at": at, "method": ok[1], "user": ok[2], "address": ok[3]})
        elif bad:
            total += 1
            item = failures.setdefault(bad[2], {"address": bad[2], "count": 0, "last": at})
            item["count"] += 1
            item["last"] = max(at, item["last"])
    return {"available": True, "logins": logins[::-1][:100], "failures": sorted(failures.values(), key=lambda item: -item["count"])[:50], "failed_total": total}


def status() -> dict:
    active = {row["port"] for row in network.listening() if row["process"] == "sshd"}
    return {"running": bool(active) or run("systemctl", "is-active", "ssh.socket")[0] == 0, "settings": settings(), "ports": network.ssh_ports(),
            "sessions": sessions(), "history": history(), "accounts": [entry.pw_name for entry in accounts()],
            "keys": [row for entry in accounts() for row in keys(entry)], "at": time.time()}
