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
Voice Clean on a clip with music (testdata/music_speech.opus: a voice track, a cut file and a transcript), every one of
its settings moved against the same run without it, a preset saved by a run and used by the next, and a job stopped
mid-way that leaves the original as it was.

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
    stdlib = set(sys.stdlib_module_names) | {"fastapi", "starlette", "console_context", "plugin_services", "data_store"}  # the last three are the console's own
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
    ok([t["id"] for t in listed] == ["voice-cut", "voice-clean", "captions"] and listed[0]["owner"] == "media-drop" and listed[0]["opens"] == "mediadrop.voice-cut" and listed[0]["runs"] is True and "run" not in listed[0]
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
    ok(reg.register({"id": "slow", "name": "Slow", "accepts": ["*"], "outputs": {"kind": "none"}, "run": slow}, OTHER) == "slow" and [t["id"] for t in c.get("/p/tools").json()["tools"]] == ["voice-cut", "voice-clean", "captions", "broken", "shout", "slow"],
       "tools: another plugin adds its own through the capability (adding one twice changes nothing more)")
    ok([t["id"] for t in c.get("/p/tools", params={"folder": "tools", "name": "note.txt"}).json()["tools"]] == ["broken", "shout", "slow"]
       and [t["id"] for t in c.get("/p/tools", params={"folder": "tools", "name": "clip.mp4"}).json()["tools"]] == ["voice-cut", "voice-clean", "captions", "slow"]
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
    ok(refused == len(bad_specs) and len(reg.tools()) == 6, "tools: a tool without an id, code, an owner or sound settings, or with an id another plugin holds, is refused")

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
    ok(not bad and [t["id"] for t in out["tools"]] == ["voice-cut", "voice-clean", "captions", "broken", "shout", "slow"] and [t["id"] for t in per["tools"]] == ["broken", "shout", "slow"], "hub tools_list: every tool, or the ones that take a file")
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
    ok([t["id"] for t in c.get("/p/tools").json()["tools"]] == ["voice-cut", "voice-clean", "captions"] and c.get("/p/tools", params={"folder": "tools", "name": "note.txt"}).json()["tools"] == []
       and run(tool="shout", folder="tools", name="note.txt").status_code == 404 and [t["id"] for t in tool("tools_list")[0]["tools"]] == ["voice-cut", "voice-clean", "captions"] and tool("tool_run", tool="shout", folder="tools", name="note.txt")[1],
       "uninstall: a plugin that is switched off or removed takes its tools out of the list, the per-file list, the runs and the axHub service")
    cx.set_context(plugin_enabled=lambda folder: True)
    ok(len(c.get("/p/tools").json()["tools"]) == 6, "tools: switched back on, its tools are back")
    reg.unregister_owner(OTHER)
    ok([t["id"] for t in c.get("/p/tools").json()["tools"]] == ["voice-cut", "voice-clean", "captions"] and reg.owners() == ["media-drop"] and reg.get("shout") is None, "uninstall: unregister_owner drops every tool of a plugin for good; nothing of it is left")
    ok(reg.register({"id": "shout", "name": "Shout again", "run": shout}, "third-plugin") == "shout" and reg.get("shout")["owner"] == "third-plugin", "tools: an id is free again once the plugin that held it is gone")
    reg.unregister("shout")
    ok(plugin_services.get("axf.media-tools@1") is reg and not (TMP / "data" / "tools.json").exists() and not list((TMP / "data").glob("*.json*")), "tools: the registry and the jobs live in memory; nothing but files is written")

    # ── Voice Clean (server/voiceclean.py, server/transcribe.py): the Dec 19 pipeline as a tool ──────────────────
    vclean = sys.modules[spec.name + ".voiceclean"]
    tr_spec = importlib.util.spec_from_file_location("media_drop_transcribe", HERE / "server" / "transcribe.py")
    tr = importlib.util.module_from_spec(tr_spec)
    tr_spec.loader.exec_module(tr)
    P = vclean.PIPELINE
    ok(vclean.voice_filter() == "highpass=f=80,lowpass=f=8000,afftdn=nf=-25,dynaudnorm=f=150:g=15,volume=2" and (P["sampleRate"], P["channels"], P["separator"], P["stem"], P["audioBitrate"]) == (44100, 2, "htdemucs", "vocals", "192k")
       and (P["whisperModel"], P["whisperDevice"], P["whisperCompute"], P["beam"], P["vad"], P["unclearBelow"]) == ("small", "cpu", "int8", 5, True, -1.0) and P["cut"] == vc.DEFAULTS
       and (tr.DEFAULTS["model"], tr.DEFAULTS["compute"], tr.DEFAULTS["beam"], tr.DEFAULTS["vad"], tr.DEFAULTS["unclear"]) == ("small", "int8", 5, True, -1.0),
       "voice clean: every number is the one of the run by hand (44.1 kHz stereo, htdemucs vocals, the clean-up filter, whisper small int8 beam 5 with VAD, unclear under -1.0)")
    ok(vclean.TORCH == ("torch==2.5.1", "torchaudio==2.5.1") and "/whl/cpu" in vclean.TORCH_INDEX and vclean.PACKAGES[0] == "demucs==4.0.1" and any(p.startswith("faster-whisper==") for p in vclean.PACKAGES)
       and not {"torch", "torchaudio", "demucs", "faster-whisper", "soundfile"} & declared,
       "voice clean: its packages are pinned for a Python of its own (CPU wheels); none of them is asked of the console's Python")
    ok(tr.line(0.24, 4.98, " Yo, this ", -0.3) == "[00:00.24 - 00:04.98] Yo, this" and tr.line(61.5, 125.25, "hm", -1.2) == "[01:01.50 - 02:05.25] hm  [unclear]" and tr.line(0, 1, "x", -1.0) == "[00:00.00 - 00:01.00] x"
       and tr.header("en", 0.987) == "language: en (0.99)\n\n", "voice clean: a transcript line is [mm:ss.ss - mm:ss.ss] text, with [unclear] when whisper was not sure")
    ok(vclean.output_names("talk.final.mov", True) == {"voice": "talk.final_voice.wav", "video": "talk.final_voice_only.mp4", "cut": "talk.final_voice_cut.mp4", "transcript": "talk.final_transcript.txt"}
       and vclean.output_names("memo.opus", False)["cut"] == "memo_voice_cut.m4a", "voice clean: what it makes is named after the clip")
    refused = 0
    for bad in ({"loudness": 3}, {"cut": {"buffer": -1}}, {"cut": {"threshold": "x"}}):
        try:
            vclean.options(bad)
        except vclean.VoiceCleanError:
            refused += 1
    o = vclean.options({"cutGaps": True, "volume": 3, "cut": {"buffer": 2}})
    ok(refused == 3 and o["cutGaps"] is True and o["transcribe"] is True and o["cut"] == {**vc.DEFAULTS, "buffer": 2.0} and vclean.voice_filter(o).endswith("volume=3") and P["volume"] == 2 and P["cut"] == vc.DEFAULTS,
       "voice clean: a run's numbers are the defaults with what was given on top; unknown ones and bad Voice Cut numbers are refused")
    os.environ.pop("AXF_VOICECLEAN_PYTHON", None)
    st = c.get("/p/voiceclean/status").json()
    ok(c.get("/p/status").json()["parts"]["voiceClean"] is True and st["ok"] and st["ready"] is False and st["python"] is None and any("demucs" in n for n in st["need"]) and st["canGet"] is True
       and st["setup"]["running"] is False and st["packages"][0] == "torch==2.5.1" and st["pipeline"]["highpass"] == 80 and not (TMP / "data" / "voiceclean").exists(),
       "voice clean status: not ready before its tools are there, says what it needs, and asking writes nothing", st)
    hs, bad = tool("voice_clean_status")
    ok(not bad and hs["ready"] is False and hs["need"] == st["need"], "hub voice_clean_status: the same answer through the axHub service")
    listed = {t["id"]: t for t in c.get("/p/tools").json()["tools"]}["voice-clean"]
    declared = [(s["key"], s["kind"], s["default"]) for s in listed["settings"]]
    ok(listed["owner"] == "media-drop" and listed["runs"] is True and listed["order"] == 20 and declared[0] == ("preset", "choice", "custom") and declared[-1] == ("savePreset", "text", "") and set(declared) >= {
        ("musicRemoval", "number", 100), ("denoise", "number", 12), ("lowCut", "number", 80), ("highCut", "number", 8000), ("boost", "number", 2), ("loudness", "choice", "even"),
        ("cutGaps", "toggle", False), ("threshold", "number", 0.4), ("buffer", "number", 10), ("mergeGap", "number", 10), ("transcribe", "toggle", True), ("model", "choice", "small")}
       and [o["value"] for o in listed["settings"][0]["options"]] == ["custom"] and all(s["description"] for s in listed["settings"])
       and listed["outputs"]["kind"] == "files" and {"video/*", "audio/*"} <= set(listed["accepts"]) and not listed["opens"],
       "tools: Voice Clean is Media Drop's own second tool: it takes clips and recordings, every number of the run is a setting that starts at the Dec 19 one (a transcript on, the gap cut off), and it makes files", listed)

    # the settings of a run and what each does to the pipeline
    D = vclean.defaults()
    ro = vclean.run_options(D)
    ok(vclean.options(ro) == vclean.options() and vclean.voice_filter(vclean.options(ro)) == vclean.voice_filter() and vclean.clean_command(vclean.options(ro), "v.wav", "r.wav", "o.wav") == ["-i", "v.wav", "-af", vclean.voice_filter(), "o.wav"],
       "voice clean settings: left alone, a run is the Dec 19 one (the same numbers, the same filter, the same ffmpeg command)", ro)
    moved = vclean.options(vclean.run_options(vclean.clean_values({"musicRemoval": "60", "denoise": 20, "lowCut": 120, "highCut": 6000, "boost": 1.5, "loudness": "podcast", "cutGaps": "on", "threshold": 0.3, "buffer": 2, "mergeGap": 4, "transcribe": False, "model": "medium"})))
    cmd = vclean.clean_command(moved, "v.wav", "r.wav", "o.wav")
    ok(vclean.voice_filter(moved) == "highpass=f=120,lowpass=f=6000,afftdn=nr=20:nf=-25,loudnorm=I=-16:TP=-1.5:LRA=11,volume=1.5" and cmd[:5] == ["-i", "v.wav", "-i", "r.wav", "-filter_complex"]
       and cmd[5].startswith("[1:a]volume=0.4[rest];[0:a][rest]amix=inputs=2:duration=first:normalize=0,highpass=f=120") and cmd[6:] == ["-ar", "44100", "o.wav"]
       and moved["cut"] == {**vc.DEFAULTS, "threshold": 0.3, "buffer": 2.0, "mergeGap": 4.0} and (moved["cutGaps"], moved["transcribe"], moved["whisperModel"]) == (True, False, "medium"),
       "voice clean settings: music removal mixes the rest back in, noise reduction, the speech band, boost and loudness shape the filter, the gap numbers go to Voice Cut, the model size to whisper", (vclean.voice_filter(moved), cmd))
    ok("afftdn" not in vclean.voice_filter(vclean.options({"denoiseAmount": 0})) and "norm" not in vclean.voice_filter(vclean.options({"loudness": "off"})), "voice clean settings: noise reduction at 0 and loudness left as it is drop their filters")
    refused = 0
    for bad in ({"musicRemoval": 101}, {"denoise": -1}, {"lowCut": "low"}, {"boost": True}, {"loudness": "huge"}, {"model": "giant"}, {"cutGaps": "maybe"}, {"nope": 1}, [1]):
        try:
            vclean.clean_values(bad)
        except vclean.VoiceCleanError as e:
            refused += e.status == 400
    for bad in ({"volume": 9}, {"whisperModel": "giant"}, {"transcribe": "yes"}):
        try:
            vclean.options(bad)
        except vclean.VoiceCleanError:
            refused += 1
    ok(refused == 12, "voice clean settings: a number out of range, a choice that is not one and an unknown setting are refused in plain words", refused)
    ok(vclean.with_preset({**D, "boost": 3.0}, {**D, "boost": 1.0, "denoise": 30.0, "model": "tiny"}) == {**D, "boost": 3.0, "denoise": 30.0, "model": "tiny"},
       "voice clean presets: a run that names one takes its value for every setting left at its default, and keeps what was moved")

    # presets: kept under a name through the console's data layer, listed in the tool's Preset choice
    pv = c.get("/p/voiceclean/presets").json()
    ok(pv["ok"] and pv["presets"] == [] and pv["defaults"] == D and [x["key"] for x in pv["settings"]] == list(D) and pv["custom"] == "custom" and not (TMP / "data" / "voiceclean").exists(),
       "voice clean presets: none to start, with the settings a preset holds and their defaults; asking writes nothing", pv)
    r = c.post("/p/voiceclean/presets", json={"name": "  Loud   music ", "settings": {"musicRemoval": 100, "denoise": 25, "boost": 3}})
    kept = r.json()
    ok(r.status_code == 200 and kept["preset"]["name"] == "Loud music" and kept["preset"]["settings"] == {**D, "denoise": 25.0, "boost": 3.0} and [x["name"] for x in kept["presets"]] == ["Loud music"]
       and json.loads((TMP / "data" / "voiceclean" / "presets.json").read_text())["presets"][0]["name"] == "Loud music", "voice clean presets: saving keeps the settings under a tidy name, left-out ones at their defaults", kept)
    hk, bad = tool("voice_clean_preset_save", name="Interview", settings={"cutGaps": True, "buffer": 1, "model": "tiny"})
    hp, bad2 = tool("voice_clean_presets")
    ok(not bad and not bad2 and hk["preset"]["settings"]["buffer"] == 1.0 and [x["name"] for x in hp["presets"]] == ["Interview", "Loud music"] and hp["defaults"] == D,
       "hub voice_clean_preset_save / voice_clean_presets: the same presets through the axHub service", hp)
    again = c.post("/p/voiceclean/presets", json={"name": "loud MUSIC", "settings": {"boost": 4}}).json()
    opts = [o["value"] for o in {t["id"]: t for t in c.get("/p/tools").json()["tools"]}["voice-clean"]["settings"][0]["options"]]
    ok([x["name"] for x in again["presets"]] == ["Interview", "loud MUSIC"] and again["preset"]["settings"]["denoise"] == 12 and opts == ["custom", "Interview", "loud MUSIC"],
       "voice clean presets: a name that is taken (however it is cased) is replaced, and the tool's Preset choice lists the presets as they are now", (again, opts))
    codes = [c.post("/p/voiceclean/presets", json=b).status_code for b in ({"name": ""}, {"name": "Custom"}, {"name": "x" * 41}, {"name": "ok", "settings": {"boost": 99}}, {"name": "ok", "settings": {"nope": 1}})]
    hb, bad = tool("voice_clean_preset_save", name="ok", settings={"boost": 99})
    ok(codes == [400] * 5 and bad and hb["status"] == 400 and "Voice boost" in hb["error"] and len(c.get("/p/voiceclean/presets").json()["presets"]) == 2, "voice clean presets: no name, the name custom, a long name and bad settings are refused; nothing is saved", (codes, hb))
    ok(c.post("/p/tools/run", json={"tool": "voice-clean", "folder": "tools", "name": "clip.mp4", "settings": {"preset": "Gone"}}).status_code == 400, "voice clean presets: a run that names a preset that is not there is refused")
    gone = c.request("DELETE", "/p/voiceclean/presets", params={"name": "LOUD music"})
    hd, bad = tool("voice_clean_preset_delete", name="Interview")
    none, bad2 = tool("voice_clean_preset_delete", name="Interview")
    opts = [o["value"] for o in {t["id"]: t for t in c.get("/p/tools").json()["tools"]}["voice-clean"]["settings"][0]["options"]]
    ok(gone.status_code == 200 and gone.json()["deleted"] == "loud MUSIC" and not bad and hd["presets"] == [] and bad2 and none["status"] == 404 and c.request("DELETE", "/p/voiceclean/presets", params={"name": "nope"}).status_code == 404
       and c.request("DELETE", "/p/voiceclean/presets").status_code == 400 and opts == ["custom"], "voice clean presets: deleting drops one by its name (the route and the axHub service), and it leaves the Preset choice", (gone.json(), hd, none))
    shutil.rmtree(TMP / "data" / "voiceclean")
    ok(c.post("/p/tools/run", json={"tool": "voice-clean", "folder": "tools", "name": "note.txt"}).status_code == 415, "voice clean: a file that is not a clip or a recording is refused")
    venv = TMP / "data" / "voiceclean" / "venv"
    (venv / "bin").mkdir(parents=True)
    (venv / "bin" / "python").write_text("", encoding="utf-8")
    half = vclean.python(TMP / "data")
    (venv / vclean.MARKER).write_text("\n".join((*vclean.TORCH, *vclean.PACKAGES)) + "\n", encoding="utf-8")
    whole = vclean.python(TMP / "data")
    shutil.rmtree(TMP / "data" / "voiceclean")
    ok(half is None and whole == str(venv / "bin" / "python"), "voice clean: its Python counts only once its setup finished (a half-made venv is made again)")

    # A stand-in for Voice Clean's Python (no torch in a test): `-m demucs` hands the sound back as the voice track, where
    # demucs puts it, and transcribe.py's stand-in writes one line. Everything else is the real pipeline with the real ffmpeg.
    fake = TMP / "fake-python"
    fake.write_text(f"""#!{sys.executable}
import os, pathlib, shutil, sys, time
a = sys.argv[1:]
if os.environ.get("FAKE_BREAKS"):
    print("Traceback: no such model"); sys.exit(3)
if a[:2] == ["-m", "demucs"]:
    src = pathlib.Path(a[-1]); d = pathlib.Path(a[a.index("-o") + 1]) / a[a.index("-n") + 1] / src.stem
    d.mkdir(parents=True)
    print(" 50%|#####     | 1/2", end="\\r", flush=True)
    while os.environ.get("FAKE_HANGS"):
        time.sleep(0.05)
    shutil.copy(src, d / "vocals.wav")
    if not os.environ.get("FAKE_NO_REST"):
        shutil.copy(src, d / "no_vocals.wav")
    print("100%|##########| 2/2")
elif a and a[0].endswith("transcribe.py"):
    pathlib.Path(a[a.index("--out") + 1]).write_text("language: en (0.99)\\n\\n[00:00.00 - 00:01.00] hello there\\n", encoding="utf-8")
    print("progress 1.00 1.00")
else:
    sys.exit(4)
""", encoding="utf-8")
    fake.chmod(0o755)

    def clean_wait(job: dict, until=lambda j: j["phase"] not in ("queued", "running")) -> dict:
        for _ in range(3000):
            job = c.get(f"/p/tools/jobs/{job['id']}").json()
            if until(job):
                return job
            time.sleep(0.02)
        raise SystemExit("FAIL: a Voice Clean job never got there")

    def clean(name: str, **settings) -> dict:
        return c.post("/p/tools/run", json={"tool": "voice-clean", "folder": "tools", "name": name, "settings": settings}).json()

    os.environ["AXF_VOICECLEAN_PYTHON"] = str(TMP / "not-there")
    j = clean_wait(clean("clip.mp4"))
    ok(j["phase"] == "error" and "not there" in j["error"] and not (TMP / "data" / "voiceclean" / "venv").exists(), "voice clean: a run that cannot get its tools ends saying why", j)
    os.environ["AXF_VOICECLEAN_PYTHON"] = str(fake)
    if c.get("/p/voicecut/status").json()["ready"]:
        ff = vc.ffmpeg()
        shutil.copy(HERE / "testdata" / "speech.opus", DATA / "tools" / "talk.opus")
        subprocess.run([ff, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=5", "-i", str(HERE / "testdata" / "speech.opus"), "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(DATA / "tools" / "talk.mp4")], check=True)
        ok(c.get("/p/voiceclean/status").json()["ready"] is True, "voice clean status: ready once ffmpeg and its Python are there")
        before = sorted(p.name for p in (DATA / "tools").iterdir())
        j = clean_wait(clean("talk.mp4", cutGaps=True))
        names = [f["name"] for f in j.get("files", [])]
        ok(j["phase"] == "done" and names == ["talk_voice.wav", "talk_voice_only.mp4", "talk_voice_cut.mp4", "talk_transcript.txt"] and all(Path(f["path"]).stat().st_size > 0 for f in j["files"])
           and j["text"].startswith("language: en (0.99)\n\n[00:00.00 - 00:01.00] hello there") and j["data"]["video"] is True and j["data"]["plan"]["segments"] and j["data"]["made"]["cut"] == "talk_voice_cut.mp4"
           and (DATA / "tools" / "talk.mp4").is_file() and not list((TMP / "data" / "voiceclean" / "work").iterdir()),
           "voice clean on a video: the clean voice, the voice-only video, the version without the silent parts and the transcript land next to the clip; the clip is kept and no work file is left", j)
        vdur, vvideo = vc.probe(DATA / "tools" / "talk_voice_only.mp4")
        cdur, _ = vc.probe(DATA / "tools" / "talk_voice_cut.mp4")
        wdur, wvideo = vc.probe(DATA / "tools" / "talk_voice.wav")
        ok(vvideo is True and wvideo is False and abs(vdur - wdur) < 1.0 and 0 < cdur <= vdur + 0.5, "voice clean: the voice-only video keeps the picture and is as long as the voice; the cut one is no longer", (vdur, cdur, wdur))
        j = clean_wait(clean("talk.opus", transcribe=False))
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["talk_voice (2).wav"] and "text" not in j and j["data"]["video"] is False and j["data"]["plan"] is None,
           "voice clean on a recording, transcript off: only the clean voice, under a name that was free", j)
        hj, bad = tool("tool_run", tool="voice-clean", folder="tools", name="talk.opus", settings={"cutGaps": True})
        hj = clean_wait(hj)
        ok(not bad and hj["phase"] == "done" and [f["name"] for f in hj["files"]] == ["talk_voice (3).wav", "talk_voice_cut.m4a", "talk_transcript (2).txt"], "hub tool_run voice-clean: the same run through the axHub service", hj)
        # every setting moved, kept as a preset by the run itself; then a run that names the preset
        j = clean_wait(clean("talk.opus", musicRemoval=50, denoise=20, lowCut=120, highCut=6000, boost=1.5, loudness="podcast", cutGaps=True, threshold=0.3, buffer=1, mergeGap=2, model="tiny", savePreset="Talk show"))
        wdur2, _ = vc.probe(DATA / "tools" / "talk_voice (4).wav")
        saved = c.get("/p/voiceclean/presets").json()["presets"]
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["talk_voice (4).wav", "talk_voice_cut (2).m4a", "talk_transcript (3).txt"] and abs(wdur2 - wdur) < 1.0 and j["data"]["savedPreset"] == "Talk show"
           and j["data"]["settings"]["loudness"] == "podcast" and [x["name"] for x in saved] == ["Talk show"] and saved[0]["settings"] == j["data"]["settings"] and saved[0]["settings"]["musicRemoval"] == 50,
           "voice clean with every setting moved: the real ffmpeg takes the mix, the filter and the loudness, and Save as preset keeps the run's settings under the name", j)
        j = clean_wait(clean("talk.opus", preset="Talk show", transcribe=False, boost=3))
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["talk_voice (5).wav", "talk_voice_cut (3).m4a"] and j["data"]["preset"] == "Talk show"
           and {**saved[0]["settings"], "transcribe": False, "boost": 3.0} == j["data"]["settings"], "voice clean run with a preset: the preset's settings, with what this run moved on top", j)
        os.environ["FAKE_NO_REST"] = "1"
        j = clean_wait(clean("talk.opus", musicRemoval=50))
        os.environ.pop("FAKE_NO_REST")
        ok(j["phase"] == "error" and "music" in j["error"], "voice clean: no track of the music to mix back in ends the run saying so", j)
        ok(c.request("DELETE", "/p/voiceclean/presets", params={"name": "Talk show"}).status_code == 200, "voice clean presets: the run's preset is deleted again")
        made = sorted(p.name for p in (DATA / "tools").iterdir())
        os.environ["FAKE_BREAKS"] = "1"
        j = clean_wait(clean("talk.mp4"))
        os.environ.pop("FAKE_BREAKS")
        ok(j["phase"] == "error" and j["error"].startswith("demucs failed: Traceback: no such model") and sorted(p.name for p in (DATA / "tools").iterdir()) == made
           and not list((TMP / "data" / "voiceclean" / "work").iterdir()), "voice clean: a step that breaks ends the job with its last words; nothing half-made is left", j)
        os.environ["FAKE_HANGS"] = "1"
        j = clean_wait(clean("talk.mp4"), until=lambda x: x["phase"] == "running" and x["progress"] > 0.3 or x["phase"] not in ("queued", "running"))
        was = j["progress"]
        c.request("DELETE", f"/p/tools/jobs/{j['id']}")
        j = clean_wait(j)
        os.environ.pop("FAKE_HANGS")
        ok(0.3 < was < 0.6 and j["phase"] == "cancelled" and sorted(p.name for p in (DATA / "tools").iterdir()) == made and not list((TMP / "data" / "voiceclean" / "work").iterdir()),
           "voice clean: the bar follows demucs, and Stop ends it mid-way (the program is stopped too) leaving nothing behind", (was, j))
        ok(len(made) == len(before) + 13, "voice clean: five runs made thirteen files and nothing else", made)

        # ── a clip with music (testdata/music_speech.opus: 16 s of a high tune, a bass note and a beat, with the speech of
        # speech.opus over it at 1-7.5 s and its first 3.2 s again at 11.5-14.7 s; made with ffmpeg's aevalsrc and amix). The stand-in for Voice Clean's Python stands in for demucs and whisper only (it hands the sound
        # back as the voice track, writes a line, and notes what it was asked); every other step is the real pipeline
        # with the real ffmpeg and the real voice model, so the music alone between the two parts is what gets cut.
        asked = TMP / "asked.log"
        listener = TMP / "fake-python-music"
        listener.write_text(f"""#!{sys.executable}
import json, os, pathlib, shutil, sys, time
a = sys.argv[1:]
with open({str(asked)!r}, "a", encoding="utf-8") as f:
    f.write(json.dumps([x for x in a if os.sep not in x]) + "\\n")
if a[:2] == ["-m", "demucs"]:
    src = pathlib.Path(a[-1]); d = pathlib.Path(a[a.index("-o") + 1]) / a[a.index("-n") + 1] / src.stem
    d.mkdir(parents=True)
    print(" 50%|#####     | 1/2", end="\\r", flush=True)
    while os.environ.get("FAKE_HANGS"):
        time.sleep(0.05)
    shutil.copy(src, d / "vocals.wav"); shutil.copy(src, d / "no_vocals.wav")
    print("100%|##########| 2/2")
elif a and a[0].endswith("transcribe.py"):
    pathlib.Path(a[a.index("--out") + 1]).write_text("language: en (0.99)\\n\\n[00:01.00 - 00:07.50] the first part\\n[00:11.50 - 00:14.70] the second part\\n", encoding="utf-8")
    print("progress 1.00 1.00")
else:
    sys.exit(4)
""", encoding="utf-8")
        listener.chmod(0o755)
        os.environ["AXF_VOICECLEAN_PYTHON"] = str(listener)
        MUSIC = DATA / "music"
        MUSIC.mkdir(parents=True, exist_ok=True)
        shutil.copy(HERE / "testdata" / "music_speech.opus", MUSIC / "music_speech.opus")
        subprocess.run([ff, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=5", "-i", str(HERE / "testdata" / "music_speech.opus"), "-shortest",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", str(MUSIC / "show.mp4")], check=True)

        def sha(p: Path) -> str:
            return hashlib.sha256(p.read_bytes()).hexdigest()

        def untouched() -> tuple:
            return tuple((p.name, sha(p), p.stat().st_mtime_ns) for p in sorted(MUSIC.iterdir()))

        originals = untouched()
        near = {"cutGaps": True, "buffer": 0.5, "mergeGap": 1}   # the defaults keep 10 s around speech: all of a 16 s clip

        def music_run(name: str, **settings) -> dict:
            return clean_wait(c.post("/p/tools/run", json={"tool": "voice-clean", "folder": "music", "name": name, "settings": settings}).json())

        j = music_run("music_speech.opus", **near)
        made_here = {f["name"]: Path(f["path"]) for f in j.get("files", [])}
        plan = (j.get("data") or {}).get("plan") or {"hits": [], "kept": 0}
        hits = plan["hits"]
        ok(j["phase"] == "done" and list(made_here) == ["music_speech_voice.wav", "music_speech_voice_cut.m4a", "music_speech_transcript.txt"] and all(p.stat().st_size > 0 for p in made_here.values())
           and set(originals) <= set(untouched()) and not list((TMP / "data" / "voiceclean" / "work").iterdir()),
           "voice clean on a clip with music: a voice track, a cut file and a transcript land next to it; the clip is the same file, byte for byte", j)
        if j["phase"] == "done":
            vdur, _ = vc.probe(made_here["music_speech_voice.wav"])
            cdur, cvideo = vc.probe(made_here["music_speech_voice_cut.m4a"])
            ok(15.5 < vdur < 16.5 and len(hits) == 2 and 0.5 < hits[0][0] < 2 and 6.5 < hits[0][1] < 8.5 and 10.5 < hits[1][0] < 12.5 and 13.5 < hits[1][1] < 15.6,
               f"voice clean on a clip with music: the voice track is as long as the clip ({vdur:.2f} s), and the voice is found where the speech is (1-7.5 s and 11.5-14.7 s), never in the music alone (found {hits})")
            ok(cvideo is False and abs(cdur - plan["kept"]) < 0.6 and 9 < cdur < vdur - 2, f"voice clean on a clip with music: the cut file is the two spoken parts with their buffer ({cdur:.2f} s of {vdur:.2f} s, planned {plan['kept']:.2f} s)")
            lines = [ln for ln in made_here["music_speech_transcript.txt"].read_text(encoding="utf-8").splitlines() if ln.startswith("[")]
            ok(j["text"] == made_here["music_speech_transcript.txt"].read_text(encoding="utf-8") and j["text"].startswith("language: en") and len(lines) == 2
               and all(__import__("re").fullmatch(r"\[\d\d:\d\d\.\d\d - \d\d:\d\d\.\d\d\] \S.*", ln) for ln in lines),
               "voice clean on a clip with music: the transcript is the file's text, a line for each thing said with its time", j.get("text"))
        for p in made_here.values():
            p.unlink(missing_ok=True)

        # every setting changes the output. One run per setting on the same clip with a picture, against the same run
        # without it (a setting that is only read with a switch on is moved with that switch on, on both sides).
        # The files are compared byte for byte; ffmpeg makes the same bytes from the same input and settings, which the
        # first check holds it to (once through the tool like every run above, once straight through the pipeline, which
        # is how the rest are run: several at a time, each into a folder of its own).
        from concurrent.futures import ThreadPoolExecutor

        def through_tool(settings: dict) -> dict:
            job = music_run("show.mp4", **settings)
            done = job["phase"] == "done"
            files = {f["name"]: sha(Path(f["path"])) for f in job["files"]} if done else {}
            for f in job["files"] if done else []:
                Path(f["path"]).unlink()
            return {"error": job.get("error"), "files": files, "plan": ((job.get("data") or {}).get("plan") or {}).get("segments")}

        seen: dict[str, dict] = {}

        def outcome(settings: dict) -> dict:
            key = json.dumps(settings, sort_keys=True)
            if key not in seen:
                out = Path(tempfile.mkdtemp(prefix="music-run-", dir=str(TMP)))
                try:
                    r = vclean.run(MUSIC / "show.mp4", out, TMP / "data", vclean.run_options(vclean.clean_values(settings)))
                    seen[key] = {"error": None, "files": {n: sha(out / n) for n in r["files"]}, "plan": (r["plan"] or {}).get("segments")}
                except vclean.VoiceCleanError as e:
                    seen[key] = {"error": str(e), "files": {}, "plan": None}
                finally:
                    shutil.rmtree(out, ignore_errors=True)
            return seen[key]

        def asked_of(settings: dict) -> str:
            asked.write_text("", encoding="utf-8")
            seen.pop(json.dumps(settings, sort_keys=True), None)
            outcome(settings)
            return asked.read_text(encoding="utf-8")

        moves = {   # setting: (the value it is moved to, the switches it is read with)
            "separator": ("htdemucs_ft", {}), "musicRemoval": (50, {}), "passes": (2, {}), "keepMusic": (True, {}), "keepMusicAmount": (40, {"keepMusic": True}),
            "threshold": (0.9, {}), "minSpeech": (4, {}), "minSilence": (5, {}), "buffer": (2, {}), "bufferSplit": (True, {}), "bufferAfter": (0, {"bufferSplit": True}),
            "mergeGap": (6, {}), "fadeIn": (0.3, {}), "fadeOut": (0.3, {}), "crossfade": (0.3, {}), "sections": ("2-5,12-14", {}),
            "gate": (True, {}), "gateThreshold": (-30, {"gate": True}), "gateRelease": (500, {"gate": True}), "denoise": (25, {}), "dereverb": (50, {}), "deEss": (50, {}),
            "hum": ("50", {}), "lowCut": (150, {}), "highCut": (5000, {}), "boost": (1.5, {}), "compressor": ("medium", {}), "loudness": ("podcast", {}),
            "loudnessTarget": (-20, {"loudness": "target"}), "limiter": (True, {}), "limiterCeiling": (-3, {"limiter": True}), "rangeStart": (2, {}), "rangeEnd": (10, {}),
            "cutGaps": (False, {}), "outVoice": (False, {}), "outVideo": (False, {}), "keepVideo": (False, {}), "audioFormat": ("mp3", {}), "audioQuality": ("128k", {}),
            "videoQuality": ("small", {}), "namePattern": ("{name} - {kind}", {}), "transcribe": (False, {}), "model": ("tiny", {}),
        }
        stood_in = {"separator", "passes", "model"}   # the work of demucs and whisper: here it is what they are asked that changes
        declared_keys = [s["key"] for s in vclean.settings_spec()]
        ok(sorted(moves) == sorted(declared_keys), "voice clean, every setting: each setting the tool declares is moved here (a new one needs its own line)", sorted(set(declared_keys) ^ set(moves)))
        pairs = {key: ({**near, **switches}, {**near, **switches, key: value}) for key, (value, switches) in moves.items()}
        with ThreadPoolExecutor(max_workers=max(1, min(4, os.cpu_count() or 1))) as pool:
            list(pool.map(outcome, {json.dumps(x, sort_keys=True): x for pair in pairs.values() for x in pair}.values()))
        first, again = outcome(near), through_tool(near)
        ok(not first["error"] and list(first["files"]) == ["show_voice.wav", "show_voice_only.mp4", "show_voice_cut.mp4", "show_transcript.txt"] and len(first["plan"] or []) == 2 and first == again,
           "voice clean, every setting: the same settings twice make the same four files, byte for byte", (first, again))
        same, broke = [], []
        for key, (base, moved) in pairs.items():
            if outcome(moved)["error"]:
                broke.append((key, outcome(moved)["error"]))
            elif (asked_of(moved) == asked_of(base)) if key in stood_in else (outcome(moved)["files"] == outcome(base)["files"]):
                same.append(key)
        ok(not broke and not same, f"voice clean, every setting: each of the {len(moves)} settings changes what a run makes (the files themselves; for the music removal model, the passes and the transcript model, what demucs and whisper are asked)", (same, broke))

        # a preset saved by a run makes the same files again when a later run names it
        mix = {**near, "musicRemoval": 70, "denoise": 20, "boost": 3, "compressor": "light", "fadeIn": 0.2}
        kept_run = through_tool({**mix, "savePreset": "Music bed"})
        by_name = through_tool({"preset": "Music bed"})
        on_top = through_tool({"preset": "Music bed", "boost": 1})
        names = [x["name"] for x in c.get("/p/voiceclean/presets").json()["presets"]]
        ok(not kept_run["error"] and len(kept_run["files"]) == 4 and names == ["Music bed"] and by_name["files"] == kept_run["files"] and by_name["files"] != first["files"]
           and len(on_top["files"]) == 4 and on_top["files"]["show_voice.wav"] != by_name["files"]["show_voice.wav"],
           "voice clean presets: a preset a run saved makes the same files, byte for byte, when a later run names it; a setting moved on top of it changes them", (kept_run, by_name))
        ok(c.request("DELETE", "/p/voiceclean/presets", params={"name": "Music bed"}).status_code == 200 and c.get("/p/voiceclean/presets").json()["presets"] == [], "voice clean presets: and it is deleted again")

        # a job stopped mid-way: the clip is the same file, nothing was made next to it, and no work file is left
        os.environ["FAKE_HANGS"] = "1"
        running = c.post("/p/tools/run", json={"tool": "voice-clean", "folder": "music", "name": "music_speech.opus", "settings": near}).json()
        running = clean_wait(running, until=lambda x: x["phase"] == "running" and x["progress"] > 0.3 or x["phase"] not in ("queued", "running"))
        was = running["phase"]
        c.request("DELETE", f"/p/tools/jobs/{running['id']}")
        stopped = clean_wait(running)
        os.environ.pop("FAKE_HANGS")
        ok(was == "running" and stopped["phase"] == "cancelled" and not stopped.get("files") and untouched() == originals and not list((TMP / "data" / "voiceclean" / "work").iterdir()),
           "voice clean, stopped mid-way: the job ends as cancelled, the original is untouched (the same bytes, not even rewritten), nothing is made next to it and no work file is left", stopped)
        j = music_run("music_speech.opus", **near)
        ok(j["phase"] == "done" and len(j["files"]) == 3 and set(originals) <= set(untouched()), "voice clean, after a stop: the same clip runs again to the end")
        shutil.rmtree(MUSIC)
        os.environ["AXF_VOICECLEAN_PYTHON"] = str(fake)
    else:
        print("# skipped: Voice Clean runs (ffmpeg and the voice model are not here; same needs as Voice Cut)")
        if os.environ.get("CI"):
            ok(False, "voice clean: its runs were skipped in CI")
    os.environ.pop("AXF_VOICECLEAN_PYTHON", None)

    # ── Captions (server/captions.py): the transcript step with the medium model, a captions file, a burned-in copy ──
    cap = sys.modules[spec.name + ".captions"]

    def by_key(t: dict) -> dict:
        return {s["key"]: s for s in t["settings"]}
    listed = {t["id"]: t for t in c.get("/p/tools").json()["tools"]}["captions"]
    ok(c.get("/p/status").json()["parts"]["captions"] is True and listed["owner"] == "media-drop" and listed["runs"] is True and listed["order"] == 30 and not listed["opens"]
       and {(s["key"], s["kind"], s["default"]) for s in listed["settings"]} >= {("size", "choice", "medium"), ("position", "choice", "bottom"), ("burn", "toggle", True), ("cleanFirst", "toggle", False), ("cleanPreset", "text", "")}
       and [o["value"] for o in by_key(listed)["size"]["options"]] == ["small", "medium", "large", "xlarge"] and [o["value"] for o in by_key(listed)["position"]["options"]] == ["bottom", "middle", "top"]
       and all(s["description"] for s in listed["settings"]) and listed["outputs"]["kind"] == "files" and {"video/*", "audio/*"} <= set(listed["accepts"]),
       "tools: Captions is Media Drop's third tool: it takes videos and recordings, its settings are the caption size, the position, the burned-in copy and Voice Clean first", listed)
    ok(cap.CAPTIONS["whisperModel"] == "medium" and "medium" in vclean.WHISPER_MODELS and 'vclean._spawn([py, Path(__file__).with_name("transcribe.py")' in (HERE / "server" / "captions.py").read_text(encoding="utf-8"),
       "captions: the transcript is Voice Clean's own step (transcribe.py in its Python), with the medium model")
    lines = cap.parse_transcript("language: en (0.99)\n\n[00:00.24 - 00:04.98] Yo, this\n[01:01.50 - 02:05.25] hm  [unclear]\nnot a line\n[00:05.00 - 00:05.00] nothing\n")
    ok(lines == [(0.24, 4.98, "Yo, this"), (61.5, 125.25, "hm")] and cap.parse_transcript(tr.header("en", 1) + tr.line(3661.5, 3663, " past the hour ", -2) + "\n") == [(3661.5, 3663.0, "past the hour")],
       "captions: a transcript's lines are read back with their times; the language line and the [unclear] mark are left out", lines)
    long = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two"
    made_cues = cap.cues([(10.0, 20.0, long), (20.0, 21.0, "short")])
    ok(len(made_cues) == 3 and made_cues[0][0] == 10.0 and made_cues[0][1] == made_cues[1][0] and made_cues[1][1] == 20.0 and made_cues[2] == (20.0, 21.0, "short")
       and all(len(row) <= 42 and text.count("\n") <= 1 for _, _, text in made_cues for row in text.split("\n")) and " ".join(" ".join(t.split()) for _, _, t in made_cues[:2]) == long
       and cap.wrap("x" * 50 + " y") == ["x" * 50, "y"],
       "captions: a long line becomes several captions of at most two lines of 42 letters, sharing its time by their length; nothing said is lost", made_cues)
    ok(cap.srt_time(3661.5) == "01:01:01,500" and cap.srt_time(0.0004) == "00:00:00,000" and cap.srt([(0.24, 4.98, "Yo, this"), (5, 6.5, "two\nlines")]) == "1\n00:00:00,240 --> 00:00:04,980\nYo, this\n\n2\n00:00:05,000 --> 00:00:06,500\ntwo\nlines\n\n",
       "captions: the captions file is a plain .srt")
    ok(cap.output_names("talk.final.mov") == {"transcript": "talk.final_transcript.txt", "captions": "talk.final_captions.srt", "vtt": "talk.final_captions.vtt", "ass": "talk.final_captions.ass", "video": "talk.final_captioned.mp4"}, "captions: what it makes is named after the clip")
    flt = cap.burn_filter(Path("/d a/it's:x/c.ass"), Path("/f,g"))
    look = cap.ass([(0.24, 4.98, "Yo, {this}"), (3661.5, 3663, "two\nlines")], "large", "top")
    ok(cap.style() == "Style: Default,DejaVu Sans,16,&Hffffff,&Hffffff,&H0,&H0,0,0,0,0,100,100,0,0,1,1,0,2,10,10,20,1" and cap.style("small", "middle").split(",")[1:3] == ["DejaVu Sans", "12"] and cap.style("small", "middle").split(",")[18] == "5"
       and cap.style("large", "top") in look and "PlayResY: 288" in look and look.endswith("Dialogue: 0,0:00:00.24,0:00:04.98,Default,,0,0,0,,Yo, (this)\nDialogue: 0,1:01:01.50,1:01:03.00,Default,,0,0,0,,two\\Nlines\n")
       and flt == "subtitles=filename=/d a/it\\\\\\'s\\\\:x/c.ass:fontsdir=/f\\,g"
       and cap.burn_command("in.mp4", Path("c.srt"), Path("f"), "out.mp4")[:3] == ["-i", "in.mp4", "-vf"] and {"libx264", "aac", "192k", "+faststart"} <= set(cap.burn_command("in.mp4", Path("c.srt"), Path("f"), "out.mp4")),
       "captions: size and position are the look of the burned-in captions (the font size and where they sit), and a path with a quote, a colon or a comma is escaped for ffmpeg", (flt, look))
    refused = 0
    for bad in ({"size": "huge"}, {"position": "left"}, {"burn": "maybe"}, {"nope": 1}):
        try:
            cap.options(bad)
        except cap.CaptionsError as e:
            refused += e.status == 400
    cst = cap.status(TMP / "data")
    ok(refused == 4 and cap.options({"size": "small"}) == {**cap.defaults(), "size": "small"} and cap.options({"size": None}) == cap.defaults() and cst["ready"] is False and cst["font"] is False and any("font" in n for n in cst["need"])
       and not (TMP / "data" / "captions").exists(), "captions: a size or a position that is not one is refused, and asking what it needs writes nothing", cst)
    ok(c.post("/p/tools/run", json={"tool": "captions", "folder": "tools", "name": "note.txt"}).status_code == 415 and c.post("/p/tools/run", json={"tool": "captions", "folder": "tools", "name": "clip.mp4", "settings": {"size": "huge"}}).status_code == 400,
       "captions: a file that is not a video or a recording, and a size that is not one, are refused")

    def caption(name: str, **settings) -> dict:
        return c.post("/p/tools/run", json={"tool": "captions", "folder": "tools", "name": name, "settings": settings}).json()

    def luma(path: Path, at: float) -> tuple[int, int]:
        """The brightest pixel of the top and of the bottom half of a frame (white captions on a black picture)."""
        raw = subprocess.run([vc.ffmpeg(), "-v", "error", "-ss", str(at), "-i", str(path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
        return max(raw[:len(raw) // 2]), max(raw[len(raw) // 2:])

    os.environ["AXF_VOICECLEAN_PYTHON"] = str(fake)
    if c.get("/p/voicecut/status").json()["ready"]:
        ff = vc.ffmpeg()
        subprocess.run([ff, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=5", "-i", str(HERE / "testdata" / "speech.opus"), "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(DATA / "tools" / "show.mp4")], check=True)
        shutil.copy(HERE / "testdata" / "speech.opus", DATA / "tools" / "memo.opus")
        # the font: the console's machine has none, so Captions fetches DejaVu Sans out of a wheel. Here it is fetched
        # for real with this Python (the stand-in has no pip), which is what a first run does with Voice Clean's
        got = cap.fetch_font(cap.fonts_dir(TMP / "data"))
        ok(got == sorted(cap.FONT_FILES) and got[:2] == ["DejaVuSans-Bold.ttf", "DejaVuSans.ttf"] and len(got) == 6 and all(cap.has_font(TMP / "data", f) for f in cap.FONTS) and cap.has_font(TMP / "data") and sorted(p.name for p in (TMP / "data" / "captions").iterdir()) == ["fonts"] and cap.status(TMP / "data")["ready"] is True,
           "captions: its font is fetched once into the plugin's data folder (out of a wheel, nothing installed), and then it is ready", got)
        before = sorted(p.name for p in (DATA / "tools").iterdir())
        j = clean_wait(caption("show.mp4"))
        ok(j["phase"] == "done" and [f["name"] for f in j.get("files", [])] == ["show_transcript.txt", "show_captions.srt", "show_captioned.mp4"] and j["text"].endswith("[00:00.00 - 00:01.00] hello there\n")
           and (DATA / "tools" / "show_captions.srt").read_text(encoding="utf-8") == "1\n00:00:00,000 --> 00:00:01,000\nhello there\n\n" and j["data"]["captions"] == 1 and j["data"]["video"] is True
           and j["data"]["settings"] == cap.defaults() and j["data"]["preset"] == "custom" and (DATA / "tools" / "show.mp4").is_file() and not list((TMP / "data" / "captions" / "work").iterdir()),
           "captions on a video: the transcript, the captions file and the burned-in copy land next to the clip; the clip is kept and no work file is left", j)
        sdur, _ = vc.probe(DATA / "tools" / "show.mp4")
        bdur, bvideo = vc.probe(DATA / "tools" / "show_captioned.mp4")
        on, off, plain = luma(DATA / "tools" / "show_captioned.mp4", 0.4), luma(DATA / "tools" / "show_captioned.mp4", 2.0), luma(DATA / "tools" / "show.mp4", 0.4)
        ok(bvideo is True and abs(bdur - sdur) < 1.0 and on[1] > 150 and on[0] < 50 and max(off) < 50 and max(plain) < 50,
           "captions: the copy is as long as the clip, and the words are really drawn on its picture, at the bottom, while they are said", (bdur, sdur, on, off, plain))
        j = clean_wait(caption("show.mp4", size="xlarge", position="top"))
        top = luma(DATA / "tools" / "show_captioned (2).mp4", 0.4)
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["show_transcript (2).txt", "show_captions (2).srt", "show_captioned (2).mp4"] and top[0] > 150 and top[1] < 50, "captions with the position at the top: the words are drawn at the top", (j, top))
        j = clean_wait(caption("show.mp4", burn=False))
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["show_transcript (3).txt", "show_captions (3).srt"], "captions with the burned-in copy off: only the transcript and the captions file", j)
        j = clean_wait(caption("memo.opus"))
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["memo_transcript.txt", "memo_captions.srt"] and j["data"]["video"] is False and "no picture" in j["message"], "captions on a recording: the transcript and the captions file, and it says why there is no copy", j)
        # chained after Voice Clean: one run cleans the voice, then captions the video with the clean voice
        hj, bad = tool("tool_run", tool="captions", folder="tools", name="show.mp4", settings={"cleanFirst": True, "size": "large"})
        hj = clean_wait(hj)
        ok(not bad and hj["phase"] == "done" and [f["name"] for f in hj["files"]] == ["show_voice.wav", "show_voice_only.mp4", "show_transcript (4).txt", "show_captions (4).srt", "show_captioned (3).mp4"]
           and hj["data"]["voiceClean"]["captioned"] == "show_voice_only.mp4" and hj["data"]["voiceClean"]["settings"]["transcribe"] is False and hj["data"]["settings"]["cleanFirst"] is True
           and luma(DATA / "tools" / "show_captioned (3).mp4", 0.4)[1] > 150 and not list((TMP / "data" / "voiceclean" / "work").iterdir()),
           "captions after Voice Clean (through the axHub service): Voice Clean's files land, and the captions are made from and burned onto the video with the clean voice", hj)
        c.post("/p/voiceclean/presets", json={"name": "Tight", "settings": {"cutGaps": True, "buffer": 1}})
        j = clean_wait(caption("show.mp4", cleanFirst=True, cleanPreset="tight", burn=False))
        ok(j["phase"] == "done" and j["data"]["voiceClean"]["captioned"] == "show_voice_cut.mp4" and j["data"]["voiceClean"]["settings"]["buffer"] == 1.0
           and [f["name"] for f in j["files"]] == ["show_voice (2).wav", "show_voice_only (2).mp4", "show_voice_cut.mp4", "show_transcript (5).txt", "show_captions (5).srt"],
           "captions after Voice Clean with a preset: the preset's run, and the version without the silent parts is the one captioned", j)
        c.request("DELETE", "/p/voiceclean/presets", params={"name": "Tight"})
        made = sorted(p.name for p in (DATA / "tools").iterdir())
        j = clean_wait(caption("show.mp4", cleanFirst=True, cleanPreset="Gone"))
        ok(j["phase"] == "error" and "no Voice Clean preset Gone" in j["error"] and sorted(p.name for p in (DATA / "tools").iterdir()) == made, "captions after Voice Clean: a preset that is not there ends the run saying so; nothing is made", j)
        os.environ["FAKE_BREAKS"] = "1"
        j = clean_wait(caption("show.mp4"))
        os.environ.pop("FAKE_BREAKS")
        ok(j["phase"] == "error" and j["error"].startswith("whisper failed: Traceback: no such model") and sorted(p.name for p in (DATA / "tools").iterdir()) == made and not list((TMP / "data" / "captions" / "work").iterdir()),
           "captions: a step that breaks ends the job with its last words; nothing half-made is left", j)
        ok(len(made) == len(before) + 20, "captions: six runs made twenty files and nothing else", made)
    else:
        print("# skipped: Captions runs (ffmpeg is not here; same needs as Voice Cut)")
        if os.environ.get("CI"):
            ok(False, "captions: its runs were skipped in CI")
    os.environ.pop("AXF_VOICECLEAN_PYTHON", None)

    # ── the two settings dialogs (Configure voice cut, Configure captions): every setting changes what a run does,
    #    presets are saved, renamed, made the default and deleted, and what the dialog previews is what a run makes ──
    D, P = vclean.defaults(), vclean.PIPELINE
    f_of = lambda **moved: vclean.voice_filter(vclean.options(vclean.run_options(vclean.clean_values(moved))))  # noqa: E731
    plain = vclean.voice_filter()
    parts = {"hum": ("60", "bandreject=f=60:"), "deEss": (40, "deesser=i=0.4"), "dereverb": (50, "compand="), "compressor": ("heavy", "acompressor=threshold=-24dB"),
             "lowCut": (150, "highpass=f=150"), "highCut": (5000, "lowpass=f=5000"), "denoise": (30, "afftdn=nr=30"), "boost": (4, "volume=4")}
    moved_ok = all(f_of(**{k: v}) != plain and has in f_of(**{k: v}) for k, (v, has) in parts.items())
    ok(moved_ok and "agate=threshold=-50dB" in f_of(gate=True, gateThreshold=-50, gateRelease=400) and "release=400" in f_of(gate=True, gateRelease=400) and f_of(gateThreshold=-50) == plain
       and f_of(limiter=True, limiterCeiling=-3).endswith("alimiter=limit=0.708:level=disabled") and f_of(limiterCeiling=-3) == plain
       and "loudnorm=I=-19:" in f_of(loudness="target", loudnessTarget=-19) and f_of(loudnessTarget=-19) == plain and "bandreject=f=150:" in f_of(hum="50"),
       "voice cut settings: hum removal, the de-esser, de-reverb, the compressor, the speech band, noise reduction and the boost each put their own part in the filter; the gate, the limiter and a loudness target only when switched on", f_of(hum="60", deEss=40, gate=True, limiter=True))
    o_of = lambda **moved: vclean.options(vclean.run_options(vclean.clean_values(moved)))  # noqa: E731
    bed = vclean.clean_command(o_of(keepMusic=True, keepMusicAmount=20), "v.wav", "r.wav", "o.wav")
    ok("volume=0.2[rest]" in bed[5] and vclean.clean_command(o_of(keepMusicAmount=20), "v.wav", "r.wav", "o.wav")[:2] == ["-i", "v.wav"] and "-filter_complex" not in vclean.clean_command(o_of(keepMusicAmount=20), "v.wav", "r.wav", "o.wav")
       and "volume=0.7[rest]" in vclean.clean_command(o_of(musicRemoval=50, keepMusic=True, keepMusicAmount=20), "v.wav", "r.wav", "o.wav")[5]
       and o_of(separator="htdemucs_ft", passes=2)["separator"] == "htdemucs_ft" and o_of(passes=2)["passes"] == 2,
       "voice cut settings: a little music kept under the speech is mixed back in (only with its switch on), on top of what the strength leaves; the model and the passes go to demucs", bed)
    co = vclean.cut_options(o_of(minSpeech=0.5, minSilence=0.8, buffer=2, bufferSplit=True, bufferAfter=5, mergeGap=3, threshold=0.3))
    same_after = vclean.cut_options(o_of(buffer=2, bufferAfter=5))
    ok(co == {"buffer": 2.0, "mergeGap": 3.0, "threshold": 0.3, "minHit": 0.5, "minSilence": 0.8, "bufferAfter": 5.0} and same_after["bufferAfter"] is None,
       "voice cut settings: the detection numbers go to Voice Cut; the buffer after speech differs only with its switch on", (co, same_after))
    if not vc.libs_missing():
        import numpy as np
        pr = np.zeros(int(60 / vc.STEP), dtype=np.float32)
        for a, b in ((10, 12), (12.5, 14), (30, 30.3), (40, 43)):
            pr[int(a / vc.STEP):int(b / vc.STEP)] = 0.9
        base = {"buffer": 1.0, "mergeGap": 0.0, "threshold": 0.4, "minHit": 0.0}
        seg = lambda **more: [[round(a), round(b)] for a, b in vc.plan(pr, 60.0, {**base, **more})["segments"]]  # noqa: E731
        ok(seg() == [[9, 13], [12, 15], [29, 31], [39, 44]] or seg() == [[9, 15], [29, 31], [39, 44]], "voice cut plan: the parts as Voice Cut always found them", seg())
        ok(len(vc.plan(pr, 60.0, {**base, "minSilence": 1.0})["hits"]) == 3 and len(vc.plan(pr, 60.0, base)["hits"]) == 4
           and len(vc.plan(pr, 60.0, {**base, "minSilence": 1.0, "minHit": 1.0})["hits"]) == 2
           and seg(bufferAfter=5.0)[-1] == [39, 48] and seg(bufferAfter=0.0)[-1] == [39, 43] and vc.plan(pr, 60.0, {**base, "bufferAfter": None})["segments"] == vc.plan(pr, 60.0, base)["segments"],
           "voice cut plan: a pause shorter than the shortest silence joins the speech on both sides (before the shortest speech is asked), and the buffer after speech can differ from the one before",
           (vc.plan(pr, 60.0, {**base, "minSilence": 1.0})["hits"], seg(bufferAfter=5.0)))
    ok(vc.part_fades(0, 3, 10, None) == "" and vc.part_fades(0, 3, 10, {"fadeIn": 0.5, "fadeOut": 0.25}) == "afade=t=in:st=0:d=0.500,afade=t=out:st=9.750:d=0.250"
       and vc.part_fades(0, 3, 10, {"crossfade": 1}) == "afade=t=out:st=9.500:d=0.500" and vc.part_fades(1, 3, 10, {"crossfade": 1}) == "afade=t=in:st=0:d=0.500,afade=t=out:st=9.500:d=0.500"
       and vc.part_fades(2, 3, 10, {"crossfade": 1}) == "afade=t=in:st=0:d=0.500" and vc.part_fades(0, 1, 0.4, {"fadeIn": 2}) == "afade=t=in:st=0:d=0.200",
       "voice cut fades: every kept part fades in and out, a crossfade dips the sound at each join only, and a fade is never longer than half its part")
    today = time.strftime("%Y-%m-%d")
    ok(vclean.output_names("talk.mov", True, "{date} {name} [{preset}] {kind}", "mp3", "Pod/cast") == {"voice": f"{today} talk [Podcast] voice.mp3", "video": f"{today} talk [Podcast] voice_only.mp4", "cut": f"{today} talk [Podcast] voice_cut.mp4", "transcript": f"{today} talk [Podcast] transcript.txt"}
       and vclean.name_pattern("clean {name}") == "clean {name}_{kind}" and vclean.name_pattern("") == "{name}_{kind}" and vclean.output_names("a.wav", False, audio="flac")["voice"] == "a_voice.flac",
       "voice cut output: the file name pattern takes the clip's name, the kind, the preset and the date, the audio format is the voice's ending, and a pattern with no {kind} gets one")
    refused = 0
    for bad in ({"namePattern": "{name}/{kind}"}, {"namePattern": "{nope}"}, {"sections": "12"}, {"sections": "40-12"}, {"rangeStart": 30, "rangeEnd": 10}, {"passes": 9}, {"audioFormat": "ogg"}, {"separator": "spleeter"}):
        try:
            vclean.clean_values(bad)
        except vclean.VoiceCleanError as e:
            refused += e.status == 400
    ok(refused == 8 and vclean.parse_sections(" 55-80, 12.5-40;30-41 ") == [[12.5, 41.0], [55.0, 80.0]] and vclean.clean_values({"sections": "55-80,12.5-40"})["sections"] == "12.5-40,55-80"
       and vclean.within([[5, 20], [30, 50]], 10, 40) == [[0, 10], [20, 30]] and vclean.span_of(o_of(rangeStart=10, rangeEnd=40), 60.0) == (10, 40, True) and vclean.span_of(o_of(), 60.0) == (0, 60.0, False),
       "voice cut settings: a pattern with a slash or an unknown word, parts that are not start-end, a range that ends before it starts and a choice that is not one are refused; the parts by hand are read in order")

    # presets: rename, the default (where the tool's settings start), and no default again
    c.post("/p/voiceclean/presets", json={"name": "Podcast", "settings": {"boost": 3, "loudness": "podcast", "sections": "1-2"}})
    rn = c.post("/p/voiceclean/presets/rename", json={"name": "podcast", "to": "My  Podcast"})
    taken = c.post("/p/voiceclean/presets", json={"name": "Other"}).status_code == 200 and c.post("/p/voiceclean/presets/rename", json={"name": "Other", "to": "my podcast"}).status_code
    df = c.post("/p/voiceclean/presets/default", json={"name": "my podcast"})
    listed = {t["id"]: t for t in c.get("/p/tools").json()["tools"]}["voice-clean"]
    starts = {x["key"]: x["default"] for x in listed["settings"]}
    pv = c.get("/p/voiceclean/presets").json()
    ok(rn.status_code == 200 and rn.json()["preset"]["name"] == "My Podcast" and taken == 409 and c.post("/p/voiceclean/presets/rename", json={"name": "Gone", "to": "X"}).status_code == 404
       and df.json()["default"] == "My Podcast" and pv["default"] == "My Podcast" and [r["default"] for r in pv["presets"]] == [True, False] and pv["presets"][0]["settings"]["sections"] == ""
       and (starts["preset"], starts["boost"], starts["loudness"], starts["denoise"]) == ("My Podcast", 3.0, "podcast", 12.0) and c.post("/p/voiceclean/presets/default", json={"name": "Gone"}).status_code == 404,
       "voice cut presets: one is renamed (never onto another's name), and the default is where the tool's settings start: Reset to default goes back to it. The parts of one clip are never kept in a preset", (rn.json(), df.json(), starts["preset"]))
    c.post("/p/voiceclean/presets", json={"name": "My Podcast", "settings": {"boost": 4}})
    kept_first = c.get("/p/voiceclean/presets").json()["default"]
    nd = c.post("/p/voiceclean/presets/default", json={})
    listed = {t["id"]: t for t in c.get("/p/tools").json()["tools"]}["voice-clean"]
    ok(kept_first == "My Podcast" and nd.json()["default"] == "" and {x["key"]: x["default"] for x in listed["settings"]}["boost"] == 2.0 and {x["key"]: x["default"] for x in listed["settings"]}["preset"] == "custom",
       "voice cut presets: saving over the default keeps it the default, and with no default the tool starts from its own numbers again", nd.json())
    for n in ("My Podcast", "Other"):
        c.request("DELETE", "/p/voiceclean/presets", params={"name": n})

    os.environ["AXF_VOICECLEAN_PYTHON"] = str(fake)
    if c.get("/p/voicecut/status").json()["ready"]:
        shutil.copy(HERE / "testdata" / "speech.opus", DATA / "tools" / "say.opus")
        subprocess.run([vc.ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=5", "-i", str(HERE / "testdata" / "speech.opus"), "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(DATA / "tools" / "say.mp4")], check=True)
        full, _ = vc.probe(DATA / "tools" / "say.opus")
        j = clean_wait(clean("say.opus", rangeStart=1, rangeEnd=4, audioFormat="mp3", audioQuality="128k", namePattern="{name} clean {kind}", transcribe=False, passes=2, gate=True, deEss=30, compressor="light", limiter=True))
        rdur, _ = vc.probe(DATA / "tools" / "say clean voice.mp3") if (DATA / "tools" / "say clean voice.mp3").is_file() else (0, False)
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["say clean voice.mp3"] and abs(rdur - 3.0) < 0.3 and full > 5 and j["data"]["range"] == [1.0, 4.0],
           "voice cut run: the range, the audio format and the file name pattern are what the run makes (3 seconds of the clip, as an mp3, under the pattern's name), with two passes and the gate, de-esser, compressor and limiter in the real ffmpeg", (j, rdur))
        j = clean_wait(clean("say.mp4", cutGaps=True, sections="0.5-1.5,3-4", outVoice=False, outVideo=False, transcribe=False, fadeIn=0.1, fadeOut=0.1, crossfade=0.2, videoQuality="small"))
        cdur, cvideo = vc.probe(DATA / "tools" / "say_voice_cut.mp4") if j["phase"] == "done" else (0, False)
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["say_voice_cut.mp4"] and cvideo is True and abs(cdur - 2.0) < 0.4 and j["data"]["plan"]["byHand"] is True and j["data"]["plan"]["segments"] == [[0.5, 1.5], [3.0, 4.0]],
           "voice cut run with the parts given by hand: exactly those parts are kept (2 seconds), with the picture; the voice-only audio and video are off, so only the cut lands", (j, cdur))
        j = clean_wait(clean("say.mp4", cutGaps=True, sections="0.5-1.5,3-4", keepVideo=False, outVoice=False, outVideo=False, transcribe=False))
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["say_voice_cut.m4a"], "voice cut run with the original picture off: the cut is sound only", j)
        j = clean_wait(clean("say.opus", outVoice=False, transcribe=False))
        ok(j["phase"] == "error" and "nothing to make" in j["error"], "voice cut run with every output off is refused in plain words", j)

        # the waveform: the clip's loudness, the parts a run would keep (after Voice Cut's listen), the same parts in a run
        wv = c.post("/p/voiceclean/wave", json={"folder": "tools", "name": "say.opus", "bins": 100}).json()
        ok(len(wv["peaks"]) == 100 and max(wv["peaks"]) == 1.0 and min(wv["peaks"]) >= 0 and abs(wv["duration"] - full) < 0.2 and c.post("/p/voiceclean/wave", json={"folder": "tools", "name": "nope.opus"}).status_code == 404,
           "voice cut waveform: the clip's loudness over time, a hundred numbers from 0 to 1", wv["peaks"][:10])
        early = c.post("/p/voiceclean/plan", json={"folder": "tools", "name": "say.opus"})
        sj = c.post("/p/voicecut/scan", json={"folder": "tools", "name": "say.opus"}).json()
        for _ in range(3000):
            sj = c.get(f"/p/voicecut/jobs/{sj['id']}").json()
            if sj["phase"] not in ("queued", "scanning"):
                break
            time.sleep(0.02)
        tight = {"buffer": 0.2, "mergeGap": 0.3, "cutGaps": True}
        pl = c.post("/p/voiceclean/plan", json={"folder": "tools", "name": "say.opus", "settings": tight}).json()
        wide = c.post("/p/voiceclean/plan", json={"folder": "tools", "name": "say.opus", "settings": {**tight, "bufferSplit": True, "bufferAfter": 3}}).json()
        ranged = c.post("/p/voiceclean/plan", json={"folder": "tools", "name": "say.opus", "settings": {**tight, "rangeStart": 2, "rangeEnd": 4}}).json()
        ok(early.status_code == 409 and sj["phase"] == "done" and pl["segments"] and pl["kept"] < full and wide["kept"] > pl["kept"] and all(2 <= a < b <= 4 for a, b in ranged["segments"]) and ranged["range"] == [2.0, 4.0],
           "voice cut plan route: the parts a run with these settings would keep, at once after the listen; the buffer after speech and the range change them", (pl["segments"], wide["segments"], ranged["segments"]))
        sections = ",".join(f"{a:g}-{b:g}" for a, b in pl["segments"])
        j = clean_wait(clean("say.opus", cutGaps=True, sections=sections, outVoice=False, transcribe=False))
        cdur, _ = vc.probe(Path(j["files"][0]["path"])) if j["phase"] == "done" else (0, False)
        ok(j["phase"] == "done" and abs(cdur - pl["kept"]) < 0.4 and j["data"]["plan"]["segments"] == pl["segments"],
           "voice cut: what the waveform shows is what the run keeps (the planned parts, to the second)", (cdur, pl["kept"]))

        # 30 seconds of the result: the tool's own run, on a stretch of the clip; nothing lands next to it
        before = sorted(p.name for p in (DATA / "tools").iterdir())
        pj = c.post("/p/voiceclean/preview", json={"folder": "tools", "name": "say.mp4", "settings": {"boost": 3, "cutGaps": True, "sections": sections}, "start": 0}).json()
        for _ in range(3000):
            pj = c.get(f"/p/voiceclean/preview/{pj['id']}").json()
            if pj["phase"] not in ("queued", "running"):
                break
            time.sleep(0.02)
        sound = c.get(f"/p/voiceclean/preview/{pj['id']}/audio")
        ok(pj["phase"] == "done" and pj["kind"] == "cut" and abs(pj["duration"] - pl["kept"]) < 0.4 and sound.status_code == 200 and len(sound.content) > 1000 and sound.headers["content-type"] == "audio/mp4"
           and sorted(p.name for p in (DATA / "tools").iterdir()) == before and not list((TMP / "data" / "voiceclean" / "work").iterdir()) and "_file" not in pj,
           "voice cut preview: 30 seconds of the result is made by the same run (here the cut, as long as the run's), plays from its route, and nothing lands next to the clip", pj)
        pj2 = c.post("/p/voiceclean/preview", json={"folder": "tools", "name": "say.opus", "settings": {"rangeStart": 1}}).json()
        for _ in range(3000):
            pj2 = c.get(f"/p/voiceclean/preview/{pj2['id']}").json()
            if pj2["phase"] not in ("queued", "running"):
                break
            time.sleep(0.02)
        ok(pj2["phase"] == "done" and pj2["kind"] == "voice" and pj2["start"] == 1.0 and abs(pj2["duration"] - (full - 1)) < 0.5 and c.post("/p/voiceclean/preview", json={"folder": "tools", "name": "say.opus", "settings": {"boost": 99}}).status_code == 400
           and c.get("/p/voiceclean/preview/nope").status_code == 404 and c.get("/p/voiceclean/preview/nope/audio").status_code == 404,
           "voice cut preview: with the cut off it is the clean voice, from where the range starts; a setting that is wrong is refused before anything runs", pj2)

        # Captions: every setting changes the captions or their look
        o = cap.defaults()
        lines = [(0.0, 2.0, "hello there my friend", False), (2.0, 3.0, "well shit", False), (6.0, 7.0, "hm", True)]
        plain_cues = cap.build(lines, o)
        ok(plain_cues == [(0.0, 2.0, "hello there my friend"), (2.0, 3.0, "well shit"), (6.0, 7.0, "hm")]
           and [x[2] for x in cap.build(lines, {**o, "profanity": True})][1] == "well s***" and [x[2] for x in cap.build(lines, {**o, "speakers": True})] == ["hello there my friend", "well shit", "- hm"]
           and [x[2] for x in cap.build(lines, {**o, "unclearMark": "captions"})][2] == "hm (?)" and len(cap.build(lines, {**o, "unclearMark": "drop"})) == 2
           and [x[2] for x in cap.build(lines, {**o, "lineChars": 16, "lines": 1})][:2] == ["hello there my", "friend"],
           "captions settings: the profanity filter stars a swear word out, speaker labels put a dash after a pause, an unclear line is marked or left out, and the letters on a line and the lines in a caption wrap it", plain_cues)
        ok(cap.build(lines, {**o, "offset": 1.5})[0][:2] == (1.5, 3.5) and cap.build(lines, {**o, "offset": -2.5})[0][:2] == (0.0, 0.5) and len(cap.build(lines, {**o, "offset": -3})) == 1
           and cap.build(lines, {**o, "maxDuration": 1})[0][:2] == (0.0, 1.0) and cap.build(lines, {**o, "minDuration": 2.5})[2][:2] == (6.0, 8.5) and cap.build(lines, {**o, "minDuration": 2.5})[1][:2] == (2.0, 4.5)
           and cap.build(lines, {**o, "gap": 0.25})[0][:2] == (0.0, 1.75) and cap.build(lines, {**o, "gap": 0.25})[1][:2] == (2.0, 3.0),
           "captions timing: the offset moves every caption (one that would end before the start is gone), the longest and the shortest length hold, and the gap is kept before the next one")
        ww = cap.parse_words("S\t0.000\t2.000\t-0.2\thello there my friend\nW\t0.100\t0.400\thello\nW\t0.500\t0.900\tthere\nW\t1.200\t1.400\tmy\nW\t1.500\t1.900\tfriend\nbroken\n")
        timed = cap.build(lines[:1], {**o, "wordTiming": True, "lineChars": 16, "lines": 1}, ww)
        ok(ww == {(0.0, 2.0): [(0.1, 0.4, "hello"), (0.5, 0.9, "there"), (1.2, 1.4, "my"), (1.5, 1.9, "friend")]} and [x[:3] for x in timed] == [(0.1, 1.4, "hello there my"), (1.5, 1.9, "friend")]
           and cap.build(lines[:1], {**o, "wordTiming": True}) == plain_cues[:1],
           "captions with word-level timing: a caption shows exactly while its own words are said; without the words' times it shares its line's time", timed)
        sung = cap.ass(timed, "medium", "bottom", {**o, "karaoke": True, "karaokeColor": "yellow"})
        even = cap.ass([(0.0, 2.0, "ab cd")], "medium", "bottom", {**o, "karaoke": True})
        ok(sung.count("{\\k") == 4 and "{\\k40}hello {\\k70}there {\\k20}my" in sung and "{\\k100}ab {\\k100}cd" in even and ",&He6ff,&Hffffff," in cap.style("medium", "bottom", {**o, "karaoke": True}) and "{\\k" not in cap.ass(timed, "medium", "bottom", o),
           "captions karaoke: every word carries how long it is said (its own time when it has one, else its share of the caption), and turns the highlight colour", sung[-200:])
        st = lambda **look: cap.style(look.pop("size", "medium"), look.pop("position", "bottom"), {**o, **look}).split(",")  # noqa: E731
        ok(cap.style("medium", "bottom", o) == cap.style() and st(font="serif")[1] == "DejaVu Serif" and st(bold=True)[7] == "-1" and st(color="yellow")[4] == "&He6ff" and st(outlineColor="red")[5] == "&H303bff"
           and st(outline=3)[16] == "3" and st(shadow=2)[17] == "2" and st(box=True, boxOpacity=50)[15] == "4" and st(box=True, boxOpacity=50)[6] == "&H80000000" and st(box=True, boxOpacity=100)[6] == "&H0"
           and st(margin=40)[21] == "40" and st(align="left")[18] == "1" and st(align="right", position="top")[18] == "9" and st(size="xlarge")[2] == "28",
           "captions look: with nothing moved it is the look captions always had; the font, bold, the colours, the outline, the shadow, the box and its opacity, the margin and the side each change the style", cap.style("medium", "bottom", {**o, "box": True}))
        ok(cap.vtt([(0.24, 4.98, "Yo"), (5, 6.5, "two\nlines")]) == "WEBVTT\n\n00:00:00.240 --> 00:00:04.980\nYo\n\n00:00:05.000 --> 00:00:06.500\ntwo\nlines\n\n"
           and cap.output_names("a.mov", "{name} [{preset}] {kind}", "Big")["video"] == "a [Big] captioned.mp4" and cap.mask("Shitty fucking day, Scunthorpe") == "S***** f****** day, S*********",
           "captions output: the .vtt file, the file name pattern, and what the profanity filter stars out")
        before = sorted(p.name for p in (DATA / "tools").iterdir())
        j = clean_wait(caption("show.mp4", srt=False, vtt=True, ass=True, transcript=False, burn=False, color="yellow", namePattern="{name} subs {kind}", language="en", translate=True, words="Cranston", wordTiming=True))
        made_ass = (DATA / "tools" / "show subs captions.ass").read_text(encoding="utf-8") if j["phase"] == "done" else ""
        ok(j["phase"] == "done" and [f["name"] for f in j["files"]] == ["show subs captions.vtt", "show subs captions.ass"] and (DATA / "tools" / "show subs captions.vtt").read_text(encoding="utf-8").startswith("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhello there")
           and ",&He6ff,&He6ff," in made_ass and "hello there" in made_ass and "without their own times" in j["message"],
           "captions run with the formats picked: only the .vtt and the .ass land (with the look in it), under the pattern's name; the language, translation and expected words go to whisper", j)
        j = clean_wait(caption("show.mp4", srt=False, transcript=False, burn=False))
        ok(j["phase"] == "error" and "nothing to make" in j["error"], "captions run with every output off is refused in plain words", j)

        # the dialog's picture: a frame with a caption drawn by the run's own code; it shows what a run burns in
        def frame(**settings) -> tuple[int, int, int]:
            r = c.post("/p/captions/preview", json={"folder": "tools", "name": "show.mp4", "at": 0.4, "text": "hello there", "settings": settings})
            if r.status_code != 200 or r.content[:4] != b"\x89PNG" or r.headers["content-type"] != "image/png":
                print("# preview:", r.status_code, r.text[:300])
                return (-1, -1, -1)
            raw = subprocess.run([vc.ffmpeg(), "-v", "error", "-f", "image2pipe", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], input=r.content, capture_output=True, check=True).stdout
            half = len(raw) // 2 - (len(raw) // 2) % 3
            top, bottom = raw[:half], raw[half:]
            return (max(top[0::3]), max(bottom[0::3]), max(bottom[2::3]) if max(bottom[0::3]) > 150 else max(top[2::3]))
        low, high, yellow = frame(), frame(position="top"), frame(color="yellow", outline=0)
        burned = luma(DATA / "tools" / "show_captioned.mp4", 0.4)
        ok(low[1] > 150 and low[0] < 50 and high[0] > 150 and high[1] < 50 and yellow[1] > 150 and yellow[2] < 60 and low[2] > 150 and burned[1] > 150 and burned[0] < 50,
           "captions preview: a frame of the clip with the caption where and how a run burns it in (bottom like the burned-in copy, top when the position says so, yellow when the colour does)", (low, high, yellow, burned))
        dark = c.post("/p/captions/preview", json={"folder": "tools", "name": "memo.opus", "settings": {"karaoke": True}})
        ok(dark.status_code == 200 and dark.content[:4] == b"\x89PNG" and c.post("/p/captions/preview", json={"folder": "tools", "name": "show.mp4", "settings": {"size": "huge"}}).status_code == 400
           and c.post("/p/captions/preview", json={"folder": "tools", "name": "nope.mp4"}).status_code == 404 and sorted(p.name for p in (DATA / "tools").iterdir()) == sorted([*before, "show subs captions.vtt", "show subs captions.ass"])
           and not list((TMP / "data" / "captions" / "work").iterdir()),
           "captions preview: a recording is drawn on black, a setting that is wrong is refused, and nothing is left behind")

        # Captions' presets: kept like Voice Clean's, in their own document
        kp = c.post("/p/captions/presets", json={"name": "Big yellow", "settings": {"size": "xlarge", "color": "yellow"}})
        c.post("/p/captions/presets/rename", json={"name": "big yellow", "to": "Shorts"})
        c.post("/p/captions/presets/default", json={"name": "Shorts"})
        listed = {t["id"]: t for t in c.get("/p/tools").json()["tools"]}["captions"]
        starts = {x["key"]: x["default"] for x in listed["settings"]}
        cp = c.get("/p/captions/presets").json()
        j = clean_wait(caption("show.mp4", burn=False, transcript=False, ass=True, srt=False, preset="Shorts", size="small"))
        ran = j["data"]["settings"] if j["phase"] == "done" else {}
        ok(kp.status_code == 200 and cp["default"] == "Shorts" and [r["name"] for r in cp["presets"]] == ["Shorts"] and (starts["preset"], starts["size"], starts["color"]) == ("Shorts", "xlarge", "yellow")
           and [o_["value"] for o_ in by_key(listed)["preset"]["options"]] == ["custom", "Shorts"] and (ran.get("color"), ran.get("size")) == ("yellow", "small") and j["data"]["preset"] == "Shorts"
           and json.loads((TMP / "data" / "captions" / "presets.json").read_text())["default"] == "Shorts" and c.get("/p/voiceclean/presets").json()["presets"] == []
           and c.post("/p/captions/presets", json={"name": "Bad", "settings": {"size": "huge"}}).status_code == 400,
           "captions presets: saved, renamed and made the default in Captions' own document; the tool starts from the default, and a run that names one takes its values with what the run moved on top", (cp, ran))
        gone = c.request("DELETE", "/p/captions/presets", params={"name": "shorts"})
        listed = {t["id"]: t for t in c.get("/p/tools").json()["tools"]}["captions"]
        ok(gone.status_code == 200 and gone.json()["presets"] == [] and by_key(listed)["size"]["default"] == "medium" and by_key(listed)["preset"]["default"] == "custom" and c.request("DELETE", "/p/captions/presets", params={"name": "shorts"}).status_code == 404,
           "captions presets: deleting the default leaves no default, and the tool starts from its own settings again")
    else:
        print("# skipped: the settings dialogs' runs and previews (ffmpeg and the voice model are not here; same needs as Voice Cut)")
        if os.environ.get("CI"):
            ok(False, "settings dialogs: their runs were skipped in CI")
    os.environ.pop("AXF_VOICECLEAN_PYTHON", None)
    shutil.rmtree(TMP / "data" / "captions", ignore_errors=True)
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print(f"media-drop server: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
