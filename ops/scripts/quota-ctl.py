#!/usr/bin/env python3
"""ops/scripts/quota-ctl.py status | measure | apply | traffic

Disk ölçümü ve çekirdeğin uyguladığı gerçek kota (proje kotası). root.sh ile
root olarak çalışır; girdi ve çıktı JSON'dur (stdin/stdout).

  status   dosya sistemi kotayı uygulayabiliyor mu? Hiçbir ayarı değiştirmez.
  measure  {"domains": [..], "ftp": {..}} -> her domainin site/posta/günlük/yedek alanı
  apply    {"projects": [{"id", "kb", "inodes", "domains"}], "full": bool}
           klasörleri hesabın projesine bağlar ve sınırı çekirdeğe yazar
  traffic  {"<domain>": {"inode", "offset"} | null} -> yeni günlük satırları

Bağlama seçeneklerini ve dosya sistemini DEĞİŞTİRMEZ; kotası kapalı bir
sunucuda yalnız ölçer (açma adımları: docs/QUOTA_MANAGEMENT.md).
"""
import fcntl
import json
import os
import re
import stat
import struct
import subprocess
import sys

VHOSTS = "/var/www/vhosts"
STATE = "/var/lib/panel-state"
REGISTRY = STATE + "/site-users"
SITE_TMP = STATE + "/site-tmp"
BACKUPS = VHOSTS + "/studio-panel/ops/backups"
DOMAIN = re.compile(r"^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$")
# Hesap projeleri bu aralıktadır; dışındaki projelere (yöneticinin kendi
# kotaları) dokunulmaz.
PROJECT_MIN, PROJECT_MAX = 100_001, 100_000_000

FS_IOC_FSGETXATTR = 0x801C581F
FS_IOC_FSSETXATTR = 0x401C5820
XFLAG_PROJINHERIT = 0x200
FSXATTR = struct.Struct("=IIIII8s")


def fail(message):
    print("HATA: " + message, file=sys.stderr)
    sys.exit(1)


def need_domain(name):
    if not isinstance(name, str) or not DOMAIN.match(name) or ".." in name:
        fail("Geçersiz domain adı.")
    return name


def run(*args, **kwargs):
    env = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=120, env=env, **kwargs)
    except (OSError, subprocess.TimeoutExpired) as err:
        return subprocess.CompletedProcess(args, 127, "", str(err))


def filesystem():
    """Verinin durduğu dosya sistemi: (tür, blok aygıtı, bağlama noktası)."""
    device = os.stat(VHOSTS).st_dev
    found = None
    with open("/proc/self/mountinfo") as handle:
        for line in handle:
            left, right = line.split(" - ", 1)
            fields = left.split()
            if fields[2] == f"{os.major(device)}:{os.minor(device)}":
                kind, source = right.split()[:2]
                target = fields[4].encode().decode("unicode_escape")
                if found is None or target == VHOSTS:
                    found = (kind, source, target)
    return found or ("bilinmiyor", "", VHOSTS)


def status():
    kind, device, target = filesystem()
    result = {"fs": kind, "device": device, "project": "off", "user": "off", "reason": None, "same_fs": True}
    result["same_fs"] = os.stat(VHOSTS).st_dev == os.stat(STATE).st_dev
    if kind not in ("ext4", "xfs"):
        result["reason"] = "fs_unsupported"
        return result
    try:
        if not stat.S_ISBLK(os.stat(device).st_mode):
            raise OSError
    except OSError:
        result["reason"] = "device_missing"
        return result
    if not os.path.exists("/usr/sbin/quotaon") and not os.path.exists("/sbin/quotaon"):
        result["reason"] = "tools_missing"
        return result
    # quotaon -p yalnız durumu yazar; kota açık değilken de sıfırdan farklı döner.
    text = run("quotaon", "-Ppu", device).stdout
    for kind_name in ("project", "user"):
        match = re.search(rf"^{kind_name} quota on .* is (on|off)(?: \((enforced|accounting)\))?", text, re.M)
        if match and match.group(1) == "on":
            result[kind_name] = match.group(2) or "enforced"
    if result["project"] != "enforced":
        result["reason"] = "not_enabled"
    return result


# --- Ölçüm ---------------------------------------------------------------

