#!/usr/bin/env python3
"""ops/scripts/waf-ctl.py status | install | ensure | remove | site | forget | log | trim

Sitelerin önündeki Nginx'e (proxy-server) ModSecurity ve OWASP CRS ekler. root.sh
ile root olarak çalışır; girdi ve çıktı JSON'dur.

  status            kurulu mu, hangi sürüm, sitelerin kipi ve istisnaları
  install           modülü derler (ilk seferde birkaç dakika) ve açık Nginx'e ekler
  ensure            kurulu olması gerekiyorsa ve konteyner yenilenmişse yeniden ekler
  remove            modülü ve ayarları Nginx'ten çıkarır; site ayarları saklanır
  site              {"domain", "mode": "off|monitor|block", "exceptions": [{"rule", "path"}]}
  site-undo <alan>  sitenin bir önceki ayarına döner
  forget <alan>     silinen alan adının ayarını kaldırır
  log <satır>       son güvenlik olayları (ham JSON satırları)
  trim              büyüyen olay günlüğünü sınırlar

SİTELER WAF YÜZÜNDEN KAPANMAZ: modül ve ayarlar konteynerin kendi diskindedir.
Site ayarları onları "include ...conf*" ile, yani varsa okur. Konteyner yenilenirse
siteler WAF'sız açılır, `ensure` modülü geri ekler. Her değişiklik önce `nginx -t`
ile denenir; olmazsa eski hâl geri konur.
"""
import hashlib
import json
import re
import sys
import tempfile
import time
from pathlib import Path

from ctl_lib import Failure, Lock, main, need_domain, read_json, run, write

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent / "waf"
STATE = Path("/var/lib/panel-state/waf")
ENABLED = STATE / "enabled"
JOB = STATE / "job.json"
SITES = STATE / "sites"
PROXY = "proxy-server"
INSIDE = "/etc/nginx/waf"
LOG = "/var/log/nginx/waf.audit"
LOG_MAX = 20 * 1024 * 1024
LOCK = Lock(STATE / ".lock", "WAF üzerinde başka bir işlem sürüyor; bitmesini bekleyin.")
MODES = {"off": None, "monitor": "DetectionOnly", "block": "On"}
# Yalnız saldırı kuralları kapatılabilir; sonucu uygulayan 949/959/980 kuralları değil.
RULE = re.compile(r"^9(?:1[1-3]|2[0-2]|3[0-4]|4[1-4]|5[0-6])\d{3}$")
SITE_PATH = re.compile(r"^/[A-Za-z0-9._~/-]{0,200}$")
MAX_EXCEPTIONS = 50


def inside(*args, **kwargs):
    return run("docker", "exec", PROXY, *args, **kwargs)


def reload_nginx() -> None:
    inside("nginx", "-t")
    run(str(HERE / "nginx-reload.sh"))


# --- site ayarı ---

def site_text(mode: str, exceptions: list) -> str:
    """Nginx'in okuyacağı ayar. İlk satır, panelin geri okuduğu özettir."""
    head = "# " + json.dumps({"mode": mode, "exceptions": exceptions}, ensure_ascii=True, separators=(",", ":"))
    rules = [f"SecRuleEngine {MODES[mode]}"]
    for index, item in enumerate(exceptions):
        if item["path"]:
            rules.append(f'SecRule REQUEST_FILENAME "@beginsWith {item["path"]}" "id:{1000 + index},phase:1,pass,nolog,t:none,t:normalizePath,ctl:ruleRemoveById={item["rule"]}"')
        else:
            rules.append(f"SecRuleRemoveById {item['rule']}")
    return head + "\nmodsecurity on;\nmodsecurity_rules '\n" + "\n".join(rules) + "\n';\n"


def parse_site(text: str) -> dict:
    return json.loads(text.splitlines()[0][2:])


def saved_sites() -> dict:
    found = {}
    for path in sorted(SITES.glob("*.conf")):
        try:
            found[path.name[:-len(".conf")]] = {**parse_site(path.read_text()), "undo": path.with_suffix(".prev").exists()}
        except (OSError, ValueError, IndexError):
            continue
    return found


def clean_exceptions(value) -> list:
    if not isinstance(value, list) or len(value) > MAX_EXCEPTIONS:
        raise Failure(f"En çok {MAX_EXCEPTIONS} istisna eklenebilir.")
    out = []
    for item in value:
        rule, path = str(item.get("rule", "")), str(item.get("path") or "")
        if not RULE.match(rule):
            raise Failure(f"Kural numarası geçersiz: {rule[:20]}")
        if path and (not SITE_PATH.match(path) or ".." in path):
            raise Failure("Yol / ile başlamalı; harf, rakam ve . _ ~ - / içerebilir.")
        row = {"rule": rule, "path": "" if path == "/" else path}
        if row not in out:
            out.append(row)
    return out


