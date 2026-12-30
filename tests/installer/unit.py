#!/usr/bin/env python3
"""Kurulum motoru, kurallar, oturum ve web süreci. Çalıştırma: python3 tests/installer/unit.py"""
import http.client
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
TEMP = tempfile.TemporaryDirectory(prefix="kurulum-test-")
os.environ["STUDIO_INSTALLER_STATE"] = f"{TEMP.name}/state"
os.environ["STUDIO_INSTALLER_RUN"] = f"{TEMP.name}/run"
sys.path.insert(0, str(HERE))
import fake_host  # noqa: E402  (sahte sunucuyu kurar)
from studio_installer import dnscheck, engine, facts, paths, report, rules, session, state, totp  # noqa: E402
from studio_installer.redact import Redactor  # noqa: E402

GOOD = {**rules.DEFAULTS, "public_ip": "203.0.113.10", "admin_email": "yonetici@firmaniz.com", "domain": "firmaniz.com"}


class Rules(unittest.TestCase):
    def errors(self, **changes):
        return rules.validate(rules.normalize({**GOOD, **changes}))

    def test_good(self):
        self.assertEqual(self.errors(), {})
        self.assertEqual(self.errors(domain=""), {})

    def test_brand_defaults(self):
        self.assertEqual(rules.normalize({})["panel_name"], "Katvo")
        self.assertEqual(rules.normalize({"panel_name": "Studio Panel"})["panel_name"], "Katvo")
        self.assertEqual(rules.normalize({"panel_name": "Deneme Paneli"})["panel_name"], "Deneme Paneli")
        self.assertIn("panel_name", self.errors(panel_name=""))

    def test_bad_values(self):
        cases = {
            "panel_name": ["x", "a" * 61, "Ad;rm -rf", "Ad\nX=1", "$(id)"],
            "container_name": ["Core", "1a", "a b", "a" * 51, "a;b", "-a"],
            "shell_user": ["root", "www-data", "Ali", "a/b", "../x"],
            "public_ip": ["", "1.2.3", "01.2.3.4", "::1", "1.2.3.4;id", "256.1.1.1"],
            "hostname": ["-a", "a_b", "a..b", "a b", "a" * 64],
            "timezone": ["../../etc/passwd", "Europe/Yok", "/etc/localtime"],
            "domain": ["firma", "a..com", "-a.com", "example.com", "x.test", "panel.firmaniz.com", "mail.firmaniz.com", "firma;.com"],
            "dns_primary_ns": ["ns1", "ns 1.a.com"],
            "dns_provider": ["bind; id", ""],
            "admin_user": ["ab", "1ali", "ali veli", "a" * 33],
            "admin_email": ["", "a@b", "a b@c.com", "a@b.com;x"],
            "profile": ["yok"],
        }
        for field, values in cases.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    self.assertIn(field, self.errors(**{field: value}))

    def test_domain_cleanup(self):
        for raw in ("https://www.Firmaniz.com/x?y", " FIRMANIZ.com. ", "firmaniz.com:8443"):
            self.assertEqual(rules.normalize({**GOOD, "domain": raw})["domain"], "firmaniz.com")
        # mail.com.tr gerçek bir alan adı biçimidir, önek sayılmaz.
        self.assertNotIn("domain", self.errors(domain="mail.com.tr"))

    def test_profile_sets_options(self):
        self.assertTrue(rules.normalize({**GOOD, "profile": "full"})["apps"])
        self.assertFalse(rules.normalize({**GOOD, "profile": "hosting", "apps": True})["apps"])
        self.assertTrue(rules.normalize({**GOOD, "profile": "custom", "apps": True})["apps"])

    def test_unknown_fields_dropped(self):
        self.assertNotIn("admin_password", rules.normalize({**GOOD, "admin_password": "x", "SERVER": "y"}))

    def test_passwords(self):
        self.assertEqual(rules.password_error(""), "password_empty")
        self.assertEqual(rules.password_error("a\nb"), "password_chars")
        self.assertEqual(rules.password_strength("12345678"), 0)
        self.assertEqual(rules.password_strength("Yonetici2026", "yonetici"), 0)
        for _ in range(50):
            self.assertEqual(rules.password_strength(rules.generate_password()), 2)


