"""server/routers/shares.py with a fake store: python3 -m pytest apps/text-threads/server/tests"""
from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

APP_DIR = Path(__file__).resolve().parents[2]  # apps/text-threads
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server import sharing  # noqa: E402
from server.routers import shares as shares_router  # noqa: E402

ADMIN = {"x-test-admin": "1"}
PUBLIC = "https://johnny.example.test"


def iso(dt):
    return dt.isoformat()


class FakeStore:
    """The store's share methods, in memory, with the same row shape as store_parts/shares.py (hashes kept apart)."""

    def __init__(self) -> None:
        self.threads = {
            1: {"id": 1, "name": "Johnny", "custom_name": None, "display_name": "Johnny"},
            2: {"id": 2, "name": "Group", "custom_name": "Family", "display_name": "Family"},
        }
        self.shares: dict[int, dict] = {}
        self.next_id = 1
        self.calls: list[tuple] = []

    def get_thread(self, id):
        return self.threads.get(id)

    def list_threads(self):
        return list(self.threads.values())

    def create_share(self, thread_id, token_hash, passcode_hash=None, expires_at=None):
        self.calls.append(("create_share", thread_id, token_hash, passcode_hash, expires_at))
        sid = self.next_id
        self.next_id += 1
        self.shares[sid] = {
            "id": sid, "thread_id": thread_id, "token_hash": token_hash, "passcode_hash": passcode_hash,
            "expires_at": iso(expires_at) if expires_at else None, "revoked_at": None,
            "created_at": iso(datetime.now(timezone.utc)),
        }
        return sid

    def _public(self, s):
        row = {k: v for k, v in s.items() if k not in ("token_hash", "passcode_hash")}
        row["has_passcode"] = s["passcode_hash"] is not None
        row["live"] = sharing.is_live(s)
        return row

    def list_shares(self, thread_id=None):
        self.calls.append(("list_shares", thread_id))
        rows = [s for s in self.shares.values() if thread_id is None or s["thread_id"] == thread_id]
        return [self._public(s) for s in sorted(rows, key=lambda s: -s["id"])]

    def revoke_share(self, id):
        self.calls.append(("revoke_share", id))
        s = self.shares.get(id)
        if s is None:
            return False
        s["revoked_at"] = s["revoked_at"] or iso(datetime.now(timezone.utc))
        return True

    def get_share_by_token_hash(self, h):
        for s in self.shares.values():
            if s["token_hash"] == h:
                return s
        return None


def fake_require_admin(request: Request):
    if request.headers.get("x-test-admin") != "1":
        raise HTTPException(status_code=401, detail="sign in")
    return {"name": "test", "role": "admin"}


@pytest.fixture()
def world():
    store = FakeStore()
    ctx = SimpleNamespace(store=store, config=SimpleNamespace(public_url=PUBLIC + "/"), require_admin=fake_require_admin)
    app = FastAPI()
    app.include_router(shares_router.build_router(ctx))
    return SimpleNamespace(client=TestClient(app), store=store)


@pytest.mark.parametrize("method,path", [
    ("post", "/api/threads/1/shares"), ("get", "/api/shares"), ("delete", "/api/shares/1"),
])
def test_every_route_needs_an_admin(world, method, path):
    res = getattr(world.client, method)(path)
    assert res.status_code == 401
    assert not [c for c in world.store.calls if c[0] in ("create_share", "revoke_share")]


def test_create_returns_token_once_and_stores_only_its_hash(world):
    res = world.client.post("/api/threads/1/shares", json={}, headers=ADMIN)
    assert res.status_code == 201
    out = res.json()
    token = out["token"]
    assert len(token) == 43
    assert out == {"id": 1, "threadId": 1, "token": token, "url": f"{PUBLIC}/s/{token}",
                   "expiresAt": None, "hasPasscode": False}
    stored = world.store.shares[1]
    assert stored["token_hash"] == sharing.token_hash(token)
    assert token not in str(stored)
    listed = world.client.get("/api/shares", headers=ADMIN).json()
    assert token not in str(listed)


def test_create_without_body(world):
    res = world.client.post("/api/threads/2/shares", headers=ADMIN)
    assert res.status_code == 201 and res.json()["threadId"] == 2


def test_create_with_passcode_and_expiry(world):
    when = datetime.now(timezone.utc) + timedelta(days=7)
    res = world.client.post("/api/threads/1/shares", headers=ADMIN,
                            json={"expiresAt": when.isoformat().replace("+00:00", "Z"), "passcode": "4321"})
    assert res.status_code == 201
    out = res.json()
    assert out["hasPasscode"] is True
    assert sharing.to_datetime(out["expiresAt"]) == when
    _, tid, _, passcode_hash, expires_at = world.store.calls[-1]
    assert tid == 1 and expires_at == when and expires_at.tzinfo is not None
    assert passcode_hash.startswith("scrypt$") and "4321" not in passcode_hash
    assert sharing.check_passcode("4321", passcode_hash)


