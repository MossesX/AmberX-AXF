"""Chunked upload API with a fake ctx: python3 -m pytest apps/text-threads/server/tests/test_uploads.py"""
from __future__ import annotations

import hashlib
import os
import sys
import threading
import tracemalloc
import types
from pathlib import Path

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

APP_DIR = Path(__file__).resolve().parents[2]  # apps/text-threads
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from server import upload_store  # noqa: E402
from server.routers import uploads  # noqa: E402
from server.upload_store import UploadError, UploadStore, make_id, parse_id, safe_name  # noqa: E402

CHUNK = 1024
ADMIN = {"x-test-admin": "yes"}


class FakeStore:
    def __init__(self) -> None:
        self.imports: list[tuple[str, int]] = []
        self.updates: list[tuple[int, dict]] = []
        self.fail_create = False

    def create_import(self, filename: str, size: int) -> int:
        if self.fail_create:
            raise RuntimeError("database down")
        self.imports.append((filename, size))
        return len(self.imports)

    def update_import(self, id: int, **fields) -> bool:
        self.updates.append((id, fields))
        return True


class FakeConfig:
    def __init__(self, data_dir: Path, chunk_bytes: int = CHUNK) -> None:
        self.data_dir = data_dir
        self.chunk_bytes = chunk_bytes


def require_admin(x_test_admin: str | None = Header(default=None)) -> dict:
    if x_test_admin != "yes":
        raise HTTPException(status_code=401, detail="sign in")
    return {"email": "admin@example.test"}


class FakeCtx:
    def __init__(self, data_dir: Path, chunk_bytes: int = CHUNK) -> None:
        self.store = FakeStore()
        self.config = FakeConfig(data_dir, chunk_bytes)
        self.require_admin = require_admin


@pytest.fixture
def started(monkeypatch):
    """Replaces server.importer with a fake that records what it was asked to import."""
    calls: list[dict] = []
    fake = types.ModuleType("server.importer")

    def start_import_background(path, import_id, store, config, **kwargs):
        calls.append({"path": path, "import_id": import_id, "bytes": Path(path).read_bytes()})
        return threading.Thread(target=lambda: None)

    fake.start_import_background = start_import_background
    monkeypatch.setitem(sys.modules, "server.importer", fake)
    return calls


@pytest.fixture
def ctx(tmp_path):
    return FakeCtx(tmp_path / "data")


@pytest.fixture
def client(ctx):
    app = FastAPI()
    app.include_router(uploads.build_router(ctx))
    with TestClient(app, headers=ADMIN) as c:
        c.uploads_root = ctx.config.data_dir / "uploads"
        yield c


def payload(n: int) -> bytes:
    return bytes((i * 7 + 3) % 251 for i in range(n))


def chunks_of(data: bytes, size: int = CHUNK) -> list[bytes]:
    return [data[i : i + size] for i in range(0, len(data), size)]


def start(client, data: bytes, name: str = "sms-2026.xml", fp: str = "fp-1") -> dict:
    r = client.post("/api/uploads", json={"filename": name, "size": len(data), "fingerprint": fp})
    assert r.status_code == 200, r.text
    return r.json()


# -- the whole flow ---------------------------------------------------------


def test_full_upload_assembles_and_starts_import(client, ctx, started):
    data = payload(CHUNK * 3 + 100)
    up = start(client, data)
    assert up["chunkBytes"] == CHUNK
    assert up["received"] == []
    assert up["totalChunks"] == 4
    assert up["size"] == len(data)

    for n, piece in reversed(list(enumerate(chunks_of(data)))):  # any order works
        r = client.put(f"/api/uploads/{up['id']}/chunks/{n}", content=piece)
        assert r.status_code == 200, r.text
    assert client.get(f"/api/uploads/{up['id']}").json()["received"] == [0, 1, 2, 3]

    r = client.post(f"/api/uploads/{up['id']}/complete")
    assert r.status_code == 200, r.text
    assert r.json() == {"importId": 1}
    assert ctx.store.imports == [("sms-2026.xml", len(data))]

    assert len(started) == 1
    assert started[0]["import_id"] == 1
    assert started[0]["bytes"] == data
    path = Path(started[0]["path"])
    assert path.parent == ctx.config.data_dir / "uploads" / "files"
    assert path.name == "1-sms-2026.xml"
    assert oct(path.stat().st_mode & 0o777) == oct(0o600)

    # chunks are gone, the upload is finished
    assert not (ctx.config.data_dir / "uploads" / up["id"]).exists()
    assert client.get(f"/api/uploads/{up['id']}").status_code == 404
    assert client.post(f"/api/uploads/{up['id']}/complete").status_code == 404


