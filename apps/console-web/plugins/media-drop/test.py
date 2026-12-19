#!/usr/bin/env python3
"""Self-test for Media Drop's server (routes through FastAPI's test client, a scratch data folder).

Covers: an upload in pieces of any type; picking an upload up after a break (by its id, and by starting it again);
a piece at the wrong offset, a piece that is too big and a piece cut off midway; a file bigger than one request may
carry; a connection that really drops (a real server on a real socket, the client hangs up midway through a piece,
twice); a 2 GB file (past 2^31 bytes, with a break on the way, checked byte for byte; needs 4 GB of free disk); names that are taken (numbered, replaced, refused); list, rename, move, delete and download (whole and by
Range) of files; folders (make, rename, delete, delete with files); names that would leave the store; uploads that
went stale; that nothing is written but the files themselves; that the routes are only reachable through the
console's login; Voice Cut, on made clips and on a real one with speech over music (on a machine without ffmpeg the
test gets it the way the console does; in CI a skipped run is a failure); the axHub service (the MCP endpoint and every tool: list, info, fetch, Voice Cut); and the tools (the registry other plugins add their tools to, a run as a job, refusals, Stop, the same through
the axHub service, and that a plugin's tools are gone once it is switched off or uninstalled).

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

    # ── a connection that really drops: a real server on a real socket, the client hangs up midway ───────────────
    import socket
    import threading

    import httpx
    import uvicorn

    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    wire_srv = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="off"))
    wire_thread = threading.Thread(target=wire_srv.run, kwargs={"sockets": [listener]}, daemon=True)
    wire_thread.start()
    for _ in range(200):
        if wire_srv.started:
            break
        time.sleep(0.05)

    def let_go(uid: str) -> None:   # the server has noticed the hang-up and no request holds the upload any more
        time.sleep(0.1)
        for _ in range(200):
            lock = mod._locks.get(uid)
            if lock is None or not lock.locked():
                return
            time.sleep(0.05)

    try:
        w = httpx.Client(base_url=f"http://127.0.0.1:{port}/p", timeout=60)
        buf = mod.WRITE_BUFFER_BYTES
        wire = blob(5 * buf + 12_345, 7)
        u = w.post("/uploads", json={"folder": "wire", "name": "phone clip.mp4", "size": len(wire)}).json()
        # the piece says it carries the whole file; three write buffers and a bit arrive, then the line goes dead
        sent = 3 * buf + 500
        raw = socket.create_connection(("127.0.0.1", port))
        raw.sendall(f"PUT /p/uploads/{u['id']}?offset=0 HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/octet-stream\r\nContent-Length: {len(wire)}\r\n\r\n".encode() + wire[:sent])
        kept = 0
        for _ in range(200):   # wait until the server has what was sent on disk, then hang up without a goodbye
            kept = w.get(f"/uploads/{u['id']}").json()["offset"]
            if kept >= 2 * buf:
                break
            time.sleep(0.05)
        raw.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, __import__("struct").pack("ii", 1, 0))
        raw.close()
        let_go(u["id"])
        stands = w.get(f"/uploads/{u['id']}").json()
        part = next(p for p in (DATA / ".parts").rglob("*") if p.is_file() and p.stat().st_size)
        ok(kept <= stands["offset"] <= sent and stands["offset"] >= 2 * buf and part.read_bytes() == wire[:stands["offset"]] and c.get("/p/files", params={"folder": "wire"}).status_code == 404,
           f"a dropped connection (real socket, reset midway through a piece): what arrived is kept ({stands['offset']} of {sent} bytes sent), nothing is a file yet", stands)
        again = w.post("/uploads", json={"folder": "wire", "name": "phone clip.mp4", "size": len(wire)}).json()
        ok(again["id"] == u["id"] and again["resumed"] is True and again["offset"] == stands["offset"], "after the drop, starting the same upload again says where to carry on", again)
        # the client never heard how far the piece got: sending it again from its start gets the right place back
        r = w.put(f"/uploads/{u['id']}", params={"offset": 0}, content=wire[:10])
        ok(r.status_code == 409 and r.json()["detail"]["offset"] == again["offset"], "a piece from the wrong place after the drop: 409 with the byte to send from", r.text)
        off = again["offset"]
        last = {}
        while off < len(wire):
            last = w.put(f"/uploads/{u['id']}", params={"offset": off}, content=wire[off:off + again["chunkSize"]]).json()
            off = last["offset"]
        ok(last.get("done") is True and (DATA / "wire" / "phone clip.mp4").read_bytes() == wire, "the upload goes on from there and the file lands whole, byte for byte, no byte sent twice")
        # a drop in the last piece, then a second drop: every time it picks up, never from the start
        u = w.post("/uploads", json={"folder": "wire", "name": "twice.mov", "size": len(wire)}).json()
        offs = []
        for cut_at in (buf + 10, 2 * buf + 10):
            have = w.get(f"/uploads/{u['id']}").json()["offset"]
            raw = socket.create_connection(("127.0.0.1", port))
            raw.sendall(f"PUT /p/uploads/{u['id']}?offset={have} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: {len(wire) - have}\r\n\r\n".encode() + wire[have:have + cut_at])
            for _ in range(200):
                if w.get(f"/uploads/{u['id']}").json()["offset"] >= have + (cut_at // buf) * buf:
                    break
                time.sleep(0.05)
            raw.close()
            let_go(u["id"])
            offs.append(w.get(f"/uploads/{u['id']}").json()["offset"])
        off = offs[-1]
        while off < len(wire):
            last = w.put(f"/uploads/{u['id']}", params={"offset": off}, content=wire[off:off + again["chunkSize"]]).json()
            off = last["offset"]
        ok(offs == [buf + 10, buf + 10 + 2 * buf + 10] and last.get("done") is True and (DATA / "wire" / "twice.mov").read_bytes() == wire,
           f"two drops in one upload (a clean hang-up): every byte that arrived is kept ({offs[0]}, then {offs[1]}) and the file is whole", offs)
        w.close()
    finally:
        wire_srv.should_exit = True
        wire_thread.join(10)
    ok(c.request("DELETE", "/p/folders", params={"folder": "wire", "recursive": True}).status_code == 200 and not any((DATA / ".parts").iterdir()), "the drops leave no part behind")

    # ── a 2 GB file: past 2^31 bytes, sent in the pieces the server asks for, with a break on the way ─────────────
    BIG = 2 * 1024 ** 3 + 4_321
    free = shutil.disk_usage(TMP).free
    if free < BIG + 2 * 1024 ** 3:
        if os.environ.get("CI"):
            ok(False, "a 2 GB file: the test machine has room for it", f"{free} bytes free")
        else:
            print(f"# skipped: the 2 GB file (only {free // 1024 ** 2} MB free in {TMP})")
    else:
        t0 = time.time()
        u = c.post("/p/uploads", json={"folder": "big", "name": "two gigabytes.mkv", "size": BIG}).json()
        step = u["chunkSize"]
        base = blob(step, 9)

        def piece(off: int) -> bytes:   # every piece differs (it starts with its own offset), so a misplaced one shows
            return (off.to_bytes(8, "big") + base[8:])[:min(step, BIG - off)]

        want = hashlib.sha256()
        off = 0
        stop_at = (BIG // 2 // step) * step + step   # a break just past the middle (over 2^30)
        last = {}
        while off < stop_at:
            data = piece(off)
            want.update(data)
            last = c.put(f"/p/uploads/{u['id']}", params={"offset": off}, content=data).json()
            off = last["offset"]
        row = next(x for x in c.get("/p/uploads").json()["uploads"] if x["id"] == u["id"])
        again = c.post("/p/uploads", json={"folder": "big", "name": "two gigabytes.mkv", "size": BIG}).json()
        ok(row["offset"] == stop_at == again["offset"] and again["resumed"] is True and again["id"] == u["id"] and stop_at > 2 ** 30 and row["size"] == BIG,
           f"2 GB: a break past the first gigabyte is picked up at byte {stop_at}", again)
        while off < BIG:
            data = piece(off)
            want.update(data)
            r = c.put(f"/p/uploads/{u['id']}", params={"offset": off}, content=data)
            assert r.status_code == 200, (off, r.status_code, r.text)
            last = r.json()
            off = last["offset"]
        landed = DATA / "big" / "two gigabytes.mkv"
        ok(last.get("done") is True and last["offset"] == BIG and last["file"]["size"] == BIG and landed.stat().st_size == BIG and BIG > 2 ** 31,
           f"2 GB: {BIG} bytes ({-(-BIG // step)} pieces) land as one file", {k: v for k, v in last.items() if k != "file"})
        rows = c.get("/p/files", params={"folder": "big"}).json()["files"]
        fo = {f["folder"]: f for f in c.get("/p/folders").json()["folders"]}
        ok(rows[0]["size"] == BIG and fo["big"]["bytes"] == BIG and c.get("/p/status").json()["storage"]["bytes"] >= BIG, "2 GB: the list, the folder and the storage total all carry the full size")
        info = c.get("/p/files/info", params={"folder": "big", "name": "two gigabytes.mkv", "hash": True}).json()["file"]
        ok(info["sha256"] == want.hexdigest(), "2 GB: the file on disk is byte for byte what was sent (SHA-256 of all of it)", info)
        edge = 2 ** 31 - 8
        r = c.get("/p/files/download", params={"folder": "big", "name": "two gigabytes.mkv"}, headers={"Range": f"bytes={edge}-{edge + 15}"})
        at = (edge // step) * step
        ok(r.status_code == 206 and r.headers["content-range"] == f"bytes {edge}-{edge + 15}/{BIG}" and r.content == piece(at)[-8:] + piece(at + step)[:8],
           "2 GB: a Range download across the 2^31 byte line gives the right bytes", r.headers.get("content-range"))
        r = c.get("/p/files/download", params={"folder": "big", "name": "two gigabytes.mkv"}, headers={"Range": f"bytes={BIG - 5}-"})
        ok(r.status_code == 206 and r.content == piece((BIG // step) * step)[-5:], "2 GB: and its last bytes")
        r = c.post("/p/files/rename", json={"folder": "big", "name": "two gigabytes.mkv", "to": "moved.mkv", "toFolder": "big/kept"}).json()
        ok(r["file"]["size"] == BIG and (DATA / "big/kept/moved.mkv").stat().st_size == BIG, "2 GB: rename and move keep it whole")
        ok(c.request("DELETE", "/p/files", params={"folder": "big/kept", "name": "moved.mkv"}).status_code == 200 and c.request("DELETE", "/p/folders", params={"folder": "big"}).status_code == 200
           and not (DATA / "big").exists() and not any((DATA / ".parts").iterdir()), f"2 GB: deleted again, nothing left behind ({time.time() - t0:.0f} s for all of it)")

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
    stdlib = set(sys.stdlib_module_names) | {"fastapi", "starlette", "console_context", "plugin_services"}  # the last two are the console's own
    imported = {ln.split()[1].split(".")[0] for ln in src.splitlines() if ln.startswith(("import ", "from ")) and not ln.startswith("from .")}
    declared = {ln.split(">=")[0].split("==")[0].strip() for ln in (HERE / "requirements.txt").read_text().splitlines() if ln.strip() and not ln.startswith("#")}
    lazy = {ln.split()[1].split(".")[0] for ln in src.splitlines() if ln.startswith(("    import ", "        import ")) } - stdlib
    ok(imported <= stdlib and "fastapi" in declared and lazy <= declared, "the server imports only the standard library and what requirements.txt in this folder declares", (imported - stdlib, lazy - declared))

    # ── Voice Cut: the plan (pure), getting what is missing, then real runs when the machine has the tools ──────
    import subprocess
    import zipfile

    vc = sys.modules[spec.name + ".voicecut"]
    r = c.get("/p/status").json()
    ok(r["parts"]["voiceCut"] is True, "status: Voice Cut is built")
    try:
        import numpy as np
    except ImportError:
        np = None
    if np is None:
        print("# skipped: Voice Cut's plan and runs (no numpy here)")
    else:
        probs = np.zeros(int(60 / vc.STEP), dtype=np.float32)   # a 60 s clip: voice at 10-12 s, 15-16 s and 40-40.1 s
        for a_, b_ in ((10, 12), (15, 16), (40, 40.1)):
            probs[int(a_ / vc.STEP):int(b_ / vc.STEP)] = 0.9
        hits = vc.find_hits(probs, 0.4, 0.2)
        ok(len(hits) == 2 and abs(hits[0][0] - 10) < 0.05 and abs(hits[1][1] - 16) < 0.05, "voice cut: hits are the runs over the threshold, short blips dropped", hits)
        ok(len(vc.find_hits(probs, 0.4, 0.0)) == 3, "voice cut: shortest sound 0 keeps the blip")
        ok(vc.merge([[1, 2], [5, 6], [20, 21]], 10) == [[1, 6], [20, 21]], "voice cut: hits closer than the merge gap are one")
        pl = vc.plan(probs, 60.0, dict(vc.DEFAULTS))
        ok(len(pl["segments"]) == 1 and pl["segments"][0][0] == 0.0 and abs(pl["segments"][0][1] - 26) < 0.05, "voice cut: the buffer widens each hit, clamped at the start, overlaps joined", pl["segments"])
        pl = vc.plan(probs, 60.0, {**vc.DEFAULTS, "buffer": 1.0, "mergeGap": 1.0, "minHit": 0.0})
        ok(len(pl["segments"]) == 3 and abs(pl["kept"] + pl["cut"] - 60) < 0.01, "voice cut: a small buffer and gap keep separate sections; kept + cut is the clip", pl)
        ok(vc.plan(np.zeros(100, dtype=np.float32), 3.2, dict(vc.DEFAULTS))["segments"] == [], "voice cut: silence keeps nothing")
    refused = 0
    for bad in ({"buffer": -1}, {"threshold": 1.5}, {"mergeGap": "x"}, {"minHit": True}):
        try:
            vc.clean_options(bad)
        except vc.VoiceCutError:
            refused += 1
    ok(refused == 4, "voice cut: numbers out of range or not numbers are refused")
    ok(vc.clean_options({"buffer": 3}) == {**vc.DEFAULTS, "buffer": 3.0} and vc.DEFAULTS["buffer"] == 10.0 and vc.DEFAULTS["mergeGap"] == 10.0, "voice cut: missing numbers take the defaults (buffer 10 s, merge gap 10 s)")
    ok(vc.output_name("talk.mov", True, lambda n: n == "talk_cut.mp4") == "talk_cut (2).mp4", "voice cut: the joined file never overwrites one already there")
    ok(vc.output_name("memo.wav", False, lambda n: False) == "memo_cut.m4a", "voice cut: audio comes back as .m4a")

    def fake_pip(wheel: str, inside: str, data: bytes):
        def run(cmd, **kw):
            with zipfile.ZipFile(Path(cmd[cmd.index("-d") + 1]) / wheel, "w") as z:
                z.writestr(inside, data)
            return types.SimpleNamespace(returncode=0, stderr=b"")
        return run

    got = TMP / "got"
    m = vc.fetch_model(got / "models", run=fake_pip("silero_vad-6.3-py3-none-any.whl", "silero_vad/data/silero_vad.onnx", b"onnx-bytes"))
    ok(m.read_bytes() == b"onnx-bytes" and [x.name for x in (got / "models").iterdir()] == ["silero_vad.onnx"], "voice cut: the model is copied out of the silero-vad wheel, nothing else left")
    f = vc.fetch_ffmpeg(got / "tools", run=fake_pip("imageio_ffmpeg-0.6-py3-none-manylinux2014_x86_64.whl", "imageio_ffmpeg/binaries/ffmpeg-linux-x86_64-v7", b"#!/bin/sh\n"))
    ok(f.name == "ffmpeg" and os.access(f, os.X_OK) and [x.name for x in (got / "tools").iterdir()] == ["ffmpeg"], "voice cut: ffmpeg is copied out of the imageio-ffmpeg wheel, runnable, nothing else left")
    keep = (os.environ.get("AXF_FFMPEG"), os.environ.get("PATH"))
    os.environ.pop("AXF_FFMPEG", None)
    os.environ["PATH"] = str(TMP / "no-bin")
    vc.use_tools_dir(got / "no-tools")
    none = vc.ffmpeg()
    vc.use_tools_dir(got / "tools")
    ok(none is None and vc.ffmpeg() == str(f), "voice cut: with no ffmpeg on the machine, the copy in the data folder is used")
    os.environ["PATH"] = keep[1]
    if keep[0]:
        os.environ["AXF_FFMPEG"] = keep[0]

    st = c.get("/p/voicecut/status").json()
    ok(isinstance(st["ready"], bool) and st["defaults"]["buffer"] == 10.0 and st["defaults"]["mergeGap"] == 10.0 and isinstance(st["need"], list) and st["limits"]["threshold"] == [0.05, 0.95],
       "voicecut/status: whether it can run, what it needs, defaults and limits", st)
    ok(c.post("/p/voicecut/plan", json={"folder": "clips", "name": "nope.mp4"}).status_code == 404 and c.post("/p/voicecut/scan", json={"folder": "..", "name": "x"}).status_code == 400,
       "voice cut: a missing clip is a 404, a name outside the store is refused")
    ok(c.get("/p/voicecut/jobs/nope").status_code == 404 and c.request("DELETE", "/p/voicecut/jobs/nope").status_code == 404, "voice cut: unknown jobs are 404")

    def wait(job):
        for _ in range(1200):
            job = c.get(f"/p/voicecut/jobs/{job['id']}").json()
            if job["phase"] in ("done", "error", "cancelled"):
                return job
            time.sleep(0.1)
        raise SystemExit("FAIL: a Voice Cut job never finished")

    if not st["ready"]:
        (DATA / "clips").mkdir(parents=True, exist_ok=True)
        (DATA / "clips" / "x.mp4").write_bytes(b"x")
        ok(c.post("/p/voicecut/scan", json={"folder": "clips", "name": "x.mp4"}).status_code == 503, "voice cut: without its tools a run is refused in plain words")
        # then get them the way the console does (Get what's missing: pip download into the data folder), so the real
        # runs below happen on a machine with no ffmpeg of its own too. Offline it stays a skip; in CI it must work.
        need = list(st["need"])
        r = c.post("/p/voicecut/setup")
        st = c.get("/p/voicecut/status").json()
        if st["ready"] or os.environ.get("CI"):
            ok(r.status_code == 200 and st["ready"] and ("ffmpeg" not in need or any((TMP / "data" / "tools").glob("ffmpeg*"))),
               f"voice cut: Get what's missing brings {' and '.join(need)} into the data folder and Voice Cut can run", r.text[:300])
    FF = vc.ffmpeg()
    if os.environ.get("CI") and (not st["ready"] or np is None):
        ok(False, "voice cut: CI runs the real clips (numpy, the voice model and ffmpeg are there)", st.get("need"))
    if not st["ready"] or np is None:
        print(f"# skipped: Voice Cut runs (needs {', '.join(st['need']) or 'numpy'}; set AXF_FFMPEG / AXF_VOICECUT_MODEL to run them)")
    else:
        (DATA / "vc").mkdir(parents=True, exist_ok=True)
        clip = DATA / "vc" / "beeps.mp4"
        subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
                        "-t", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(clip)], check=True)
        ok(c.post("/p/voicecut/plan", json={"folder": "vc", "name": "beeps.mp4"}).status_code == 409, "voice cut: the plan of a clip nobody listened to yet is a 409")
        j = wait(c.post("/p/voicecut/scan", json={"folder": "vc", "name": "beeps.mp4"}).json())
        ok(j["phase"] == "done" and j["video"] and 29 < j["duration"] < 31 and j["plan"]["segments"] == [], "voice cut: a scan job listens to the whole clip; a tone is not a voice", j)
        # a sine has no voice; put voice at 5-7 s and 20-21 s into what was heard, as if someone spoke there
        key = mod._probs_key(clip)
        fake = np.zeros(int(30 / vc.STEP), dtype=np.float32)
        fake[int(5 / vc.STEP):int(7 / vc.STEP)] = 0.9
        fake[int(20 / vc.STEP):int(21 / vc.STEP)] = 0.9
        mod._probs[key] = (fake, 30.0, True)
        plan = c.post("/p/voicecut/plan?buffer=2", json={"folder": "vc", "name": "beeps.mp4", "mergeGap": 5}).json()
        ok(len(plan["segments"]) == 2 and all(abs(x - y) < 0.05 for seg, want in zip(plan["segments"], [[3, 9], [18, 23]]) for x, y in zip(seg, want)), "voice cut: the preview lists the sections it would keep (numbers may come as text)", plan)
        j = wait(c.post("/p/voicecut/cut", json={"folder": "vc", "name": "beeps.mp4", "buffer": 2, "mergeGap": 5}).json())
        ok(j["phase"] == "done" and j["file"]["name"] == "beeps_cut.mp4" and j["file"]["folder"] == "vc" and (DATA / "vc/beeps_cut.mp4").exists(), "voice cut: the joined file is saved next to the clip", j)
        dur, video = vc.probe(DATA / "vc/beeps_cut.mp4")
        ok(video and 10.5 < dur < 11.6, f"voice cut: the joined file is the kept sections only ({dur:.2f} s of 11 s)")
        ok(sorted(f["name"] for f in c.get("/p/files", params={"folder": "vc"}).json()["files"]) == ["beeps.mp4", "beeps_cut.mp4"], "voice cut: the joined file is in the folder's file list")
        j = wait(c.post("/p/voicecut/cut", json={"folder": "vc", "name": "beeps.mp4", "buffer": 2, "mergeGap": 5}).json())
        ok(j["phase"] == "done" and j["file"]["name"] == "beeps_cut (2).mp4", "voice cut: a second run gets a numbered name, the first stays")
        mod._probs[key] = (np.zeros(int(30 / vc.STEP), dtype=np.float32), 30.0, True)
        j = wait(c.post("/p/voicecut/cut", json={"folder": "vc", "name": "beeps.mp4"}).json())
        ok(j["phase"] == "error" and "No voice" in j["error"], "voice cut: no voice found is a plain error, nothing saved", j)
        ok(any(x["id"] == j["id"] for x in c.get("/p/voicecut/jobs").json()["jobs"]) and c.request("DELETE", f"/p/voicecut/jobs/{j['id']}").json()["ok"], "voice cut: jobs are listed and can be stopped")
        # stopping a job that is waiting its turn: hold the one worker, start a job, stop it, let go
        mod._vc_work.acquire()
        held = c.post("/p/voicecut/scan", json={"folder": "vc", "name": "beeps_cut.mp4"}).json()
        stopping = c.request("DELETE", f"/p/voicecut/jobs/{held['id']}").json()
        mod._vc_work.release()
        ok(held["phase"] == "queued" and stopping["stopping"] and wait(held)["phase"] == "cancelled", "voice cut: a stopped job ends as cancelled")

        # a real clip: 60 s of music (a melody, a bass note and a beat) with real speech over it at 12 s and 40 s
        # (testdata/speech.opus, 6.5 s of narration). Nothing faked: the model listens to it.
        (DATA / "vc-music").mkdir(parents=True, exist_ok=True)
        clip = DATA / "vc-music" / "talk over music.mp4"
        speech = HERE / "testdata" / "speech.opus"
        music = ("0.12*sin(2*PI*t*220*pow(2\\,floor(mod(t*2\\,8))/12))+0.08*sin(2*PI*t*330*pow(2\\,floor(mod(t\\,4))/12))"
                 "+0.06*sin(2*PI*t*110)+0.15*(random(0)*2-1)*exp(-mod(t\\,0.5)*40)")
        subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=60",
                        "-f", "lavfi", "-i", f"aevalsrc={music}:s=44100:d=60", "-i", str(speech), "-i", str(speech),
                        "-filter_complex", "[2:a]adelay=12000:all=1[s1];[3:a]adelay=40000:all=1[s2];[1:a][s1][s2]amix=inputs=3:duration=first:normalize=0[a]",
                        "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", "60", str(clip)], check=True)
        j = wait(c.post("/p/voicecut/scan", json={"folder": "vc-music", "name": clip.name}).json())
        ok(j["phase"] == "done" and 59.5 < j["duration"] < 60.5, "voice cut: a real 60 s clip with voice over music is listened to", j)
        opts = {"buffer": 1, "mergeGap": 2}
        plan = c.post("/p/voicecut/plan", json={"folder": "vc-music", "name": clip.name, **opts}).json()
        hits = plan["hits"]
        ok(len(hits) == 2 and 11.5 < hits[0][0] < 13 and 17 < hits[0][1] < 19 and 39.5 < hits[1][0] < 41 and 45 < hits[1][1] < 47,
           f"voice cut: the voice is found where the speech is (12-18.5 s and 40-46.5 s) and music alone never counts (found {hits})")
        j = wait(c.post("/p/voicecut/cut", json={"folder": "vc-music", "name": clip.name, **opts}).json())
        out = DATA / "vc-music" / "talk over music_cut.mp4"
        ok(j["phase"] == "done" and j["file"]["name"] == out.name and out.exists(), "voice cut: the spoken parts of the real clip are saved as one file", j)
        dur, video = vc.probe(out)
        ok(video and abs(dur - plan["kept"]) < 0.6 and 14 < dur < 19, f"voice cut: the joined file is the two spoken sections with their buffer ({dur:.2f} s, planned {plan['kept']:.2f} s)")
        wait(c.post("/p/voicecut/scan", json={"folder": "vc-music", "name": out.name}).json())
        again = c.post("/p/voicecut/plan", json={"folder": "vc-music", "name": out.name, "buffer": 0, "mergeGap": 0}).json()
        voiced = sum(y - x for x, y in again["hits"])
        ok(voiced > 0.6 * dur, f"voice cut: the joined file is mostly voice ({voiced:.1f} of {dur:.1f} s)")
        ok(not list((TMP / "data" / ".voicecut-work").iterdir()), "voice cut: no work files are left behind")

    # ── the axHub service (server/hub.py): the tools a session calls through axHub ─────────────────────────────────
    import base64

    hub = sys.modules[spec.name + ".hub"]
    rid = [0]

    def rpc(method: str, params: dict | None = None):
        rid[0] += 1
        return c.post("/p/mcp", json={"jsonrpc": "2.0", "id": rid[0], "method": method, "params": params or {}})

    def tool(tool_name: str, /, **args):
        r = rpc("tools/call", {"name": tool_name, "arguments": args}).json()["result"]
        return json.loads(r["content"][0]["text"]), r["isError"]

    ok(c.get("/p/status").json()["parts"]["hubService"] is True, "status: the axHub service is built")
    r = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}).json()["result"]
    ok(r["serverInfo"]["name"] == "media-drop" and "tools" in r["capabilities"] and r["protocolVersion"] == "2025-06-18", "hub: initialize answers as the media-drop service", r)
    ok(c.post("/p/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"}).status_code == 202 and rpc("ping").json()["result"] == {}, "hub: a notification is taken, ping answers")
    listed = rpc("tools/list").json()["result"]["tools"]
    svc = json.loads((HERE / "hub-service.json").read_text())
    ok([t["name"] for t in listed] == svc["tools"] == hub.NAMES and all(t["description"] and t["inputSchema"]["type"] == "object" for t in listed),
       f"hub: tools/list is the {len(listed)} tools the service file names, each with a description and a schema")
    ok(all(hasattr(hub.Tools, n) for n in hub.NAMES) and set(svc["confirm"]) <= set(hub.NAMES) and not any(t.get("annotations", {}).get("readOnlyHint") for t in listed if t["name"] in svc["confirm"]),
       "hub: every tool has its code, and the ones that wait for a veto are not read-only ones")
    ok("error" in rpc("tools/call", {"name": "nope"}).json() and "error" in rpc("resources/list").json() and c.post("/p/mcp", content=b"{").status_code == 400,
       "hub: an unknown tool, an unknown method and a broken message are refused as JSON-RPC errors")

    (DATA / "hub" / "deep").mkdir(parents=True, exist_ok=True)
    note = "Hello Claude, héllo wörld: " + "ünïcödé " * 40
    raw = blob(300_000, 9)
    (DATA / "hub" / "note.txt").write_text(note, encoding="utf-8")
    (DATA / "hub" / "clip.bin").write_bytes(raw)
    (DATA / "hub" / "deep" / "inner.json").write_text('{"a": 1}')
    out, bad = tool("media_status")
    ok(not bad and out["parts"]["hubService"] is True and out["storage"]["files"] >= 3, "hub media_status: version, parts and what is stored", out)
    out, bad = tool("folders_list")
    ok(not bad and {"hub", "hub/deep"} <= {f["folder"] for f in out["folders"]}, "hub folders_list: every folder")
    out, bad = tool("files_list", folder="hub")
    deep, _ = tool("files_list", folder="hub", deep=True)
    ok(not bad and [f["name"] for f in out["files"]] == ["clip.bin", "note.txt"] and len(deep["files"]) == 3 and all(Path(f["path"]).is_file() for f in deep["files"]),
       "hub files_list: a folder's files (deep: with the folders under it), each with the path to read it at")
    out, bad = tool("file_info", folder="hub", name="clip.bin", hash=True)
    ok(not bad and out["file"]["size"] == len(raw) and out["file"]["sha256"] == hashlib.sha256(raw).hexdigest() and Path(out["file"]["path"]).read_bytes() == raw,
       "hub file_info: size, type, path and (asked for) the SHA-256", out)
    r = c.get("/p/files/info", params={"folder": "hub", "name": "note.txt"})
    ok(r.status_code == 200 and r.json()["file"]["type"] == "text/plain" and c.get("/p/files/info", params={"folder": "hub", "name": "no.txt"}).status_code == 404,
       "files/info: the same facts as a console route; a missing file is a 404")
    out, bad = tool("file_fetch", folder="hub", name="note.txt")
    ok(not bad and out["encoding"] == "text" and out["data"] == note and out["next"] is None, "hub file_fetch: a text file comes back as text, whole", out)
    got, off, pieces = "", 0, 0
    while off is not None:
        out, bad = tool("file_fetch", folder="hub", name="note.txt", offset=off, length=7)
        got, off, pieces = got + out["data"], out["next"], pieces + 1
        if bad or out["encoding"] != "text" or pieces > 500:
            break
    ok(got == note and off is None, f"hub file_fetch: text in small pieces never splits a character ({pieces} pieces)")
    got_b, off = b"", 0
    while off is not None:
        out, bad = tool("file_fetch", folder="hub", name="clip.bin", offset=off, length=131_072)
        got_b, off = got_b + base64.b64decode(out["data"]), out["next"]
    ok(got_b == raw and out["encoding"] == "base64" and out["size"] == len(raw), "hub file_fetch: any other file comes back whole in base64 pieces (next is the offset to carry on from)")
    out, bad = tool("file_fetch", folder="hub", name="note.txt", encoding="base64", length=5)
    ok(not bad and base64.b64decode(out["data"]) == note.encode()[:5] and out["next"] == 5, "hub file_fetch: base64 when asked for")
    refusals = [tool("file_fetch", folder="hub", name="gone.txt"), tool("file_fetch", folder="..", name="x"), tool("file_fetch", folder="hub", name="clip.bin", length=hub.FETCH_MAX + 1),
                tool("file_fetch", folder="hub", name="clip.bin", offset=len(raw) + 1), tool("file_fetch", folder="hub", name="clip.bin", encoding="text"),
                tool("file_info", folder="hub"), tool("files_list", nope=1), tool("voice_cut_job", id="nope"), tool("voice_cut_plan", folder="hub", name="clip.bin"),
                tool("voice_cut_scan", folder="hub", name="clip.bin", buffer=-1)]
    ok(all(bad and o["error"] for o, bad in refusals) and [o["status"] for o, _ in refusals[:2]] == [404, 400],
       "hub: a missing file, a name outside the store, a piece too big, bad or missing arguments and unknown jobs are refused in plain words", [o for o, _ in refusals])
    out, bad = tool("voice_cut_status")
    ok(not bad and out["ready"] == st["ready"] and out["defaults"]["buffer"] == 10.0, "hub voice_cut_status: the same answer as the console's")
    out, bad = tool("voice_cut_jobs")
    ok(not bad and isinstance(out["jobs"], list), "hub voice_cut_jobs: the jobs")
    if st["ready"] and np is not None:
        shutil.copy(HERE / "testdata" / "speech.opus", DATA / "hub" / "speech.opus")
        info, bad = tool("file_info", folder="hub", name="speech.opus")
        ok(not bad and info["file"]["duration"] > 1 and info["file"]["video"] is False, "hub file_info: a recording's length, and that it has no video", info)

        def hub_wait(job):
            for _ in range(1200):
                job, _bad = tool("voice_cut_job", id=job["id"])
                if job["phase"] in ("done", "error", "cancelled"):
                    return job
                time.sleep(0.1)
            raise SystemExit("FAIL: a Voice Cut job started through the hub never finished")

        j, bad = tool("voice_cut_scan", folder="hub", name="speech.opus", buffer=0.2, mergeGap=0.5)
        j = hub_wait(j)
        ok(not bad and j["phase"] == "done" and j["plan"]["segments"], "hub voice_cut_scan: a job that finds the voice sections", j)
        pl, bad = tool("voice_cut_plan", folder="hub", name="speech.opus", buffer=0.2, mergeGap=0.5)
        ok(not bad and pl["segments"] == j["plan"]["segments"], "hub voice_cut_plan: the sections, at once")
        j, bad = tool("voice_cut_cut", folder="hub", name="speech.opus", buffer=0.2, mergeGap=0.5)
        j = hub_wait(j)
        ok(not bad and j["phase"] == "done" and j["file"]["name"] == "speech_cut.m4a" and Path(j["file"]["path"]).is_file() and (DATA / "hub" / "speech.opus").is_file(),
           "hub voice_cut_cut: the joined file lands next to the clip, with its path; the clip is kept", j)
        out, bad = tool("voice_cut_stop", id=j["id"])
        ok(not bad and out["stopping"] is False, "hub voice_cut_stop: a finished job has nothing to stop")
    else:
        out, bad = tool("voice_cut_scan", folder="hub", name="clip.bin")
        ok(bad and out["status"] == 503 if not st["ready"] else True, "hub voice_cut_scan: without its tools a run is refused in plain words", out)
        print("# skipped: Voice Cut runs through the hub (same needs as above)")
    h = c.get("/p/hub").json()
    ok(h["service"]["id"] == "media-drop" and h["service"]["prefix"] == "media" and [t["name"] for t in h["tools"]] == hub.NAMES and h["registered"] is (REPO / svc["registeredAt"]).is_file(),
       "hub: the console route says what axHub is told, lists the tools and whether the service is registered", h["service"])

    # ── tools (server/tools.py): the registry other plugins add to, runs as jobs, and that a plugin's tools go with it ──
    import plugin_services

    tools_mod = sys.modules[spec.name + ".tools"]
    reg = plugin_services.get("axf.media-tools@1")
    ok(reg is mod.TOOLS and reg.version == 1 and c.get("/p/status").json()["parts"]["tools"] is True, "tools: Media Drop provides the capability other plugins add their tools through")
    listed = c.get("/p/tools").json()["tools"]
    ok([t["id"] for t in listed] == ["voice-cut"] and listed[0]["owner"] == "media-drop" and listed[0]["opens"] == "mediadrop.voice-cut" and listed[0]["runs"] is True and "run" not in listed[0]
       and [s["key"] for s in listed[0]["settings"]] == ["buffer", "mergeGap", "threshold"] and listed[0]["outputs"]["kind"] == "file" and "video/*" in listed[0]["accepts"],
       "tools: Voice Cut is the first tool, with the files it takes, its settings and what it outputs", listed)
    (DATA / "tools").mkdir(parents=True, exist_ok=True)
    (DATA / "tools" / "note.txt").write_text("hello", encoding="utf-8")
    (DATA / "tools" / "clip.mp4").write_bytes(b"\x00" * 64)

    def shout(ctx):
        ctx.progress(0.5, "Half way")
        name = ctx.free_name("note.txt")
        text = ctx.path.read_text(encoding="utf-8") * int(ctx.settings["times"])
        (ctx.out_dir / name).write_text(text.upper() if ctx.settings["loud"] else text, encoding="utf-8")
        return {"files": [name], "text": f"{ctx.settings['style']} x{int(ctx.settings['times'])}", "data": {"letters": len(text)}}

    def slow(ctx):
        while not ctx.cancelled():
            time.sleep(0.02)
        raise tools_mod.ToolCancelled()

    def broken(ctx):
        raise RuntimeError("boom")

    OTHER = "other-plugin"
    reg.register({"id": "shout", "name": "Shout", "description": "Writes the text again, louder.", "icon": "mic", "accepts": ["text/*"], "outputs": {"kind": "file", "description": "A new text file next to it."}, "run": shout,
                  "settings": [{"key": "times", "label": "Times", "kind": "number", "default": 2, "min": 1, "max": 5, "step": 1},
                               {"key": "loud", "label": "Loud", "kind": "toggle", "default": True},
                               {"key": "style", "label": "Style", "kind": "choice", "default": "plain", "options": ["plain", {"value": "fancy", "label": "Fancy"}]}]}, OTHER)
    reg.register({"id": "slow", "name": "Slow", "accepts": ["*"], "outputs": {"kind": "none"}, "run": slow}, OTHER)
    reg.register({"id": "broken", "name": "Broken", "accepts": [".txt"], "outputs": {"kind": "text"}, "run": broken}, OTHER)
    ok(reg.register({"id": "slow", "name": "Slow", "accepts": ["*"], "outputs": {"kind": "none"}, "run": slow}, OTHER) == "slow" and [t["id"] for t in c.get("/p/tools").json()["tools"]] == ["voice-cut", "broken", "shout", "slow"],
       "tools: another plugin adds its own through the capability (adding one twice changes nothing more)")
    ok([t["id"] for t in c.get("/p/tools", params={"folder": "tools", "name": "note.txt"}).json()["tools"]] == ["broken", "shout", "slow"]
       and [t["id"] for t in c.get("/p/tools", params={"folder": "tools", "name": "clip.mp4"}).json()["tools"]] == ["voice-cut", "slow"]
       and c.get("/p/tools", params={"folder": "tools", "name": "gone.txt"}).status_code == 404,
       "tools: for one file, only the tools that take it (by type, by ending, or any file)")
    bad_specs = [({"name": "No id", "run": shout}, OTHER), ({"id": "Bad Id", "run": shout}, OTHER), ({"id": "no-run"}, OTHER), ({"id": "no-owner", "run": shout}, ""),
                 ({"id": "twice", "run": shout, "settings": [{"key": "a", "kind": "text"}, {"key": "a", "kind": "text"}]}, OTHER), ({"id": "kind", "run": shout, "settings": [{"key": "a", "kind": "colour"}]}, OTHER),
                 ({"id": "empty", "run": shout, "settings": [{"key": "a", "kind": "choice"}]}, OTHER), ({"id": "shout", "run": shout}, "third-plugin")]
    refused = 0
    for bad_spec, owner in bad_specs:
        try:
            reg.register(bad_spec, owner)
        except ValueError:
            refused += 1
    ok(refused == len(bad_specs) and len(reg.tools()) == 4, "tools: a tool without an id, code, an owner or sound settings, or with an id another plugin holds, is refused")

    def tool_wait(job: dict) -> dict:
        for _ in range(600):
            job = c.get(f"/p/tools/jobs/{job['id']}").json()
            if job["phase"] not in ("queued", "running"):
                return job
            time.sleep(0.02)
        raise SystemExit("FAIL: a tool job never finished")

    r = c.post("/p/tools/run", json={"tool": "shout", "folder": "tools", "name": "note.txt", "settings": {"times": "3", "style": "fancy"}})
    j = tool_wait(r.json())
    ok(r.status_code == 200 and j["phase"] == "done" and j["progress"] == 1.0 and j["settings"] == {"times": 3.0, "loud": True, "style": "fancy"} and [f["name"] for f in j["files"]] == ["note (2).txt"]
       and Path(j["files"][0]["path"]).read_text() == "HELLOHELLOHELLO" and j["text"] == "fancy x3" and j["data"] == {"letters": 15} and (DATA / "tools" / "note.txt").read_text() == "hello",
       "tools: a run is a job with this run's settings (defaults filled in); what it made lands next to the file with its path, the file is kept", j)
    run = lambda **b: c.post("/p/tools/run", json=b)  # noqa: E731
    codes = [run(tool="nope", folder="tools", name="note.txt").status_code, run(folder="tools", name="note.txt").status_code, run(tool="shout", folder="tools", name="clip.mp4").status_code,
             run(tool="shout", folder="tools", name="gone.txt").status_code, run(tool="shout", folder="..", name="x").status_code, run(tool="shout", folder="tools", name="note.txt", settings={"times": 9}).status_code,
             run(tool="shout", folder="tools", name="note.txt", settings={"times": "lots"}).status_code, run(tool="shout", folder="tools", name="note.txt", settings={"volume": 1}).status_code,
             run(tool="shout", folder="tools", name="note.txt", settings={"style": "odd"}).status_code, run(tool="shout", folder="tools", name="note.txt", settings={"loud": "maybe"}).status_code,
             run(tool="shout", folder="tools", name="note.txt", settings=[1]).status_code, run(tool="voice-cut", folder="tools", name="note.txt").status_code, c.get("/p/tools/jobs/nope").status_code]
    said = run(tool="shout", folder="tools", name="clip.mp4").json()["detail"]
    ok(codes == [404, 400, 415, 404, 400, 400, 400, 400, 400, 400, 400, 415, 404] and "doesn't take clip.mp4" in said and sorted(p.name for p in (DATA / "tools").iterdir()) == ["clip.mp4", "note (2).txt", "note.txt"],
       "tools: an unknown tool, a file it doesn't take, a missing file, a name outside the store and settings out of range are refused in plain words, and nothing is written", codes)
    j = run(tool="slow", folder="tools", name="clip.mp4").json()
    stop = c.request("DELETE", f"/p/tools/jobs/{j['id']}").json()
    j = tool_wait(j)
    ok(stop["stopping"] is True and j["phase"] == "cancelled" and c.request("DELETE", f"/p/tools/jobs/{j['id']}").json()["stopping"] is False, "tools: Stop ends a running job; a finished one has nothing to stop", j)
    j = tool_wait(run(tool="broken", folder="tools", name="note.txt").json())
    ok(j["phase"] == "error" and j["error"] == "RuntimeError: boom" and c.get("/p/status").status_code == 200, "tools: a tool that breaks ends its job with what broke; the server carries on", j)
    jobs = c.get("/p/tools/jobs").json()["jobs"]
    ok([x["tool"] for x in jobs[:3]] == ["broken", "slow", "shout"] and all("_" not in k[:1] for x in jobs for k in x), "tools: every job since the console started, newest first")
    # the same through the axHub service
    out, bad = tool("tools_list")
    per, _ = tool("tools_list", folder="tools", name="note.txt")
    ok(not bad and [t["id"] for t in out["tools"]] == ["voice-cut", "broken", "shout", "slow"] and [t["id"] for t in per["tools"]] == ["broken", "shout", "slow"], "hub tools_list: every tool, or the ones that take a file")
    hj, bad = tool("tool_run", tool="shout", folder="tools", name="note.txt", settings={"loud": False})
    for _ in range(600):
        hj, _ = tool("tool_job", id=hj["id"])
        if hj["phase"] not in ("queued", "running"):
            break
        time.sleep(0.02)
    ok(not bad and hj["phase"] == "done" and hj["files"][0]["name"] == "note (3).txt" and Path(hj["files"][0]["path"]).read_text() == "hellohello", "hub tool_run and tool_job: a tool runs on a file and says what it made", hj)
    refusals = [tool("tool_run", tool="shout", folder="tools", name="clip.mp4"), tool("tool_run", tool="nope", folder="tools", name="note.txt"), tool("tool_run", folder="tools", name="note.txt"),
                tool("tool_run", tool="shout", folder="tools", name="note.txt", settings={"times": 0}), tool("tool_job", id="nope"), tool("tool_stop", id="nope")]
    ok(all(b and o.get("error") for o, b in refusals) and tool("tool_stop", id=hj["id"])[0]["stopping"] is False and len(tool("tool_jobs")[0]["jobs"]) >= 4, "hub: tool refusals are said in plain words; tool_stop and tool_jobs answer", [o for o, _ in refusals])
    # Voice Cut through the same door
    if c.get("/p/voicecut/status").json()["ready"]:
        shutil.copy(HERE / "testdata" / "speech.opus", DATA / "tools" / "speech.opus")
        j = tool_wait(run(tool="voice-cut", folder="tools", name="speech.opus", settings={"buffer": 0.2, "mergeGap": 0.5}).json())
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["speech_cut.m4a"] and Path(j["files"][0]["path"]).is_file() and j["data"]["plan"]["segments"] and (DATA / "tools" / "speech.opus").is_file(),
           "tools: Voice Cut runs as a tool like any other: the joined file lands next to the clip", j)
    else:
        j = tool_wait(run(tool="voice-cut", folder="tools", name="clip.mp4").json())
        ok(j["phase"] == "error" and "Voice Cut needs" in j["error"], "tools: Voice Cut as a tool says what it needs when the machine lacks it", j)
        print("# skipped: Voice Cut run as a tool (same needs as above)")
    # the other plugin is switched off (what an uninstall does first): its tools are gone everywhere, at once
    cx.set_context(plugin_enabled=lambda folder: folder != OTHER)
    ok([t["id"] for t in c.get("/p/tools").json()["tools"]] == ["voice-cut"] and c.get("/p/tools", params={"folder": "tools", "name": "note.txt"}).json()["tools"] == []
       and run(tool="shout", folder="tools", name="note.txt").status_code == 404 and [t["id"] for t in tool("tools_list")[0]["tools"]] == ["voice-cut"] and tool("tool_run", tool="shout", folder="tools", name="note.txt")[1],
       "uninstall: a plugin that is switched off or removed takes its tools out of the list, the per-file list, the runs and the axHub service")
    cx.set_context(plugin_enabled=lambda folder: True)
    ok(len(c.get("/p/tools").json()["tools"]) == 4, "tools: switched back on, its tools are back")
    reg.unregister_owner(OTHER)
    ok([t["id"] for t in c.get("/p/tools").json()["tools"]] == ["voice-cut"] and reg.owners() == ["media-drop"] and reg.get("shout") is None, "uninstall: unregister_owner drops every tool of a plugin for good; nothing of it is left")
    ok(reg.register({"id": "shout", "name": "Shout again", "run": shout}, "third-plugin") == "shout" and reg.get("shout")["owner"] == "third-plugin", "tools: an id is free again once the plugin that held it is gone")
    reg.unregister("shout")
    ok(plugin_services.get("axf.media-tools@1") is reg and not (TMP / "data" / "tools.json").exists() and not list((TMP / "data").glob("*.json*")), "tools: the registry and the jobs live in memory; nothing but files is written")
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print(f"media-drop server: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
