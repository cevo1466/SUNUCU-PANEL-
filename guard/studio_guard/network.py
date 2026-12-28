"""Sunucunun ağ durumu: dinleyen portlar, SSH portu, diğer güvenlik duvarları. Yalnız okur."""
import json
import os
import re

from .core import have, run


def systemd() -> bool:
    return os.path.isdir("/run/systemd/system") and have("systemd-run")


def listening() -> list:
    """Dışarıdan ulaşılabilen (loopback olmayan) portlar."""
    code, out, _ = run("ss", "-Hlntup")
    found = {}
    for line in out.splitlines() if not code else []:
        parts = line.split()
        if len(parts) < 5:
            continue
        host, _, port = parts[4].rpartition(":")
        host = host.strip("[]").split("%")[0]
        if not port.isdigit() or host.startswith("127.") or host == "::1":
            continue
        process = re.search(r'\(\("([^"]+)"', line)
        row = found.setdefault((parts[0], int(port)), {"protocol": parts[0], "port": int(port), "process": "", "addresses": []})
        row["process"] = row["process"] or (process[1] if process else "")
        row["addresses"].append("*" if host in ("0.0.0.0", "*", "::") else host)
    for row in found.values():
        row["addresses"] = sorted(set(row["addresses"]))
    return sorted(found.values(), key=lambda row: (row["port"], row["protocol"]))


def ssh_ports() -> list:
    """sshd'nin ayarındaki portlar; soket etkinleştirmede systemd'nin dinlediği port da sayılır."""
    ports = set()
    code, out, _ = run("sshd", "-T") if have("sshd") else run("/usr/sbin/sshd", "-T")
    if code == 0:
        ports.update(re.findall(r"^port (\d+)$", out, re.M))
    ports.update(str(row["port"]) for row in listening() if row["process"] == "sshd")
    code, out, _ = run("systemctl", "show", "-p", "Listen", "ssh.socket", "sshd.socket")
    if code == 0:
        ports.update(re.findall(r":(\d+) \(Stream\)", out))
    return sorted(ports or {"22"}, key=int)


def other_firewalls() -> list:
    """Sunucudaki diğer kurallar. Panel bunları değiştirmez, yalnız gösterir."""
    found = []
    if have("ufw"):
        code, out, _ = run("ufw", "status", "verbose")
        if code == 0:
            on = "Status: active" in out
            rules = out.split("--\n", 1)[-1].strip().splitlines() if "--\n" in out else []
            default = re.search(r"^Default: (.+)$", out, re.M)
            found.append({"name": "UFW", "active": on, "detail": default[1] if default else "", "rules": [" ".join(line.split()) for line in rules][:200]})
    if have("firewall-cmd"):
        on = run("firewall-cmd", "--state")[0] == 0
        rules = [line.strip() for line in run("firewall-cmd", "--list-all")[1].splitlines() if line.strip()] if on else []
        found.append({"name": "firewalld", "active": on, "detail": rules[0] if rules else "", "rules": rules[1:]})
    code, out, _ = run("nft", "-j", "list", "ruleset")
    if code == 0:
        chains, counts = [], {}
        for item in json.loads(out or '{"nftables":[]}')["nftables"]:
            if "chain" in item:
                chains.append(item["chain"])
            elif "rule" in item:
                key = (item["rule"]["family"], item["rule"]["table"])
                counts[key] = counts.get(key, 0) + 1
        docker = sum(chain["name"].startswith("DOCKER") for chain in chains)
        if docker:
            found.append({"name": "Docker", "active": True, "detail": f"{docker} zincir; Docker kendisi yönetir", "rules": []})
        own = {"studio_panel", "studio_panel_bans"}
        rest = [f"{family} {table}: {count} kural" for (family, table), count in sorted(counts.items()) if table not in own]
        if rest:
            found.append({"name": "nftables", "active": True, "detail": "Diğer tablolar", "rules": rest})
    return found
