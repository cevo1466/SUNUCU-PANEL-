#!/usr/bin/env python3
"""ops/scripts/mail-suspend.py — askıdaki hesapların gönderimini Postfix'te kapatır veya açar.

stdin: {"addresses": ["kutu@alan"], "domains": ["alan"]}. mail-ctl.sh çağırır. Gelen postaya dokunmaz:
kimliği doğrulanan gönderim adres listesinden, sitelerin PHP mail() gönderimi sistem kullanıcısından durdurulur.
"""
import json
import re
import sys
from pathlib import Path

from ctl_lib import Failure, close_submit, need_domain, run, write

MAP = Path("/etc/postfix/suspended_senders")
CHECK = f"check_sasl_access lmdb:{MAP}"
SITE_USERS = Path("/var/lib/panel-state/site-users")
ADDRESS = re.compile(r"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9.-]{3,253}$")
ANSWER = "REJECT 5.7.1 Hesap askida, gonderim kapali"


def main() -> None:
    data = json.loads(sys.stdin.read(4_000_000))
    addresses, users = data.get("addresses"), []
    if not isinstance(addresses, list) or any(not isinstance(item, str) or not ADDRESS.match(item) for item in addresses):
        raise Failure("Askı listesi okunamadı.")
    for domain in data.get("domains") or []:
        record = SITE_USERS / need_domain(domain)
        uid = record.read_text().strip() if record.is_file() else ""
        if uid.isdigit():
            users.append(f"sp{uid}")
    close_submit("suspended", users)
    current = run("postconf", "-h", "smtpd_sender_restrictions").stdout.strip()
    if not addresses and CHECK not in current:
        return
    text = "".join(f"{item} {ANSWER}\n" for item in sorted(set(addresses)))
    if not MAP.exists() or MAP.read_text() != text:
        write(MAP, text, 0o644)
        run("postmap", f"lmdb:{MAP}")
    if CHECK not in current:
        run("postconf", "-e", f"smtpd_sender_restrictions = {', '.join(part for part in (CHECK, current) if part)}")


if __name__ == "__main__":
    try:
        main()
    except (Failure, ValueError, OSError) as error:
        print(f"HATA: {error}", file=sys.stderr)
        sys.exit(1)
