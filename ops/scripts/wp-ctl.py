#!/usr/bin/env python3
"""ops/scripts/wp-ctl.py find|run|copy|dump|load|offline|online|offline-sync|test-open|test-close <alan adı> ...

WordPress komutlarını (WP-CLI) sitenin kendi kullanıcısı ve PHP sürümüyle çalıştırır.
Sitenin kodu hiçbir zaman root veya panel yetkisiyle çalışmaz.

  find <alan>            sitenin klasöründeki WordPress kurulumları
  run <alan>             stdin: {"path", "args": [...], "stdin", "timeout", "network"}
  copy <alan>            stdin: {"path", "to", "to_path", "only": ["wp-content/themes"], "clean", "stage"}  dosyaları başka siteye verir
                         clean yalnız boş sitede çalışır; stage verilirse dosyalar yayına girmeden kenarda bekler
  swap <alan>            stdin: {"path", "id", "items"}  kenarda bekleyenleri yeniden adlandırarak yayına alır
  guard <alan>           stdin: {"path"}  kopyaya e-posta ve ödeme engelini koyar
  sweep <alan>           stdin: {"path"}  süresi dolan giriş dosyalarını siler
  dump <alan>            stdin: {"path", "tables": [...]|null, "file"}   veritabanını sitenin kendi bilgisiyle yedekler
  load <alan>            stdin: {"path", "file"}
  keep <alan>            stdin: {"path", "id", "items": [...]}  güncellenecek klasörleri saklar
  restore <alan>         stdin: {"path", "id"}                  saklananı geri koyar
  forget <alan>          stdin: {"id"}
  offline|online <alan>  sitenin dışarı bağlantısını ve posta göndermesini kapatır/açar
  offline-sync           kapalı siteleri açılışta yeniden uygular
  test-open <alan>       stdin: {"path", "id"}  sitenin dosyalarını yayında olmayan bir deneme kopyasına alır
  test-serve <kopya>     kopyayı yalnız 127.0.0.1'de açar, adresini döner
  test-close <kopya>
  shots <kopya>          stdin: {"url", "pages", "stage"}  sayfaların görüntüsünü alır (tarayıcı kuruluysa)
  browser-status|browser-install|browser-remove

Deneme kopyasının adı "test:<iş numarası>"dır: kendi kullanıcısı vardır, canlı siteye erişemez, dışarı bağlanamaz.
"""
import base64
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

from ctl_lib import DOMAIN, Failure, Lock, close_submit, main, need_domain, read_json, run, write

STATE = Path("/var/lib/panel-state")
SITES = Path("/var/www/vhosts")
REGISTRY = STATE / "site-users"
KEPT = STATE / "wordpress"
TESTS = STATE / "wordpress-test"
TEST_UIDS = range(19_000, 19_049)
BROWSER_UID = 19_049  # Yalnız deneme kopyalarının portlarına bağlanabilir.
BROWSER = "chromedp/headless-shell@sha256:4e0b5aa7371da0f37d5aec4287254ee074753ad220a25206332a11459ae2e0b0"
OFFLINE = STATE / "site-offline"
WP = "/usr/local/share/wp-cli.phar"
LOCK = Lock(STATE / "wordpress" / ".lock", "WordPress ayarı şu an değişiyor; yeniden deneyin.")
# Bu grup yalnız bizim başlattığımız güncelleme komutundadır; sitenin kendi kodu gruba giremez.
NET_GID = 19_900
CHAIN = "SP-OFFLINE"
MAX_OUTPUT = 20 * 1024 * 1024
JOB = re.compile(r"^[0-9a-f]{16,32}$")
TABLE = re.compile(r"^[A-Za-z0-9_$-]{1,64}$")
# Bağlantı bilgisi değiştiren, kabuk açan veya başka dosya çalıştıran seçenekler yalnız panelden gelen sabit komutlarda kullanılır.
ALLOWED = {"core", "plugin", "theme", "option", "user", "db", "search-replace", "maintenance-mode", "cache", "cron", "rewrite", "config", "eval-file", "language", "transient", "post", "comment"}


def test_dir(name: str) -> Path:
    if not JOB.match(name[5:]):
        raise Failure("Geçersiz deneme kopyası.")
    return TESTS / name[5:]