def walk(root, skip=(), on_entry=None):
    """root altını bağ izlemeden gezer; (bayt, inode). Kök silinirse sıfır."""
    total = inodes = 0
    seen = set()
    try:
        device = os.lstat(root).st_dev
    except OSError:
        return 0, 0
    if not stat.S_ISDIR(os.lstat(root).st_mode):
        return 0, 0
    for path, dirs, files, fd in os.fwalk(root, follow_symlinks=False, onerror=lambda _err: None):
        info = os.fstat(fd)
        if info.st_dev != device:
            dirs[:] = []
            continue
        if path == root:
            dirs[:] = [name for name in dirs if name not in skip]
        total += info.st_blocks * 512
        inodes += 1
        if on_entry:
            on_entry(fd, None)
        for name in files:
            try:
                entry = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except OSError:
                continue
            if entry.st_nlink > 1:
                key = (entry.st_dev, entry.st_ino)
                if key in seen:
                    continue
                seen.add(key)
            total += entry.st_blocks * 512
            inodes += 1
            if on_entry and stat.S_ISREG(entry.st_mode):
                on_entry(fd, name)
        # fwalk bağ olan klasörleri de dirs'e koyar ama içine girmez.
        for name in dirs:
            try:
                if stat.S_ISLNK(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
                    inodes += 1
            except OSError:
                pass
    return total, inodes


def site_uid(domain):
    try:
        with open(f"{REGISTRY}/{domain}") as handle:
            uid = int(handle.read().strip())
        return uid if uid > 20000 else None
    except (OSError, ValueError):
        return None


def log_sizes():
    result = run("docker", "exec", "proxy-server", "sh", "-c", 'cd /var/log/nginx && stat -c "%n %b" *.log *.log.1 2>/dev/null; true')
    sizes = {}
    for line in result.stdout.splitlines():
        name, _, blocks = line.partition(" ")
        match = re.match(r"^(.+)\.(?:access|error)\.log(?:\.1)?$", name)
        if match and blocks.isdigit():
            sizes[match.group(1)] = sizes.get(match.group(1), 0) + int(blocks) * 512
    return sizes if result.returncode == 0 else None


def ftp_size(root, homes):
    """FTP hesaplarının klasörleri. Site alanının içindedir, ona eklenmez."""
    total, taken = 0, []
    for home in sorted({os.path.normpath(home) for home in homes if isinstance(home, str)}):
        inside = home == root or home.startswith(root + "/")
        # İç içe hesapların ortak klasörü iki kez sayılmaz.
        if inside and os.path.realpath(home) == home and not any(home == t or home.startswith(t + "/") for t in taken):
            taken.append(home)
            total += walk(home, skip=("mail",) if home == root else ())[0]
    return total


def measure(data):
    os.nice(10)
    logs = log_sizes()
    result = {}
    ftp = data.get("ftp", {})
    for name in data.get("domains", []):
        root = f"{VHOSTS}/{need_domain(name)}"
        web, web_inodes = walk(root, skip=("mail",))
        mail, mail_inodes = walk(root + "/mail")
        uid = site_uid(name)
        # Sitenin yükleme ve oturum dosyaları da onun yeridir.
        temp, temp_inodes = walk(f"{SITE_TMP}/{uid}") if uid else (0, 0)
        result[name] = {
            "web": web + temp,
            "mail": mail,
            "inodes": web_inodes + mail_inodes + temp_inodes,
            "backups": walk(f"{BACKUPS}/{name}")[0],
            "logs": logs.get(name, 0) if logs is not None else None,
            "ftp": ftp_size(root, ftp.get(name, [])),
        }
    return result


# --- Çekirdek kotası -------------------------------------------------------

def get_attr(fd):
    return FSXATTR.unpack(fcntl.ioctl(fd, FS_IOC_FSGETXATTR, bytes(FSXATTR.size)))


def tag_fd(fd, project, is_dir):
    xflags, extsize, nextents, current, cow, pad = get_attr(fd)
    wanted = xflags
    if is_dir:
        wanted = xflags | XFLAG_PROJINHERIT if project else xflags & ~XFLAG_PROJINHERIT
    if current == project and wanted == xflags:
        return 0
    fcntl.ioctl(fd, FS_IOC_FSSETXATTR, FSXATTR.pack(wanted, extsize, nextents, project, cow, pad))
    return 1


def tag_tree(root, project, full):
    """Ağacı projeye bağlar; kökü zaten bağlıysa yalnız `full` ile gezer."""
    try:
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        return 0
    try:
        xflags, _, _, current, _, _ = get_attr(fd)
        if not full and current == project and bool(xflags & XFLAG_PROJINHERIT) == bool(project):
            return 0
        # Yöneticinin kendi verdiği proje numarası ezilmez.
        if current and not PROJECT_MIN <= current <= PROJECT_MAX:
            return 0
    finally:
        os.close(fd)
    changed = 0

    def entry(directory, name):
        nonlocal changed
        try:
            if name is None:
                changed += tag_fd(directory, project, True)
                return
            # Bağ izlenmez; FIFO açılırken beklenmez.
            handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        except OSError:
            return
        try:
            if stat.S_ISREG(os.fstat(handle).st_mode):
                changed += tag_fd(handle, project, False)
        except OSError:
            pass
        finally:
            os.close(handle)

    walk(root, on_entry=entry)
    return changed


def kernel_report(device, flag):
    """{id: (kullanılan bayt, inode)} — ölçüm çekirdektedir, dizin gezilmez."""
    usage = {}
    text = run("repquota", flag, "-n", "-O", "csv", device).stdout
    lines = [line.split(",") for line in text.splitlines() if "," in line]
    if not lines:
        return usage
    header = lines[0]
    blocks, files = header.index("BlockUsed"), header.index("FileUsed")
    for row in lines[1:]:
        number = row[0].lstrip("#")
        if number.isdigit() and len(row) == len(header):
            usage[int(number)] = (int(row[blocks]) * 1024, int(row[files]))
    return usage


def apply(data):
    state = status()
    if state["project"] != "enforced":
        fail("Bu dosya sisteminde kota açık değil.")
    device = state["device"]
    full = data.get("full") is True
    tagged = 0
    errors = []
    listed = set()
    wanted = {}
    for item in data.get("projects", []):
        project, kb, inodes = item.get("id"), item.get("kb"), item.get("inodes")
        if type(project) is not int or not PROJECT_MIN <= project <= PROJECT_MAX:
            fail("Geçersiz proje numarası.")
        for value in (kb, inodes):
            if type(value) is not int or not 0 <= value <= 1 << 50:
                fail("Geçersiz sınır.")
        wanted[project] = (kb, inodes)
        uids = []
        for name in item.get("domains", []):
            listed.add(need_domain(name))
            uid = site_uid(name)
            roots = [f"{VHOSTS}/{name}"] + ([f"{SITE_TMP}/{uid}"] if uid and state["same_fs"] else [])
            for root in roots:
                tagged += tag_tree(root, project, full)
            if uid:
                uids.append(uid)
        limits = [str(max(kb, 1) if kb else 0)] * 2 + [str(inodes)] * 2
        result = run("setquota", "-P", str(project), *limits, device)
        if result.returncode:
            errors.append(result.stderr.strip()[:200])
        # Dosyanın sahibi kendi dosyasının proje numarasını silebilir. Kullanıcı
        # kotası da açıksa aynı sınır sitenin kullanıcısına da konur; o silinemez.
        if state["user"] == "enforced":
            for uid in uids:
                run("setquota", "-u", str(uid), *limits, device)
    # Artık sınırsız bir hesaba ait olan domainler.
    for name in data.get("release", []):
        if need_domain(name) not in listed:
            tagged += tag_tree(f"{VHOSTS}/{name}", 0, full)
            uid = site_uid(name)
            if uid:
                tagged += tag_tree(f"{SITE_TMP}/{uid}", 0, full)
                if state["user"] == "enforced":
                    run("setquota", "-u", str(uid), "0", "0", "0", "0", device)
    usage = kernel_report(device, "-P")
    # Silinen hesapların sınırı kalmasın.
    for project in usage:
        if PROJECT_MIN <= project <= PROJECT_MAX and project not in wanted:
            run("setquota", "-P", str(project), "0", "0", "0", "0", device)
    return {
        "status": state,
        "tagged": tagged,
        "errors": errors,
        "usage": {str(p): {"bytes": usage.get(p, (0, 0))[0], "inodes": usage.get(p, (0, 0))[1]} for p in wanted},
    }


# --- Trafik ------------------------------------------------------------------

# Son okunan yerden sonraki tam satırları aya göre toplar. Dosya döndüyse önce
# eskisinin (.1) kalanı okunur; hiçbir satır iki kez sayılmaz.
TRAFFIC_SH = r"""
# Satirin istek ve kullanici adi bolumunu ziyaretci yazar, icinde bosluk olabilir.
# Nginx degiskenlerdeki tirnagi kacirir: tirnaga gore bolununce yeri kesindir.
# Panelin kendi denetim istekleri musterinin trafigi degildir; ad yetmez, adres de ic agin kapisi olmalidir.
sum() { awk -F'"' '
  $6 == "StudioPanel-Kontrol" && $1 ~ /^172\.19\.0\.1 / { next }
  { n = split($1, t, "["); split($3, s, " ") }
  t[n] ~ /^[0-9]+\/[A-Za-z]+\/[0-9]+:/ { split(t[n], d, /[\/:]/); if (s[2] ~ /^[0-9]+$/ && length(s[2]) < 16) { b[d[3] " " d[2]] += s[2] } r[d[3] " " d[2]]++ }
  END { for (m in r) printf "M %s %.0f %d\n", m, b[m] + 0, r[m] }'; }
part() { # dosya baslangic bitis
  [ "$3" -gt "$2" ] || return 0
  tail -c "+$(($2 + 1))" "$1" | head -c "$(($3 - $2))" | sum
}
whole() { # dosyanin son tam satirinin bittigi yer: yazilmakta olan satir sonraya kalir
  size=$(stat -c %s "$1")
  tail_bytes=$(tail -c "+$(($2 + 1))" "$1" | head -c "$((size - $2))" | tail -c 65536 | awk 'BEGIN { RS = "\n" } { last = $0 } END { print length(last) }')
  if [ "$size" -gt "$2" ] && [ -n "$(head -c "$size" "$1" | tail -c 1)" ]; then echo $((size - tail_bytes)); else echo "$size"; fi
}
while read -r domain inode offset; do
  file="/var/log/nginx/$domain.access.log"
  echo "D $domain"
  current=$(stat -c %i "$file" 2>/dev/null) || { echo "P - 0"; continue; }
  if [ "$current" != "$inode" ]; then
    old=$(stat -c %i "$file.1" 2>/dev/null || true)
    if [ -n "$old" ] && { [ "$old" = "$inode" ] || [ "$inode" = - ]; }; then
      [ "$inode" = - ] && offset=0
      part "$file.1" "$offset" "$(stat -c %s "$file.1")"
    fi
    offset=0
  fi
  [ "$(stat -c %s "$file")" -ge "$offset" ] || offset=0
  end=$(whole "$file" "$offset")
  part "$file" "$offset" "$end"
  echo "P $current $end"
done
"""
MONTHS = {name: index for index, name in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), 1)}


