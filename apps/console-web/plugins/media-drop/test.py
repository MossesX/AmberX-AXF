#!/usr/bin/env python3
"""Self-test for Media Drop's server (routes through FastAPI's test client, a scratch data folder).

Covers: an upload in pieces of any type; picking an upload up after a break (by its id, and by starting it again);
a piece at the wrong offset, a piece that is too big and a piece cut off midway; a file bigger than one request may
carry; names that are taken (numbered, replaced, refused); list, rename, move, delete and download (whole and by
Range) of files; folders (make, rename, delete, delete with files); names that would leave the store; uploads that
went stale; that nothing is written but the files themselves; and that the routes are only reachable through the
console's login.

    python3 apps/console-web/plugins/media-drop/test.py
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
TMP = Path(tempfile.mkdtemp(prefix="axf-media-drop-test-"))
os.environ["AXF_MEDIA_DROP_DIR"] = str(TMP / "data")
os.environ.pop("AXF_MEDIA_DROP_HOST_DIR", None)

sys.path.insert(0, str(HERE.parent.parent / "server"))
import console_context as cx  # noqa: E402

cx.set_context(ROOT=REPO)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.media_drop_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
store_mod = sys.modules[spec.name + ".store"]

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)
DATA = TMP / "data" / "files"

passed = failed = 0


def ok(cond: bool, what: str, detail: object = "") -> None:
    global passed, failed
    if cond:
        passed += 1
        print(f"ok {passed + failed} - {what}")
    else:
        failed += 1
        print(f"NOT OK {passed + failed} - {what} {detail}")


def blob(n: int, seed: int = 1) -> bytes:
    out = bytearray()
    h = hashlib.sha256(str(seed).encode()).digest()
    while len(out) < n:
        out += h
        h = hashlib.sha256(h).digest()
    return bytes(out[:n])


def send(uid: str, data: bytes, start: int, piece: int) -> dict:
    last: dict = {}
    for off in range(start, len(data), piece):
        r = c.put(f"/p/uploads/{uid}", params={"offset": off}, content=data[off:off + piece])
        assert r.status_code == 200, (r.status_code, r.text)
        last = r.json()
    return last


try:
    # ── status ──────────────────────────────────────────────────────────────────────────────────────────────────
    r = c.get("/p/status").json()
    ok(r["parts"]["uploads"] is True and r["storage"]["files"] == 0, "status: uploads are built, nothing stored yet", r)

    # ── an upload in pieces ─────────────────────────────────────────────────────────────────────────────────────
    video = blob(300_000, 1)
    r = c.post("/p/uploads", json={"folder": "clips", "name": "long take.mp4", "size": len(video)})
    u = r.json()
    ok(r.status_code == 200 and u["offset"] == 0 and u["resumed"] is False and u["chunkSize"] > 0, "start: offset 0 and a piece size", u)
    uid = u["id"]
    ok(c.get("/p/files", params={"folder": "clips"}).status_code == 404, "an upload still arriving is not a file yet")
    r1 = c.put(f"/p/uploads/{uid}", params={"offset": 0}, content=video[:100_000]).json()
    ok(r1["offset"] == 100_000 and r1["done"] is False, "first piece: the new offset", r1)

    # a piece at the wrong offset: refused with the right one, nothing written
    r = c.put(f"/p/uploads/{uid}", params={"offset": 0}, content=video[:100_000])
    ok(r.status_code == 409 and r.json()["detail"]["offset"] == 100_000, "wrong offset: 409 with where it stands", r.text)
    r = c.put(f"/p/uploads/{uid}", params={"offset": 150_000}, content=video[150_000:])
    ok(r.status_code == 409 and c.get(f"/p/uploads/{uid}").json()["offset"] == 100_000, "a piece ahead of the offset: refused, nothing written")

    # a piece bigger than what is left: refused, and the upload stands where it stood
    r = c.put(f"/p/uploads/{uid}", params={"offset": 100_000}, content=video[100_000:] + b"extra")
    ok(r.status_code == 413 and c.get(f"/p/uploads/{uid}").json()["offset"] == 100_000, "more bytes than the file has: 413, nothing kept", r.text)

    def unsized():  # no content-length: the limit is found while reading
        yield video[100_000:]
        yield b"extra"
    r = c.put(f"/p/uploads/{uid}", params={"offset": 100_000}, content=unsized())
    ok(r.status_code == 413 and c.get(f"/p/uploads/{uid}").json()["offset"] == 100_000, "too many bytes without a declared length: 413, cut back", r.text)

    # a break: the connection dropped midway through a piece; what arrived is kept
    part = next(p for p in (DATA / ".parts").rglob("*") if p.is_file())
    with open(part, "ab") as fh:
        fh.write(video[100_000:130_000])
    listed = c.get("/p/uploads").json()["uploads"]
    ok(len(listed) == 1 and listed[0]["offset"] == 130_000 and listed[0]["name"] == "long take.mp4" and listed[0]["folder"] == "clips", "uploads: the one arriving, with how far it got", listed)
    again = c.post("/p/uploads", json={"folder": "clips", "name": "long take.mp4", "size": len(video)}).json()
    ok(again["id"] == uid and again["resumed"] is True and again["offset"] == 130_000, "starting the same upload again picks it up", again)
    done = send(uid, video, 130_000, 64_000)
    ok(done["done"] is True and done["file"]["size"] == len(video) and done["file"]["name"] == "long take.mp4", "last piece: done, with the file", done)
    landed = Path(done["file"]["path"])
    ok(landed == DATA / "clips" / "long take.mp4" and landed.read_bytes() == video, "the file is on disk at the path the answer gives, byte for byte")
    ok(c.get(f"/p/uploads/{uid}").status_code == 404 and not any((DATA / ".parts").iterdir()), "a finished upload leaves no part behind")

    # ── bigger than one request may carry; any type ─────────────────────────────────────────────────────────────
    old_chunk, old_buf = store_mod.MAX_CHUNK_BYTES, mod.WRITE_BUFFER_BYTES
    store_mod.MAX_CHUNK_BYTES = mod.MAX_CHUNK_BYTES = 50_000
    mod.WRITE_BUFFER_BYTES = 8_000
    big = blob(420_001, 2)
    u = c.post("/p/uploads", json={"folder": "raw/2026/dec", "name": "session.bin", "size": len(big)}).json()
    r = c.put(f"/p/uploads/{u['id']}", params={"offset": 0}, content=big[:50_001])
    ok(r.status_code == 413 and c.get(f"/p/uploads/{u['id']}").json()["offset"] == 0, "a piece over the per-request limit: 413")
    done = send(u["id"], big, 0, 50_000)
    ok(done["done"] and (DATA / "raw/2026/dec/session.bin").read_bytes() == big, "a file many pieces long lands whole, in a nested folder")
    store_mod.MAX_CHUNK_BYTES = mod.MAX_CHUNK_BYTES = old_chunk
    mod.WRITE_BUFFER_BYTES = old_buf
    for name in ("notes.txt", "archive.tar.gz", "no extension", "ünïcode ✓.mov"):
        d = blob(1_000, len(name))
        u = c.post("/p/uploads", json={"folder": "clips", "name": name, "size": len(d)}).json()
        ok(send(u["id"], d, 0, 400)["done"] and (DATA / "clips" / name).read_bytes() == d, f"any type: {name}")
    r = c.post("/p/uploads", json={"folder": "clips", "name": "empty.dat", "size": 0}).json()
    ok(r["done"] is True and (DATA / "clips" / "empty.dat").stat().st_size == 0, "an empty file is done at once")

    # ── a name that is taken ────────────────────────────────────────────────────────────────────────────────────
    v2 = blob(5_000, 3)
    u = c.post("/p/uploads", json={"folder": "clips", "name": "long take.mp4", "size": len(v2)}).json()
    done = send(u["id"], v2, 0, 5_000)
    ok(done["file"]["name"] == "long take (2).mp4" and landed.read_bytes() == video, "taken name: the new file gets a number, the old one is untouched", done)
    r = c.post("/p/uploads", json={"folder": "clips", "name": "long take.mp4", "size": 7, "onExists": "error"})
    ok(r.status_code == 409, "onExists error: refused before a byte is sent")
    v3 = blob(6_000, 4)
    u = c.post("/p/uploads", json={"folder": "clips", "name": "long take.mp4", "size": len(v3), "onExists": "replace"}).json()
    done = send(u["id"], v3, 0, 2_500)
    ok(done["file"]["name"] == "long take.mp4" and landed.read_bytes() == v3, "onExists replace: the old file is replaced when the new one is complete")

    # ── list, download ──────────────────────────────────────────────────────────────────────────────────────────
    fl = c.get("/p/files", params={"folder": "clips"}).json()["files"]
    ok({f["name"] for f in fl} == {"long take.mp4", "long take (2).mp4", "notes.txt", "archive.tar.gz", "no extension", "ünïcode ✓.mov", "empty.dat"}, "files of a folder", [f["name"] for f in fl])
    row = next(f for f in fl if f["name"] == "long take.mp4")
    ok(row["size"] == 6_000 and row["type"] == "video/mp4" and row["modified"].endswith("Z") and Path(row["path"]).is_file(), "a file row: size, type, time and a path that reads", row)
    ok(len(c.get("/p/files").json()["files"]) == 8 and len(c.get("/p/files", params={"folder": "raw"}).json()["files"]) == 0 and len(c.get("/p/files", params={"folder": "raw", "deep": True}).json()["files"]) == 1, "no folder = every file; deep = the folders under it too")
    r = c.get("/p/files/download", params={"folder": "clips", "name": "long take.mp4"})
    ok(r.status_code == 200 and r.content == v3 and "attachment" in r.headers["content-disposition"] and r.headers["content-type"] == "video/mp4", "download: the bytes, as an attachment", r.headers)
    r = c.get("/p/files/download", params={"folder": "clips", "name": "long take.mp4", "inline": True}, headers={"range": "bytes=1000-1999"})
    ok(r.status_code == 206 and r.content == v3[1000:2000] and r.headers["content-range"] == "bytes 1000-1999/6000" and "inline" in r.headers["content-disposition"], "download by Range (a player seeking, a download picked up again)", r.headers)
    ok(c.get("/p/files/download", params={"folder": "clips", "name": "nope.mp4"}).status_code == 404, "download: no such file = 404")

    # ── rename, move, delete ────────────────────────────────────────────────────────────────────────────────────
    r = c.post("/p/files/rename", json={"folder": "clips", "name": "notes.txt", "to": "read me.txt"}).json()
    ok(r["file"]["name"] == "read me.txt" and (DATA / "clips/read me.txt").is_file() and not (DATA / "clips/notes.txt").exists(), "rename a file", r)
    r = c.post("/p/files/rename", json={"folder": "clips", "name": "read me.txt", "to": "empty.dat"})
    ok(r.status_code == 409 and (DATA / "clips/read me.txt").is_file(), "rename over another file: refused")
    r = c.post("/p/files/rename", json={"folder": "clips", "name": "read me.txt", "toFolder": "docs/text"}).json()
    ok(r["file"]["folder"] == "docs/text" and (DATA / "docs/text/read me.txt").is_file(), "move a file to another folder (made when missing)", r)
    ok(c.post("/p/files/rename", json={"folder": "clips", "name": "gone.txt", "to": "x"}).status_code == 404, "rename: no such file = 404")
    r = c.request("DELETE", "/p/files", params={"folder": "clips", "name": "empty.dat"})
    ok(r.status_code == 200 and r.json()["deleted"] and not (DATA / "clips/empty.dat").exists(), "delete a file")
    r = c.request("DELETE", "/p/files", params={"folder": "clips", "name": "no extension"})
    ok(r.status_code == 200 and not (DATA / "clips/no extension").exists() and c.request("DELETE", "/p/files").status_code == 422, "delete another; a delete that names nothing is refused")
    ok(c.request("DELETE", "/p/files", params={"folder": "clips", "name": "empty.dat"}).status_code == 404, "delete: no such file = 404")

    # ── folders ─────────────────────────────────────────────────────────────────────────────────────────────────
    fo = {f["folder"]: f for f in c.get("/p/folders").json()["folders"]}
    ok(set(fo) == {"clips", "docs", "docs/text", "raw", "raw/2026", "raw/2026/dec"} and fo["clips"]["files"] == 4 and fo["raw/2026/dec"]["bytes"] == 420_001 and fo["raw"]["folders"] == 1, "folders: each with its files and bytes", fo)
    r = c.post("/p/folders", json={"folder": "new/one"}).json()
    ok(r["created"] is True and (DATA / "new/one").is_dir() and c.post("/p/folders", json={"folder": "new/one"}).json()["created"] is False, "make a folder (twice changes nothing)")
    r = c.post("/p/folders/rename", json={"folder": "raw/2026", "to": "archive/y2026"}).json()
    ok(r["changed"] and (DATA / "archive/y2026/dec/session.bin").is_file() and not (DATA / "raw/2026").exists(), "rename / move a folder with what is in it", r)
    ok(c.post("/p/folders/rename", json={"folder": "archive", "to": "archive/inner"}).status_code == 400, "a folder can't move into itself")
    ok(c.post("/p/folders/rename", json={"folder": "archive", "to": "clips"}).status_code == 409, "rename a folder onto another: refused")
    r = c.request("DELETE", "/p/folders", params={"folder": "archive"})
    ok(r.status_code == 409 and r.json()["detail"]["files"] == 1 and (DATA / "archive").is_dir(), "delete a folder that holds files: refused without recursive", r.text)
    pending = c.post("/p/uploads", json={"folder": "archive/y2026", "name": "half.mov", "size": 10}).json()
    ok(c.post("/p/folders/rename", json={"folder": "archive", "to": "kept"}).status_code == 409, "a folder with an upload arriving can't be renamed")
    r = c.request("DELETE", "/p/folders", params={"folder": "archive", "recursive": "true"})
    ok(r.status_code == 200 and not (DATA / "archive").exists() and c.get(f"/p/uploads/{pending['id']}").status_code == 404, "recursive delete: the folder, its files and uploads into it")
    ok(c.request("DELETE", "/p/folders", params={"folder": "new"}).status_code == 200 and not (DATA / "new").exists(), "an empty folder (with empty folders in it) deletes without recursive")

    # ── cancel, stale ───────────────────────────────────────────────────────────────────────────────────────────
    u = c.post("/p/uploads", json={"folder": "clips", "name": "drop.mov", "size": 100}).json()
    c.put(f"/p/uploads/{u['id']}", params={"offset": 0}, content=b"x" * 40)
    r = c.request("DELETE", f"/p/uploads/{u['id']}")
    ok(r.status_code == 200 and r.json()["cancelled"] and c.get("/p/uploads").json()["uploads"] == [] and not (DATA / "clips/drop.mov").exists(), "cancel: what arrived is dropped")
    ok(c.put(f"/p/uploads/{u['id']}", params={"offset": 40}, content=b"y").status_code == 404 and c.get("/p/uploads/not-an-id").status_code == 404, "a cancelled or unknown upload = 404")
    u = c.post("/p/uploads", json={"folder": "clips", "name": "old.mov", "size": 100}).json()
    s = mod.store()
    ok(s.clear_stale() == 0 and s.clear_stale(time.time() + (store_mod.STALE_PART_DAYS + 1) * 86400) == 1 and s.list_uploads() == [], "an upload untouched for a week is cleared; a fresh one is kept")

    # ── names that would leave the store ────────────────────────────────────────────────────────────────────────
    outside = TMP / "secret.txt"
    outside.write_text("no")
    bad = 0
    for folder, name in (("..", "secret.txt"), ("clips/../..", "secret.txt"), ("clips", "../../secret.txt"), ("clips", ".hidden"), (".parts", "x"), ("clips", "a/b"), ("clips", "a\\b"), ("", "x.bin"), ("clips", ""), ("clips", "x\x00y"), ("a/" * 9 + "b", "x"), ("clips", "n" * 300)):
        codes = (c.post("/p/uploads", json={"folder": folder, "name": name, "size": 1}).status_code,
                 c.get("/p/files/download", params={"folder": folder, "name": name}).status_code,
                 c.request("DELETE", "/p/files", params={"folder": folder, "name": name}).status_code,
                 c.post("/p/files/rename", json={"folder": "clips", "name": "long take.mp4", "to": name or None, "toFolder": folder}).status_code if folder not in ("", "clips") else 400)
        bad += 0 if all(x in (400, 404, 422) for x in codes) else 1
        if not all(x in (400, 404, 422) for x in codes):
            print("   leaked:", repr(folder), repr(name), codes)
    ok(bad == 0 and outside.read_text() == "no" and landed.is_file(), "names with dots, slashes, hidden or control characters never reach outside the store")
    u = c.post("/p/uploads", json={"folder": "/etc/", "name": "passwd", "size": 1}).json()
    ok(u["folder"] == "etc" and (DATA / ".parts").is_dir() and c.request("DELETE", f"/p/uploads/{u['id']}").status_code == 200, "a leading slash is only a folder inside the store", u)
    link = DATA / "clips" / "link.txt"
    os.symlink(outside, link)
    ok(c.get("/p/files/download", params={"folder": "clips", "name": "link.txt"}).status_code == 404 and "link.txt" not in [f["name"] for f in c.get("/p/files", params={"folder": "clips"}).json()["files"]], "a link in a folder is never listed or served")
    link.unlink()
    for body in ({"folder": "clips", "name": "x", "size": -1}, {"folder": "clips", "name": "x", "size": "big"}, {"folder": "clips", "name": "x"}, {"folder": "clips", "name": "x", "size": 1, "onExists": "maybe"}):
        r = c.post("/p/uploads", json=body)
        if r.status_code != 400:
            bad += 1
    ok(bad == 0 and c.post("/p/uploads", content=b"not json").status_code == 400, "a start without a real size, or with a made-up onExists, is refused")
    old = store_mod.shutil.disk_usage
    store_mod.shutil.disk_usage = lambda _p: types.SimpleNamespace(total=10, used=9, free=1_000)
    r = c.post("/p/uploads", json={"folder": "clips", "name": "huge.mov", "size": 8 * 1024 ** 3})
    store_mod.shutil.disk_usage = old
    ok(r.status_code == 507 and c.get("/p/uploads").json()["uploads"] == [], "a file that would fill the disk is refused before a byte is sent", r.text)

    # ── nothing but the files; where Claude reads them; the login ───────────────────────────────────────────────
    everything = sorted(p.relative_to(TMP / "data").as_posix() for p in (TMP / "data").rglob("*") if p.is_file())
    ok(everything == sorted(f"files/{f['folder']}/{f['name']}" for f in c.get("/p/files").json()["files"]), "the data folder holds the uploaded files and nothing else (no index, no state file)", everything)
    os.environ["AXF_MEDIA_DROP_HOST_DIR"] = "/host/media/"
    row = c.get("/p/files", params={"folder": "clips"}).json()["files"][0]
    ok(row["path"] == f"/host/media/files/clips/{row['name']}" and c.get("/p/status").json()["storage"]["path"] == "/host/media/files", "with a host folder set, paths are the host's view of the same files", row)
    os.environ.pop("AXF_MEDIA_DROP_HOST_DIR")
    manifest = json.loads((HERE / "plugin.json").read_text(encoding="utf-8"))
    ok(not hasattr(mod, "device_router") and manifest.get("deviceRoutes") is not True and manifest.get("wallUsers") is not True and manifest.get("userGrantable") is not True,
       "every route is behind the console login: no device routes, not opened to other signed-in users")
    main_py = (HERE.parent.parent / "server" / "main.py").read_text(encoding="utf-8")
    ok("dependencies=[Depends(_plugin_auth(" in main_py and "Depends(_plugin_guard(folder.name))" in main_py, "the console mounts plugin routers behind its login and the enabled check")
    src = "".join(p.read_text(encoding="utf-8") for p in (HERE / "server").glob("*.py"))
    stdlib = set(sys.stdlib_module_names) | {"fastapi", "starlette", "console_context"}
    imported = {ln.split()[1].split(".")[0] for ln in src.splitlines() if ln.startswith(("import ", "from ")) and not ln.startswith("from .")}
    declared = {ln.split(">=")[0].split("==")[0].strip() for ln in (HERE / "requirements.txt").read_text().splitlines() if ln.strip() and not ln.startswith("#")}
    ok(imported <= stdlib and "fastapi" in declared, "the server imports only the standard library and what requirements.txt in this folder declares", imported - stdlib)
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print(f"media-drop server: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
