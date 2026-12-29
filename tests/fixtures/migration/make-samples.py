#!/usr/bin/env python3
"""Taşıma testinin anonim örnek yedekleri: make-samples.py <çıktı klasörü> <parola> [tur]

Dosya düzeni üreticilerin belgelediği yedek yapısını izler (docs/MIGRATION_CENTER.md). İçerik uydurmadır;
gerçek bir panelden alınmış dosya, alan adı veya kişi bilgisi yoktur. `tur` 2 ise "son fark" yedeği üretilir.
"""
import gzip
import hashlib
import io
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

OUT, PASSWORD, ROUND = Path(sys.argv[1]), sys.argv[2], int((sys.argv + ["1"])[3])
OLD_IP = "198.51.100.7"
OUT.mkdir(parents=True, exist_ok=True)


def run(*args, body: str = "") -> str:
    return subprocess.run(args, input=body, capture_output=True, text=True, check=True).stdout


def certificate(name: str) -> tuple:
    done = subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "60", "-subj", f"/CN={name}", "-addext", f"subjectAltName=DNS:{name},DNS:www.{name}", "-keyout", "-", "-out", "-"], capture_output=True, text=True, check=True).stdout
    key = done[done.index("-----BEGIN PRIVATE"):done.index("-----END PRIVATE KEY-----") + 25]
    return done[done.index("-----BEGIN CERT"):done.index("-----END CERTIFICATE-----") + 25] + "\n", key + "\n"


SHA512 = run("openssl", "passwd", "-6", "-salt", "ornektuz", "-stdin", body=PASSWORD).strip()
MD5 = run("openssl", "passwd", "-1", "-salt", "eskituz", "-stdin", body=PASSWORD).strip()
MYSQL = "*" + hashlib.sha1(hashlib.sha1(PASSWORD.encode()).digest()).hexdigest().upper()
NOW = 1_764_000_000  # sabit: iki tur arasında yalnız gerçekten değişen dosyanın tarihi değişir


class Tar:
    def __init__(self, path=None, mode="w:gz"):
        self.buffer = io.BytesIO()
        self.tar = tarfile.open(path, mode) if path else tarfile.open(fileobj=self.buffer, mode=mode)

    def put(self, name: str, body="", mode: int = 0o644, when: float = NOW) -> None:
        raw = body if isinstance(body, bytes) else body.encode()
        item = tarfile.TarInfo(name)
        item.size, item.mode, item.mtime = len(raw), mode, int(when)
        self.tar.addfile(item, io.BytesIO(raw))

    def link(self, name: str, target: str) -> None:
        item = tarfile.TarInfo(name)
        item.type, item.linkname, item.mtime = tarfile.SYMTYPE, target, int(NOW)
        self.tar.addfile(item)

    def box(self, root: str, address: str, count: int = 2) -> None:
        for number in range(1, count + 1):
            body = message(address, f"gelen{number}")
            self.put(f"{root}/cur/17{number:08d}.M{number}P1.kaynak,S={len(body)}:2,S", body, 0o600)
        self.put(f"{root}/new/1799999999.M9P1.kaynak", message(address, "yeni"), 0o600)
        self.put(f"{root}/.Sent/cur/1700000100.M5P1.kaynak:2,RSa", message(address, "giden"), 0o600)
        self.put(f"{root}/.M&APw-steri.Arsiv/cur/1700000200.M6P1.kaynak:2,F", message(address, "turkce"), 0o600)
        self.put(f"{root}/dovecot-uidlist", "3 V1 N1\n", 0o600)

    def done(self) -> bytes:
        self.tar.close()
        return self.buffer.getvalue()


def message(address: str, subject: str) -> str:
    return f"From: biri@dis.test\r\nTo: {address}\r\nSubject: {subject}\r\nMessage-ID: <{subject}@{address}>\r\nDate: Mon, 01 Dec 2025 10:00:00 +0000\r\n\r\n{subject} govdesi\r\n"