def test_same_fingerprint_resumes(client):
    data = payload(CHUNK * 2 + 1)
    up = start(client, data)
    client.put(f"/api/uploads/{up['id']}/chunks/1", content=chunks_of(data)[1])

    again = start(client, data)
    assert again["id"] == up["id"]
    assert again["received"] == [1]

    other = start(client, data, fp="fp-2")
    assert other["id"] != up["id"]
    assert other["received"] == []


def test_chunk_is_idempotent(client):
    data = payload(CHUNK * 2)
    up = start(client, data)
    for _ in range(3):
        r = client.put(f"/api/uploads/{up['id']}/chunks/0", content=data[:CHUNK])
        assert r.status_code == 200
        assert r.json() == {"n": 0, "received": [0]}
    files = sorted(os.listdir(upload_dir(client, up["id"])))
    assert files == ["000000.chunk"]


def upload_dir(client, upload_id: str) -> Path:
    """Where the router keeps the chunks of an upload: <data_dir>/uploads/<id>."""
    return client.uploads_root / upload_id


# -- size checks ------------------------------------------------------------


def test_wrong_chunk_sizes_are_refused_and_leave_nothing(client):
    data = payload(CHUNK + 10)
    up = start(client, data)
    base = f"/api/uploads/{up['id']}/chunks"

    assert client.put(f"{base}/0", content=data[: CHUNK - 1]).status_code == 400  # short
    assert client.put(f"{base}/0", content=data[:CHUNK] + b"x").status_code == 413  # long
    assert client.put(f"{base}/1", content=data[CHUNK:] + b"x").status_code == 413  # last chunk too long
    assert client.put(f"{base}/1", content=b"").status_code == 400
    assert client.put(f"{base}/2", content=b"x").status_code == 400  # out of range
    assert client.put(f"{base}/-1", content=b"x").status_code == 400

    assert client.get(f"/api/uploads/{up['id']}").json()["received"] == []
    assert os.listdir(upload_dir(client, up["id"])) == []

    assert client.put(f"{base}/1", content=data[CHUNK:]).status_code == 200
    assert client.get(f"/api/uploads/{up['id']}").json()["received"] == [1]


def test_streamed_body_over_size_is_refused(client):
    data = payload(CHUNK * 2)
    up = start(client, data)

    def body():
        yield data[:600]
        yield data[600:CHUNK] + b"extra"

    r = client.put(f"/api/uploads/{up['id']}/chunks/0", content=body())
    assert r.status_code == 413
    assert os.listdir(upload_dir(client, up["id"])) == []


def test_complete_with_missing_chunks_is_409_and_keeps_upload(client, ctx, started):
    data = payload(CHUNK * 3)
    up = start(client, data)
    client.put(f"/api/uploads/{up['id']}/chunks/0", content=data[:CHUNK])

    r = client.post(f"/api/uploads/{up['id']}/complete")
    assert r.status_code == 409
    assert "2 chunk(s) missing: 1, 2" in r.json()["detail"]
    assert ctx.store.imports == []
    assert started == []
    assert client.get(f"/api/uploads/{up['id']}").json()["received"] == [0]


def test_failed_create_import_gives_chunks_back(client, ctx, started):
    data = payload(CHUNK + 5)
    up = start(client, data)
    for n, piece in enumerate(chunks_of(data)):
        client.put(f"/api/uploads/{up['id']}/chunks/{n}", content=piece)

    ctx.store.fail_create = True
    assert client.post(f"/api/uploads/{up['id']}/complete").status_code == 500
    assert client.get(f"/api/uploads/{up['id']}").json()["received"] == [0, 1]
    assert sorted(os.listdir(upload_dir(client, up["id"]))) == ["000000.chunk", "000001.chunk"]

    ctx.store.fail_create = False
    r = client.post(f"/api/uploads/{up['id']}/complete")
    assert r.status_code == 200
    assert started[0]["bytes"] == data


