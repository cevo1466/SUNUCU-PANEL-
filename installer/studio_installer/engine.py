"""Kurulum motoru: adımları sırayla çalıştırır, her birinin sonucunu diske yazar.

Tarayıcıdan ve SSH bağlantısından bağımsız, kendi systemd biriminde root olarak
çalışır. Biten adım yeniden çalıştırılmaz; yarıda kalan adım baştan çalışabilir.
"""
import json
import os
import re
import secrets
import subprocess
import time
from pathlib import Path

from . import facts, paths, rules, state as store
from .redact import Redactor

PANEL_HOME = "/var/www/vhosts/studio-panel"
BOOT_TIMEOUT = 900


class StepError(Exception):
    """code kullanıcıya gösterilen açıklamanın anahtarı, detail teknik satırdır."""

    def __init__(self, code: str, detail: str = "", **params):
        super().__init__(detail or code)
        self.code, self.detail, self.params = code, detail, params


class Engine:
    def __init__(self, state: dict):
        self.state = state
        self.config = state["config"]
        self.secrets = read_secrets()
        self.redact = Redactor()
        self.refresh_redactor()
        self.log_handle = None

    # --- kayıt ---

    def refresh_redactor(self) -> None:
        env = facts.env_values()
        hidden = [env.get(key, "") for key in ("STUDIO_PG_PASSWORD", "MYSQL_ADMIN_PASSWORD", "SESSION_SECRET", "CLOUDFLARE_API_TOKEN")]
        hidden += [self.secrets.get(key, "") for key in ("admin_password", "cloudflare_token", "totp_secret")]
        hidden += self.secrets.get("recovery_codes", [])
        self.redact = Redactor(hidden)

    def log(self, text: str) -> None:
        line = self.redact(text.rstrip("\n"))
        if not line.strip():
            return
        self.log_handle.write(f"{time.strftime('%H:%M:%S')} {line}\n")
        self.log_handle.flush()

    def activity(self, text: str) -> None:
        text = self.redact(text)[:160]
        if text != self.state["activity"]:
            self.state["activity"] = text
            store.save(self.state)

    # --- komut çalıştırma ---

    def command(self, *command, on_line=None, code="command_failed", check=True, env=None, stdin=None, timeout=3600) -> str:
        """Komutu kabuksuz çalıştırır, çıktısını günlüğe akıtır, son 200 satırı döndürür."""
        self.log("$ " + " ".join(command))
        process = subprocess.Popen(command, cwd=paths.ROOT, stdin=subprocess.PIPE if stdin is not None else subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env={**os.environ, "LC_ALL": "C.UTF-8", **(env or {})})
        if stdin is not None:
            process.stdin.write(stdin.encode())
            process.stdin.close()
        tail, deadline = [], time.time() + timeout
        for raw in process.stdout:
            line = raw.decode("utf-8", "replace")
            self.log(line)
            tail = (tail + [line.rstrip()])[-200:]
            if on_line:
                on_line(line.rstrip())
            if time.time() > deadline:
                process.kill()
                raise StepError("timeout", " ".join(command[:3]))
        status = process.wait()
        output = "\n".join(tail)
        if status and check:
            raise StepError(classify(output) or code, last_error(tail))
        return output

    def host_function(self, name: str) -> None:
        """host-packages.sh içindeki işlev; terminal ve web aynı kurulumu yapar."""
        self.command("bash", "-Eeuo", "pipefail", "-c", 'source ./host-packages.sh; detect_host_os; "$1"', "_", name, code="packages_failed")

    def compose(self, *arguments, **options) -> str:
        return self.command("docker", "compose", "--env-file", str(paths.ENV_FILE), *arguments, **options)

    def inside(self, script: str, timeout: float = 15) -> bool:
        return facts.run("docker", "exec", self.container, "sh", "-c", script, timeout=timeout)[0] == 0

    @property
    def container(self) -> str:
        return facts.env_values().get("PANEL_CONTAINER_NAME") or self.config.get("container_name", "")

    # --- adım döngüsü ---

    def run(self) -> bool:
        paths.private_dir(paths.STATE_DIR)
        fd = os.open(paths.LOG_FILE, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as self.log_handle:
            return self.run_steps()

    def run_steps(self) -> bool:
        self.state.update(status="running", error=None, finished_at=None)
        for step in self.state["steps"]:
            if step["status"] in ("done", "warning"):
                continue
            step.update(status="running", started_at=time.time(), finished_at=None)
            self.state.update(current=step["id"], activity="")
            store.save(self.state)
            self.log(f"== {step['id']}")
            try:
                warning = getattr(self, f"step_{step['id']}")()
            except StepError as err:
                return self.fail(step, err)
            except Exception as err:  # noqa: BLE001 - beklenmeyen hata da ekranda görünmeli
                return self.fail(step, StepError("unexpected", f"{type(err).__name__}: {err}"))
            step.update(status="warning" if warning else "done", finished_at=time.time())
            if warning:
                step["warning"] = warning
        self.state.update(status="done", current=None, activity="", finished_at=time.time())
        store.save(self.state)
        self.log("== bitti")
        return True

    def fail(self, step: dict, err: StepError) -> bool:
        self.log(f"HATA [{err.code}] {err.detail}")
        needs_password = err.code == "password_needed"
        step.update(status="waiting" if needs_password else "failed", finished_at=time.time())
        self.state.update(
            status="needs_password" if needs_password else "failed", activity="", finished_at=time.time(),
            error={"step": step["id"], "code": err.code, "detail": self.redact(err.detail)[:600], "params": err.params})
        store.save(self.state)
        return False

    # --- kurulum adımları ---

    def step_prepare(self) -> None:
        found = facts.collect()
        bad = [row for row in facts.checks(found, self.config) if row["status"] == "fail"]
        ours = paths.ENV_FILE.exists() and facts.existing()["running"]
        bad = [row for row in bad if not (ours and row["id"] == "ports")]
        if bad:
            raise StepError("requirements", ", ".join(row["id"] for row in bad), checks=[row["id"] for row in bad])
        name = self.config["container_name"]
        if not paths.ENV_FILE.exists() and facts.run("docker", "container", "inspect", name)[0] == 0:
            raise StepError("container_exists", name, name=name)
        self.host_settings()

    def host_settings(self) -> None:
        """Yalnız kullanıcı değiştirmek istediyse: sunucu adı, saat dilimi, takas alanı."""
        c = self.config
        if c["hostname"] and c["hostname"] != facts.socket.gethostname():
            self.command("hostnamectl", "set-hostname", c["hostname"], code="hostname_failed")
        if c["timezone"] and c["timezone"] != facts.current_timezone():
            self.command("timedatectl", "set-timezone", c["timezone"], code="timezone_failed")
        if c["swap"] and not facts.meminfo().get("SwapTotal"):
            self.create_swap()

    def create_swap(self) -> None:
        swap = Path(facts.SWAP_FILE)
        if not swap.exists():
            self.command("fallocate", "-l", "2G", str(swap), code="swap_failed")
            os.chmod(swap, 0o600)
            self.command("mkswap", str(swap), code="swap_failed")
        # Bazı dosya sistemleri takas dosyasını desteklemez; kurulum takassız sürer.
        self.command("swapon", str(swap), check=False)
        fstab = Path("/etc/fstab")
        if f"{swap} " not in fstab.read_text(encoding="utf-8"):
            with fstab.open("a", encoding="utf-8") as handle:
                handle.write(f"{swap} none swap sw 0 0\n")

    def step_packages(self) -> None:
        self.host_function("install_host_tools")

    def step_docker(self) -> None:
        self.host_function("install_host_docker")
        self.command("systemctl", "enable", "--now", "docker", code="docker_start")
        self.command("docker", "compose", "version", code="compose_missing")

    def step_settings(self) -> None:
        """Gizli anahtarlar bir kez üretilir; yeniden denemede aynı dosya kullanılır."""
        if not paths.ENV_FILE.exists():
            paths.write_private(paths.ENV_FILE, env_file(self.config, self.secrets.get("cloudflare_token", "")))
        self.refresh_redactor()
        for name in ("docker", "vhosts", "state"):
            (paths.DATA_DIR / name).mkdir(parents=True, exist_ok=True)
        os.chmod(paths.DATA_DIR, 0o700)
        self.command("bash", str(paths.ROOT / "host-network.sh"), str(paths.ENV_FILE), code="settings_invalid")
        self.compose("config", "-q", code="settings_invalid")

    def step_image(self) -> None:
        def progress(line: str) -> None:
            stage = re.match(r"#\d+ \[(?:\S+ )?\s*(\d+)/(\d+)\]", line)
            if stage:
                self.activity(f"{stage[1]}/{stage[2]}")

        self.compose("build", on_line=progress, code="build_failed",
                     env={"PANEL_RELEASE": release(), "BUILDKIT_PROGRESS": "plain", "COMPOSE_PROGRESS": "plain"})

    def reserve_inner_network(self) -> None:
        """Panelin içindeki ağ 172.19.0.0/16'dır (deploy/container-init.sh). Sunucuda başka bir Docker projesi
        varsa Docker aynı aralığı panelin dış ağına verebilir; o zaman panel hiçbir isteğe yanıt vermez.
        Aralık boş bir ağla tutulur. Zaten başka bir ağdaysa komut başarısız olur, yapılacak iş de kalmaz."""
        facts.run("docker", "network", "create", "--subnet", "172.19.0.0/16", "studio-panel-reserved")

    def step_start(self) -> None:
        self.reserve_inner_network()
        self.compose("up", "-d", "--no-build", code="start_failed", env={"PANEL_RELEASE": release()})

    def wait_inside(self, script: str, optional: bool = False):
        """Konteynerin açılışını izler. optional servis açılamazsa kurulum uyarıyla sürer."""
        end = time.time() + BOOT_TIMEOUT
        while time.time() < end:
            if self.inside(script):
                return None
            code, out = facts.run("docker", "logs", "--tail", "5", self.container)
            lines = [line for line in out.splitlines() if line.startswith("[panel]")]
            if code == 0 and lines:
                self.activity(lines[-1][8:])
            # restart: unless-stopped yeniden açmayı dener; art arda ölüyorsa beklemenin anlamı yok.
            restarts = facts.run("docker", "inspect", "-f", "{{.RestartCount}}", self.container)[1]
            if restarts.isdigit() and int(restarts) >= 3:
                break
            if self.inside("test -f /run/panel-boot-failed"):
                break
            elif optional and self.inside(f"test -f {PANEL_HOME}/ops/run/.installer-ready"):
                time.sleep(5)
                return None if self.inside(script) else "service_late"
            time.sleep(2)
        self.command("docker", "logs", "--tail", "80", self.container, check=False)
        raise StepError("boot_failed", facts.run("docker", "logs", "--tail", "3", self.container)[1])

    def step_nginx(self):
        return self.wait_inside("docker exec proxy-server nginx -t")

    def step_php(self):
        return self.wait_inside(listening(9000), optional=True)

    def step_database(self):
        return self.wait_inside("mysqladmin ping && pg_isready -h 127.0.0.1 -p 5433")

    def step_schema(self):
        # İzleyici kaydı, şema kurulduktan hemen sonra yazılır (container-init.sh).
        return self.wait_inside(f"grep -q 'service.sh ensure' /etc/crontabs/* && test -d {PANEL_HOME}/packages/db/.pgdata")

    def step_panel(self):
        return self.wait_inside("curl -fsS http://127.0.0.1:3001/api/health && curl -fsS -o /dev/null http://127.0.0.1:3000/login")

    def step_dns(self):
        return self.wait_inside(listening(53), optional=True)

    def step_mail(self):
        return self.wait_inside(" && ".join(f"({listening(port)})" for port in (25, 465, 587, 993, 995)), optional=True)

    def step_admin(self) -> None:
        self.wait_inside(f"test -f {PANEL_HOME}/ops/run/.installer-ready")
        if not self.secrets.get("admin_password"):
            if self.inside(f"cd {PANEL_HOME} && node ops/scripts/seed-admin.mjs --exists '{self.config['admin_email']}'"):
                return
            raise StepError("password_needed")
        account = {"email": self.config["admin_email"], "username": self.config["admin_user"], "password": self.secrets["admin_password"]}
        if self.secrets.get("totp_secret"):
            account["totp_secret"] = self.secrets["totp_secret"]
            account["recovery_codes"] = self.secrets["recovery_codes"]
        # Parola işlem listesinde görünmesin diye standart girdiden verilir.
        self.command("docker", "exec", "-i", "-u", "1001", "-w", PANEL_HOME, self.container,
                     "node", "ops/scripts/seed-admin.mjs", "--json", stdin=json.dumps(account), code="admin_failed")
        self.state["two_factor"] = "totp_secret" in account
        drop_secrets()
        self.secrets = {}

    def step_ssl(self):
        if not self.config["domain"]:
            return "ssl_no_domain"
        self.command("docker", "exec", self.container, "/opt/panel-template/ops/scripts/root.sh", "ssl-bootstrap.sh", check=False)
        return None if self.https_ready() else "ssl_pending"

    def https_ready(self) -> bool:
        return self.inside('test -s "/etc/letsencrypt/live/$PANEL_HOSTNAME/fullchain.pem" && test -f /etc/nginx/conf.d/studio-panel-ip-redirect.conf')

    def step_options(self):
        """İsteğe bağlı bölümler. Biri açılamazsa panel çalışmaya devam eder."""
        warnings = []
        if self.config["backups"]:
            flag = f"{PANEL_HOME}/ops/generated/automatic-backups.enabled"
            self.command("docker", "exec", "-u", "1001", self.container, "sh", "-c", f'umask 077; echo enabled > "{flag}"', code="backup_failed")
        modules = [("apps", ["apps-module.sh", "enable"]), ("security", ["security-module.sh", "enable", *(["--fail2ban"] if self.config.get("fail2ban") else [])])]
        for name, command in modules:
            if self.config.get(name):
                try:
                    self.command("bash", *command, on_line=self.stage)
                except StepError as err:
                    self.log(f"UYARI: {command[0]}: {err.detail}")
                    self.state["result"][f"{name}_error"] = self.redact(err.detail)[:300]
                    warnings.append(f"{name}_failed")
        return "options_failed" if len(warnings) > 1 else warnings[0] if warnings else None

    def stage(self, line: str) -> None:
        """Betiklerin "» ..." satırları ekranda şu anki iş olarak görünür."""
        if line.startswith("» "):
            self.activity(line[2:])

    def step_updater(self):
        try:
            self.command("bash", "panel-updater.sh", "install")
        except StepError:
            return "updater_failed"
        try:
            self.command("bash", "module-runner.sh", "install")
        except StepError:
            self.log("UYARI: module-runner.sh kurulamadı; Modül Merkezi sunucu tarafı sınırlı çalışabilir.")
        return None

    def step_health(self):
        self.state["services"] = self.services()
        broken = [row["id"] for row in self.state["services"] if row["status"] != "ok"]
        if {"nginx", "panel", "postgresql"} & set(broken):
            raise StepError("unhealthy", ", ".join(broken), services=", ".join(broken))
        return "service_late" if broken else None

    def services(self) -> list:
        script = (paths.INSTALLER / "health.sh").read_text(encoding="utf-8")
        done = subprocess.run(["docker", "exec", "-i", self.container, "sh", "-s"], input=script.encode(),
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=120, check=False)
        rows = [line.split("\t") for line in done.stdout.decode().splitlines()]
        return [{"id": row[0], "status": row[1]} for row in rows if len(row) == 2]

    def step_finish(self) -> None:
        self.state["result"].update(outcome(self.config, self.https_ready()))
        paths.DRAFT_FILE.unlink(missing_ok=True)

    # --- var olan kurulum ---

    def step_update(self) -> None:
        self.command("bash", "panel-updater.sh", "update", on_line=self.stage, code="update_failed")
        self.state["version"] = facts.version()

    def step_recover(self) -> None:
        self.command("bash", "update.sh", "--recover", code="recover_failed")


def listening(port: int) -> str:
    return f"netstat -ltn | grep -Eq ':{port}[[:space:]]'"


def release() -> str:
    """Dockerfile'daki PANEL_RELEASE; install.sh'taki sırayla aynı."""
    code, out = facts.run("git", "-C", str(paths.ROOT), "describe", "--tags", "--exact-match", "--match", "v[0-9]*", "HEAD")
    if code:
        code, out = facts.run("git", "-C", str(paths.ROOT), "rev-parse", "--short", "HEAD")
    return out if code == 0 and out else time.strftime("%Y%m%d", time.gmtime())


def env_file(config: dict, cloudflare_token: str = "") -> str:
    names = rules.hosts(config)
    pg_password = secrets.token_hex(24)
    values = {
        "PANEL_DISPLAY_NAME": config["panel_name"],
        "PANEL_CONTAINER_NAME": config["container_name"],
        "PANEL_SHELL_USER": config["shell_user"],
        "PANEL_HOSTNAME": names["panel"],
        "MAIL_HOSTNAME": names["mail"],
        "PANEL_DOMAIN_PENDING": "0" if config["domain"] else "1",
        "DNS_PRIMARY_NS": names["primary_ns"],
        "DNS_SECONDARY_NS": names["secondary_ns"],
        "DNS_HOSTMASTER_EMAIL": names["hostmaster"],
        "SERVER_PUBLIC_IP": config["public_ip"],
        "PANEL_OWNER_EMAIL": config["admin_email"],
        "STUDIO_PG_USER": "studio",
        "STUDIO_PG_PASSWORD": pg_password,
        "STUDIO_PG_DATABASE": "studio_panel",
        "MYSQL_ADMIN_USER": "panel_admin",
        "MYSQL_ADMIN_PASSWORD": secrets.token_hex(24),
        "DATABASE_URL": f"postgres://studio:{pg_password}@127.0.0.1:5433/studio_panel",
        "SESSION_SECRET": secrets.token_hex(48),
    }
    if cloudflare_token:
        values["CLOUDFLARE_API_TOKEN"] = cloudflare_token
    return "".join(f"{key}={value}\n" for key, value in values.items())


def outcome(config: dict, https: bool) -> dict:
    """Bitiş ekranının adresleri. https değilse güvenli yol SSH tünelidir."""
    host = rules.hosts(config)["panel"]
    return {
        "https": https,
        "url": f"https://{host}" if https else f"http://{config['public_ip']}",
        "host": host if config["domain"] else "",
        "backups": f"{paths.DATA_DIR}/vhosts/studio-panel/ops/backups",
    }


# --- sırlar: yalnız bellekteki dosya sisteminde, yönetici hesabı açılınca silinir ---

def write_secrets(values: dict) -> None:
    paths.write_private(paths.SECRETS_FILE, json.dumps(values))


def read_secrets() -> dict:
    try:
        return json.loads(paths.SECRETS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def drop_secrets() -> None:
    paths.SECRETS_FILE.unlink(missing_ok=True)


HINTS = (
    (r"No space left on device|ENOSPC", "disk_full"),
    (r"toomanyrequests|rate limit|429 Too Many", "rate_limited"),
    (r"Could not get lock|dpkg frontend lock|is another process using it", "package_lock"),
    (r"Temporary failure in name resolution|Temporary failure resolving|Could not resolve host|no such host|EAI_AGAIN|bad address", "dns_broken"),
    (r"port is already allocated|address already in use", "ports_busy_now"),
    (r"Cannot allocate memory|out of memory|exit code: 137|Killed", "out_of_memory"),
    (r"Connection timed out|connection reset|TLS handshake timeout|ETIMEDOUT|network is unreachable|Failed to fetch", "network_failed"),
)


def classify(output: str) -> str:
    """Bilinen dış nedenler; kullanıcıya çözümüyle birlikte gösterilir."""
    for pattern, code in HINTS:
        if re.search(pattern, output, re.IGNORECASE):
            return code
    return ""


def last_error(lines: list) -> str:
    """Kullanıcıya gösterilecek satır: varsa son HATA/ERROR satırı."""
    marked = [line for line in lines if re.search(r"HATA|ERROR|error:|failed|E: ", line)]
    return (marked or [line for line in lines if line.strip()] or [""])[-1].strip()