def dump(value: str, collation: str = "utf8mb4_0900_ai_ci") -> str:
    return f"""-- MySQL dump 10.13
/*!40101 SET NAMES utf8mb4 */;
DROP TABLE IF EXISTS `urunler`;
CREATE TABLE `urunler` (
  `id` int NOT NULL AUTO_INCREMENT,
  `ad` varchar(100) COLLATE {collation} NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE={collation};
INSERT INTO `urunler` VALUES (1,'{value}'),(2,'USE `x`; utf8mb4_0900_ai_ci');
"""


def config(name: str, user: str) -> str:
    return f"<?php\ndefine( 'DB_NAME', '{name}' );\ndefine( 'DB_USER', '{user}' );\ndefine( 'DB_PASSWORD', '{PASSWORD}' );\ndefine( 'DB_HOST', 'localhost' );\n"


INDEX = """<?php require __DIR__ . '/wp-config.php';
$db = new mysqli(DB_HOST, DB_USER, DB_PASSWORD, DB_NAME);
header('Link: <https://ornek.test/>');
echo '<html><head><link rel="stylesheet" href="/stil.css"><img src="https://', $_SERVER['HTTP_HOST'], '/resim.png"></head><body>', $db->query('SELECT ad FROM urunler WHERE id = 1')->fetch_row()[0], '</body></html>';
"""


def zone(name: str, mx: str = "") -> str:
    return f"""; cPanel first:110.0.0.0
$TTL 14400
{name}. 86400 IN SOA ns1.eskisunucu.test. root.eskisunucu.test. (2025010101 3600 1800 1209600 86400)
{name}. 86400 IN NS ns1.eskisunucu.test.
{name}. 14400 IN A {OLD_IP}
{name}. 14400 IN AAAA 2001:db8::7
www 14400 IN CNAME {name}.
mail 14400 IN A {OLD_IP}
ofis 14400 IN A 203.0.113.50
{mx or f'{name}. 14400 IN MX 0 mail.{name}.'}
{name}. 14400 IN TXT "v=spf1 +a +mx +ip4:{OLD_IP} include:_spf.dis.test ~all"
default._domainkey 14400 IN TXT "v=DKIM1; k=rsa; p=ESKIANAHTAR"
_dogrulama 14400 IN TXT "kod=\\"12;34\\""
cpanel 14400 IN A {OLD_IP}
"""


