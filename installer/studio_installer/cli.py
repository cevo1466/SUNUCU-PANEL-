"""Terminal tarafı: web servisini açar veya aynı kurulumu soru-cevapla yapar."""
import argparse
import getpass
import os
import shutil
import socket
import subprocess
import sys
import time

from . import engine, facts, helper, paths, rules, state as store
from .report import text

COLORS = {"ok": "32", "warn": "33", "fail": "31", "unknown": "36"}
LOGO = r"""
   ____  _             _ _         ____                  _
  / ___|| |_ _   _  __| (_) ___   |  _ \ __ _ _ __   ___| |
  \___ \| __| | | |/ _` | |/ _ \  | |_) / _` | '_ \ / _ \ |
   ___) | |_| |_| | (_| | | (_) | |  __/ (_| | | | |  __/ |
  |____/ \__|\__,_|\__,_|_|\___/  |_|   \__,_|_| |_|\___|_|
"""


class Stop(Exception):
    """Kullanıcıya tek satırla anlatılan durma nedeni."""


def paint(value: str, color: str) -> str:
    return f"\033[{color}m{value}\033[0m" if sys.stdout.isatty() and "NO_COLOR" not in os.environ else value


def say(message: str = "") -> None:
    print(message, flush=True)


def main(argv: list) -> int:
    parser = argparse.ArgumentParser(prog="install.sh", add_help=False)
    parser.add_argument("command", nargs="?", default="web", choices=("web", "serve", "engine", "cli", "check", "resume", "unattended"))
    parser.add_argument("file", nargs="?")
    parser.add_argument("--attach", action="store_true")
    parser.add_argument("--port", type=int, default=paths.DEFAULT_PORT)
    options = parser.parse_args(argv)
    if not 1024 <= options.port <= 65535:
        parser.error("port 1024-65535 arasında olmalı")
    if options.command != "check" and os.geteuid() != 0 and not os.environ.get("STUDIO_INSTALLER_STATE"):
        say("HATA: root ile çalıştırın: sudo bash install.sh")
        return 1
    try:
        if options.command == "engine":
            return run_engine()
        if options.command == "serve":
            return helper.serve(options.port)
        if options.command == "check":
            return check()
        if options.command == "web":
            return web(options.port, options.attach)
        if options.command == "resume":
            return resume()
        return install(unattended_config(options.file) if options.command == "unattended" else ask_config())
    except Stop as err:
        say(f"HATA: {err}")
        return 1
    except (KeyboardInterrupt, EOFError):
        say("\nİptal edildi.")
        return 130


# --- motor ---

def run_engine() -> int:
    lock = store.Lock()
    if not lock.take():
        say("Başka bir kurulum sürüyor.")
        return 1
    state = store.load()
    if state.get("status") not in ("starting", "running"):
        return 1
    return 0 if engine.Engine(state).run() else 1


def follow() -> int:
    """Motoru terminalden izler. Ctrl+C yalnız izlemeyi bırakır, kurulumu durdurmaz."""
    seen, activity, started = {}, "", False
    while True:
        state = store.current()
        for number, step in enumerate(state["steps"], 1):
            if seen.get(step["id"]) == step["status"]:
                continue
            seen[step["id"]] = step["status"]
            title = f"[{number:>2}/{len(state['steps'])}] {text('step.' + step['id'])}"
            if step["status"] == "running":
                say(f"» {title}")
            elif step["status"] == "warning":
                say(paint(f"! {title}: {text('warning.' + step['warning'])}", "33"))
            elif step["status"] == "done" and started:
                say(paint(f"✓ {title}", "32"))
        if state.get("activity") and state["activity"] != activity:
            activity = state["activity"]
            say(f"    {activity}")
        started = True
        if state["status"] not in ("starting", "running"):
            break
        time.sleep(1)
    if state["status"] == "done":
        finished(state)
        return 0
    if state["status"] == "needs_password":
        return 3
    error = state.get("error") or {"code": "interrupted", "detail": "", "params": {}}
    say(paint(f"\n✗ {text('error.' + error['code'], **error.get('params', {}))}", "31"))
    if error["detail"]:
        say(f"  {error['detail']}")
    say(f"  {text('cli.log')}: {paths.LOG_FILE}")
    say(f"  {text('cli.resume')}: sudo bash {paths.ROOT}/install.sh --resume")
    return 1


