"""Günlüğe yazılan her satır buradan geçer."""
import re

PATTERNS = (
    (re.compile(r"(://[^/\s:@]+:)[^@\s/]+(@)"), r"\1***\2"),
    (re.compile(r"(?i)\b([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|PAROLA)[A-Z0-9_]*\s*[=:]\s*)(\"[^\"]*\"|'[^']*'|\S+)"), r"\1***"),
    (re.compile(r"(?i)(authorization:\s*\w+\s+)\S+"), r"\1***"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*"), "***"),
)
# Terminal renkleri ve imleç hareketleri; satır sonu ve sekme kalır.
CONTROL = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|[\x00-\x08\x0b-\x1f\x7f]")


class Redactor:
    def __init__(self, values=()):
        self.values = sorted({v for v in values if v and len(v) >= 4}, key=len, reverse=True)

    def __call__(self, text: str) -> str:
        text = CONTROL.sub("", text)
        for value in self.values:
            text = text.replace(value, "***")
        for pattern, replacement in PATTERNS:
            text = pattern.sub(replacement, text)
        return text