def push_site(domain: str) -> None:
    """Sitenin ayarını konteynere yazar veya oradan kaldırır; Nginx'i yüklemez."""
    path = SITES / f"{domain}.conf"
    text = path.read_text() if path.exists() else ""
    if text and parse_site(text)["mode"] != "off":
        run("docker", "exec", "-i", PROXY, "sh", "-c", 'cat > "$1"', "sh", f"{INSIDE}/sites/{domain}.conf", stdin=text)
    else:
        inside("rm", "-f", f"{INSIDE}/sites/{domain}.conf")


def connect_vhost(vhost: Path, domain: str):
    """Bu sürümden önce yayınlanmış siteye WAF satırını ekler; değiştirdiyse eski metni döner."""
    text = vhost.read_text()
    line = f"include {INSIDE}/sites/{domain}.conf*;"
    if line in text:
        return None
    new = re.sub(rf"^( *)(access_log /var/log/nginx/{re.escape(domain)}\.access\.log;)$", rf"\1{line}\n\1\2", text, flags=re.M)
    if new == text:
        raise Failure("Sitenin Nginx ayarında WAF'ın bağlanacağı yer bulunamadı; yayın ayarını panelden yeniden uygulayın.")
    # Dosya yerinde yazılır: aynı düğüm Nginx konteynerinde de açıktır.
    vhost.write_text(new)
    return text


def set_site(domain: str, text) -> None:
    """text None ise ayar silinir. Nginx kabul etmezse eski ayar geri gelir."""
    path = SITES / f"{domain}.conf"
    old = path.read_text() if path.exists() else None
    if text == old:
        return

    def put(content) -> None:
        if content is None:
            path.unlink(missing_ok=True)
        else:
            write(path, content)

    put(text)
    vhost, before = Path("/etc/nginx/conf.d", f"{domain}.conf"), None
    try:
        if installed_id():
            if text and vhost.exists():
                before = connect_vhost(vhost, domain)
            push_site(domain)
            reload_nginx()
    except Failure:
        put(old)
        push_site(domain)
        if before is not None:
            vhost.write_text(before)
        raise
    previous = path.with_suffix(".prev")
    if text is None:
        previous.unlink(missing_ok=True)
    else:
        write(previous, old or site_text("off", []))


# --- modül ---

def nginx_version() -> str:
    found = re.search(r"nginx/(\d+\.\d+\.\d+)", inside("nginx", "-v").stderr)
    if not found:
        raise Failure("Nginx sürümü okunamadı.")
    return found[1]


def wanted_id(version: str) -> str:
    digest = hashlib.sha256()
    for name in ("Dockerfile", "main.conf", "http.conf"):
        digest.update((SOURCE / name).read_bytes())
    return f"{version}-{digest.hexdigest()[:12]}"


def installed_id() -> str:
    """Çalışan Nginx'teki modülün kimliği; yoksa boş."""
    return inside("cat", f"{INSIDE}/id", check=False).stdout.strip()


def build(identity: str) -> str:
    image = f"panel-waf:{identity}"
    if run("docker", "image", "inspect", image, check=False).returncode != 0:
        base = run("docker", "inspect", "-f", "{{.Config.Image}}", PROXY).stdout.strip()
        run("docker", "build", "-q", "--build-arg", f"NGINX_IMAGE={base}", "-t", image, str(SOURCE), timeout=1500)
        # Derleme araçları yaklaşık 500 MB tutar ve bir daha gerekmez.
        run("docker", "builder", "prune", "-af", check=False, timeout=120)
    return image


MARK = "# studio-panel-waf"
ADD_LINES = (f"sed -i -e '/{MARK}$/d' /etc/nginx/nginx.conf && sed -i -e '1i load_module {INSIDE}/ngx_http_modsecurity_module.so; {MARK}' "
             f"-e 's|^http {{|&\\n    include {INSIDE}/http.conf; {MARK}|' /etc/nginx/nginx.conf")
DROP_LINES = f"sed -i '/{MARK}$/d' /etc/nginx/nginx.conf"