def finished(state: dict) -> None:
    result, config = state["result"], state["config"]
    say(paint(f"\n✓ {text('cli.done')}", "32"))
    if result["https"]:
        say(f"  Panel: {result['url']}")
    else:
        say(f"  {text('cli.no_https')}")
        say(f"    {tunnel_command(80, paths.PANEL_TUNNEL_PORT)}")
        say(f"  {text('cli.open')}: http://127.0.0.1:{paths.PANEL_TUNNEL_PORT}/login")
        if config["domain"]:
            say(f"  {text('cli.ssl_later', host=result['host'], ip=config['public_ip'])}")
        else:
            say(f"  {text('cli.domain_later')}: sudo bash {paths.ROOT}/configure-domain.sh")
    say(f"  {text('field.admin_user')}: {config['admin_user']} <{config['admin_email']}>")


# --- terminalden kurulum ---

def ensure_new() -> None:
    found = facts.existing()
    state = store.current()
    if state.get("status") in ("starting", "running"):
        raise Stop(text("error.already_started"))
    if state.get("status") in ("failed", "interrupted", "needs_password"):
        raise Stop(f"{text('cli.half')}: sudo bash {paths.ROOT}/install.sh --resume")
    if found["env"] or found["data"]:
        raise Stop(text("error.already_installed"))


def requirements(config=None) -> dict:
    found = facts.collect()
    bad = [row for row in facts.checks(found, config) if row["status"] == "fail"]
    if bad:
        for row in bad:
            say(paint(f"✗ {text('check.' + row['id'])}: {row['value']} {text('check_note.' + row['code'], **row['params'])}", "31"))
        raise Stop(text("error.requirements"))
    return found


def ask(prompt: str, default: str = "") -> str:
    answer = input(f"{prompt} [{default}]: " if default else f"{prompt}: ").strip()
    return answer or default


def ask_field(config: dict, field: str, step: str, default=None) -> None:
    while True:
        config[field] = ask(text(f"field.{field}"), config[field] if default is None else default)
        cleaned = rules.normalize(config)
        code = rules.validate(cleaned, step).get(field)
        if not code:
            config[field] = cleaned[field]
            return
        say(paint(f"  {text('error.' + code)}", "31"))


def ask_yes(prompt: str, default: bool) -> bool:
    answer = ask(f"{prompt} (e/h)", "e" if default else "h").lower()
    return answer[:1] in ("e", "y")


def ask_config() -> dict:
    if not sys.stdin.isatty():
        raise Stop(text("cli.no_tty"))
    ensure_new()
    say(LOGO)
    found = requirements()
    config = dict(rules.DEFAULTS)
    config["public_ip"] = found["guess_ip"]
    for field in ("panel_name", "container_name", "shell_user"):
        ask_field(config, field, "server")
    while True:
        ask_field(config, "public_ip", "server")
        if config["public_ip"] in found["ips"]["v4"]:
            break
        say(paint(f"  {text('error.ip_not_local')}", "31"))
    if not found["swap_kib"]:
        config["swap"] = ask_yes(text("field.swap"), True)
    ask_field(config, "domain", "domain")
    if config["domain"]:
        say(f"  Panel: https://panel.{config['domain']}   {text('service.mail')}: mail.{config['domain']}")
        ask_field(config, "dns_primary_ns", "domain", f"ns1.{config['domain']}")
        ask_field(config, "dns_secondary_ns", "domain")
    ask_field(config, "admin_email", "admin", f"admin@{config['domain']}" if config["domain"] else "")
    ask_field(config, "admin_user", "admin")
    config["admin_password"] = ask_password(config)
    config["profile"] = "custom"
    config["apps"] = ask_yes(text("option.apps"), False)
    config["backups"] = ask_yes(text("option.backups"), True)
    config["security"] = ask_yes(text("option.security"), True)
    config["fail2ban"] = config["security"] and ask_yes(text("option.fail2ban"), True)
    say()
    for field in ("panel_name", "container_name", "shell_user", "public_ip", "domain", "admin_email", "admin_user"):
        say(f"  {text('field.' + field)}: {config[field] or '-'}")
    if not ask_yes(text("cli.confirm"), True):
        raise Stop(text("cli.cancelled"))
    return config