class Site:
    def __init__(self, domain, path: str = "public"):
        if isinstance(domain, str) and domain.startswith("test:"):
            info = read_json(test_dir(domain) / "kopya.json", None)
            if not info:
                raise Failure("Deneme kopyası bulunamadı.")
            self.domain, self.uid, self.php, self.root = domain, info["uid"], info["php"], test_dir(domain) / "site"
            self.temp, self.folder = test_dir(domain) / "tmp", self.inside(path)
            return
        self.domain = need_domain(domain)
        self.root = SITES / self.domain
        try:
            self.uid = int((REGISTRY / self.domain).read_text())
        except (OSError, ValueError):
            raise Failure("Bu site kendi kullanıcısıyla çalışmıyor. Önce PHP sürümünü kaydedip siteyi izole edin.") from None
        if self.uid <= 20_000 or not self.root.is_dir() or self.root.is_symlink():
            raise Failure("Site klasörü bulunamadı.")
        self.folder = self.inside(path)
        try:
            version = re.search(r"^version=(8[3-5])$", (STATE / "site-php" / self.domain).read_text(), re.M)
        except OSError:
            version = None
        self.php = f"/usr/bin/php{version[1] if version else '84'}"
        self.temp = STATE / "site-tmp" / str(self.uid)

    def inside(self, path) -> Path:
        """Yol yalnız metin olarak denetlenir; bağların ötesine geçmeyi sitenin kendi yetkisi engeller."""
        if not isinstance(path, str) or len(path) > 500 or path.startswith("/") or any(part in ("..", "") for part in path.split("/")) or "\0" in path or path.split("/")[0] == "mail":
            raise Failure("Geçersiz klasör.")
        return self.root / path

    def command(self, *args, network: bool = False) -> list:
        groups = ["--groups", str(NET_GID)] if network else ["--clear-groups"]
        return ["setpriv", f"--reuid={self.uid}", f"--regid={self.uid}", *groups, "--no-new-privs", "--inh-caps=-all", "--bounding-set=-all",
                "env", "-i", "PATH=/usr/bin:/bin", f"HOME={self.temp}", f"TMPDIR={self.temp}", "LANG=C.UTF-8", "WP_CLI_DISABLE_AUTO_CHECK_UPDATE=1", f"WP_CLI_CACHE_DIR={self.temp}/wp-cli",
                *[f"{name}={os.environ[name]}" for name in ("HTTPS_PROXY", "NO_PROXY") if network and os.environ.get(name)], *map(str, args)]


def limits() -> None:
    import resource
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (3 << 30, 3 << 30))