class Settings(unittest.TestCase):
    def test_env_matches_old_installer(self):
        """Eski install.sh ile aynı anahtarlar; compose.yaml'ın istediği hiçbiri eksik değil."""
        text = engine.env_file(rules.normalize(GOOD))
        values = dict(line.split("=", 1) for line in text.splitlines())
        needed = set(re.findall(r"\$\{([A-Z_]+)(?::\?|\})", (REPO / "compose.yaml").read_text())) - {"PANEL_RELEASE"}
        self.assertLessEqual(needed, set(values))
        self.assertEqual(values["PANEL_HOSTNAME"], "panel.firmaniz.com")
        self.assertEqual(values["PANEL_DOMAIN_PENDING"], "0")
        self.assertNotIn("PASSWORD=\n", text)
        self.assertNotEqual(values["SESSION_SECRET"], dict(line.split("=", 1) for line in engine.env_file(GOOD).splitlines())["SESSION_SECRET"])

    def test_env_without_domain(self):
        values = dict(line.split("=", 1) for line in engine.env_file(rules.normalize({**GOOD, "domain": ""})).splitlines())
        self.assertEqual((values["PANEL_HOSTNAME"], values["PANEL_DOMAIN_PENDING"]), ("panel.invalid", "1"))

    def test_private_files(self):
        paths.write_private(paths.STATE_DIR / "deneme", "x")
        self.assertEqual((paths.STATE_DIR / "deneme").stat().st_mode & 0o777, 0o600)
        self.assertEqual(paths.STATE_DIR.stat().st_mode & 0o777, 0o700)

    def test_redaction(self):
        clean = Redactor(["çok gizli parola", "abc"])
        self.assertNotIn("çok gizli parola", clean("x çok gizli parola y"))
        self.assertNotIn("s3cr3tdeger", clean("STUDIO_PG_PASSWORD=s3cr3tdeger"))
        self.assertNotIn("s3cr3tdeger", clean("postgres://studio:s3cr3tdeger@127.0.0.1/x"))

    def test_core_versions_match_image(self):
        """Ekranda yazan sürümler imaj tanımıyla ayrışmasın."""
        dockerfile = (REPO / "Dockerfile").read_text() + "".join(p.read_text() for p in (REPO / "deploy").rglob("Dockerfile*"))
        self.assertIn(f"nginx:{rules.CORE_SERVICES['nginx']}", dockerfile)
        self.assertIn(f"php{rules.CORE_SERVICES['php'].replace('.', '')}", dockerfile)
        self.assertIn(f"postgresql{rules.CORE_SERVICES['postgresql']}", dockerfile)