def test_import_that_cannot_start_is_marked_failed(client, ctx, monkeypatch):
    fake = types.ModuleType("server.importer")

    def boom(*args, **kwargs):
        raise RuntimeError("no thread")

    fake.start_import_background = boom
    monkeypatch.setitem(sys.modules, "server.importer", fake)
    data = payload(10)
    up = start(client, data)
    client.put(f"/api/uploads/{up['id']}/chunks/0", content=data)
    r = client.post(f"/api/uploads/{up['id']}/complete")
    assert r.status_code == 500
    assert ctx.store.updates and ctx.store.updates[0][1]["status"] == "failed"


def test_create_validates_input(client):
    def post(**body):
        return client.post("/api/uploads", json=body)

    assert post(filename="a.xml", size=0, fingerprint="f").status_code == 400
    assert post(filename="a.xml", size=-5, fingerprint="f").status_code == 400
    assert post(filename="a.xml", size=5 * 1024**3, fingerprint="f").status_code == 413
    assert post(filename="a.xml", size=10, fingerprint="").status_code == 422
    assert post(filename="a.xml", size=10).status_code == 422
    assert post(size=10, fingerprint="f").status_code == 422


def test_two_gigabyte_file_is_accepted(client, ctx):
    two_gb = 2 * 1024**3 + 12345
    ctx_big = FakeCtx(ctx.config.data_dir, chunk_bytes=5 * 1024 * 1024)
    app = FastAPI()
    app.include_router(uploads.build_router(ctx_big))
    with TestClient(app, headers=ADMIN) as big:
        r = big.post("/api/uploads", json={"filename": "big.xml", "size": two_gb, "fingerprint": "big"})
        if r.status_code == 507:
            pytest.skip("not enough free disk on this machine to start a 2 GB upload")
        assert r.status_code == 200, r.text
        up = r.json()
        assert up["totalChunks"] == 410
        upload = parse_id(up["id"])
        assert upload is not None and upload.chunk_size(409) == two_gb - 409 * 5 * 1024 * 1024
        # the last chunk is accepted at its exact short size
        last = b"\0" * upload.chunk_size(409)
        assert big.put(f"/api/uploads/{up['id']}/chunks/409", content=last).status_code == 200
        assert big.get(f"/api/uploads/{up['id']}").json()["received"] == [409]
        assert big.delete(f"/api/uploads/{up['id']}").status_code == 200


# -- delete, ids, admin -----------------------------------------------------


def test_delete(client):
    data = payload(CHUNK)
    up = start(client, data)
    client.put(f"/api/uploads/{up['id']}/chunks/0", content=data)
    assert client.delete(f"/api/uploads/{up['id']}").json() == {"deleted": True}
    assert not upload_dir(client, up["id"]).exists()
    assert client.get(f"/api/uploads/{up['id']}").status_code == 404
    assert client.delete(f"/api/uploads/{up['id']}").status_code == 404


def test_bad_ids_are_404(client):
    for bad in ["..", "abc", "files", "0" * 24 + "-10-1024-..", "0" * 24 + "-10-1024-a%2F..%2Fx"]:
        assert client.get(f"/api/uploads/{bad}").status_code == 404
        assert client.put(f"/api/uploads/{bad}/chunks/0", content=b"x").status_code == 404
        assert client.post(f"/api/uploads/{bad}/complete").status_code in (404, 405)
        assert client.delete(f"/api/uploads/{bad}").status_code == 404


def test_every_route_needs_admin(ctx, started):
    app = FastAPI()
    app.include_router(uploads.build_router(ctx))
    with TestClient(app) as anon:
        uid = make_id("f", 10, CHUNK, "a.xml")
        assert anon.post("/api/uploads", json={"filename": "a.xml", "size": 10, "fingerprint": "f"}).status_code == 401
        assert anon.get(f"/api/uploads/{uid}").status_code == 401
        assert anon.put(f"/api/uploads/{uid}/chunks/0", content=b"x" * 10).status_code == 401
        assert anon.post(f"/api/uploads/{uid}/complete").status_code == 401
        assert anon.delete(f"/api/uploads/{uid}").status_code == 401
    assert not (ctx.config.data_dir / "uploads").exists()