def cpanel() -> None:
    user, name, extra = "ornekhsp", "kaynakc.test", "ek-c.test"
    root, home = f"cpmove-{user}", f"cpmove-{user}/homedir"
    tar = Tar(OUT / (f"cpmove-{user}.tar.gz" if ROUND == 1 else f"cpmove-{user}-2.tar.gz"))
    put = tar.put
    put(f"{root}/version", "pkgacct version: 10\narchive version: 4\n11.130.0.5\n")
    put(f"{root}/cp/{user}", f"BWLIMIT=unlimited\nDNS={name}\nDNS1={extra}\nIP={OLD_IP}\nPLAN=ornek\nSUSPENDED=0\nUSER={user}\n")
    put(f"{root}/homedir_paths", f"/home/{user}\n")
    put(f"{root}/userdata/main", f"---\naddon_domains:\n  {extra}: ek-c.{name}\nmain_domain: {name}\nparked_domains:\n  - park-c.test\nsub_domains:\n  - blog.{name}\n  - ek-c.{name}\n")
    put(f"{root}/userdata/{name}", f"---\ndocumentroot: /home/{user}/public_html\nhomedir: /home/{user}\nphpversion: ea-php81\nserveralias: www.{name}\n")
    put(f"{root}/userdata/ek-c.{name}", f"---\ndocumentroot: /home/{user}/public_html/ek-c.test\nhomedir: /home/{user}\n")
    put(f"{root}/userdata/blog.{name}", f"---\ndocumentroot: /home/{user}/blog\nhomedir: /home/{user}\nphpversion: ea-php84\n")
    put(f"{home}/public_html/index.php", INDEX)
    put(f"{home}/public_html/wp-config.php", config(f"{user}_site", f"{user}_wp"), 0o600)
    put(f"{home}/public_html/stil.css", "body{background:url(/resim.png)}")
    put(f"{home}/public_html/resim.png", b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 40)
    put(f"{home}/public_html/.htaccess", "# BEGIN WordPress\nRewriteEngine On\n# END WordPress\nRewriteEngine On\nRewriteRule ^eski-sayfa$ /yeni-sayfa.html [R=301,L]\n")
    put(f"{home}/public_html/yeni-sayfa.html", "yeni sayfa")
    put(f"{home}/public_html/sürüm.txt", f"tur {ROUND}", when=NOW + ROUND * 1000)
    if ROUND == 2:
        put(f"{home}/public_html/sonradan.txt", "sonradan eklendi")
    tar.link(f"{home}/public_html/ic-bag", f"/home/{user}/public_html/yeni-sayfa.html")
    tar.link(f"{home}/public_html/dis-bag", "/etc/passwd")
    put(f"{home}/public_html/ek-c.test/index.html", "ek site")
    put(f"{home}/blog/index.php", "<?php echo 'blog ', PHP_MAJOR_VERSION;")
    put(f"{home}/ozel-notlar/not.txt", "yayinlanmayan dosya")
    put(f"{home}/.bash_history", "gizli")
    put(f"{root}/../../kacak.txt", "disari")
    put("/tmp/mutlak.txt", "mutlak")
    put(f"{home}/etc/{name}/passwd", f"bilgi:x:1001:1001::/home/{user}/mail/{name}/bilgi:/usr/local/cpanel/bin/noshell\neski:x:1001:1001::/home/{user}/mail/{name}/eski:/usr/local/cpanel/bin/noshell\n")
    put(f"{home}/etc/{name}/shadow", f"bilgi:{SHA512}:20000::::::\neski:{MD5}:20000::::::\n", 0o600)
    put(f"{home}/etc/{name}/quota", "bilgi:262144000\neski:0\n")
    tar.box(f"{home}/mail/{name}/bilgi", f"bilgi@{name}", 2 if ROUND == 1 else 3)
    tar.box(f"{home}/mail/{name}/eski", f"eski@{name}")
    put(f"{root}/va/{name}", f"satis@{name}: bilgi@{name},disari@baska.test\nbilgi@{name}: bilgi,kopya@baska.test\nprogram@{name}: \"|/home/{user}/bin/isle.php\"\n*: {user}\n")
    put(f"{home}/.autorespond/bilgi@{name}", f"From: \"Bilgi\" <bilgi@{name}>\nContent-type: text/plain; charset=utf-8\nSubject: Tatildeyiz\n\nPazartesi döneriz.\n")
    put(f"{home}/.autorespond/bilgi@{name}.json", '{"interval":8,"start":1767225600,"stop":1767830400}')
    put(f"{root}/vf/{name}", "if $h_subject: contains \"x\" then save \"/dev/null\" endif\n")
    put(f"{root}/dnszones/{name}.db", zone(name))
    put(f"{root}/dnszones/{extra}.db", zone(extra, f"{extra}. 14400 IN MX 1 aspmx.l.google.com."))
    put(f"{root}/mysql/{user}_site.sql", dump(f"cpanel urunu {ROUND}"))
    put(f"{root}/mysql.sql", f"-- cPanel mysql backup\nGRANT USAGE ON *.* TO '{user}'@'localhost' IDENTIFIED BY PASSWORD '*{'A' * 40}';\nGRANT USAGE ON *.* TO '{user}_wp'@'localhost' IDENTIFIED BY PASSWORD '{MYSQL}';\nGRANT ALL PRIVILEGES ON `{user}\\_site`.* TO '{user}_wp'@'localhost';\n")
    put(f"{root}/cron/{user}", f"SHELL=/bin/bash\nMAILTO=\"\"\n*/15 * * * * /usr/local/bin/php /home/{user}/public_html/gorev.php >/dev/null\n@daily /home/{user}/bin/yedekle.sh\n")
    put(f"{root}/proftpdpasswd", f"{user}:{SHA512}:1001:1001:{user}:/home/{user}:/bin/bash\ntasarim@{name}:{SHA512}:1001:1001:{user}:/home/{user}/public_html/tasarim:/bin/ftpsh\n{user}_logs:{SHA512}:1001:1001:{user}:/etc/apache2/logs/domlogs/{user}:/bin/ftpsh\n")
    cert, key = certificate(name)
    put(f"{root}/apache_tls/{name}/combined", key + cert, 0o600)
    tar.done()