class Checks(unittest.TestCase):
    def rows(self, **changes):
        return {row["id"]: row for row in facts.checks({**fake_host.collect(), **changes}, GOOD)}

    def test_clean_server(self):
        self.assertFalse([r for r in self.rows().values() if r["status"] == "fail"])

    def test_problems(self):
        cases = {"cpu": {"cpu": 1}, "memory": {"mem_kib": 1_900_000}, "arch": {"arch": "aarch64"}, "virtualization": {"container": "lxc"}, "dns": {"resolves": False},
                 "ipv6": {"ipv6_kernel": False}, "ipv4": {"ips": {"v4": ["10.0.0.5"], "v6": []}}, "systemd": {"systemd": False}, "os": {"os_supported": False}}
        for name, changes in cases.items():
            with self.subTest(name):
                self.assertEqual(self.rows(**changes)[name]["status"], "fail")

    def test_unknown_is_not_ok(self):
        self.assertEqual(self.rows(listeners=None)["ports"]["status"], "unknown")
        self.assertEqual(self.rows(container_known=False)["virtualization"]["status"], "unknown")

    def test_ports(self):
        def busy(port, address="*", proto="tcp"):
            return self.rows(listeners=[{"proto": proto, "port": port, "address": address, "process": "x"}])["ports"]["status"]
        self.assertEqual(busy(443), "fail")
        self.assertEqual(busy(30050), "fail")
        self.assertEqual(busy(443, proto="udp"), "ok")
        self.assertEqual(busy(53, proto="udp"), "fail")
        self.assertEqual(busy(53, "127.0.0.53"), "ok", "yerel çözücü DNS portuyla çakışmaz")
        self.assertEqual(busy(22), "ok")

    def test_texts_exist_in_both_languages(self):
        turkish, english = report.texts("tr"), report.texts("en")
        self.assertEqual(set(turkish), set(english))
        for key in turkish:
            self.assertEqual(sorted(re.findall(r"{\w+}", turkish[key])), sorted(re.findall(r"{\w+}", english[key])), key)
        source = "".join(p.read_text() for p in [*(REPO / "installer").rglob("*.py"), *(REPO / "installer/web").glob("*.js")])
        used = set(re.findall(r"""\bt(?:ext)?\(["']([a-z_]+\.[a-z_0-9]+)["']""", source))
        used |= {f"step.{s}" for steps in state.JOBS.values() for s in steps}
        used |= {f"error.{c}" for c in re.findall(r"""(?:StepError\(|Refused\(|code=)["']([a-z_]+)["']""", source)} - {"error.invalid_request", "error.unknown_operation"}
        used |= {f"error.{c}" for _, c in engine.HINTS} | {f"service.{s}" for s in rules.CORE_SERVICES} | {f"about.{s}" for s in rules.CORE_SERVICES}
        used |= {f"check.{c}" for c in re.findall(r'add\("([a-z0-9_]+)"', (REPO / "installer/studio_installer/facts.py").read_text())}
        self.assertEqual(sorted(k for k in used if k not in turkish), [])


class SessionRules(unittest.TestCase):
    def setUp(self):
        self.now = 1000.0
        self.sessions = session.Sessions(lambda: self.now)

    def test_code_works_once(self):
        code = self.sessions.new_code()
        cookie, csrf = self.sessions.login(code.lower().replace("-", " "))
        self.assertTrue(self.sessions.valid(cookie, csrf))
        self.assertFalse(self.sessions.valid(cookie, ""))
        self.assertFalse(self.sessions.valid("", csrf))
        self.assertEqual(self.sessions.login(code), "code_expired")

    def test_code_expires(self):
        code = self.sessions.new_code()
        self.now += session.CODE_TTL + 1
        self.assertEqual(self.sessions.login(code), "code_expired")

    def test_guessing(self):
        code = self.sessions.new_code()
        answers = [self.sessions.login("AAAA") for _ in range(5)]
        self.assertEqual(answers[-1], "code_expired")
        self.assertEqual(self.sessions.login(code), "code_expired", "5 yanlıştan sonra doğru kod da geçersiz")
        for _ in range(10):
            last = self.sessions.login("AAAA")
        self.assertEqual(last, "too_many")

    def test_idle_and_replacement(self):
        first = self.sessions.login(self.sessions.new_code())
        second = self.sessions.login(self.sessions.new_code())
        self.assertFalse(self.sessions.valid(*first))
        self.now += session.IDLE_TTL + 1
        self.assertFalse(self.sessions.valid(*second))

    def test_totp_vector(self):
        # RFC 6238 ek B, SHA-1, son 6 hane.
        secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
        self.assertTrue(totp.verify(secret, "287082", 59))
        self.assertFalse(totp.verify(secret, "287083", 59))