def install(identity: str) -> None:
    image = build(identity)
    holder = run("docker", "create", image, "-").stdout.strip()
    try:
        with tempfile.TemporaryDirectory() as temp:
            run("docker", "cp", f"{holder}:/waf", f"{temp}/waf.new")
            folder = Path(temp, "waf.new")
            (folder / "sites").mkdir()
            for path in SITES.glob("*.conf"):
                text = path.read_text()
                if parse_site(text)["mode"] != "off":
                    (folder / "sites" / path.name).write_text(text)
            (folder / "id").write_text(identity + "\n")
            inside("rm", "-rf", f"{INSIDE}.new", f"{INSIDE}.old")
            run("docker", "cp", str(folder), f"{PROXY}:/etc/nginx/")
    finally:
        run("docker", "rm", holder, check=False)
    had = bool(installed_id())
    inside("sh", "-c", f"[ ! -e {INSIDE} ] || mv {INSIDE} {INSIDE}.old; mv {INSIDE}.new {INSIDE}; touch {LOG}; chmod 600 {LOG}; {ADD_LINES}")
    try:
        reload_nginx()
    except Failure:
        inside("sh", "-c", f"mv {INSIDE} {INSIDE}.new; {f'mv {INSIDE}.old {INSIDE}' if had else DROP_LINES}")
        inside("rm", "-rf", f"{INSIDE}.new")
        raise
    inside("rm", "-rf", f"{INSIDE}.old")
    # Bir önceki sürümün imajı artık kullanılmıyor.
    for tag in run("docker", "images", "--format", "{{.Repository}}:{{.Tag}}", "panel-waf", check=False).stdout.split():
        if tag != image:
            run("docker", "rmi", tag, check=False)


def job(state: str, error: str = "") -> None:
    write(JOB, json.dumps({"state": state, "error": error, "at": time.time()}))


def install_job() -> None:
    job("running")
    try:
        install(wanted_id(nginx_version()))
    except BaseException as error:
        job("failed", str(error) if isinstance(error, Failure) else "Beklenmeyen hata; panel günlüğüne bakın.")
        raise
    ENABLED.touch()
    job("done")


# --- komutlar ---

def status(_) -> dict:
    identity = installed_id()
    last = read_json(JOB, None)
    if last and last["state"] == "running" and not LOCK.held():
        last = {**last, "state": "failed", "error": "Kurulum yarıda kesildi."}
    crs = inside("sed", "-n", "s/^# OWASP CRS ver\\.//p", f"{INSIDE}/crs/crs-setup.conf", check=False).stdout.strip() if identity else ""
    return {"enabled": ENABLED.exists(), "installed": bool(identity), "crs": crs, "job": last, "sites": saved_sites(),
            "outdated": bool(identity) and identity != wanted_id(nginx_version())}


def ensure(_) -> dict:
    if ENABLED.exists() and installed_id() != wanted_id(nginx_version()):
        install_job()
        return {"changed": True}
    return {"changed": False}


def remove(_) -> dict:
    inside("sh", "-c", f"cp /etc/nginx/nginx.conf /etc/nginx/nginx.conf.waf-yedek; {DROP_LINES}; [ ! -e {INSIDE} ] || mv {INSIDE} {INSIDE}.old")
    try:
        reload_nginx()
    except Failure:
        inside("sh", "-c", f"cp /etc/nginx/nginx.conf.waf-yedek /etc/nginx/nginx.conf; [ ! -e {INSIDE}.old ] || mv {INSIDE}.old {INSIDE}")
        raise
    inside("rm", "-rf", f"{INSIDE}.old", "/etc/nginx/nginx.conf.waf-yedek")
    ENABLED.unlink(missing_ok=True)
    JOB.unlink(missing_ok=True)
    return {"ok": True}


def site(_) -> dict:
    data = json.loads(sys.stdin.read(200_000))
    domain, mode = need_domain(data.get("domain")), data.get("mode")
    if mode not in MODES:
        raise Failure("Kip off, monitor veya block olmalı.")
    if not Path("/etc/nginx/conf.d", f"{domain}.conf").exists():
        raise Failure("Bu alan adı yayında değil.")
    set_site(domain, site_text(mode, clean_exceptions(data.get("exceptions", []))))
    return {"ok": True}


def site_undo(args) -> dict:
    domain = need_domain(args[0] if args else "")
    previous = SITES / f"{domain}.prev"
    if not previous.exists():
        raise Failure("Dönülecek önceki ayar yok.")
    set_site(domain, previous.read_text())
    return {"ok": True}


def forget(args) -> dict:
    set_site(need_domain(args[0] if args else ""), None)
    return {"ok": True}


def log(args) -> None:
    count = max(1, min(int(args[0]) if args and args[0].isdigit() else 200, 2000))
    sys.stdout.write(inside("tail", "-n", str(count), LOG, check=False).stdout)


def trim(_) -> dict:
    # ModSecurity dosyayı açık tutar: taşınmaz, kopyalanıp boşaltılır.
    inside("sh", "-c", f'[ ! -f {LOG} ] || [ "$(stat -c %s {LOG})" -le {LOG_MAX} ] || {{ cp -p {LOG} {LOG}.1; : > {LOG}; }}', check=False)
    return {"ok": True}


READ_ONLY = {"status": status, "log": log}
CHANGES = {"install": lambda _: install_job(), "ensure": ensure, "remove": remove, "site": site,
           "site-undo": site_undo, "forget": forget, "trim": trim}


if __name__ == "__main__":
    sys.exit(main(__doc__, READ_ONLY, CHANGES, LOCK))
