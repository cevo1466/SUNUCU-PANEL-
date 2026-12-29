#!/usr/bin/env python3
"""ops/scripts/mail-rules.py sync | relay | relay-status | relay-test

Yönlendirme, takma ad, tatil yanıtı ve filtreler (Sieve), dış SMTP aktarımı.

  sync   stdin: lib/mail-rules.ts MailRulesFile. mail-ctl.sh reload çağırır.
  relay  stdin: {"host", "port", "username", "password", "domains": ["a.test"] | null} | null
         domains null: bütün giden posta. Parola boşsa eskisi kalır.

Betikler sunucuda derlenir; derlenmeyen betik uygulanmaz ve eskisi kalır.
"""
import json
import re
import shutil
import smtplib
import ssl
import sys
import tempfile
from pathlib import Path

from ctl_lib import DOMAIN, Failure, Lock, main, read_json, run, write

SIEVE = Path("/var/lib/panel-state/mail-sieve")
HOMES = Path("/var/lib/panel-state/mail-home")
DOVECOT = Path("/etc/dovecot/dovecot.conf")
RULES_CONF = Path("/etc/dovecot/panel-rules.conf")
FORWARDERS = Path("/etc/dovecot/forwarders")
ALIASES = Path("/etc/postfix/panel_aliases")
RELAY = Path("/etc/postfix/panel-relay")
LOCK = Lock(Path("/run/studio-mail/rules.lock"), "Posta kuralları şu an uygulanıyor; yeniden deneyin.")
VMAIL = 1001
ADDRESS = re.compile(r"^(?:[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64})?@[a-z0-9.-]{3,253}$")
CONF = """# mail-rules.py üretir; elle değiştirmeyin.
protocol lmtp {
  mail_plugins = quota sieve
}
sieve_script panel {
  type = personal
  driver = file
  path = /var/lib/panel-state/mail-sieve/%{user}.sieve
  bin_path = /var/lib/panel-state/mail-sieve
}
# Yönlendirilen iletinin zarf göndereni yönlendiren adrestir: hedef sunucuda SPF geçer, iade üçüncü kişiye gitmez.
sieve_redirect_envelope_from = recipient
sieve_max_redirects = 60
lda_mailbox_autosubscribe = yes
namespace inbox {
  mailbox Junk {
    special_use = \\Junk
  }
}
# Tatil yanıtının ve yinelenen iletinin kaydı kutunun içine yazılırsa klasör gibi görünür; ayrı yerde durur.
userdb passwd-file {
  fields {
    home = /var/lib/panel-state/mail-home/%{user}
    mail_path = %{passwd_file:home}
  }
}
# Yalnız yönlendiren adresler: kutuları bulunur, girişleri yoktur.
userdb forwarders {
  driver = passwd-file
  passwd_file_path = /etc/dovecot/forwarders
  fields {
    home = /var/lib/panel-state/mail-home/%{user}
    mail_path = %{passwd_file:home}
  }
}
"""


def connect_dovecot() -> bool:
    """Dovecot ayarına dosyayı bir kez bağlar; kabul edilmezse eski hâl kalır."""
    line, old = f"!include {RULES_CONF}\n", RULES_CONF.read_text() if RULES_CONF.exists() else None
    text = DOVECOT.read_text()
    if line in text and old == CONF:
        return False
    FORWARDERS.touch(mode=0o640)
    shutil.chown(FORWARDERS, "root", "dovecot")
    write(RULES_CONF, CONF)
    if line not in text:
        DOVECOT.write_text(text.rstrip("\n") + "\n" + line)
    done = run("doveconf", "-c", str(DOVECOT), "-n", check=False)
    if done.returncode != 0:
        DOVECOT.write_text(text)
        if old is None:
            RULES_CONF.unlink()
        else:
            write(RULES_CONF, old)
        raise Failure("Dovecot yeni ayarı kabul etmedi: " + done.stderr.strip()[-300:])
    return True


def need_address(value: str) -> str:
    if not isinstance(value, str) or not ADDRESS.match(value) or ".." in value or "/" in value:
        raise Failure(f"Geçersiz adres: {str(value)[:80]}")
    return value