class EngineRuns(unittest.TestCase):
    def setUp(self):
        for path in (paths.STATE_FILE, paths.LOG_FILE, paths.SECRETS_FILE, paths.ENV_FILE):
            path.unlink(missing_ok=True)

    def start(self):
        engine.write_secrets({"admin_password": "Cok-Gizli-Parola-88"})
        current = state.new("install", rules.normalize(GOOD), "v2.2.0")
        state.save(current)
        return current

    def test_optional_modules(self):
        """Seçilen modüller doğru seçenekle çağrılır; biri açılamazsa kurulum uyarıyla sürer."""
        def run(config, broken=()):
            current = state.new("install", rules.normalize({**GOOD, "profile": "custom", **config}), "v2.2.0")
            runner, calls = engine.Engine(current), []
            runner.log = lambda text: None

            def command(*parts, **_):
                calls.append(parts[1:])
                if parts[1] in broken:
                    raise engine.StepError("command_failed", "olmadi")
            runner.command = command
            return fake_host.REAL_OPTIONS(runner), calls, current["result"]

        self.assertEqual(run({})[:2], (None, [("security-module.sh", "enable", "--fail2ban")]))
        self.assertEqual(run({"fail2ban": False})[1], [("security-module.sh", "enable")])
        self.assertEqual(run({"security": False})[1], [])  # Fail2ban servissiz seçilemez
        warning, _, result = run({"apps": True}, broken=("security-module.sh",))
        self.assertEqual((warning, result.get("security_error")), ("security_failed", "olmadi"))
        self.assertEqual(run({"apps": True}, broken=("apps-module.sh", "security-module.sh"))[0], "options_failed")

    def test_inner_network_is_reserved_before_start(self):
        """Başka bir Docker projesi varken panelin dış ağı 172.19.0.0/16'yı alırsa panel yanıt vermez."""
        init = (REPO / "deploy/container-init.sh").read_text()
        self.assertIn("docker network create --subnet 172.19.0.0/16", init)
        calls, original = [], (engine.facts.run, engine.Engine.compose)
        engine.facts.run = lambda *args, **_: calls.append(args) or (1, "")
        engine.Engine.compose = lambda _self, *args, **_: calls.append(("compose", *args)) or ""
        try:
            fake_host.REAL_START(engine.Engine(self.start()))
        finally:
            engine.facts.run, engine.Engine.compose = original
        self.assertEqual(calls[0][:5], ("docker", "network", "create", "--subnet", "172.19.0.0/16"))
        self.assertEqual(calls[-1][:2], ("compose", "up"), "ağ tutulamasa da panel açılır")

    def test_run_and_resume(self):
        ran = []
        original = engine.Engine.step_docker

        def broken(self_):
            ran.append("docker")
            if len(ran) == 1:
                raise engine.StepError("disk_full", "parola=Cok-Gizli-Parola-88")
        engine.Engine.step_docker = broken
        try:
            self.assertFalse(engine.Engine(self.start()).run())
            saved = state.load()
            self.assertEqual((saved["status"], saved["error"]["code"], saved["error"]["step"]), ("failed", "disk_full", "docker"))
            self.assertNotIn("Cok-Gizli", json.dumps(saved))
            finished = saved["steps"][0]["finished_at"]
            self.assertTrue(engine.Engine(saved).run())
            self.assertEqual(state.load()["steps"][0]["finished_at"], finished, "biten adım yeniden çalışmaz")
        finally:
            engine.Engine.step_docker = original
        self.assertNotIn("Cok-Gizli", paths.LOG_FILE.read_text())
        self.assertFalse(paths.SECRETS_FILE.exists())

    def test_single_engine(self):
        first, second = state.Lock(), state.Lock()
        self.assertTrue(first.take())
        self.assertFalse(second.take())
        first.release()
        self.assertTrue(second.take())
        second.release()

    def test_dead_engine_is_interrupted(self):
        current = self.start()
        current["status"] = "running"
        state.save(current)
        self.assertEqual(state.current()["status"], "interrupted")

    def test_command_hides_secrets_and_fails(self):
        runner = engine.Engine(self.start())
        paths.LOG_FILE.touch()
        runner.log_handle = paths.LOG_FILE.open("a")
        with self.assertRaises(engine.StepError) as caught:
            engine.Engine.command(runner, "sh", "-c", "echo 'E: No space left on device'; exit 1")
        self.assertEqual(caught.exception.code, "disk_full")
        runner.log_handle.close()

    def test_report(self):
        current = self.start()
        engine.Engine(current).run()
        for language in ("tr", "en"):
            text = report.build_report(state.load(), language)
            self.assertNotIn("Cok-Gizli", text)
            self.assertNotRegex(text, r"\b(step|error|status|field|health|service|warning)\.[a-z_]+\b")