def test_create_accepts_ms_expiry(world):
    when = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(hours=2)
    res = world.client.post("/api/threads/1/shares", headers=ADMIN, json={"expiresAt": int(when.timestamp() * 1000)})
    assert res.status_code == 201
    assert sharing.to_datetime(res.json()["expiresAt"]) == when


@pytest.mark.parametrize("body", [
    {"expiresAt": "not a date"},
    {"expiresAt": "2020-01-01T00:00:00Z"},
    {"passcode": 1234},
    {"passcode": "x" * 201},
])
def test_create_rejects_bad_input(world, body):
    res = world.client.post("/api/threads/1/shares", headers=ADMIN, json=body)
    assert res.status_code == 400
    assert not world.store.shares


@pytest.mark.parametrize("tid", ["99", "abc", "0", "-1"])
def test_create_unknown_thread_is_404(world, tid):
    res = world.client.post(f"/api/threads/{tid}/shares", headers=ADMIN, json={})
    assert res.status_code == 404
    assert not world.store.shares


def test_new_share_revokes_the_live_one_of_that_thread_only(world):
    first = world.client.post("/api/threads/1/shares", headers=ADMIN, json={}).json()
    other = world.client.post("/api/threads/2/shares", headers=ADMIN, json={}).json()
    second = world.client.post("/api/threads/1/shares", headers=ADMIN, json={}).json()
    assert second["token"] != first["token"]
    s = world.store.shares
    assert s[first["id"]]["revoked_at"] is not None
    assert s[other["id"]]["revoked_at"] is None
    assert s[second["id"]]["revoked_at"] is None
    assert ("revoke_share", first["id"]) in world.store.calls
    assert ("list_shares", 1) in world.store.calls


def test_new_share_leaves_already_dead_shares_alone(world):
    first = world.client.post("/api/threads/1/shares", headers=ADMIN, json={}).json()
    world.store.shares[first["id"]]["expires_at"] = "2020-01-01T00:00:00+00:00"
    world.store.calls.clear()
    world.client.post("/api/threads/1/shares", headers=ADMIN, json={})
    assert not [c for c in world.store.calls if c[0] == "revoke_share"]


def test_list_shows_thread_names_and_states(world):
    a = world.client.post("/api/threads/1/shares", headers=ADMIN, json={"passcode": "p"}).json()
    b = world.client.post("/api/threads/2/shares", headers=ADMIN, json={}).json()
    c = world.client.post("/api/threads/1/shares", headers=ADMIN, json={}).json()  # revokes a
    world.store.shares[b["id"]]["expires_at"] = "2020-01-01T00:00:00+00:00"
    res = world.client.get("/api/shares", headers=ADMIN)
    assert res.status_code == 200
    rows = {r["id"]: r for r in res.json()}
    assert [r["id"] for r in res.json()] == [c["id"], b["id"], a["id"]]
    assert rows[a["id"]]["state"] == "revoked" and rows[a["id"]]["hasPasscode"] is True
    assert rows[a["id"]]["revokedAt"] is not None
    assert rows[b["id"]]["state"] == "expired" and rows[b["id"]]["threadName"] == "Family"
    assert rows[c["id"]]["state"] == "live" and rows[c["id"]]["threadName"] == "Johnny"
    assert set(rows[c["id"]]) == {"id", "threadId", "threadName", "expiresAt", "revokedAt", "createdAt",
                                  "hasPasscode", "state"}


def test_list_empty(world):
    assert world.client.get("/api/shares", headers=ADMIN).json() == []


def test_delete_revokes_at_once(world):
    out = world.client.post("/api/threads/1/shares", headers=ADMIN, json={}).json()
    h = sharing.token_hash(out["token"])
    assert sharing.is_live(world.store.get_share_by_token_hash(h))
    res = world.client.delete(f"/api/shares/{out['id']}", headers=ADMIN)
    assert res.status_code == 200 and res.json() == {"ok": True, "id": out["id"]}
    assert not sharing.is_live(world.store.get_share_by_token_hash(h))
    rows = world.client.get("/api/shares", headers=ADMIN).json()
    assert rows[0]["state"] == "revoked"


@pytest.mark.parametrize("sid", ["42", "nope", "0"])
def test_delete_unknown_share_is_404(world, sid):
    assert world.client.delete(f"/api/shares/{sid}", headers=ADMIN).status_code == 404