def put(path: Path, text: str, mode: int, group) -> bool:
    if path.exists() and path.read_text() == text:
        return False
    write(path, text, mode)
    shutil.chown(path, "root", group)
    return True


def sync(_) -> dict:
    data = json.loads(sys.stdin.read(50_000_000))
    HOMES.mkdir(mode=0o700, exist_ok=True)
    shutil.chown(HOMES, VMAIL, VMAIL)
    changed = connect_dovecot()
    SIEVE.mkdir(mode=0o750, exist_ok=True)
    shutil.chown(SIEVE, "root", VMAIL)
    SIEVE.chmod(0o750)
    failed, wanted = [], set()
    for address, script in data["scripts"].items():
        path = SIEVE / f"{need_address(address)}.sieve"
        wanted.add(path.stem)
        if path.exists() and path.read_text() == script and path.with_suffix(".svbin").exists():
            continue
        with tempfile.TemporaryDirectory() as folder:
            trial = Path(folder) / "dene.sieve"
            trial.write_text(script)
            done = run("sievec", "-c", str(DOVECOT), str(trial), check=False)
        if done.returncode != 0:
            failed.append(f"{address}: {done.stderr.strip()[-300:]}")
            continue
        # Derlenmiş dosya betiğin yolunu taşır; başka adla derlenip taşınırsa Dovecot onu bayat sayar.
        write(path, script, 0o640)
        run("sievec", "-c", str(DOVECOT), str(path))
        for item in (path, path.with_suffix(".svbin")):
            shutil.chown(item, "root", VMAIL)
            item.chmod(0o640)
    for path in SIEVE.glob("*.s*"):
        if path.stem not in wanted:
            path.unlink(missing_ok=True)
    lines = []
    for address, home in sorted(data["forwarders"].items()):
        if not re.match(r"^/var/www/vhosts/[a-z0-9.-]+/mail/\.yonlendirme/[a-z0-9._-]+$", home) or ".." in home:
            raise Failure("Geçersiz yönlendirme dizini.")
        # Yinelenen iletinin kaydı buraya yazılır; kutusu hiç açılmayan adreste klasör kendiliğinden oluşmaz.
        (HOMES / need_address(address)).mkdir(mode=0o700, exist_ok=True)
        shutil.chown(HOMES / address, VMAIL, VMAIL)
        lines.append(f"{address}::{VMAIL}:{VMAIL}::{home}::")
    kept = wanted | set(data.get("accounts") or [])
    for path in HOMES.iterdir():
        if path.name not in kept and "accounts" in data:
            shutil.rmtree(path, ignore_errors=True)
    put(FORWARDERS, "".join(line + "\n" for line in lines), 0o640, "dovecot")
    aliases = "".join(f"{need_address(name)} {', '.join(need_address(item) for item in targets)}\n" for name, targets in sorted(data["aliases"].items()))
    if put(ALIASES, aliases, 0o644, "root") or not ALIASES.with_suffix(".lmdb").exists():
        run("postmap", f"lmdb:{ALIASES}")
    maps = run("postconf", "-h", "virtual_alias_maps").stdout.strip()
    if f"lmdb:{ALIASES}" not in maps:
        run("postconf", "-e", f"virtual_alias_maps = {f'{maps}, ' if maps and maps != '$virtual_maps' else ''}lmdb:{ALIASES}")
    if changed:
        run("doveadm", "reload", check=False)
    if failed:
        raise Failure("Şu adreslerin kuralları uygulanamadı: " + "; ".join(failed)[:800])
    return {"ok": True}


# --- dış SMTP aktarımı ---

def saved_relay():
    return read_json(RELAY / "relay.json", None)


def relay_status(_) -> dict:
    found = saved_relay()
    return {"relay": found and {key: found[key] for key in ("host", "port", "username", "domains")} | {"has_password": bool(found.get("password"))}}