class Dns(unittest.TestCase):
    def test_check(self):
        names = rules.hosts(rules.normalize(GOOD))
        result = dnscheck.check(rules.normalize(GOOD), names)
        status = {row["id"]: row["status"] for row in result["records"]}
        self.assertEqual((status["panel_a"], status["mail_a"], status["mx"]), ("ok", "different", "missing"))
        self.assertEqual(result["ssl"]["reason"], "ssl_ready")

    def test_no_answer_is_unknown(self):
        original = dnscheck.query

        def silent(*_args, **_kwargs):
            raise dnscheck.DnsError("yanıt yok")
        dnscheck.query = silent
        try:
            result = dnscheck.check(rules.normalize(GOOD), rules.hosts(rules.normalize(GOOD)))
        finally:
            dnscheck.query = original
        self.assertEqual({row["status"] for row in result["records"]}, {"unknown"})
        self.assertEqual(result["ssl"]["status"], "unknown")


class Web(unittest.TestCase):
    """Gerçek süreçler: yetkisiz web + ayrıcalıklı yardımcı."""

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory(prefix="kurulum-web-")
        cls.env = {**os.environ, "STUDIO_INSTALLER_STATE": f"{cls.dir.name}/state", "STUDIO_INSTALLER_RUN": f"{cls.dir.name}/run", "FAKE_STEP": "0.01"}
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            cls.port = probe.getsockname()[1]
        cls.server = subprocess.Popen([sys.executable, str(HERE / "fake_host.py"), "serve", str(cls.port)], env=cls.env, stderr=subprocess.DEVNULL)
        for _ in range(50):
            if cls.code():
                break
            time.sleep(0.1)

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        cls.server.wait()
        cls.dir.cleanup()

    @classmethod
    def code(cls):
        return subprocess.run([sys.executable, str(HERE / "fake_host.py"), "code"], env=cls.env, stdout=subprocess.PIPE, check=False).stdout.decode().strip()

    def send(self, path, body=None, method="POST", **headers):
        base = {"Host": f"127.0.0.1:{self.port}", "Origin": f"http://127.0.0.1:{self.port}", "Content-Type": "application/json"}
        merged = {k.replace("_", "-"): v for k, v in {**base, **headers}.items() if v is not None}
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        data = body if isinstance(body, bytes) else json.dumps(body or {}).encode()
        if method == "POST" and "Content-Length" not in merged:
            merged["Content-Length"] = str(len(data))
        for name, value in merged.items():
            conn.putheader(name, value)
        conn.endheaders()
        try:
            if method == "POST":
                conn.send(data)
        except OSError:
            pass  # sunucu gövdeyi okumadan reddedebilir
        answer = conn.getresponse()
        text = answer.read()
        conn.close()
        return answer, json.loads(text) if "json" in answer.getheader("Content-Type", "") else text

    def login(self):
        answer, data = self.send("/api/login", {"code": self.code()})
        self.assertEqual(answer.status, 200, data)
        header = answer.getheader("Set-Cookie")
        for part in ("HttpOnly", "SameSite=Strict", "Path=/api/"):
            self.assertIn(part, header)
        return {"Cookie": header.split(";")[0], "X_Installer_Token": data["csrf"]}

    def test_listens_only_on_loopback(self):
        others = [ip for ip in facts.interface_ips()["v4"] if not ip.startswith("127.")]
        for ip in others[:1]:
            with socket.socket() as conn:
                conn.settimeout(2)
                self.assertNotEqual(conn.connect_ex((ip, self.port)), 0)

    def test_web_process_has_no_privileges(self):
        if os.geteuid() != 0:
            self.skipTest("root gerekir")
        children = Path(f"/proc/{self.server.pid}/task/{self.server.pid}/children").read_text().split()
        status = Path(f"/proc/{children[0]}/status").read_text()
        self.assertRegex(status, r"Uid:\t64861\t64861\t64861\t64861")
        self.assertRegex(status, r"CapEff:\t0{16}")
        self.assertRegex(status, r"NoNewPrivs:\t1")
        self.assertRegex(status, r"Groups:\t *\n")
        self.assertNotEqual(os.readlink(f"/proc/{children[0]}/root"), "/")
        self.assertEqual(list(Path(f"/proc/{children[0]}/root").iterdir()), [])

    def test_host_and_origin(self):
        good = self.login()
        cases = [({"Host": "saldirgan.com"}, 421), ({"Host": f"127.0.0.1.saldirgan.com:{self.port}"}, 421), ({"Origin": "http://saldirgan.com"}, 403),
                 ({"Origin": None}, 403), ({"Origin": "null"}, 403), ({"Sec_Fetch_Site": "cross-site"}, 403), ({"Content_Type": "text/plain"}, 415),
                 ({"Content_Length": "99999999"}, 413), ({"Content_Length": "-1"}, 413)]
        for headers, status in cases:
            with self.subTest(headers):
                self.assertEqual(self.send("/api/bootstrap", {}, **{**good, **headers})[0].status, status)
        self.assertEqual(self.send("/", method="GET", Host="saldirgan.com")[0].status, 421)
        self.assertEqual(self.send("/api/bootstrap", {}, **good)[0].status, 200)

    def test_session_needs_both_halves(self):
        good = self.login()
        for headers in ({}, {"Cookie": good["Cookie"]}, {"X_Installer_Token": good["X_Installer_Token"]}, {**good, "X_Installer_Token": "x"}):
            self.assertEqual(self.send("/api/bootstrap", {}, **headers)[0].status, 401)

    def test_only_listed_operations(self):
        good = self.login()
        for path in ("/api/shell", "/api/__init__", "/api/op_start", "/api/../etc/passwd", "/api/login/x", "/api/measured"):
            answer, data = self.send(path, {}, **good)
            self.assertTrue(answer.status in (400, 404) or data == {"error": "unknown_operation"}, (path, answer.status, data))
        self.assertEqual(self.send("/api/bootstrap", b"{bozuk", **good)[0].status, 400)
        self.assertEqual(self.send("/api/job", {"job": "update; id"}, **good)[1]["error"], "unknown_operation")

    def test_static_files(self):
        self.assertEqual(self.send("/", method="GET")[0].status, 200)
        for path in ("/../studio_installer/helper.py", "/%2e%2e/run.py", "/etc/passwd", "/fonts/", "/?token=x"):
            self.assertIn(self.send(path, method="GET")[0].status, (400, 404), path)
        policy = self.send("/", method="GET")[0].getheader("Content-Security-Policy")
        self.assertIn("default-src 'none'", policy)
        self.assertNotIn("unsafe", policy)

    def test_start_is_validated_again(self):
        good = self.login()
        answer, data = self.send("/api/start", {"config": {**GOOD, "container_name": "a;id"}, "admin_password": "kisa"}, **good)
        self.assertEqual((data["error"], data["errors"]["container_name"], data["errors"]["admin_password"]), ("invalid", "container_name", "password_weak"))


