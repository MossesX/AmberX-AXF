"""Tests for routes/media.py.

The real ``store`` and ``deps`` modules come from the server scaffold. Here the route module is
loaded inside a synthetic package whose ``store``, ``deps`` and ``routes.share`` are in-memory
stubs, so these tests run without axf-data and without the other route files.
"""

from __future__ import annotations

import importlib
import io
import struct
import sys
import types
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

ROUTES_DIR = Path(__file__).resolve().parents[1] / "routes"
PKG = "xg_media_testpkg"


# --------------------------------------------------------------------------- stubs


class FakeTable:
    def __init__(self):
        self.rows: dict[str, dict] = {}

    def get(self, row_id):
        return self.rows.get(row_id)

    def list(self):
        return list(self.rows.values())

    def put(self, row_id, row):
        self.rows[row_id] = dict(row)

    def delete(self, row_id):
        self.rows.pop(row_id, None)


class FakeBlobs:
    def __init__(self):
        self.data: dict[str, tuple[bytes, str]] = {}

    async def put(self, key, data, content_type="application/octet-stream"):
        self.data[key] = (bytes(data), content_type)

    async def get(self, key):
        hit = self.data.get(key)
        return hit[0] if hit else None

    async def delete(self, key):
        self.data.pop(key, None)


class FakeStore(types.ModuleType):
    def __init__(self):
        super().__init__(f"{PKG}.store")
        self.tables: dict[str, FakeTable] = {}
        self.blobs = FakeBlobs()

    def table(self, name):
        return self.tables.setdefault(name, FakeTable())


def _is_owner(request: Request) -> bool:
    return request.headers.get("x-test-owner") == "1"


def current_owner(request: Request):
    return {"owner": True} if _is_owner(request) else None


def require_owner(request: Request):
    if not _is_owner(request):
        raise HTTPException(status_code=401, detail={"code": "unauthorized"})
    return {"owner": True}


def share_allows(request: Request, album_id: str) -> bool:
    return request.headers.get("x-test-share") == album_id


@pytest.fixture()
def env(monkeypatch):
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]
    pkg = types.ModuleType(PKG)
    pkg.__path__ = []
    routes = types.ModuleType(f"{PKG}.routes")
    routes.__path__ = [str(ROUTES_DIR)]
    fake_store = FakeStore()
    deps = types.ModuleType(f"{PKG}.deps")
    deps.current_owner = current_owner
    deps.require_owner = require_owner
    share = types.ModuleType(f"{PKG}.routes.share")
    share.share_allows = share_allows
    pkg.store, pkg.deps, pkg.routes = fake_store, deps, routes
    sys.modules.update({
        PKG: pkg,
        f"{PKG}.store": fake_store,
        f"{PKG}.deps": deps,
        f"{PKG}.routes": routes,
        f"{PKG}.routes.share": share,
    })
    monkeypatch.setenv("XGALLERY_MAX_UPLOAD_MB", "1")
    media = importlib.import_module(f"{PKG}.routes.media")
    app = FastAPI()
    app.include_router(media.router)
    client = TestClient(app)
    yield types.SimpleNamespace(client=client, store=fake_store, media=media)
    for name in [m for m in sys.modules if m == PKG or m.startswith(PKG + ".")]:
        del sys.modules[name]


OWNER = {"x-test-owner": "1"}


# --------------------------------------------------------------------------- sample bytes


def png_bytes(w=32, h=20) -> bytes:
    try:
        from PIL import Image
    except ImportError:
        return b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    out = io.BytesIO()
    Image.new("RGB", (w, h), (10, 120, 200)).save(out, "PNG")
    return out.getvalue()


