"""Tek kullanımlık giriş kodu ve oturum. Ayrıcalıklı süreçte durur; web süreci yalnız taşır."""
import hashlib
import hmac
import secrets
import time

ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
CODE_TTL = 15 * 60
IDLE_TTL = 30 * 60
MAX_AGE = 12 * 3600
ATTEMPTS_PER_CODE = 5
ATTEMPT_WINDOW, ATTEMPTS_PER_WINDOW = 60, 10


def digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


class Sessions:
    def __init__(self, clock=time.time):
        self.clock = clock
        self.code = None      # (özet, bitiş, kalan deneme)
        self.session = None   # (çerez özeti, csrf özeti, açılış, son kullanım)
        self.attempts = []

    def new_code(self) -> str:
        """Yeni kod öncekini geçersiz kılar. 12 karakter, yaklaşık 59 bit."""
        raw = "".join(secrets.choice(ALPHABET) for _ in range(12))
        self.code = (digest(raw), self.clock() + CODE_TTL, ATTEMPTS_PER_CODE)
        return "-".join(raw[i:i + 4] for i in range(0, 12, 4))

    def login(self, code: str):
        """(çerez, csrf) ya da hata kodu. Yeni giriş eski oturumu kapatır."""
        now = self.clock()
        self.attempts = [t for t in self.attempts if t > now - ATTEMPT_WINDOW]
        if len(self.attempts) >= ATTEMPTS_PER_WINDOW:
            return "too_many"
        self.attempts.append(now)
        if not self.code or self.code[1] <= now:
            self.code = None
            return "code_expired"
        wanted, expires, left = self.code
        cleaned = "".join(ch for ch in str(code).upper() if ch.isalnum())[:64]
        if not hmac.compare_digest(digest(cleaned), wanted):
            self.code = (wanted, expires, left - 1) if left > 1 else None
            return "code_wrong" if left > 1 else "code_expired"
        self.code = None
        cookie, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        self.session = (digest(cookie), digest(csrf), now, now)
        return cookie, csrf

    def valid(self, cookie: str, csrf: str) -> bool:
        """İkisi birden gerekir: çerez porta göre ayrılmaz, csrf ise yalnız bu sayfadadır."""
        if not self.session:
            return False
        now = self.clock()
        cookie_hash, csrf_hash, opened, used = self.session
        if now - used > IDLE_TTL or now - opened > MAX_AGE:
            self.session = None
            return False
        good = hmac.compare_digest(digest(cookie or ""), cookie_hash) & hmac.compare_digest(digest(csrf or ""), csrf_hash)
        if good:
            self.session = (cookie_hash, csrf_hash, opened, now)
        return bool(good)

    def close(self) -> None:
        self.code = self.session = None
