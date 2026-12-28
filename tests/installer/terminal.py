#!/usr/bin/env python3
"""Terminal kurulumu uçtan uca: --check, --cli, --unattended, --resume.

Gerçek komut satırı, gerçek motor süreci, gerçek durum dosyası; yalnız adımlar
sunucuya dokunmaz (fake_host.py). Etkileşimli kısımlar gerçek bir pty ile sürülür.
"""
import json
import os
import pty
import re
import select
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HOST = Path(__file__).with_name("fake_host.py")
PASSWORD = "Deneme-Parola-4471-uzun"
CONFIG = f"admin_email=yonetici@example.org\nadmin_password={PASSWORD}\ndomain=example.org\npublic_ip=203.0.113.10\n"


class Terminal(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.state = Path(self.temp.name) / "state"
        self.env = {**os.environ, "STUDIO_INSTALLER_STATE": str(self.state), "STUDIO_INSTALLER_RUN": f"{self.temp.name}/run",
                    "FAKE_STEP": "0.05", "NO_COLOR": "1"}

    def run_plain(self, *arguments, **env):
        done = subprocess.run([sys.executable, str(HOST), "terminal", *arguments], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, env={**self.env, **env}, check=False, timeout=90)
        return done.returncode, done.stdout.decode()

    def run_tty(self, arguments, answers, stop_at=None, **env):
        """answers: (beklenen soru, yanıt). Sorular bu sırayla gelmezse test durur. stop_at görülünce Ctrl+C."""
        pid, fd = pty.fork()
        if pid == 0:
            os.environ.update(self.env, **env)
            os.execv(sys.executable, [sys.executable, str(HOST), "terminal", *arguments])
        out, mark, answers, deadline = "", 0, list(answers), time.time() + 30
        while time.time() < deadline:
            if not select.select([fd], [], [], 1)[0]:
                continue
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            out += data.decode("utf-8", "replace")
            if answers and re.search(answers[0][0], out[mark:]):
                mark = len(out)
                os.write(fd, (answers.pop(0)[1] + "\n").encode())
            if stop_at and stop_at in out:
                stop_at = None
                os.kill(pid, signal.SIGINT)
        else:
            os.kill(pid, signal.SIGKILL)
        code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
        self.assertEqual(answers, [], f"sorulmayan sorular var\n{out}")
        return code, out

    def config(self, text=CONFIG):
        path = Path(self.temp.name) / "kurulum.conf"
        path.write_text(text)
        path.chmod(0o600)
        return str(path)

    def saved(self):
        return json.loads(next(self.state.glob("*state*.json")).read_text())

    def wait_done(self):
        for _ in range(200):
            if self.saved()["status"] not in ("starting", "running"):
                return self.saved()["status"]
            time.sleep(0.1)
        return "zaman aşımı"

    def no_password_left(self, out):
        self.assertNotIn(PASSWORD, out)
        for path in self.state.rglob("*"):
            if path.is_file():
                self.assertNotIn(PASSWORD.encode(), path.read_bytes(), path)

    def test_check_changes_nothing(self):
        code, out = self.run_plain("check")
        self.assertEqual(code, 0, out)
        self.assertIn("Ubuntu 24.04.3", out)
        code, out = self.run_plain("check", FAKE_BUSY="1")
        self.assertEqual(code, 1, out)
        self.assertIn("exim4", out)
        self.assertFalse(self.state.exists())

    def test_questions(self):
        code, out = self.run_tty(["cli"], [
            ("Studio Panel\\]", ""), ("core-panel\\]", "a;id"), ("core-panel\\]|a;id\\]", "core-panel"), ("devuser\\]", ""),
            ("203.0.113.10\\]", "8.8.8.8"), ("\\]: ", "203.0.113.10"), ("\\(e/h\\)", "h"), (": $", "example.org"),
            ("ns1.example.org\\]", ""), (": $", "ns2.example.org"), ("admin@example.org\\]", ""), ("admin\\]", ""),
            (": $", "123"), ("\\(e/h\\)", "h"), (": $", PASSWORD), (": $", "baska-bir-parola"), (": $", PASSWORD), (": $", PASSWORD),
            ("\\(e/h\\)", ""), ("\\(e/h\\)", ""), ("\\(e/h\\)", "h"), ("\\(e/h\\)", "e"),
        ])
        self.assertEqual(code, 0, out)
        self.assertEqual(self.saved()["status"], "done")
        self.assertEqual((self.saved()["config"]["domain"], self.saved()["config"]["swap"], self.saved()["config"]["security"]), ("example.org", False, False))
        self.no_password_left(out)
        code, again = self.run_tty(["cli"], [])
        self.assertEqual(code, 1, again)

    def test_unattended_fails_then_resumes(self):
        env = {"FAKE_FAIL": "packages"}
        code, out = self.run_plain("unattended", self.config(), **env)
        self.assertEqual(code, 1, out)
        self.assertIn("--resume", out)
        failed = [s["id"] for s in self.saved()["steps"] if s["status"] == "failed"]
        self.assertEqual(failed, ["packages"])
        code, out = self.run_plain("unattended", self.config(), **env)
        self.assertEqual(code, 1, out)
        self.assertIn("--resume", out)
        code, out = self.run_plain("resume", **env)
        self.assertEqual(code, 0, out)
        self.no_password_left(out)
        self.assertEqual(self.run_plain("resume")[0], 1)

    def test_resume_asks_lost_password(self):
        self.run_plain("unattended", self.config(), FAKE_FAIL="packages")
        for path in Path(f"{self.temp.name}/run").rglob("*secret*"):
            path.unlink()
        code, out = self.run_plain("resume", FAKE_FAIL="packages")
        self.assertEqual(code, 1, out)
        code, out = self.run_tty(["resume"], [(": $", PASSWORD), (": $", PASSWORD)], FAKE_FAIL="packages")
        self.assertEqual(code, 0, out)
        self.no_password_left(out)

    def test_interrupt_only_stops_watching(self):
        code, out = self.run_tty(["unattended", self.config()], [], stop_at="[ 3/", FAKE_STEP="0.6")
        self.assertEqual(code, 130, out)
        self.assertIn(self.saved()["status"], ("starting", "running"))
        code, out = self.run_plain("unattended", self.config(), FAKE_STEP="0.6")
        self.assertEqual(code, 1, out)
        self.assertEqual(self.run_plain("resume", FAKE_STEP="0.6")[0], 0)
        self.assertEqual(self.wait_done(), "done")

    def test_unattended_rejects_bad_files(self):
        for text, expected in ((CONFIG.replace(PASSWORD, "12345678901"), "admin_password"), (CONFIG.replace("example.org\npublic", "-x-\npublic"), "domain"),
                               (CONFIG + "bilinmeyen=1\n", "bilinmeyen")):
            code, out = self.run_plain("unattended", self.config(text))
            self.assertEqual(code, 1, out)
            self.assertIn(expected, out)
        code, out = self.run_plain("unattended", self.config(), FAKE_BUSY="1")
        self.assertEqual(code, 1, out)
        self.assertEqual(list(self.state.glob("*state*.json")), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