def directadmin() -> None:
    user, name = "daornek", "kaynakd.test"
    home = Tar()
    home.put(f"domains/{name}/public_html/index.php", INDEX)
    home.put(f"domains/{name}/public_html/wp-config.php", config(f"{user}_db", f"{user}_db"))
    home.put(f"domains/{name}/public_html/magaza/index.html", "magaza alt alani")
    home.put(".shadow", "gizli")
    inner = home.done()
    tar = Tar(mode="w")
    put = tar.put
    put("backup/user.conf", f"username={user}\ndomain={name}\nemail=sahip@dis.test\npackage=ornek\nsuspended=no\n")
    put(f"backup/{name}/domain.conf", f"domain={name}\nphp1_select=1\nssl=ON\n")
    put(f"backup/{name}/{name}.db", zone(name))
    put(f"backup/{name}/subdomain.list", "magaza\n")
    put(f"backup/{name}/domain.pointers", "park-d.test=type=alias\nyonlen-d.test=type=pointer\n")
    put(f"backup/{name}/email/passwd", f"destek:{SHA512}\n")
    put(f"backup/{name}/email/quota", "destek:104857600\n")
    put(f"backup/{name}/email/aliases", f"{user}: {user}\nsatis: destek@{name}, dis@baska.test\n")
    put(f"backup/{name}/ftp.passwd", f"tasarimci=passwd={SHA512.replace('$', '%24').replace('/', '%2F')}&path=%2Fhome%2F{user}%2Fdomains%2F{name}%2Fpublic_html&type=custom\n")
    cert, key = certificate(name)
    put(f"backup/{name}/domain.cert", cert)
    put(f"backup/{name}/domain.key", key)
    put(f"backup/{user}_db.sql", dump("directadmin urunu"))
    put(f"backup/{user}_db.conf", f"accesshosts=0=localhost\n{user}_db=alter_priv=Y&create_priv=Y&passwd=%2A{MYSQL[1:]}&select_priv=Y\n")
    put("backup/crontab.conf", f"1=5 4 * * * /usr/local/bin/php /home/{user}/domains/{name}/public_html/gorev.php\n")
    put("backup/home.tar.gz", inner)
    tar.box(f"imap/{name}/destek/Maildir", f"destek@{name}")
    plain = OUT / "da.tar"
    plain.write_bytes(tar.done())
    pack = "const f=require('fs'),z=require('zlib');f.writeFileSync(process.argv[2],z.zstdCompressSync(f.readFileSync(process.argv[1])))"
    subprocess.run(["node", "-e", pack, str(plain), str(OUT / f"user.admin.{user}.tar.zst")], check=True)
    plain.unlink()