def mp4_bytes(size=4096) -> bytes:
    ftyp = struct.pack(">I", 24) + b"ftypisom" + struct.pack(">I", 512) + b"isomiso2"
    body = bytes(range(256)) * (size // 256 + 1)
    return (ftyp + body)[:size]


def upload(client, name, data, caption=None, headers=OWNER):
    form = {"caption": caption} if caption is not None else {}
    return client.post("/api/media", headers=headers,
                       files=[("files", (name, data, "application/octet-stream"))], data=form)


def make_album(store, album_id, private, media_ids):
    store.table("xg_albums").put(album_id, {"id": album_id, "title": album_id, "private": private})
    items = store.table("xg_album_items")
    for pos, mid in enumerate(media_ids):
        items.put(f"{album_id}:{mid}", {"id": f"{album_id}:{mid}", "album_id": album_id,
                                         "media_id": mid, "position": pos})


# --------------------------------------------------------------------------- sniffing


def test_sniff_by_content_not_name(env):
    sniff = env.media.sniff
    assert sniff(b"\xff\xd8\xff\xe0" + b"\x00" * 20) == ("photo", "image/jpeg")
    assert sniff(b"\x89PNG\r\n\x1a\n" + b"\x00" * 20) == ("photo", "image/png")
    assert sniff(b"GIF89a" + b"\x00" * 20) == ("photo", "image/gif")
    assert sniff(b"RIFF\x00\x00\x00\x00WEBPVP8 ") == ("photo", "image/webp")
    assert sniff(struct.pack(">I", 24) + b"ftypheic" + b"\x00" * 12) == ("photo", "image/heic")
    assert sniff(struct.pack(">I", 24) + b"ftypavif" + b"\x00" * 12) == ("photo", "image/avif")
    assert sniff(mp4_bytes(64)) == ("video", "video/mp4")
    assert sniff(struct.pack(">I", 20) + b"ftypqt  " + b"\x00" * 8) == ("video", "video/quicktime")
    assert sniff(b"\x1a\x45\xdf\xa3" + b"\x00" * 20 + b"webm") == ("video", "video/webm")
    assert sniff(b"<html><script>") is None
    assert sniff(b"%PDF-1.7") is None


def test_upload_rejects_disguised_file(env):
    r = upload(env.client, "holiday.jpg", b"<html>not an image</html>")
    assert r.status_code == 415
    assert env.store.table("xg_media").rows == {}


def test_upload_png_named_as_video_is_a_photo(env):
    r = upload(env.client, "clip.mp4", png_bytes(), caption="  Sunset  ")
    assert r.status_code == 201, r.text
    item = r.json()["items"][0]
    assert item["kind"] == "photo"
    assert item["contentType"] == "image/png"
    assert item["caption"] == "Sunset"


# --------------------------------------------------------------------------- owner only


def test_upload_requires_owner(env):
    r = upload(env.client, "a.png", png_bytes(), headers={})
    assert r.status_code == 401
    assert env.store.table("xg_media").rows == {}


def test_size_cap_from_env(env):
    r = upload(env.client, "big.mp4", mp4_bytes(1024 * 1024 + 10))
    assert r.status_code == 413
    assert r.json()["detail"]["code"] == "too_large"
    assert env.store.blobs.data == {}


def test_patch_and_delete_owner_only(env):
    mid = upload(env.client, "a.png", png_bytes()).json()["items"][0]["id"]
    assert env.client.patch(f"/api/media/{mid}", json={"caption": "x"}).status_code == 401
    assert env.client.delete(f"/api/media/{mid}").status_code == 401

    r = env.client.patch(f"/api/media/{mid}", json={"caption": "Beach day"}, headers=OWNER)
    assert r.status_code == 200 and r.json()["caption"] == "Beach day"
    assert env.client.get(f"/api/media/{mid}").json()["caption"] == "Beach day"

    make_album(env.store, "pub", False, [mid])
    assert env.client.delete(f"/api/media/{mid}", headers=OWNER).status_code == 204
    assert env.client.get(f"/api/media/{mid}").status_code == 404
    assert env.store.blobs.data == {}
    assert env.store.table("xg_album_items").rows == {}


# --------------------------------------------------------------------------- thumbnails


def test_photo_thumbnail_with_pillow(env):
    pytest.importorskip("PIL")
    item = upload(env.client, "wide.png", png_bytes(1600, 800)).json()["items"][0]
    assert (item["width"], item["height"]) == (1600, 800)
    assert item["thumbUrl"] == f"/api/media/{item['id']}/thumb"
    r = env.client.get(item["thumbUrl"])
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
    from PIL import Image
    with Image.open(io.BytesIO(r.content)) as thumb:
        assert max(thumb.size) == env.media.THUMB_EDGE


def test_video_without_ffmpeg_still_uploads(env, monkeypatch):
    monkeypatch.setattr(env.media.shutil, "which", lambda _name: None)
    item = upload(env.client, "clip.bin", mp4_bytes()).json()["items"][0]
    assert item["kind"] == "video" and item["contentType"] == "video/mp4"
    assert item["thumbUrl"] is None
    assert env.client.get(f"/api/media/{item['id']}/thumb").status_code == 404


# --------------------------------------------------------------------------- list + kind + cursor


def test_list_kind_filter_and_cursor(env):
    photos = [upload(env.client, f"p{i}.png", png_bytes()).json()["items"][0]["id"] for i in range(3)]
    videos = [upload(env.client, f"v{i}.mp4", mp4_bytes()).json()["items"][0]["id"] for i in range(2)]

    everything = env.client.get("/api/media?kind=all").json()
    assert [i["id"] for i in everything["items"]] == list(reversed(photos + videos))
    assert everything["next"] == ""
    assert {i["id"] for i in env.client.get("/api/media?kind=photo").json()["items"]} == set(photos)
    assert {i["id"] for i in env.client.get("/api/media?kind=video").json()["items"]} == set(videos)
    assert env.client.get("/api/media?kind=audio").status_code == 422

    seen, cursor = [], ""
    while True:
        page = env.client.get(f"/api/media?limit=2&cursor={cursor}").json()
        seen += [i["id"] for i in page["items"]]
        cursor = page["next"]
        if not cursor:
            break
    assert seen == list(reversed(photos + videos))
    assert env.client.get("/api/media?cursor=%%%").status_code == 400


# --------------------------------------------------------------------------- private media


@pytest.fixture()
def private_setup(env):
    ids = {name: upload(env.client, f"{name}.png", png_bytes()).json()["items"][0]["id"]
           for name in ("loose", "public", "secret", "both")}
    make_album(env.store, "open", False, [ids["public"], ids["both"]])
    make_album(env.store, "hidden", True, [ids["secret"], ids["both"]])
    return ids


def test_private_media_never_in_public_list(env, private_setup):
    ids = private_setup
    listed = {i["id"] for i in env.client.get("/api/media").json()["items"]}
    assert ids["secret"] not in listed
    assert {ids["loose"], ids["public"], ids["both"]} <= listed
    for item in env.client.get("/api/media").json()["items"]:
        assert "private" not in item and "filename" not in item


def test_owner_sees_private_flagged(env, private_setup):
    items = {i["id"]: i for i in env.client.get("/api/media", headers=OWNER).json()["items"]}
    assert items[private_setup["secret"]]["private"] is True
    assert items[private_setup["both"]]["private"] is False


def test_private_media_refused_without_owner_or_share(env, private_setup):
    secret = private_setup["secret"]
    paths = [f"/api/media/{secret}", f"/api/media/{secret}/file"]
    if env.store.table("xg_media").rows[secret].get("thumb"):
        paths.append(f"/api/media/{secret}/thumb")
    for path in paths:
        r = env.client.get(path)
        assert r.status_code == 404, path
        r = env.client.get(path, headers={"x-test-share": "open"})
        assert r.status_code == 404, path
        assert env.client.get(path, headers=OWNER).status_code == 200, path
        r = env.client.get(path, headers={"x-test-share": "hidden"})
        assert r.status_code == 200, path
    r = env.client.get(f"/api/media/{secret}/file", headers=OWNER)
    assert r.headers["cache-control"].startswith("private")


def test_missing_share_module_means_no_access(env, private_setup, monkeypatch):
    monkeypatch.delitem(sys.modules, f"{PKG}.routes.share")
    real_import = importlib.import_module

    def fake_import(name, package=None):
        if name == ".share":
            raise ImportError("no share module")
        return real_import(name, package)

    monkeypatch.setattr(env.media.importlib, "import_module", fake_import)
    r = env.client.get(f"/api/media/{private_setup['secret']}",
                       headers={"x-test-share": "hidden"})
    assert r.status_code == 404


# --------------------------------------------------------------------------- range requests


def test_range_requests(env):
    data = mp4_bytes(5000)
    mid = upload(env.client, "v.mp4", data).json()["items"][0]["id"]
    url = f"/api/media/{mid}/file"

    full = env.client.get(url)
    assert full.status_code == 200 and full.content == data
    assert full.headers["accept-ranges"] == "bytes"
    assert full.headers["content-type"] == "video/mp4"

    r = env.client.get(url, headers={"range": "bytes=100-199"})
    assert r.status_code == 206 and r.content == data[100:200]
    assert r.headers["content-range"] == "bytes 100-199/5000"

    r = env.client.get(url, headers={"range": "bytes=4990-"})
    assert r.status_code == 206 and r.content == data[4990:]

    r = env.client.get(url, headers={"range": "bytes=-10"})
    assert r.status_code == 206 and r.content == data[-10:]

    r = env.client.get(url, headers={"range": "bytes=6000-"})
    assert r.status_code == 416 and r.headers["content-range"] == "bytes */5000"


def test_unknown_and_bad_ids(env):
    assert env.client.get("/api/media/nope").status_code == 404
    assert env.client.get("/api/media/..%2F..%2Fetc/file").status_code == 404
