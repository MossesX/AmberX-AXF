"""server/sharing.py: python3 -m pytest apps/text-threads/server/tests"""
from __future__ import annotations

import hashlib
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

APP_DIR = Path(__file__).resolve().parents[2]  # apps/text-threads
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server import sharing  # noqa: E402

SECRET = "s" * 40
NOW = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)


def test_new_token_is_long_random_and_url_safe():
    tokens = {sharing.new_token() for _ in range(50)}
    assert len(tokens) == 50
    for t in tokens:
        assert len(t) == 43
        assert all(c.isalnum() or c in "-_" for c in t)


def test_token_hash_is_sha256_hex():
    assert sharing.token_hash("abc") == hashlib.sha256(b"abc").hexdigest()
    assert len(sharing.token_hash(sharing.new_token())) == 64


def test_passcode_hash_format_and_check():
    stored = sharing.hash_passcode("open sesame \U0001F600")
    kind, salt, digest = stored.split("$")
    assert kind == "scrypt" and len(bytes.fromhex(salt)) == 16 and len(bytes.fromhex(digest)) == 32
    expect = hashlib.scrypt("open sesame \U0001F600".encode(), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1, dklen=32)
    assert digest == expect.hex()
    assert sharing.check_passcode("open sesame \U0001F600", stored)
    assert not sharing.check_passcode("open sesame", stored)
    assert sharing.hash_passcode("x") != sharing.hash_passcode("x")  # salted


@pytest.mark.parametrize("stored", [None, "", "plain", "scrypt$zz$00", "bcrypt$00$00", "scrypt$$", "scrypt$00"])
def test_check_passcode_refuses_malformed(stored):
    assert not sharing.check_passcode("1234", stored)


def test_check_passcode_refuses_empty_passcode():
    stored = sharing.hash_passcode("1234")
    assert not sharing.check_passcode("", stored)
    assert not sharing.check_passcode(None, stored)


def test_is_live_states():
    assert sharing.is_live({"revoked_at": None, "expires_at": None}, NOW)
    assert sharing.is_live({"expires_at": NOW + timedelta(seconds=1)}, NOW)
    assert not sharing.is_live({"expires_at": NOW}, NOW)
    assert not sharing.is_live({"expires_at": NOW - timedelta(days=1)}, NOW)
    assert not sharing.is_live({"revoked_at": "2026-12-01T00:00:00+00:00"}, NOW)
    assert not sharing.is_live({"revoked_at": NOW, "expires_at": NOW + timedelta(days=9)}, NOW)
    assert not sharing.is_live(None, NOW)


def test_is_live_reads_iso_strings_ms_and_naive_times():
    assert sharing.is_live({"expires_at": "2026-12-07T00:00:00Z"}, NOW)
    assert not sharing.is_live({"expires_at": "2026-12-06T11:59:59+00:00"}, NOW)
    assert sharing.is_live({"expires_at": "2026-12-06T07:30:00-05:00"}, NOW)  # 12:30 UTC
    assert not sharing.is_live({"expires_at": "2026-12-06T07:30:00-04:00"}, NOW)  # 11:30 UTC
    ms = int((NOW + timedelta(hours=1)).timestamp() * 1000)
    assert sharing.is_live({"expires_at": ms}, NOW)
    assert sharing.is_live({"expires_at": datetime(2026, 12, 6, 13, 0)}, NOW)  # naive = UTC


def test_state_and_unreadable_expiry():
    assert sharing.state({"revoked_at": NOW, "expires_at": NOW - timedelta(days=1)}, NOW) == "revoked"
    assert sharing.state({"expires_at": NOW - timedelta(days=1)}, NOW) == "expired"
    assert sharing.state({"expires_at": "nonsense"}, NOW) == "expired"
    assert sharing.state({}, NOW) == "live"
    assert sharing.state({"expires_at": NOW + timedelta(days=1)}) == "live"  # default now


def test_unlock_cookie_round_trip():
    h = sharing.token_hash("tok")
    cookie = sharing.sign_unlock(h, SECRET, now=1000)
    assert sharing.verify_unlock(cookie, h, SECRET, now=1001)
    assert not sharing.verify_unlock(cookie, sharing.token_hash("other"), SECRET, now=1001)
    assert not sharing.verify_unlock(cookie, h, "t" * 40, now=1001)
    assert not sharing.verify_unlock(cookie, h, SECRET, now=1000 + sharing.UNLOCK_TTL)


def test_unlock_cookie_tampering():
    h = sharing.token_hash("tok")
    cookie = sharing.sign_unlock(h, SECRET, now=1000)
    head, mac = cookie.split(".")
    assert not sharing.verify_unlock(f"{int(head) + 999999}.{mac}", h, SECRET, now=1001)
    for bad in (None, "", "abc", "123", ".x", f"{head}.", f"x{head}.{mac}"):
        assert not sharing.verify_unlock(bad, h, SECRET, now=1001)
    assert not sharing.verify_unlock(cookie, h, "", now=1001)
    with pytest.raises(ValueError):
        sharing.sign_unlock(h, "")


def test_share_secret_from_env():
    assert sharing.share_secret({"TT_SHARE_SECRET": SECRET}) == SECRET
    assert sharing.share_secret({"TT_SHARE_SECRET": "short"}) == ""
    assert sharing.share_secret({}) == ""