def plesk() -> None:
    name, extra, stamp = "kaynakp.test", "ek-p.test", "2512010101"
    files = Tar()
    files.put("httpdocs/index.php", INDEX)
    files.put("httpdocs/wp-config.php", config("site_db", "site_user"))
    files.put("httpdocs/arsiv.tar.gz", b"musterinin kendi dosyasi, acilmamali")
    files.put(f"{extra}/index.html", "plesk ek site")
    mails = Tar()
    mails.box("iletisim/Maildir", f"iletisim@{name}")
    base = Tar()
    base.put(f"backup_sqldump_site_db_1_{stamp}", dump("plesk urunu", "utf8mb4_unicode_ci"))
    cert, key = certificate(name)
    info = f"""<?xml version="1.0" encoding="UTF-8"?>
<migration-dump content-included="true" agent-name="PleskX" dump-format="panel" dump-version="18.0.60">
 <admin><clients><client name="ornekmusteri"><domains>
  <domain name="{name}" www="true">
   <preferences><domain-alias name="park-p.test" web="true" mail="true"/></preferences>
   <properties><dns-zone type="master"><dnsrec type="A" src="{name}." dst="{OLD_IP}"/><dnsrec type="A" src="mail.{name}." dst="{OLD_IP}"/><dnsrec type="MX" src="{name}." dst="mail.{name}." opt="10"/><dnsrec type="TXT" src="{name}." dst="v=spf1 +a +mx -all"/></dns-zone></properties>
   <mailsystem><properties><status><enabled/></status></properties>
    <content><cid type="domainmail" path="domains/{name}"><content-file size="1">backup_domainmail_{stamp}.tgz</content-file></cid></content>
    <mailusers>
     <mailuser name="iletisim" mailbox-quota="157286400" forwarding-enabled="true"><properties><password type="plain">{PASSWORD}</password></properties>
      <preferences><mailbox enabled="true" type="mdir"/><alias>bilgi</alias><forwarding>kopya@baska.test</forwarding>
       <autoresponders><autoresponder subject="Alindi"><text>İletinizi aldık.</text></autoresponder></autoresponders></preferences></mailuser>
     <mailuser name="kapali"><properties><password type="sym">$AES-128-CBC$abc$def</password></properties><preferences><mailbox enabled="true" type="mdir"/></preferences></mailuser>
    </mailusers></mailsystem>
   <databases><database name="site_db" type="mysql" version="10.6"><content><cid type="sqldump" path="domains/{name}/databases/site_db_1"><content-file>backup_site_db_1_{stamp}.tgz</content-file></cid></content>
    <dbuser name="site_user"><password type="plain">{PASSWORD}</password></dbuser></database>
    <database name="rapor" type="mssql"/></databases>
   <certificates><certificate name="ornek"><certificate-data>{cert}</certificate-data><private-key>{key}</private-key></certificate></certificates>
   <phosting https="true" www-root="httpdocs"><preferences><sysuser name="ornekftp" home="/"><password type="plain">{PASSWORD}</password></sysuser></preferences>
    <limits-and-permissions><scripting php="true" php_handler_id="plesk-php83-fpm"/></limits-and-permissions>
    <content><cid type="user-data" path="domains/{name}"><content-file size="1">backup_user-data_{stamp}.tgz</content-file></cid></content>
    <sites><site name="{extra}"><phosting www-root="{extra}"/></site></sites></phosting>
  </domain></domains></client></clients></admin>
</migration-dump>
"""
    tar = Tar(OUT / f"backup_{stamp}.tar", "w")
    tar.put(f"backup_info_{stamp}.xml", info)
    tar.put(f"domains/{name}/backup_user-data_{stamp}.tgz", files.done())
    tar.put(f"domains/{name}/backup_domainmail_{stamp}.tgz", mails.done())
    tar.put(f"domains/{name}/databases/site_db_1/backup_site_db_1_{stamp}.tgz", base.done())
    tar.done()


def manual() -> None:
    with zipfile.ZipFile(OUT / "elle-site.zip", "w", zipfile.ZIP_DEFLATED) as box:
        box.writestr("site-kopyasi/public_html/index.php", INDEX)
        box.writestr("site-kopyasi/public_html/wp-config.php", config("Elle-Db", "elleuser"))
        box.writestr("../zip-kacagi.txt", "disari")
    with gzip.open(OUT / "Elle-Db.sql.gz", "wb") as out:
        out.write(("CREATE DATABASE IF NOT EXISTS `Elle-Db`;\nUSE `Elle-Db`;\n" + dump("elle urun")).encode())
    (OUT / "bozuk.tar.gz").write_bytes((OUT / "cpmove-ornekhsp.tar.gz").read_bytes()[:3000])


cpanel()
if ROUND == 1:
    directadmin()
    plesk()
    manual()
print("\n".join(sorted(item.name for item in OUT.iterdir())))