class Shell(unittest.TestCase):
    def cli(self, *arguments, **env):
        done = subprocess.run([sys.executable, str(REPO / "installer/run.py"), *arguments], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              env={**os.environ, **env}, check=False, timeout=60)
        return done.returncode, done.stdout.decode()

    def test_unattended_file_must_be_private(self):
        with tempfile.NamedTemporaryFile("w", suffix=".conf") as handle:
            handle.write("admin_password=x\n")
            handle.flush()
            os.chmod(handle.name, 0o644)
            code, out = self.cli("unattended", handle.name)
            self.assertEqual(code, 1)
            self.assertIn("chmod 600", out)
            os.chmod(handle.name, 0o600)
            Path(handle.name).write_text("bilinmeyen=1\n")
            code, out = self.cli("unattended", handle.name)
            self.assertIn("bilinmeyen ayar", out)

    def test_cli_needs_terminal(self):
        code, out = self.cli("cli")
        self.assertEqual(code, 1)
        self.assertIn("etkileşimli", out)

    def test_resume_without_state(self):
        with tempfile.TemporaryDirectory() as empty:
            code, out = self.cli("resume", STUDIO_INSTALLER_STATE=f"{empty}/s")
            self.assertEqual(code, 1)
            self.assertIn("Sürdürülecek", out)


if __name__ == "__main__":
    unittest.main(verbosity=1)