def clean_relay(data: dict) -> dict:
    host, port, user, domains = str(data.get("host", "")).strip().lower(), data.get("port"), str(data.get("username") or ""), data.get("domains")
    if not DOMAIN.match(host):
        raise Failure("Aktarım sunucusunun adını yazın (ör. smtp.saglayici.com).")
    if port not in (587, 25, 2525):
        raise Failure("Aktarım için 587, 2525 veya 25 numaralı port kullanılır (STARTTLS).")
    if any(ch in user for ch in ":\r\n") or len(user) > 200:
        raise Failure("Kullanıcı adında iki nokta olamaz.")
    password = str(data.get("password") or "")
    old = saved_relay()
    if not password and old and (old["host"], old["username"]) == (host, user):
        password = old["password"]
    if re.search(r"[\r\n]", password) or not password or not user:
        raise Failure("Aktarım için kullanıcı adı ve parola gerekli.")
    if domains is not None and (not isinstance(domains, list) or not domains or any(not DOMAIN.match(str(item)) for item in domains)):
        raise Failure("Aktarımı kullanacak alan adlarını seçin.")
    return {"host": host, "port": port, "username": user, "password": password, "domains": sorted(set(domains)) if domains else None}


def try_login(conf: dict) -> None:
    """Bağlanır, TLS'i doğrular, giriş yapar. İleti göndermez."""
    try:
        with smtplib.SMTP(conf["host"], conf["port"], timeout=15) as server:
            server.starttls(context=ssl.create_default_context())
            server.ehlo()
            server.login(conf["username"], conf["password"])
    except smtplib.SMTPAuthenticationError:
        raise Failure("Aktarım sunucusu kullanıcı adını veya parolayı kabul etmedi.") from None
    except ssl.SSLError as error:
        raise Failure(f"Aktarım sunucusunun sertifikası doğrulanamadı: {error.reason}") from None
    except (OSError, smtplib.SMTPException) as error:
        raise Failure(f"Aktarım sunucusuna bağlanılamadı: {error}") from None


def relay_test(_) -> dict:
    try_login(clean_relay(json.loads(sys.stdin.read(20_000))))
    return {"ok": True}


SETTINGS = {"smtp_sasl_auth_enable": "yes", "smtp_sasl_security_options": "noanonymous", "smtp_sasl_password_maps": f"lmdb:{RELAY}/passwords",
            "smtp_tls_policy_maps": f"lmdb:{RELAY}/tls", "smtp_tls_CAfile": "/etc/ssl/certs/ca-certificates.crt"}


def apply_relay(data, *, verify: bool = True) -> dict:
    if data is None:
        for name in (*SETTINGS, "relayhost", "sender_dependent_relayhost_maps"):
            run("postconf", "-X", name)
        shutil.rmtree(RELAY, ignore_errors=True)
    else:
        conf = clean_relay(data)
        if verify:
            try_login(conf)
        RELAY.mkdir(mode=0o700, exist_ok=True)
        RELAY.chmod(0o700)
        target = f"[{conf['host']}]:{conf['port']}"
        write(RELAY / "passwords", f"{target} {conf['username']}:{conf['password']}\n", 0o600)
        # Parola yalnız sertifikası doğrulanan sunucuya gider.
        write(RELAY / "tls", f"{target} secure match={conf['host']}\n", 0o600)
        write(RELAY / "senders", "".join(f"@{name} {target}\n" for name in conf["domains"] or []), 0o600)
        for name in ("passwords", "tls", "senders"):
            run("postmap", f"lmdb:{RELAY}/{name}")
        for name, value in SETTINGS.items():
            run("postconf", "-e", f"{name} = {value}")
        run("postconf", "-e", f"relayhost = {'' if conf['domains'] else target}")
        run("postconf", "-e", f"sender_dependent_relayhost_maps = {f'lmdb:{RELAY}/senders' if conf['domains'] else ''}")
        write(RELAY / "relay.json", json.dumps(conf), 0o600)
    run("postfix", "reload", check=False)
    return relay_status(None)


def relay(_) -> dict:
    return apply_relay(json.loads(sys.stdin.read(20_000)), verify=True)


def relay_restore(_) -> dict:
    """Şifreli panel yedeğinden geri yükler; dış sunucu o an erişilmez olsa bile ayarı yazar."""
    data = json.loads(sys.stdin.read(20_000))
    if not isinstance(data, dict):
        raise Failure("SMTP aktarım ayarı okunamadı.")
    return apply_relay(data, verify=False)


if __name__ == "__main__":
    sys.exit(main(__doc__, {"relay-status": relay_status, "relay-test": relay_test}, {"sync": sync, "relay": relay, "relay-restore": relay_restore}, LOCK))
