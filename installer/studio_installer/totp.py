"""İki adımlı giriş anahtarı (RFC 6238). Panel ile aynı biçim: apps/api/src/lib/totp.ts."""
import base64
import hashlib
import hmac
import secrets
import struct
import time
from urllib.parse import quote


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode()


def code_at(secret: str, step: int) -> str:
    digest = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 15
    return f"{(struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def verify(secret: str, code: str, now=None) -> bool:
    current = int((time.time() if now is None else now) // 30)
    return any(hmac.compare_digest(code_at(secret, current + drift), code) for drift in (-1, 0, 1))


def uri(secret: str, issuer: str, email: str) -> str:
    return f"otpauth://totp/{quote(f'{issuer}:{email}', safe='')}?secret={secret}&issuer={quote(issuer, safe='')}"


def recovery_codes(count: int = 10) -> list:
    codes = (base64.b32encode(secrets.token_bytes(10)).decode() for _ in range(count))
    return ["-".join(code[i:i + 4] for i in range(0, 16, 4)) for code in codes]
