"""Komut satırı: systemd birimi, bağımsız geri dönüş ve elle kurtarma."""
import argparse
import json
import os

from . import fail2ban, firewall, server, terminal
from .core import GuardError


def main(argv: list) -> int:
    parser = argparse.ArgumentParser(prog="guard/run.py")
    parser.add_argument("command", choices=("serve", "rollback", "status", "off", "fail2ban", "terminal-on", "terminal-off"))
    parser.add_argument("token", nargs="?")
    options = parser.parse_args(argv)
    if os.geteuid() != 0:
        print("HATA: root ile çalıştırın.")
        return 1
    try:
        if options.command == "serve":
            return server.serve()
        if options.command == "rollback":
            print("geri alındı" if firewall.rollback(options.token, "onaylanmadığı için geri alındı")["rolled_back"] else "bekleyen değişiklik yok")
        elif options.command == "fail2ban":
            fail2ban.install()
            print("fail2ban açık")
        elif options.command in ("terminal-on", "terminal-off"):
            terminal.switch(options.command == "terminal-on")
        elif options.command == "off":
            terminal.switch(False)
            firewall.rollback()
            firewall.apply("disable", {}, {"name": "Sunucu", "ip": ""})
            fail2ban.uninstall_files()
            print("güvenlik duvarı ve panelin fail2ban kuralları kaldırıldı")
        else:
            conf = firewall.config()
            print(json.dumps({"enabled": conf["enabled"], "active": firewall.active(), "strict": conf["strict"], "pending": bool(firewall.pending())}))
    except GuardError as err:
        print(f"HATA: {err}")
        return 1
    return 0