def execute(command: list, cwd: Path, stdin=None, timeout=300, stdout=subprocess.PIPE) -> tuple:
    """Süre dolunca komutun açtığı bütün süreçler birlikte kapanır."""
    child = subprocess.Popen(["nice", "-n", "5", *command], cwd="/", stdin=subprocess.PIPE if stdin is not None else subprocess.DEVNULL, stdout=stdout, stderr=subprocess.PIPE, start_new_session=True, preexec_fn=limits)
    try:
        out, err = child.communicate(stdin.encode() if isinstance(stdin, str) else stdin, timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.communicate()
        raise Failure(f"Komut {timeout} saniyede bitmedi ve durduruldu.") from None
    return child.returncode, (out or b"")[:MAX_OUTPUT].decode("utf-8", "replace"), err[-20_000:].decode("utf-8", "replace")


def request() -> dict:
    data = json.loads(sys.stdin.read(5_000_000))
    if not isinstance(data, dict):
        raise Failure("Geçersiz istek.")
    return data


def find(args) -> dict:
    site = Site(args[0] if args else "")
    code = r'''
$out = [];
$walk = function ($dir, $depth) use (&$walk, &$out, $argv) {
  if (count($out) >= 50) return;
  foreach (@scandir($dir) ?: [] as $name) {
    if ($name === '.' || $name === '..' || in_array($name, ['node_modules', 'mail', '.git', 'cache'])) continue;
    $path = "$dir/$name";
    if (is_link($path) || !is_dir($path)) continue;
    if ($name === 'wp-includes' && is_file("$path/version.php")) {
      preg_match('/\$wp_version\s*=\s*\'([^\']+)\'/', (string) file_get_contents("$path/version.php", false, null, 0, 20000), $m);
      $config = is_file("$dir/wp-config.php") ? "$dir/wp-config.php" : (is_file(dirname($dir) . '/wp-config.php') && !is_file(dirname($dir) . '/wp-settings.php') ? dirname($dir) . '/wp-config.php' : null);
      $text = $config ? (string) file_get_contents($config, false, null, 0, 200000) : '';
      $out[] = ['path' => substr($dir, strlen($argv[1]) + 1), 'version' => $m[1] ?? null, 'configured' => $config !== null,
        'multisite' => (bool) preg_match('/define\(\s*[\'"]MULTISITE[\'"]\s*,\s*true/i', $text), 'composer' => is_file(dirname($dir, 2) . '/composer.json') && is_dir(dirname($dir) . '/app')];
    } elseif ($depth < 5 && !in_array($name, ['wp-content', 'wp-admin', 'wp-includes', 'vendor'])) $walk($path, $depth + 1);
  }
};
$walk($argv[1], 0);
echo json_encode($out);
'''
    status, out, err = execute(site.command(site.php, "-d", "display_errors=0", "--", site.root), site.root, stdin="<?php" + code, timeout=60)
    if status != 0:
        raise Failure(f"Klasör taranamadı: {err.strip()[-300:]}")
    return {"sites": json.loads(out or "[]")}


def wp(site: Site, args: list, stdin=None, timeout=300, network=False) -> tuple:
    # Panelin komutu site adına posta göndermez. Ayrıca yetki yükseltemeyen süreçte Postfix kuyruğa yazamaz ve
    # WordPress'in "sitede kritik hata" iletisi komutu dakikalarca bekletir.
    return execute(site.command(site.php, "-d", "sendmail_path=/bin/true", "-d", "memory_limit=768M", "-d", "display_errors=stderr", "-d", "error_reporting=E_ERROR|E_PARSE", "-d", "phar.readonly=1", WP, f"--path={site.folder}", "--no-color", *args, network=network), site.folder, stdin=stdin, timeout=timeout)


def run_wp(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    words = data.get("args")
    if not isinstance(words, list) or not words or not all(isinstance(word, str) and "\0" not in word and len(word) < 20_000 for word in words) or words[0] not in ALLOWED:
        raise Failure("Geçersiz komut.")
    if words[0] == "eval-file":
        # Yalnız imajdaki betiklerimiz; içerik stdin'den gider, çünkü site panel klasörünü okuyamaz.
        name = words[1] if len(words) > 1 else ""
        if not re.match(r"^[a-z-]+$", name):
            raise Failure("Geçersiz betik.")
        script = (Path(__file__).resolve().parent / "wp" / f"{name}.php").read_text()
        if data.get("data") is not None:
            packed = base64.b64encode(json.dumps(data["data"]).encode()).decode()
            script = f"<?php\n$data = json_decode(base64_decode('{packed}'), true);\n{script}"
        code, out, err = wp(site, ["eval-file", "-", *words[2:]], stdin=script, timeout=int(data.get("timeout") or 120), network=bool(data.get("network")))
    else:
        code, out, err = wp(site, words, stdin=data.get("stdin"), timeout=min(int(data.get("timeout") or 300), 3000), network=bool(data.get("network")))
    return {"code": code, "stdout": out, "stderr": err}


def pipe(left: list, right: list, timeout=1800) -> None:
    """Okuyan ve yazan ayrı kullanıcılardır: iki site de ötekinin dosyasına kendi başına erişemez."""
    source = subprocess.Popen(left, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True, cwd="/")
    target = subprocess.Popen(right, stdin=source.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True, cwd="/")
    source.stdout.close()
    try:
        _, error = target.communicate(timeout=timeout)
        source.wait(timeout=60)
    except subprocess.TimeoutExpired:
        for child in (source, target):
            os.killpg(child.pid, signal.SIGKILL)
        raise Failure("Dosya kopyalama zamanında bitmedi.") from None
    if target.returncode or source.returncode:
        raise Failure("Dosyalar kopyalanamadı: " + (error or source.stderr.read()).decode("utf-8", "replace").strip()[-300:])


SKIP = ["wp-content/cache", "wp-content/upgrade", "wp-content/uploads/cache", "wp-content/updraft", "wp-content/ai1wm-backups", "wp-content/debug.log", ".maintenance", "wp-content/upgrade-temp-backup"]


def existing(site: Site, items: list, base=None) -> list:
    """Yolların hangileri var? Sitenin kendi yetkisiyle bakılır."""
    _, out, _ = execute(site.command("sh", "-c", 'cd "$0" && for item; do { [ -e "$item" ] || [ -L "$item" ]; } && printf "%s\\n" "$item"; done; true', base or site.folder, *items), site.root)
    return [item for item in out.splitlines() if item in items]


def staged(site: Site, value) -> Path:
    if not isinstance(value, str) or not JOB.match(value):
        raise Failure("Geçersiz iş numarası.")
    return site.folder / f".sp-yeni-{value[:16]}"


def config_beside(source: Site, target: Site) -> None:
    """wp-config.php bir üst klasörde duruyorsa kopyanın kendi klasörüne konur."""
    if source.folder != source.root and not existing(source, ["wp-config.php"]):
        pipe(source.command("tar", "-C", source.folder.parent, "-cf", "-", "--", "wp-config.php"), target.command("tar", "-C", target.folder, "-xf", "-", "--no-same-owner"))


# Yeni açılan sitede panelin koyduğu dosyalar; bunların dışında bir şey varsa site boş sayılmaz.
STARTER = {"index.html", ".well-known", "favicon.ico", "robots.txt"}


def copy(args) -> dict:
    data = request()
    source, target = Site(args[0] if args else "", data.get("path", "public")), Site(data.get("to"), data.get("to_path", "public"))
    only = data.get("only") or ["."]
    for item in only:
        if item != ".":
            source.inside(item)
    folder = staged(target, data["stage"]) if data.get("stage") else target.folder
    if data.get("clean"):
        _, names, _ = execute(target.command("find", target.folder, "-mindepth", "1", "-maxdepth", "1", "-printf", "%f\\n"), target.root)
        extra = sorted(set(names.splitlines()) - STARTER)
        if extra:
            raise Failure(f"Hedef site boş değil ({', '.join(extra[:5])}). Kopya yalnız boş bir siteye kurulur; içindekiler silinmedi.")
        execute(target.command("rm", "-f", "--", target.folder / "index.html"), target.root)
    if data.get("stage"):
        execute(target.command("rm", "-rf", "--", folder), target.root)
    present = only if only == ["."] else existing(source, only)
    execute(target.command("mkdir", "-p", folder), target.root)
    if present:
        excludes = [f"--exclude=./{item}" for item in [*SKIP, *(data.get("skip") or [])]]
        pipe(source.command("tar", "-C", source.folder, "-cf", "-", *excludes, "--exclude=./.sp-*", "--", *[item if item == "." else f"./{item}" for item in present]),
             target.command("tar", "-C", folder, "-xf", "-", "--no-same-owner"))
    if only == ["."]:
        config_beside(source, target)
    return {"items": present}


SWAP = r'''<?php
[, $root, $new, $old, $list] = $argv;
$items = json_decode($list, true); $done = [];
chdir($root);
// WordPress bu dosyayı görünce ziyaretçiye kısa bakım sayfası gösterir; 10 dakikadan eskisini yok sayar.
$ours = !file_exists('.maintenance') && file_put_contents('.maintenance', '<?php $upgrading = ' . time() . ';');
$move = function ($from, $to) { if (!is_dir(dirname($to))) mkdir(dirname($to), 0755, true); return rename($from, $to); };
$fail = null;
foreach ($items as $item) {
  $had = file_exists($item) || is_link($item);
  if ($had && !$move($item, "$old/$item")) { $fail = $item; break; }
  if (file_exists("$new/$item") && !$move("$new/$item", $item)) { if ($had) rename("$old/$item", $item); $fail = $item; break; }
  $done[] = [$item, $had];
}
if ($fail !== null) foreach (array_reverse($done) as [$item, $had]) { if (file_exists($item)) $move($item, "$new/$item"); if ($had) rename("$old/$item", $item); }
if ($ours) unlink('.maintenance');
if ($fail !== null) { fwrite(STDERR, "$fail taşınamadı"); exit(1); }
'''


def exchange(site: Site, new: Path, value: str, items: list) -> None:
    """Yer değiştirme aynı diskte yeniden adlandırmadır; biri olmazsa hepsi eski yerine döner."""
    for item in items:
        site.inside(item)
    old = site.folder / f".sp-eski-{value[:16]}"
    execute(site.command("rm", "-rf", "--", old), site.root)
    code, _, err = execute(site.command(site.php, "-d", "display_errors=stderr", "--", site.folder, new, old, json.dumps(items)), site.root, stdin=SWAP, timeout=600)
    if code:
        raise Failure(f"Dosyalar yer değiştiremedi, eskiler yerinde: {err.strip()[-200:]}")
    execute(site.command("rm", "-rf", "--", old, new), site.root)
    time.sleep(2.5)  # PHP derlenmiş kodu 2 saniyede bir tazeler; sonraki denetim eski kodu ölçmesin.


def swap(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    new = staged(site, data.get("id"))
    if not existing(site, [new.name]):
        raise Failure("Yayına alınacak dosyalar bulunamadı.")
    exchange(site, new, data["id"], data.get("items") or [])
    return {"ok": True}


def guard(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    text = (Path(__file__).resolve().parent / "wp" / "offline.php").read_text()
    code, _, err = execute(site.command("sh", "-c", 'mkdir -p "$0" && cat > "$0/sp-offline.php"', site.folder / "wp-content/mu-plugins"), site.root, stdin=text)
    if code:
        raise Failure(f"Kopya koruması yazılamadı: {err.strip()[-200:]}")
    return {"ok": True}


def sweep(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    execute(site.command("find", site.folder, "-maxdepth", "1", "-type", "f", "-name", "sp-giris-*.php", "-mmin", "+1", "-delete"), site.root)
    return {"ok": True}


def database(site: Site) -> dict:
    code, out, err = wp(site, ["eval-file", "-", "--skip-wordpress"], stdin=(Path(__file__).resolve().parent / "wp" / "db.php").read_text(), timeout=60)
    try:
        found = json.loads(out)
        return {key: str(found[key]) for key in ("name", "user", "password", "host", "prefix")}
    except (ValueError, KeyError, TypeError):
        raise Failure(f"wp-config.php okunamadı: {err.strip()[-300:] or 'veritabanı bilgisi yok'}") from None


def client(site: Site, conf: dict, tool: str, *args) -> list:
    """Sitenin kendi veritabanı hesabıyla bağlanır; parola komut satırında görünmez."""
    if any(re.search(r"[\r\n\0]", value) for value in conf.values()):
        raise Failure("wp-config.php içindeki veritabanı bilgisi geçersiz.")
    host, _, rest = conf["host"].partition(":")
    lines = ["[client]", f"user={json.dumps(conf['user'], ensure_ascii=False)}", "password=" + json.dumps(conf["password"], ensure_ascii=False)]
    lines += [f"socket={rest}"] if rest.startswith("/") else [f"host={host if host != 'localhost' else '127.0.0.1'}", *([f"port={rest}"] if rest.isdigit() else [])]
    path = site.temp / "wp-ctl.cnf"
    path.unlink(missing_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as handle:
        os.fchown(handle.fileno(), site.uid, site.uid)
        handle.write("\n".join(lines) + "\n")
    return site.command(tool, f"--defaults-file={path}", *args)


def job_file(domain: str, name) -> Path:
    if not isinstance(name, str) or not re.match(r"^[0-9a-f]{16,32}(-[a-z]{1,20})?\.sql$", name):
        raise Failure("Geçersiz yedek adı.")
    folder = KEPT / domain.replace(":", "-")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    return folder / name


def dump(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    conf, target = database(site), job_file(site.domain, data.get("file"))
    tables = data.get("tables")
    if tables is None:
        code, out, err = execute(client(site, conf, "mariadb", "-N", "-B", conf["name"], "-e", f"SHOW TABLES LIKE '{re.sub('([%_])', r'\\\1', conf['prefix'])}%'"), site.folder)
        if code:
            raise Failure(f"Veritabanına bağlanılamadı: {err.strip()[-200:]}")
        tables = out.split()
    if not tables or any(not TABLE.match(table) for table in tables):
        raise Failure("Yedeklenecek tablo yok.")
    with open(target, "wb") as handle:
        os.fchmod(handle.fileno(), 0o600)
        code, _, err = execute(client(site, conf, "mariadb-dump", "--single-transaction", "--quick", "--skip-lock-tables", "--no-tablespaces", "--default-character-set=utf8mb4", "--skip-triggers", conf["name"], *tables), site.folder, timeout=1800, stdout=handle)
    if code:
        target.unlink()
        raise Failure(f"Veritabanı yedeklenemedi: {err.strip()[-300:]}")
    return {"file": target.name, "bytes": target.stat().st_size, "tables": tables, "prefix": conf["prefix"]}


def load(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    source = job_file(need_domain(data.get("from")) if data.get("from") else site.domain, data.get("file"))
    if not source.is_file():
        raise Failure("Veritabanı yedeği bulunamadı.")
    # Yedek hedef sitenin kendi hesabıyla yüklenir: içine başka veritabanı komutu yazılmış olsa bile yetkisi yoktur.
    conf = database(site)
    command = client(site, conf, "mariadb", "--default-character-set=utf8mb4", conf["name"])
    with open(source, "rb") as handle:
        done = subprocess.run(command, stdin=handle, capture_output=True, timeout=1800, start_new_session=True, cwd="/", check=False)
    if done.returncode:
        raise Failure(f"Veritabanı yüklenemedi: {done.stderr.decode('utf-8', 'replace').strip()[-300:]}")
    return {"ok": True}


# --- güncellemeden önce saklanan dosyalar ---

def kept(site: Site, value) -> Path:
    if not isinstance(value, str) or not JOB.match(value):
        raise Failure("Geçersiz iş numarası.")
    return KEPT / site.domain / value


def keep(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    folder, items = kept(site, data.get("id")), data.get("items") or []
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    for item in items:
        site.inside(item)
    present = existing(site, items)
    archive = folder / "dosyalar.tar"
    with open(archive, "wb") as handle:
        code, _, err = execute(site.command("tar", "-C", site.folder, "-cf", "-", "--", *[f"./{item}" for item in present] or ["--files-from=/dev/null"]), site.folder, timeout=1800, stdout=handle)
    if code:
        raise Failure(f"Dosyalar saklanamadı: {err.strip()[-300:]}")
    write(folder / "liste.json", json.dumps({"path": data.get("path", "public"), "items": items, "present": present}), 0o600)
    return {"bytes": archive.stat().st_size}


def restore(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    folder = kept(site, data.get("id"))
    info = read_json(folder / "liste.json", None)
    if not info:
        raise Failure("Bu güncellemenin saklanan dosyaları bulunamadı.")
    # Eskiler önce kenara açılır; yayındakiyle yer değiştirme ancak hepsi hazırsa yapılır.
    new = staged(site, data["id"])
    execute(site.command("rm", "-rf", "--", new), site.root)
    execute(site.command("mkdir", "-p", new), site.root)
    with open(folder / "dosyalar.tar", "rb") as handle:
        done = subprocess.run(site.command("tar", "-C", new, "-xf", "-", "--no-same-owner"), stdin=handle, capture_output=True, timeout=1800, cwd="/", check=False)
    if done.returncode:
        execute(site.command("rm", "-rf", "--", new), site.root)
        raise Failure(f"Saklanan dosyalar açılamadı: {done.stderr.decode('utf-8', 'replace').strip()[-300:]}")
    exchange(site, new, data["id"], info["items"])
    return {"ok": True}


def forget(args) -> dict:
    data = request()
    domain = need_domain(args[0] if args else "")
    for value in data.get("ids") or []:
        if isinstance(value, str) and JOB.match(value):
            shutil.rmtree(KEPT / domain / value, ignore_errors=True)
            for path in (KEPT / domain).glob(f"{value}*.sql"):
                path.unlink(missing_ok=True)
            site = Site(domain, data["path"]) if data.get("path") else None
            if site:
                execute(site.command("rm", "-rf", "--", staged(site, value)), site.root)
    return {"ok": True}


# --- dışarı bağlantısı kapalı siteler (staging ve deneme kopyası) ---

def closed_uids() -> list:
    found = []
    for path in OFFLINE.glob("*"):
        try:
            found.append(int((REGISTRY / path.name).read_text()))
        except (OSError, ValueError):
            path.unlink(missing_ok=True)  # Site artık yok.
    return sorted(set(found))


def offline_sync(_) -> dict:
    # Silinmiş sitelerden kalan geri dönüş dosyaları ve yarıda kesilmiş deneme kopyaları.
    for path in KEPT.glob("*"):
        if path.is_dir() and DOMAIN.match(path.name) and not (SITES / path.name).is_dir():
            shutil.rmtree(path, ignore_errors=True)
    return apply_offline()


def apply_offline() -> dict:
    uids = closed_uids()
    # sendmail komutu ağa bağlanmadan kuyruğa yazar; Postfix'in kendi listesi gerekir.
    close_submit("staging", [f"sp{uid}" for uid in uids])
    blocked = True
    for tool in ("iptables", "ip6tables"):
        run(tool, "-N", CHAIN, check=False)
        run(tool, "-F", CHAIN, check=False)
        if run(tool, "-C", "OUTPUT", "-j", CHAIN, check=False).returncode:
            run(tool, "-I", "OUTPUT", "1", "-j", CHAIN, check=False)
        # Tarayıcı kopyanın sayfasını açar; paneldeki başka hizmete ve internete ulaşamaz.
        ports = f"{45_000}:{45_000 + len(TEST_UIDS)}"
        run(tool, "-A", CHAIN, "-m", "owner", "--uid-owner", str(BROWSER_UID), "-o", "lo", "-p", "tcp", "--dport", ports, "-j", "RETURN", check=False)
        run(tool, "-A", CHAIN, "-m", "owner", "--uid-owner", str(BROWSER_UID), "-j", "REJECT", check=False)
        for uid in [f"{TEST_UIDS.start}-{TEST_UIDS.stop - 1}", *uids]:
            owner = ["-m", "owner", "--uid-owner", str(uid)]
            rules = [
                [*owner, "-m", "owner", "--gid-owner", str(NET_GID), "--suppl-groups", "-j", "RETURN"],
                # Yerel veritabanı ve sitenin kendi Apache'si açık, posta portları kapalı.
                [*owner, "-o", "lo", "-p", "tcp", "-m", "multiport", "!", "--dports", "25,465,587", "-j", "RETURN"],
                [*owner, "-m", "conntrack", "--ctstate", "ESTABLISHED,RELATED", "-j", "RETURN"],
                [*owner, "-j", "REJECT"],
            ]
            done = [run(tool, "-A", CHAIN, *rule, check=False).returncode for rule in rules]
            if any(done) and tool == "iptables":
                blocked = False
    return {"network_blocked": blocked, "sites": len(uids)}


def offline(args) -> dict:
    site = Site(args[0] if args else "")
    OFFLINE.mkdir(mode=0o700, parents=True, exist_ok=True)
    (OFFLINE / site.domain).touch()
    return apply_offline()


def online(args) -> dict:
    (OFFLINE / need_domain(args[0] if args else "")).unlink(missing_ok=True)
    return apply_offline()


# --- deneme kopyası ---

ROUTER = """<?php
// Var olan dosya olduğu gibi, gerisi WordPress ile: kalıcı bağlantılar canlıdaki gibi açılır.
$path = rawurldecode((string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH));
$file = $_SERVER['DOCUMENT_ROOT'] . $path;
if (strpos($path, '..') === false && is_file($file)) return false;
if (is_dir($file) && is_file(rtrim($file, '/') . '/index.php') && $path !== '/') { chdir($file); $_SERVER['SCRIPT_NAME'] = rtrim($path, '/') . '/index.php'; require rtrim($file, '/') . '/index.php'; return true; }
chdir($_SERVER['DOCUMENT_ROOT']); $_SERVER['SCRIPT_NAME'] = $_SERVER['PHP_SELF'] = '/index.php'; require $_SERVER['DOCUMENT_ROOT'] . '/index.php';
"""


def test_open(args) -> dict:
    data = request()
    site = Site(args[0] if args else "", data.get("path", "public"))
    name = f"test:{data.get('id')}"
    folder = test_dir(name)
    used = {read_json(path / "kopya.json", {}).get("uid") for path in TESTS.glob("*")}
    uid = next((value for value in TEST_UIDS if value not in used), None)
    if uid is None:
        raise Failure("Aynı anda çok fazla deneme kopyası açık. Biri bitince yeniden deneyin.")
    free = shutil.disk_usage(STATE).free
    size = int(execute(site.command("du", "-sk", site.folder), site.folder)[1].split()[0]) * 1024
    if free < size * 2 + (1 << 30):
        raise Failure(f"Deneme kopyası için diskte yer yok ({size * 2 // 2**20 + 1024} MB gerekir).")
    TESTS.mkdir(mode=0o711, exist_ok=True)
    folder.mkdir(mode=0o711)
    for child in ("site", "tmp"):
        (folder / child).mkdir(mode=0o700)
        os.chown(folder / child, uid, uid)
    write(folder / "yonlendirici.php", ROUTER)
    write(folder / "kopya.json", json.dumps({"uid": uid, "php": site.php, "source": site.domain}), 0o600)
    apply_offline()
    target = Site(name, "public")
    execute(target.command("mkdir", "-p", target.folder), target.root)
    pipe(site.command("tar", "-C", site.folder, "-cf", "-", *[f"--exclude=./{item}" for item in SKIP], "--exclude=./.sp-*", "."), target.command("tar", "-C", target.folder, "-xf", "-", "--no-same-owner"))
    config_beside(site, target)
    return {"name": name}


def test_serve(args) -> dict:
    site = Site(args[0] if args else "")
    if not site.domain.startswith("test:"):
        raise Failure("Yalnız deneme kopyası açılabilir.")
    folder, port = test_dir(site.domain), 45_000 + site.uid - TEST_UIDS.start
    # Dışarı bağlantı kuralı yoksa kopya da açılmaz: gerçek müşteriye ileti veya ödeme isteği gitmesin.
    if not apply_offline()["network_blocked"]:
        raise Failure("Sunucu deneme kopyasının dışarı bağlantısını kapatamıyor; deneme yapılmadı.")
    log = open(folder / "sunucu.log", "ab")
    command = site.command(site.php, "-d", "opcache.enable=0", "-d", "memory_limit=512M", "-d", "display_errors=0", "-d", "log_errors=1", "-d", f"error_log={site.temp}/php-error.log", "-d", "sendmail_path=/bin/false", "-S", f"127.0.0.1:{port}", "-t", site.folder, folder / "yonlendirici.php")
    command.insert(command.index("LANG=C.UTF-8"), "PHP_CLI_SERVER_WORKERS=4")
    subprocess.Popen(["nice", "-n", "5", *command], stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True, cwd="/", preexec_fn=limits)
    return {"url": f"http://127.0.0.1:{port}"}


def test_errors(args) -> dict:
    site = Site(args[0] if args else "")
    _, out, _ = execute(site.command("tail", "-c", "20000", site.temp / "php-error.log"), site.root)
    return {"lines": [line[:500] for line in out.splitlines() if "PHP Fatal" in line or "PHP Parse" in line or "Uncaught" in line][-20:]}


# --- görsel karşılaştırma (isteğe bağlı tarayıcı) ---

def browser_status(_=None) -> dict:
    done = run("docker", "image", "inspect", "-f", "{{.Size}}", BROWSER, check=False)
    return {"installed": done.returncode == 0, "bytes": int(done.stdout) if done.returncode == 0 else 0}


def browser_install(_) -> dict:
    if shutil.disk_usage(STATE).free < 3 << 30:
        raise Failure("Tarayıcı için en az 3 GB boş disk gerekir.")
    if subprocess.run(["docker", "pull", "-q", BROWSER], capture_output=True, timeout=1200, check=False).returncode:
        raise Failure("Tarayıcı imajı indirilemedi.")
    return browser_status()


def browser_remove(_) -> dict:
    run("docker", "image", "rm", "-f", BROWSER, check=False)
    return browser_status()


def shots(args) -> dict:
    data = request()
    site = Site(args[0] if args else "")
    if not site.domain.startswith("test:"):
        raise Failure("Görüntü yalnız deneme kopyasından alınır.")
    if not browser_status()["installed"]:
        return {"unavailable": "Görsel karşılaştırma yapılmadı: tarayıcı kurulu değil."}
    if not re.match(r"^http://127\.0\.0\.1:45\d{3}$", str(data.get("url"))) or data.get("stage") not in ("once", "sonra"):
        raise Failure("Geçersiz istek.")
    # Panelin kendisi okuyacak; kopya erişemez, tarayıcı yalnız kendi klasörüne yazar.
    folder = test_dir(site.domain) / f"goruntu-{data['stage']}"
    folder.mkdir(mode=0o755, exist_ok=True)
    os.chown(folder, BROWSER_UID, BROWSER_UID)
    done = []
    for name, path in list((data.get("pages") or {}).items())[:6]:
        if not re.match(r"^[a-z0-9-]{1,40}$", name) or not str(path).startswith("/"):
            continue
        command = ["docker", "run", "--rm", "--network", "host", "--user", f"{BROWSER_UID}:{BROWSER_UID}", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "300", "--read-only", "--tmpfs", "/tmp:mode=1777", "-e", "HOME=/tmp",
                   "-v", f"{folder}:/out", "--entrypoint", "/headless-shell/headless-shell", BROWSER, "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars", "--force-prefers-reduced-motion", "--window-size=1280,2400", "--virtual-time-budget=6000", "--timeout=30000", f"--screenshot=/out/{name}.png", data["url"] + str(path)]
        try:
            subprocess.run(command, capture_output=True, timeout=60, check=False)
        except subprocess.TimeoutExpired:
            continue
        if (folder / f"{name}.png").is_file():
            done.append(name)
    return {"folder": str(folder), "files": done}


def test_close(args) -> dict:
    name = args[0] if args else ""
    folder = test_dir(name) if name.startswith("test:") else None
    info = folder and read_json(folder / "kopya.json", None)
    if info and info["uid"] in TEST_UIDS:
        run("pkill", "-KILL", "-U", str(info["uid"]), check=False)
    if folder:
        shutil.rmtree(folder, ignore_errors=True)
        shutil.rmtree(KEPT / name.replace(":", "-"), ignore_errors=True)
    return {"ok": True}


if __name__ == "__main__":
    sys.exit(main(__doc__, {"find": find, "run": run_wp, "copy": copy, "dump": dump, "load": load, "keep": keep, "restore": restore, "forget": forget, "test-serve": test_serve, "test-errors": test_errors, "swap": swap, "guard": guard, "sweep": sweep, "shots": shots, "browser-status": browser_status, "browser-install": browser_install, "browser-remove": browser_remove},
                  {"offline": offline, "online": online, "offline-sync": offline_sync, "test-open": test_open, "test-close": test_close}, LOCK))
