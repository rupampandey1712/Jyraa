"""Authenticator-app second factor: TOTP codes (RFC 6238) and recovery codes.

Secrets are stored encrypted (Fernet, key derived with HKDF) so a database
leak alone does not hand out everyone's second factor. Recovery codes are
stored as keyed hashes and each works once.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import struct
import time
from typing import Optional
from urllib.parse import quote, urlencode

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.config import settings

STEP_SECONDS = 30
DIGITS = 6
# Accept the previous and next code too, for clocks a little out of step.
DRIFT_STEPS = 1
RECOVERY_CODE_COUNT = 10


class MfaKeyError(RuntimeError):
    """The stored secret cannot be decrypted (the encryption key changed)."""


# ---------------------------------------------------------------------------
# TOTP
# ---------------------------------------------------------------------------

def new_secret() -> str:
    """A random 160-bit secret in the base32 form authenticator apps expect."""
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def _secret_bytes(secret: str) -> bytes:
    cleaned = secret.replace(" ", "").upper()
    return base64.b32decode(cleaned + "=" * (-len(cleaned) % 8))


def hotp(secret: str, counter: int, digits: int = DIGITS) -> str:
    digest = hmac.new(_secret_bytes(secret), struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(value % (10 ** digits)).zfill(digits)


def time_step(at: Optional[float] = None) -> int:
    return int((time.time() if at is None else at) // STEP_SECONDS)


def totp(secret: str, at: Optional[float] = None) -> str:
    return hotp(secret, time_step(at))


def verify_totp(secret: str, code: str, last_used_step: Optional[int] = None, at: Optional[float] = None) -> Optional[int]:
    """Return the matching time step, or None.

    A step at or before ``last_used_step`` is refused, so a code that was just
    used (or an older one) cannot be replayed by someone watching.
    """
    code = "".join(ch for ch in (code or "") if ch.isdigit())
    if len(code) != DIGITS:
        return None
    current = time_step(at)
    for step in range(current - DRIFT_STEPS, current + DRIFT_STEPS + 1):
        if last_used_step is not None and step <= last_used_step:
            continue
        if hmac.compare_digest(hotp(secret, step), code):
            return step
    return None


def provisioning_uri(secret: str, account: str, issuer: Optional[str] = None) -> str:
    """The otpauth:// link authenticator apps import (also what a QR code encodes)."""
    issuer = issuer or settings.mfa_issuer
    label = quote(f"{issuer}:{account}")
    query = urlencode({"secret": secret, "issuer": issuer, "algorithm": "SHA1", "digits": DIGITS, "period": STEP_SECONDS})
    return f"otpauth://totp/{label}?{query}"


# ---------------------------------------------------------------------------
# Secret storage
# ---------------------------------------------------------------------------

def _derive(info: bytes) -> bytes:
    material = (settings.mfa_encryption_key or settings.secret_key).encode("utf-8")
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(material)


def _fernet() -> Fernet:
    return Fernet(base64.urlsafe_b64encode(_derive(b"zyraa-mfa-secret-v1")))


def encrypt_secret(secret: str) -> str:
    return _fernet().encrypt(secret.encode("ascii")).decode("ascii")


def decrypt_secret(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("ascii")
    except (InvalidToken, ValueError) as exc:
        raise MfaKeyError(
            "This account's authenticator cannot be read: the encryption key changed. "
            "An administrator must reset multi-factor authentication for it."
        ) from exc


# ---------------------------------------------------------------------------
# Recovery codes
# ---------------------------------------------------------------------------

_RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # no 0/o, 1/l/i look-alikes


def _normalize_recovery(code: str) -> str:
    return "".join(ch for ch in (code or "").lower() if ch.isalnum())


def _hash_recovery(code: str) -> str:
    return hmac.new(_derive(b"zyraa-mfa-recovery-v1"), _normalize_recovery(code).encode("ascii"), hashlib.sha256).hexdigest()


def new_recovery_codes(count: int = RECOVERY_CODE_COUNT) -> tuple[list[str], str]:
    """Fresh codes to show the user once, and the JSON of their hashes to store."""
    codes = []
    for _ in range(count):
        raw = "".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(10))
        codes.append(f"{raw[:5]}-{raw[5:]}")
    return codes, json.dumps([_hash_recovery(code) for code in codes])


def recovery_codes_left(stored: Optional[str]) -> int:
    try:
        return len(json.loads(stored or "[]"))
    except ValueError:
        return 0


def consume_recovery_code(stored: Optional[str], code: str) -> Optional[str]:
    """If ``code`` is an unused recovery code, return the stored JSON without it."""
    if len(_normalize_recovery(code)) != 10:
        return None
    try:
        hashes_left: list[str] = json.loads(stored or "[]")
    except ValueError:
        return None
    candidate = _hash_recovery(code)
    for index, stored_hash in enumerate(hashes_left):
        if hmac.compare_digest(stored_hash, candidate):
            return json.dumps(hashes_left[:index] + hashes_left[index + 1:])
    return None