def ask_password(config: dict) -> str:
    while True:
        password = getpass.getpass(f"{text('field.admin_password')}: ")
        code = rules.password_error(password)
        if code:
            say(paint(f"  {text('error.' + code)}", "31"))
            continue
        if rules.password_strength(password, config["admin_user"]) == 0 and not ask_yes(text("cli.weak"), False):
            continue
        if password == getpass.getpass(f"{text('field.password_again')}: "):
            return password
        say(paint(f"  {text('error.password_mismatch')}", "31"))


def unattended_config(name) -> dict:
    """ANAHTAR=değer dosyası. Parola taşıdığı için başkasının okuyabildiği dosya kabul edilmez."""
    if not name:
        raise Stop("Kullanım: install.sh --unattended <dosya>")
    try:
        with open(name, encoding="utf-8") as handle:
            status = os.fstat(handle.fileno())
            if status.st_mode & 0o077 or status.st_uid not in (0, os.geteuid()):
                raise Stop(f"{name} yalnız root tarafından okunabilmeli: chown root {name}; chmod 600 {name}")
            lines = handle.read().splitlines()
    except OSError as err:
        raise Stop(f"{name} okunamadı: {err.strerror}") from None
    allowed = {*rules.DEFAULTS, *rules.SECRET_FIELDS, "allow_weak_password"}
    raw = {}
    for number, line in enumerate(lines, 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if not separator or key.strip() not in allowed:
            raise Stop(f"{name} satır {number}: bilinmeyen ayar '{key.strip()[:40]}'")
        raw[key.strip()] = value.strip()
    ensure_new()
    if "profile" not in raw:
        raw["profile"] = "custom"
    config = rules.normalize(raw)
    if not config["public_ip"]:
        config["public_ip"] = facts.guess_ip(facts.interface_ips())
    requirements(config)
    password = raw.get("admin_password", "")
    errors = rules.validate(config)
    if rules.password_error(password):
        errors["admin_password"] = rules.password_error(password)
    elif rules.password_strength(password, config["admin_user"]) == 0 and raw.get("allow_weak_password") != "true":
        errors["admin_password"] = "password_weak"
    if raw.get("cloudflare_token") and not helper.valid_token(raw["cloudflare_token"]):
        errors["cloudflare_token"] = "cloudflare_token"
    if errors:
        for field, code in errors.items():
            say(paint(f"✗ {field}: {text('error.' + code)}", "31"))
        raise Stop(text("error.invalid"))
    config["admin_password"] = password
    if raw.get("cloudflare_token") and config["dns_provider"] == "cloudflare":
        config["cloudflare_token"] = raw["cloudflare_token"]
    return config


def install(config: dict) -> int:
    values = {key: config.pop(key) for key in rules.SECRET_FIELDS if config.get(key)}
    engine.write_secrets(values)
    store.save(store.new("install", rules.normalize(config), facts.version()))
    helper.launch_engine()
    say(f"\n{text('cli.background')}\n")
    return follow()


def resume() -> int:
    state = store.current()
    status = state.get("status")
    if status in ("starting", "running"):
        return follow()
    if status == "done" or not state:
        raise Stop(text("cli.nothing"))
    waiting = {s["id"] for s in state["steps"] if s["status"] not in ("done", "warning")}
    if "admin" in waiting and not engine.read_secrets().get("admin_password"):
        if not sys.stdin.isatty():
            raise Stop(text("cli.no_tty"))
        engine.write_secrets({"admin_password": ask_password(state["config"])})
    state.update(status="starting", started_at=time.time(), error=None)
    store.save(state)
    helper.launch_engine()
    return follow()


def check() -> int:
    rows = facts.checks(facts.collect())
    say(f"Studio Panel {facts.version()} · {socket.gethostname()}\n")
    for row in rows:
        note = text("check_note." + row["code"], **row["params"]) if row["code"] else ""
        label = paint(f"{text('check_status.' + row['status']):<18}", COLORS[row["status"]])
        say(f"{label} {text('check.' + row['id']):<24} {row['value']}{'  ' if row['value'] and note else ''}{note}")
    bad = sum(row["status"] == "fail" for row in rows)
    say(f"\n{text('cli.check_bad', count=bad) if bad else text('cli.check_good')}")
    return 1 if bad else 0


# --- web kurulumu ---

def ssh_target():
    """Bağlanılan adres ve port; kopyalanabilir tünel komutu için."""
    parts = os.environ.get("SSH_CONNECTION", "").split()
    user = os.environ.get("SUDO_USER") or "root"
    if len(parts) == 4:
        return user, parts[2], parts[3]
    ports = {row["port"] for row in facts.listeners() or [] if row["process"] == "sshd"}
    ips = facts.interface_ips()["v4"]
    return user, ips[0] if ips else "SUNUCU_IP", str(min(ports)) if ports else "22"


def tunnel_command(remote: int, local: int, *more) -> str:
    user, host, port = ssh_target()
    forwards = [(local, remote), *more]
    return "ssh " + " ".join(f"-L {a}:127.0.0.1:{b}" for a, b in forwards) + (f" -p {port}" if port != "22" else "") + f" {user}@{host}"


def start_web(port: int) -> dict:
    """Çalışan servis varsa onu kullanır, yoksa açar; her çağrı yeni tek kullanımlık kod verir."""
    answer = helper.ask_control("code")
    if answer:
        return answer
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            raise Stop(f"127.0.0.1:{port} kullanımda. Başka port deneyin: bash install.sh --port 8490") from None
    command = [sys.executable, "-I", str(paths.INSTALLER / "run.py"), "serve", "--port", str(port)]
    if os.path.isdir("/run/systemd/system") and shutil.which("systemd-run"):
        done = subprocess.run(
            ["systemd-run", f"--unit={paths.WEB_UNIT}", "--collect", "--quiet", "--property=EnvironmentFile=-/etc/environment",
             "--property=PrivateTmp=yes", "--property=UMask=0077", "--property=RuntimeMaxSec=43200", *command],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
        if done.returncode:
            raise Stop(done.stdout.decode("utf-8", "replace").strip())
    else:
        paths.private_dir(paths.STATE_DIR)
        with open(paths.STATE_DIR / "web.log", "ab") as log:
            subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    for _ in range(50):
        answer = helper.ask_control("code")
        if answer:
            return answer
        time.sleep(0.2)
    raise Stop(f"Kurulum servisi açılmadı. Günlük: journalctl -u {paths.WEB_UNIT}")


def web(port: int, attach: bool) -> int:
    answer = start_web(port)
    if attach:
        return attached(answer)
    user_command = tunnel_command(answer["port"], answer["port"], (paths.PANEL_TUNNEL_PORT, 80))
    say(paint(LOGO, "36"))
    say(f"  {text('cli.version')}: {facts.version()}")
    say(f"  {text('cli.service')}: {paint(text('cli.service_ready', port=answer['port']), '32')}\n")
    say(f"  1. {text('cli.step_tunnel')}\n\n     {paint(user_command, '1')}\n")
    say(f"  2. {text('cli.step_browser')}\n\n     {paint(f'http://127.0.0.1:' + str(answer['port']), '1')}\n")
    say(f"  3. {text('cli.step_code')}\n\n     {paint(answer['code'], '1')}\n")
    say(f"  {text('cli.code_ttl', minutes=15)}")
    say(f"  {text('cli.terminal')}: sudo bash {paths.ROOT}/install.sh --cli\n")
    return 0


def attached(answer: dict) -> int:
    """Bilgisayardaki başlatıcı bu satırı okuyup tarayıcıyı açar; SSH tüneli bu süre açık kalır."""
    say(f"STUDIO-PANEL-READY port={answer['port']} code={answer['code']}")
    last = ""
    while helper.ask_control("status"):
        state = store.current()
        status = f"{state.get('status', '')}:{state.get('current') or ''}"
        if state.get("status") == "running" and status != last:
            say(f"» {text('step.' + state['current'])}")
        last = status
        time.sleep(2)
    say("STUDIO-PANEL-CLOSED")
    state = store.current()
    if state.get("status") == "done" and not state["result"].get("https"):
        # Panel henüz HTTPS sunmuyor: tünel açık kalmazsa yönetici parolası açık HTTP'den geçerdi.
        say(text("cli.keep_open", port=paths.PANEL_TUNNEL_PORT))
        while True:
            time.sleep(60)
    return 0

