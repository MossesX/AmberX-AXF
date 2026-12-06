"""Share-link primitives: tokens, passcodes, liveness and the passcode-unlock cookie. Pure: no sibling imports.

    token = new_token()                      # shown to the admin once, never stored
    h = token_hash(token)                    # what the store keeps and looks up by
    stored = hash_passcode("1234")           # scrypt$<salt hex>$<hash hex>
    check_passcode("1234", stored)           # constant-time compare
    is_live(share, now)                      # False once revoked_at is set or expires_at has passed
    cookie = sign_unlock(h, secret)          # set after a correct passcode
    verify_unlock(cookie, h, secret)         # checked on every request of a passcode share

The unlock secret comes from TT_SHARE_SECRET (`share_secret()`); without it passcode shares cannot be unlocked.
Timestamps may be datetimes, ISO-8601 strings or UTC milliseconds; naive datetimes are taken as UTC.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
import time
from datetime import datetime, timezone
from typing import Any, Mapping, Optional

TOKEN_BYTES = 32
SCRYPT_N = 2 ** 14
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_LEN = 32
SALT_BYTES = 16
UNLOCK_TTL = 30 * 24 * 3600  # seconds an unlock cookie stays good
MIN_SECRET = 32
SECRET_ENV = "TT_SHARE_SECRET"


def new_token() -> str:
    """A fresh share token: 32 random bytes, URL-safe base64 (43 characters)."""
    return secrets.token_urlsafe(TOKEN_BYTES)


def token_hash(token: str) -> str:
    """sha256 hex of the token. Only this is stored."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _scrypt(passcode: str, salt: bytes) -> bytes:
    return hashlib.scrypt(passcode.encode("utf-8"), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P,
                          dklen=SCRYPT_LEN, maxmem=64 * 1024 * 1024)


def hash_passcode(passcode: str) -> str:
    """scrypt$<salt hex>$<hash hex> with n=2**14, r=8, p=1 and a random salt."""
    salt = secrets.token_bytes(SALT_BYTES)
    return f"scrypt${salt.hex()}${_scrypt(passcode, salt).hex()}"


def check_passcode(passcode: Optional[str], stored: Optional[str]) -> bool:
    """True when passcode matches the stored hash. The digest compare is constant time; malformed input is False."""
    if not passcode or not stored or not isinstance(passcode, str) or not isinstance(stored, str):
        return False
    parts = stored.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    try:
        salt = bytes.fromhex(parts[1])
        want = bytes.fromhex(parts[2])
    except ValueError:
        return False
    if not salt or not want:
        return False
    return hmac.compare_digest(_scrypt(passcode, salt), want)


def to_datetime(value: Any) -> Optional[datetime]:
    """A timezone-aware UTC datetime from a datetime, ISO-8601 string or UTC ms number; None for empty values.
    Raises ValueError on anything else."""
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, bool):
        raise ValueError("not a time")
    elif isinstance(value, (int, float)):
        dt = datetime.fromtimestamp(value / 1000, tz=timezone.utc)
    elif isinstance(value, str):
        s = value.strip()
        if s.endswith("Z") or s.endswith("z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
    else:
        raise ValueError("not a time")
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _get(share: Any, key: str) -> Any:
    if isinstance(share, Mapping):
        return share.get(key)
    return getattr(share, key, None)


def state(share: Any, now: Any = None) -> str:
    """'revoked', 'expired' or 'live'. Revoked wins over expired. An unreadable expires_at counts as expired."""
    if _get(share, "revoked_at"):
        return "revoked"
    expires = _get(share, "expires_at")
    if expires is not None and expires != "":
        current = to_datetime(now) if now is not None else datetime.now(timezone.utc)
        try:
            if to_datetime(expires) <= current:
                return "expired"
        except (ValueError, OverflowError, OSError):
            return "expired"
    return "live"


def is_live(share: Any, now: Any = None) -> bool:
    """False when the share is missing, revoked, or its expires_at has passed (at `now`, default the current time)."""
    if not share:
        return False
    return state(share, now) == "live"


def share_secret(env: Optional[Mapping[str, str]] = None) -> str:
    """TT_SHARE_SECRET, or '' when it is unset or shorter than 32 characters (then unlocks are refused)."""
    env = os.environ if env is None else env
    s = (env.get(SECRET_ENV) or "").strip()
    return s if len(s) >= MIN_SECRET else ""


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def _mac(token_hash_: str, expires: int, secret: str) -> str:
    msg = f"tt-unlock|{token_hash_}|{expires}".encode("utf-8")
    return _b64(hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).digest())


def sign_unlock(token_hash_: str, secret: str, now: Optional[float] = None, ttl: int = UNLOCK_TTL) -> str:
    """Cookie value proving the passcode of this share was entered: '<expires unix>.<HMAC-SHA256>'.
    Bound to the token hash, so it unlocks one share only, and dies with the share's hash."""
    if not secret:
        raise ValueError(f"{SECRET_ENV} is not set")
    expires = int((time.time() if now is None else now) + ttl)
    return f"{expires}.{_mac(token_hash_, expires, secret)}"


def verify_unlock(cookie: Optional[str], token_hash_: str, secret: str, now: Optional[float] = None) -> bool:
    """True when cookie was signed for this token hash with this secret and has not run out."""
    if not cookie or not secret or not token_hash_ or not isinstance(cookie, str):
        return False
    head, sep, mac = cookie.partition(".")
    if not sep or not head.isdigit():
        return False
    expires = int(head)
    if expires <= (time.time() if now is None else now):
        return False
    return hmac.compare_digest(_mac(token_hash_, expires, secret).encode(), mac.encode())