def test_no_state_files_only_chunks(client):
    data = payload(CHUNK * 2)
    up = start(client, data)
    client.put(f"/api/uploads/{up['id']}/chunks/0", content=data[:CHUNK])
    root = upload_dir(client, up["id"]).parent
    assert os.listdir(root) == [up["id"]]
    assert os.listdir(root / up["id"]) == ["000000.chunk"]


# -- store helpers ------------------------------------------------------------


def test_safe_name():
    assert safe_name("sms-20261201.xml") == "sms-20261201.xml"
    assert safe_name("../../etc/passwd") == "passwd"
    assert safe_name("C:\\backups\\my sms 🙂.xml") == "my_sms_.xml"
    assert safe_name("...") == "backup.xml"
    long = safe_name("a" * 300 + ".xml")
    assert len(long) <= upload_store.MAX_NAME_CHARS and long.endswith(".xml")
    assert parse_id(make_id("fp", 1, 1, "a" * 300 + ".xml")) is not None


def test_id_is_stable_and_round_trips():
    a = make_id("fp", 123, 1024, "x.xml")
    assert a == make_id("fp", 123, 1024, "x.xml")
    assert a != make_id("fp", 124, 1024, "x.xml")
    up = parse_id(a)
    assert up is not None and (up.size, up.chunk_bytes, up.name) == (123, 1024, "x.xml")


def test_chunk_size_survives_config_change(tmp_path):
    data = payload(3000)
    s1 = UploadStore(tmp_path, 1000)
    up = s1.create("a.xml", len(data), "fp")
    s1.write_chunk(up.id, 0, [data[:1000]])
    s2 = UploadStore(tmp_path, 2048)  # server restarted with a new chunk size
    assert s2.get(up.id).chunk_bytes == 1000
    assert s2.received(s2.get(up.id)) == [0]
    assert s2.create("a.xml", len(data), "fp").id != up.id  # a new start uses the new size


def test_claim_runs_once(tmp_path):
    data = payload(2500)
    s = UploadStore(tmp_path, 1000)
    up = s.create("a.xml", len(data), "fp")
    for n, piece in enumerate(chunks_of(data, 1000)):
        s.write_chunk(up.id, n, [piece])
    claim = s.claim(up.id)
    with pytest.raises(UploadError) as err:
        s.claim(up.id)
    assert err.value.status == 404
    with pytest.raises(UploadError):
        s.write_chunk(up.id, 0, [data[:1000]])  # late chunk after the claim
    assert claim.assemble() == len(data)
    out = claim.finish(7)
    assert out.read_bytes() == data
    assert sorted(os.listdir(tmp_path)) == ["files"]


def test_assembly_streams_without_loading_the_file(tmp_path):
    chunk = 1024 * 1024
    s = UploadStore(tmp_path, chunk)
    size = chunk * 16
    up = s.create("big.xml", size, "fp")
    digest = hashlib.sha256()
    for n in range(16):
        piece = bytes([n]) * chunk
        digest.update(piece)
        s.write_chunk(up.id, n, [piece])
    claim = s.claim(up.id)
    tracemalloc.start()
    try:
        assert claim.assemble() == size
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * chunk, f"assembly peaked at {peak} bytes for a {size} byte file"
    out = claim.finish(1)
    h = hashlib.sha256()
    with open(out, "rb") as f:
        for buf in iter(lambda: f.read(chunk), b""):
            h.update(buf)
    assert h.hexdigest() == digest.hexdigest()


def test_not_enough_disk_is_507(tmp_path, monkeypatch):
    s = UploadStore(tmp_path, 1000)
    monkeypatch.setattr(upload_store.shutil, "disk_usage", lambda p: types.SimpleNamespace(free=100))
    with pytest.raises(UploadError) as err:
        s.create("a.xml", 1000, "fp")
    assert err.value.status == 507
