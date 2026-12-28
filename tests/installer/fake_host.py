#!/usr/bin/env python3
"""Sihirbazın gerçek web ve yardımcı süreçleri, sahte bir sunucu üzerinde.

Ölçümler sabittir ve motorun adımları sunucuya dokunmaz; oturum, doğrulama,
durum dosyası, kilit ve arayüz gerçektir. Yalnız testler içindir.

  fake_host.py serve <port>     kurulum servisini açar
  fake_host.py code             yeni giriş kodu yazar
  fake_host.py terminal <...>   terminal kurulumunu çalıştırır (check, cli, unattended, resume)
Ortam: STUDIO_INSTALLER_STATE, STUDIO_INSTALLER_RUN (geçici dizinler),
FAKE_STEP=adım süresi (sn), FAKE_FAIL=<adım> bir kez hata verir, FAKE_WEAK=1 küçük sunucu.
"""
import os
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "installer"))
from studio_installer import dnscheck, engine, facts, helper, paths, state  # noqa: E402

IP = "203.0.113.10"
WEAK = os.environ.get("FAKE_WEAK") == "1"
paths.ENV_FILE = paths.STATE_DIR / "fake.env"
paths.DATA_DIR = paths.STATE_DIR / "data"
SERVICES = ("panel", "nginx", "php", "postgresql", "mariadb", "bind", "postfix", "dovecot", "opendkim", "ftp", "adminer", "cron")


def collect() -> dict:
    disk = {"point": "/", "type": "ext4", "options": ["rw"], "total_gib": 76.0, "free_gib": 30.0 if WEAK else 71.5,
            "total_inodes": 4_900_000, "free_inodes": 4_800_000}
    return {
        "os": "Ubuntu 24.04.3 LTS", "os_supported": True, "arch": "x86_64", "kernel": "6.8.0-79-generic", "cpu": 2,
        "mem_kib": 3_950_000, "mem_available_kib": 600_000 if WEAK else 3_420_000, "swap_kib": 0, "disk": disk, "docker_disk": disk,
        "docker_installed": False, "docker": "", "compose": "", "cgroup": 2, "systemd": True, "container": "", "container_known": True,
        "userns": 15000, "ipv6_kernel": True, "ips": {"v4": [IP], "v6": []}, "guess_ip": IP, "hostname": "vds-1042", "timezone": "Europe/Istanbul",
        "resolves": True, "internet": dict.fromkeys(facts.SOURCES, True), "conflicts": [],
        "listeners": [{"proto": "tcp", "port": 25, "address": "*", "process": "exim4"}] if os.environ.get("FAKE_BUSY") else [],
        "firewall": "ufw", "existing": facts.existing(),
    }


facts.collect = collect
facts.version = lambda: "v2.2.0"
facts.server = lambda: {"hostname": "vds-1042", "ip": IP, "os": "Ubuntu 24.04.3 LTS"}
facts.current_timezone = lambda: "Europe/Istanbul"


def query(name, kind, _servers=None, timeout=0):
    """example.org hazır, diğer adlarda yalnız panel kaydı var; dış ağa çıkılmaz."""
    if name.startswith("panel.") and kind == "A":
        return [IP]
    if name.startswith("mail.") and kind == "A":
        return ["198.51.100.7"]
    return []


dnscheck.query = query
dnscheck.resolvers = lambda: []


def fake_step(name):
    def step(self):
        self.log(f"$ sahte {name} parola={self.secrets.get('admin_password', '-')}")
        for part in range(1, 4):
            self.activity(f"{part}/3")
            self.log(f"{name}: {part}. bölüm hazır")
            time.sleep(float(os.environ.get("FAKE_STEP", "0.2")) / 3)
        marker = paths.STATE_DIR / f"failed-{name}"
        if os.environ.get("FAKE_FAIL") == name and not marker.exists():
            marker.touch()
            raise engine.StepError("network_failed", "Failed to fetch https://download.docker.com/linux/ubuntu/dists/noble/InRelease")
        if name == "settings":
            paths.write_private(paths.ENV_FILE, engine.env_file(self.config))
        if name == "admin":
            if not self.secrets.get("admin_password"):
                raise engine.StepError("password_needed")
            self.state["two_factor"] = "totp_secret" in self.secrets
            engine.drop_secrets()
            self.secrets = {}
        if name == "ssl":
            return "ssl_pending" if self.config["domain"] else "ssl_no_domain"
        if name == "health":
            self.state["services"] = [{"id": row, "status": "ok"} for row in SERVICES]
        if name == "finish":
            self.state["result"].update(engine.outcome(self.config, False))
        return None
    return step


REAL_OPTIONS = engine.Engine.step_options
REAL_START = engine.Engine.step_start
for _job in state.JOBS.values():
    for _step in _job:
        setattr(engine.Engine, f"step_{_step}", fake_step(_step))


def launch() -> None:
    subprocess.Popen([sys.executable, __file__, "engine"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


helper.launch_engine = launch

if __name__ == "__main__":
    command = sys.argv[1]
    if command == "serve":
        sys.exit(helper.serve(int(sys.argv[2])))
    if command == "engine":
        from studio_installer.cli import run_engine
        sys.exit(run_engine())
    if command == "terminal":
        from studio_installer.cli import main
        sys.exit(main(sys.argv[2:]))
    if command == "code":
        print(helper.ask_control("code").get("code", ""))