def traffic(data):
    lines = []
    for name, cursor in data.items():
        need_domain(name)
        inode, offset = "-", 0
        if cursor:
            inode, offset = str(cursor.get("inode") or "-"), cursor.get("offset")
            if not re.match(r"^(\d+|-)$", inode) or type(offset) is not int or offset < 0:
                fail("Geçersiz okuma yeri.")
        lines.append(f"{name} {inode} {offset}\n")
    result = run("docker", "exec", "-i", "-e", "LC_ALL=C", "proxy-server", "sh", "-c", TRAFFIC_SH, input="".join(lines))
    if result.returncode:
        fail("Nginx günlükleri okunamadı.")
    answer, current = {}, None
    for line in result.stdout.splitlines():
        kind, *rest = line.split()
        if kind == "D":
            current = answer[rest[0]] = {"months": {}, "inode": None, "offset": 0}
        elif kind == "M" and current is not None and rest[1] in MONTHS:
            key = f"{int(rest[0]):04d}-{MONTHS[rest[1]]:02d}"
            month = current["months"].setdefault(key, {"bytes": 0, "requests": 0})
            month["bytes"] += int(rest[2])
            month["requests"] += int(rest[3])
        elif kind == "P" and current is not None:
            current["inode"] = None if rest[0] == "-" else rest[0]
            current["offset"] = int(rest[1])
    return answer


def main():
    if os.geteuid() != 0:
        fail("Bu script root gerektirir.")
    command = sys.argv[1] if len(sys.argv) == 2 else ""
    if command == "status":
        answer = status()
    elif command in ("measure", "apply", "traffic"):
        try:
            data = json.load(sys.stdin)
        except ValueError:
            fail("Girdi okunamadı.")
        if not isinstance(data, dict):
            fail("Girdi okunamadı.")
        lock = open("/run/studio-quota.lock", "w")
        fcntl.flock(lock, fcntl.LOCK_EX)
        answer = {"measure": measure, "apply": apply, "traffic": traffic}[command](data)
    else:
        fail("Kullanım: status | measure | apply | traffic")
    json.dump(answer, sys.stdout)


if __name__ == "__main__":
    main()
