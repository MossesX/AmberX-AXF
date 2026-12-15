#!/usr/bin/env python3
"""Self-test for the Uploads plugin's server part (writes to a temp folder, never the real data folder).

    python3 apps/console-web/plugins/uploads/test.py
"""
from __future__ import annotations

import atexit
import importlib.util
import shutil
import os
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
DATA = tempfile.mkdtemp(prefix="axf-uploads-test-")
atexit.register(shutil.rmtree, DATA, True)  # the 2 GB run must never leave gigabytes in /tmp
os.environ["AXF_UPLOADS_DIR"] = DATA

sys.path.insert(0, str(HERE.parent.parent / "server"))
import console_context as cx  # noqa: E402

cx.set_context(ROOT=REPO)
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.uploads_test", HERE / "server" / "__init__.py", submodule_search_locations=[str(HERE / "server")])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
c = TestClient(app)
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


FILES = Path(DATA) / "files"
blob = os.urandom(5 * 1024 * 1024 + 123)  # stands in for a video; sent in 2 MB chunks
CH = 2 * 1024 * 1024

# start, then send part of it
r = c.post("/p/uploads", json={"folder": "videos/trip", "name": "clip one.mp4", "size": len(blob)})
check(r.status_code == 200 and r.json()["offset"] == 0 and not r.json()["done"], "an upload starts at offset 0")
uid = r.json()["id"]
r = c.put(f"/p/uploads/{uid}", params={"offset": 0}, content=blob[:CH])
check(r.status_code == 200 and r.json()["offset"] == CH, "a chunk moves the offset on")
r = c.put(f"/p/uploads/{uid}", params={"offset": 0}, content=blob[:CH])
check(r.status_code == 409 and r.json()["detail"]["offset"] == CH, "a chunk at the wrong offset is a 409 that says the real offset")
check(not (FILES / "videos/trip/clip one.mp4").exists(), "an unfinished file is not in the folder yet")
listed = c.get("/p/uploads").json()["uploads"]
check(len(listed) == 1 and listed[0]["id"] == uid and listed[0]["offset"] == CH, "unfinished uploads are listed with their offset")

# resume: the same file started again (another device, a reload) continues where it stopped
r = c.post("/p/uploads", json={"folder": "videos/trip", "name": "clip one.mp4", "size": len(blob)})
check(r.json()["id"] == uid and r.json()["offset"] == CH, "starting the same file again resumes at the stored offset")
check(c.get(f"/p/uploads/{uid}").json()["offset"] == CH, "upload state reads the offset")
off = CH
while off < len(blob):
    r = c.put(f"/p/uploads/{uid}", params={"offset": off}, content=blob[off:off + CH])
    check(r.status_code == 200, f"chunk at {off} accepted")
    off = r.json()["offset"]
check(r.json()["done"] and r.json()["file"]["size"] == len(blob), "the last chunk finishes the upload")
target = FILES / "videos/trip/clip one.mp4"
check(target.read_bytes() == blob, "the stored file is byte for byte what was sent")
check(not list(FILES.rglob("*.part")), "no part file is left behind")
check(r.json()["file"]["path"] == str(target), "the file's path is where Claude reads it")
check(c.get(f"/p/uploads/{uid}").json()["done"], "a finished upload's state says done")
check(c.put(f"/p/uploads/{uid}", params={"offset": len(blob)}, content=b"x").status_code == 404, "no more chunks after it finished")

# too much data
r2 = c.post("/p/uploads", json={"folder": "", "name": "tiny.bin", "size": 4}).json()
check(c.put(f"/p/uploads/{r2['id']}", params={"offset": 0}, content=b"12345").status_code == 413, "a chunk past the declared size is refused")
check(c.get(f"/p/uploads/{r2['id']}").json()["offset"] == 0, "a refused chunk leaves nothing behind")
check(c.delete(f"/p/uploads/{r2['id']}").json()["ok"] and not c.get("/p/uploads").json()["uploads"], "an unfinished upload can be dropped")

# any file type, empty files, overwrite guard
r = c.post("/p/uploads", json={"folder": "docs", "name": "empty.weird-ext", "size": 0}).json()
check(r["done"] and (FILES / "docs/empty.weird-ext").exists(), "an empty file of any type is stored at once")
check(c.post("/p/uploads", json={"folder": "docs", "name": "empty.weird-ext", "size": 0}).status_code == 409, "a file that exists is not overwritten by accident")
check(c.post("/p/uploads", json={"folder": "docs", "name": "empty.weird-ext", "size": 0, "overwrite": True}).status_code == 200, "overwrite: true replaces it")

# names that would escape or hide
for bad in ("../x", ".hidden", "a/b", "", "x\x00y"):
    check(c.post("/p/uploads", json={"folder": "docs", "name": bad, "size": 1}).status_code == 400, f"name {bad!r} is refused")
for bad in ("../etc", "a/../../b", ".git"):
    check(c.post("/p/uploads", json={"folder": bad, "name": "f", "size": 1}).status_code == 400, f"folder {bad!r} is refused")
check(c.get("/p/uploads/not-base64!").status_code == 404, "a made-up upload id is a 404")

# listing, rename, move, download, delete
files = c.get("/p/files", params={"folder": "videos/trip"}).json()["files"]
check([f["name"] for f in files] == ["clip one.mp4"] and files[0]["type"] == "video/mp4", "files are listed with their type")
folders = {f["name"]: f for f in c.get("/p/folders").json()["folders"]}
check({"", "docs", "videos", "videos/trip"} <= set(folders) and folders["videos/trip"]["bytes"] == len(blob), "folders are listed with counts and sizes")
check(c.post("/p/folders", json={"name": "inbox/phone"}).json()["ok"] and (FILES / "inbox/phone").is_dir(), "a folder can be made")
r = c.post("/p/rename", json={"folder": "videos/trip", "name": "clip one.mp4", "to": "clip-1.mp4"})
check(r.status_code == 200 and (FILES / "videos/trip/clip-1.mp4").exists(), "a file can be renamed")
r = c.post("/p/rename", json={"folder": "videos/trip", "name": "clip-1.mp4", "toFolder": "inbox/phone"})
check(r.status_code == 200 and (FILES / "inbox/phone/clip-1.mp4").exists(), "a file can be moved to another folder")
check(c.post("/p/rename", json={"folder": "docs", "name": "nope", "to": "x"}).status_code == 404, "renaming a missing file is a 404")
d = c.get("/p/download", params={"folder": "inbox/phone", "name": "clip-1.mp4"})
check(d.status_code == 200 and d.content == blob, "download sends the whole file")
d = c.get("/p/download", params={"folder": "inbox/phone", "name": "clip-1.mp4"}, headers={"Range": "bytes=10-19"})
check(d.status_code == 206 and d.content == blob[10:20], "download answers Range requests (video seeking, resumed downloads)")
# file info + fetch (what the axHub `media` service reads; apps/console-web/plugins/uploads/axhub/media-drop.downstream.json)
import base64  # noqa: E402
info = c.get("/p/file", params={"folder": "inbox/phone", "name": "clip-1.mp4"}).json()
check(info["size"] == len(blob) and info["type"] == "video/mp4" and "media" in info and info["fetch"]["chunks"] == 2, "file info: size, type, media probe (or why not), fetch pieces")
check(c.get("/p/file", params={"folder": "inbox/phone", "name": "nope"}).status_code == 404, "info on a missing file is a 404")
got, off = b"", 0
while off is not None:
    piece = c.get("/p/fetch", params={"folder": "inbox/phone", "name": "clip-1.mp4", "offset": off}).json()
    check(piece["encoding"] == "base64" and piece["length"] <= mod.FETCH_MAX_BYTES, f"fetch at {off} sends at most 4 MB, base64")
    got += base64.b64decode(piece["data"])
    off = piece["next"]
check(got == blob, "fetching piece by piece rebuilds the whole file")
(FILES / "docs/note.txt").write_text("héllo media drop", encoding="utf-8")
t = c.get("/p/fetch", params={"folder": "docs", "name": "note.txt"}).json()
check(t["encoding"] == "text" and t["text"] == "héllo media drop" and t["next"] is None, "a text file comes back as text")
check(c.get("/p/fetch", params={"folder": "docs", "name": "note.txt", "offset": 999}).status_code == 400, "an offset past the end is refused")
check(c.get("/p/fetch", params={"folder": "../", "name": "x"}).status_code == 400, "fetch can't leave the uploads folder")
(FILES / "docs/note.txt").unlink()

# the axHub `media` service routes only tools the console really has (apps/console-web/plugins/uploads/axhub/media-drop.downstream.json)
import json, shutil, subprocess  # noqa: E402,E401
DOWN = json.loads((REPO / "apps/console-web/plugins/uploads/axhub/media-drop.downstream.json").read_text())
check(DOWN["$axf"] == "axhub-downstream@1" and DOWN["prefix"] == "media" and DOWN["plugin"] == "uploads", "the media-drop downstream names its prefix and plugin")
check({"files", "file", "fetch", "voicecut_scan", "voicecut_cut", "voicecut_job"} <= set(DOWN["tools"]), "it routes list, info, fetch and Voice Cut")
check(set(DOWN["confirm"]) <= set(DOWN["tools"]), "every confirm entry is a routed tool")
if shutil.which("node"):
    # the MCP tools come from the framework's plugin-commands@1 registry (framework/cli + framework/core), never another plugin's folder
    js = ("const {registry}=await import('./framework/cli/plugin-commands.mjs');"
          "const {pluginCommandTools}=await import('./framework/core/engines/plugin-commands.mjs');"
          "process.stdout.write(JSON.stringify(pluginCommandTools(registry())))")
    out = subprocess.run(["node", "--input-type=module", "-e", js], cwd=REPO, capture_output=True, text=True, timeout=120).stdout
    tools = {t["name"]: t for t in json.loads(out)}
    missing = [v for v in DOWN["tools"].values() if v not in tools]
    check(not missing, f"every routed tool is a console MCP tool (missing: {missing})")
    ro = [k for k, v in DOWN["tools"].items() if k not in DOWN["confirm"] and not k.startswith("voicecut_") and not (tools[v].get("annotations") or {}).get("readOnlyHint")]
    check(not ro, f"list / info / fetch tools are read-only (not: {ro})")
else:
    print("  - console tool check skipped: no node")
check(c.delete("/p/folders", params={"name": "inbox/phone"}).status_code == 409, "a folder with files is not removed")
check(c.delete("/p/files", params={"folder": "inbox/phone", "name": "clip-1.mp4"}).json()["ok"], "a file can be deleted")
check(c.delete("/p/folders", params={"name": "inbox/phone"}).json()["ok"] and not (FILES / "inbox/phone").exists(), "an empty folder can be removed")
st = c.get("/p/status").json()
check(st["root"] == str(FILES) and st["files"] == 1 and st["free"] > 0 and st["unfinished"] == 0, "status says where files land, how many and the free space")

# the VPS path: /axf inside the console is /opt/axf on the host
cx.set_context(ROOT=Path("/axf"))
check(mod._host_path(Path("/axf/.axf-console/plugins/uploads/files/a.mp4")) == "/opt/axf/.axf-console/plugins/uploads/files/a.mp4", "paths are reported as the host sees them")
cx.set_context(ROOT=REPO)

# ── over a real HTTP server: a dropped connection mid-chunk, then a 2 GB file ─────────────────────────────────────────
import hashlib  # noqa: E402
import http.client  # noqa: E402
import json as _json  # noqa: E402
import socket  # noqa: E402
import threading  # noqa: E402
import time as _time  # noqa: E402

import uvicorn  # noqa: E402

with socket.socket() as _s:
    _s.bind(("127.0.0.1", 0))
    PORT = _s.getsockname()[1]
srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="critical", lifespan="off"))
threading.Thread(target=srv.run, daemon=True).start()
for _ in range(200):
    if srv.started:
        break
    _time.sleep(0.05)
check(srv.started, "a real uvicorn server runs the routes")


def http_json(method, path, body=None):
    conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=60)
    data = None if body is None else _json.dumps(body).encode()
    conn.request(method, path, body=data, headers={"content-type": "application/json"} if data else {})
    r = conn.getresponse()
    out = (r.status, _json.loads(r.read() or b"null"))
    conn.close()
    return out


def put_stream(uid, offset, pieces, length):
    """One chunk as a real streamed PUT, the way the browser's XHR sends it."""
    conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=300)
    conn.putrequest("PUT", f"/p/uploads/{uid}?offset={offset}")
    conn.putheader("content-type", "application/octet-stream")
    conn.putheader("content-length", str(length))
    conn.endheaders()
    for p in pieces:
        conn.send(p)
    r = conn.getresponse()
    out = (r.status, _json.loads(r.read() or b"null"))
    conn.close()
    return out


def settled(uid, want_below):
    """The server notices the drop on its own time; wait until no chunk of this upload is being written."""
    for _ in range(200):
        if not mod._lock(uid).locked():
            return http_json("GET", f"/p/uploads/{uid}")[1]
        _time.sleep(0.05)
    raise SystemExit(f"FAIL: the dropped chunk never let go of the upload (offset should be under {want_below})")


# a dropped connection: the phone loses signal 3.5 MB into an 8 MB chunk
drop = os.urandom(12 * 1024 * 1024 + 77)
CH8 = 8 * 1024 * 1024
st_, j = http_json("POST", "/p/uploads", {"folder": "dropped", "name": "walk.mov", "size": len(drop)})
check(st_ == 200 and j["offset"] == 0, "a real upload starts")
uid = j["id"]
raw = socket.create_connection(("127.0.0.1", PORT))
raw.sendall(f"PUT /p/uploads/{uid}?offset=0 HTTP/1.1\r\nHost: x\r\ncontent-type: application/octet-stream\r\ncontent-length: {CH8}\r\n\r\n".encode())
sent_before_drop = 3 * 1024 * 1024 + 512 * 1024
for i in range(0, sent_before_drop, 64 * 1024):
    raw.sendall(drop[i:i + 64 * 1024])
_time.sleep(0.3)
raw.close()  # the connection drops with 4.5 MB of the chunk never sent
got = settled(uid, sent_before_drop)
kept = got["offset"]
check(not got["done"] and 0 <= kept <= sent_before_drop, f"after the drop the server keeps only what arrived ({kept} of {sent_before_drop} bytes)")
partf = FILES / "dropped" / f".walk.mov.{len(drop)}.part"
check(partf.read_bytes() == drop[:kept], "what it kept is exactly the start of the file, no torn or stray bytes")
check(not (FILES / "dropped/walk.mov").exists(), "a dropped upload is not in the folder")
listed = [u for u in http_json("GET", "/p/uploads")[1]["uploads"] if u["id"] == uid]
check(len(listed) == 1 and listed[0]["offset"] == kept, "the dropped upload is listed as unfinished, with its offset")
# the browser retries the chunk it was sending: 409 with the real offset, then carries on from there
if kept:  # (the server answers before reading the body, so a short body stands in for the 8 MB retry)
    code, j = put_stream(uid, 0, [drop[:65536]], 65536)
    check(code == 409 and j["detail"]["offset"] == kept, "re-sending the lost chunk from its old offset says where the server really is")
# the reconnecting device (or another one) starts the same file again and resumes from the kept offset
code, j = http_json("POST", "/p/uploads", {"folder": "dropped", "name": "walk.mov", "size": len(drop)})
check(code == 200 and j["id"] == uid and j["offset"] == kept, "starting it again after the drop resumes at the kept offset")
off = kept
while off < len(drop):
    end = min(off + CH8, len(drop))
    code, j = put_stream(uid, off, [drop[off:end]], end - off)
    check(code == 200, f"resumed chunk {off}-{end} accepted")
    off = j["offset"]
check(j["done"] and (FILES / "dropped/walk.mov").read_bytes() == drop, "the resumed file is byte for byte the original")
# a reply lost after the server stored the last chunk: asking again says done, nothing is written twice
code, j = http_json("GET", f"/p/uploads/{uid}")
check(code == 200 and j["done"] and j["offset"] == len(drop), "a lost reply on the last chunk: the state says done")
check(not partf.exists(), "no part file is left after the resume")
(FILES / "dropped/walk.mov").unlink()
(FILES / "dropped").rmdir()

# a 2 GB file (past 2^31 bytes, where 32-bit offsets break), in the browser's 16 MB chunks (core.ts chunkSize), with a drop half way
BIG = 2 * 1024 ** 3 + 12_345
need = BIG + 1024 ** 3
free = shutil.disk_usage(DATA).free
if os.environ.get("AXF_UPLOADS_BIG") == "0" or free < need:
    print(f"  - 2 GB upload skipped: {'AXF_UPLOADS_BIG=0' if free >= need else f'{free // 1024 ** 2} MB free, needs {need // 1024 ** 2}'}")
else:
    t0 = _time.monotonic()
    MB = 1024 * 1024
    base = bytearray(os.urandom(MB))

    def block(i):  # every MB differs (its index in front), so a chunk written at the wrong place shows in the hash
        base[:8] = i.to_bytes(8, "big")
        return bytes(base)

    def pieces(a, b):
        while a < b:
            i, at = divmod(a, MB)
            n = min(MB - at, b - a)
            yield block(i)[at:at + n]
            a += n

    want = hashlib.sha256()
    for p in pieces(0, BIG):
        want.update(p)
    CH16 = 16 * MB
    code, j = http_json("POST", "/p/uploads", {"folder": "big", "name": "two-gig.mp4", "size": BIG})
    check(code == 200 and j["offset"] == 0 and j["size"] == BIG, "a 2 GB upload starts (size past 2^31 accepted)")
    uid = j["id"]
    off, dropped = 0, False
    while off < BIG:
        if not dropped and off >= BIG // 2:  # the connection drops 5 MB into a chunk half way
            raw = socket.create_connection(("127.0.0.1", PORT))
            raw.sendall(f"PUT /p/uploads/{uid}?offset={off} HTTP/1.1\r\nHost: x\r\ncontent-length: {CH16}\r\n\r\n".encode())
            for p in pieces(off, off + 5 * MB):
                raw.sendall(p)
            _time.sleep(0.3)
            raw.close()
            dropped = True
            back = settled(uid, off + 5 * MB)["offset"]
            check(off <= back <= off + 5 * MB, f"the drop at {off} bytes keeps the offset at or after it ({back})")
            off = back
            continue
        end = min(off + CH16, BIG)
        code, j = put_stream(uid, off, pieces(off, end), end - off)
        if code != 200:
            raise SystemExit(f"FAIL: 2 GB chunk at {off} answered {code}: {j}")
        off = j["offset"]
    check(dropped and j["done"] and j["file"]["size"] == BIG, "the last chunk finishes the 2 GB file")
    target = FILES / "big/two-gig.mp4"
    got = hashlib.sha256()
    with target.open("rb") as f:
        for p in iter(lambda: f.read(8 * MB), b""):
            got.update(p)
    check(target.stat().st_size == BIG and got.hexdigest() == want.hexdigest(), "the 2 GB file on disk hashes the same as what was sent")
    info = c.get("/p/file", params={"folder": "big", "name": "two-gig.mp4"}).json()
    check(info["size"] == BIG and info["fetch"]["chunks"] == -(-BIG // mod.FETCH_MAX_BYTES), "file info reports the full size and fetch pieces")
    far = BIG - 100
    d = c.get("/p/download", params={"folder": "big", "name": "two-gig.mp4"}, headers={"Range": f"bytes={far}-{far + 49}"})
    check(d.status_code == 206 and d.content == b"".join(pieces(far, far + 50)), "a Range read past 2^31 sends the right bytes")
    piece = c.get("/p/fetch", params={"folder": "big", "name": "two-gig.mp4", "offset": far}).json()
    check(base64.b64decode(piece["data"]) == b"".join(pieces(far, BIG)) and piece["next"] is None, "fetch past 2^31 sends the tail and says it is the end")
    target.unlink()
    (FILES / "big").rmdir()
    print(f"    (2 GB round trip in {_time.monotonic() - t0:.0f} s)")
srv.should_exit = True

# ── Voice Cut ──────────────────────────────────────────────────────────────────────────────────────────────────────
import shutil  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402

import numpy as np  # noqa: E402

vc = mod.vc
probs = np.zeros(int(60 / vc.STEP), dtype=np.float32)   # a 60 s clip: voice at 10-12 s, 15-16 s and 40-40.1 s
for a, b in ((10, 12), (15, 16), (40, 40.1)):
    probs[int(a / vc.STEP):int(b / vc.STEP)] = 0.9
hits = vc.find_hits(probs, 0.4, 0.2)
check(len(hits) == 2 and abs(hits[0][0] - 10) < 0.05 and abs(hits[1][1] - 16) < 0.05, "hits are the runs over the threshold, short blips dropped")
check(len(vc.find_hits(probs, 0.4, 0.0)) == 3, "min hit 0 keeps the blip")
check(vc.merge([[1, 2], [5, 6], [20, 21]], 10) == [[1, 6], [20, 21]], "hits closer than the merge gap are one")
pl = vc.plan(probs, 60.0, dict(vc.DEFAULTS))
check(len(pl["segments"]) == 1 and pl["segments"][0][0] == 0.0 and abs(pl["segments"][0][1] - 26) < 0.05, "the buffer widens each hit, clamped at the start, overlaps joined")
pl = vc.plan(probs, 60.0, {**vc.DEFAULTS, "buffer": 1.0, "mergeGap": 1.0, "minHit": 0.0})
check(len(pl["segments"]) == 3 and abs(pl["kept"] + pl["cut"] - 60) < 0.01, "a small buffer and gap keep separate sections; kept + cut is the clip")
check(vc.plan(np.zeros(100, dtype=np.float32), 3.2, dict(vc.DEFAULTS))["segments"] == [], "silence keeps nothing")
for bad in ({"buffer": -1}, {"threshold": 1.5}, {"mergeGap": "x"}, {"minHit": True}):
    try:
        vc.clean_options(bad)
        check(False, f"{bad} is refused")
    except vc.VoiceCutError:
        check(True, f"{bad} is refused")
check(vc.clean_options({"buffer": 3}) == {**vc.DEFAULTS, "buffer": 3.0}, "missing options take the defaults (buffer 10 s, merge gap 10 s, threshold 0.4)")
check(vc.output_name("talk.mov", True, lambda n: n == "talk_cut.mp4") == "talk_cut (2).mp4", "the joined file never overwrites one already there")
check(vc.output_name("memo.wav", False, lambda n: False) == "memo_cut.m4a", "audio comes back as .m4a")


class _Fake:
    def __init__(self, wheel_dir_arg):
        self.i = wheel_dir_arg

    def __call__(self, cmd, **kw):
        import zipfile
        d = Path(cmd[cmd.index("-d") + 1])
        with zipfile.ZipFile(d / "silero_vad-6.3-py3-none-any.whl", "w") as z:
            z.writestr("silero_vad/data/silero_vad.onnx", b"onnx-bytes")
        return types.SimpleNamespace(returncode=0, stderr=b"")


mdir = Path(DATA) / "models-test"
check(vc.fetch_model(mdir, run=_Fake(0)).read_bytes() == b"onnx-bytes" and not list(mdir.glob(".*")), "Get the model copies silero_vad.onnx out of the silero-vad wheel")
shutil.rmtree(mdir)

st = c.get("/p/voicecut/status").json()
check(isinstance(st["ready"], bool) and st["defaults"]["buffer"] == 10.0 and isinstance(st["need"], list), "status says whether Voice Cut can run and what it needs")
check(c.post("/p/voicecut/plan", json={"folder": "", "name": "nope.mp4"}).status_code == 404, "planning a missing clip is a 404")


def wait(job):
    for _ in range(600):
        job = c.get(f"/p/voicecut/jobs/{job['id']}").json()
        if job["phase"] in ("done", "error", "cancelled"):
            return job
        time.sleep(0.1)
    raise SystemExit("FAIL: a Voice Cut job never finished")


FF = vc.ffmpeg()
if not (FF and st["ready"]):
    print(f"  - Voice Cut run skipped: needs {', '.join(st['need']) or 'ffmpeg'} (set AXF_FFMPEG / AXF_VOICECUT_MODEL to run it)")
else:
    (FILES / "vc").mkdir(parents=True, exist_ok=True)
    clip = FILES / "vc" / "beeps.mp4"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
                    "-t", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(clip)], check=True)
    j = wait(c.post("/p/voicecut/scan", json={"folder": "vc", "name": "beeps.mp4"}).json())
    check(j["phase"] == "done" and j["video"] and 29 < j["duration"] < 31 and "plan" in j, "a scan job listens to the whole clip and keeps the result")
    check(c.post("/p/voicecut/plan", json={"folder": "vc", "name": "beeps.mp4"}).status_code == 200, "after a scan the plan answers at once")
    # a sine has no voice; put voice at 5-7 s and 20-21 s into the kept scan, as if someone spoke there
    key = mod._probs_key(clip)
    fake = np.zeros(int(30 / vc.STEP), dtype=np.float32)
    fake[int(5 / vc.STEP):int(7 / vc.STEP)] = 0.9
    fake[int(20 / vc.STEP):int(21 / vc.STEP)] = 0.9
    mod._probs[key] = (fake, 30.0, True)
    plan = c.post("/p/voicecut/plan", json={"folder": "vc", "name": "beeps.mp4", "buffer": 2, "mergeGap": 5}).json()
    check(len(plan["segments"]) == 2 and all(abs(a - b) < 0.05 for seg, want in zip(plan["segments"], [[3, 9], [18, 23]]) for a, b in zip(seg, want)), "the preview lists the sections it would keep")
    j = wait(c.post("/p/voicecut/cut", json={"folder": "vc", "name": "beeps.mp4", "buffer": 2, "mergeGap": 5}).json())
    check(j["phase"] == "done" and j["file"]["name"] == "beeps_cut.mp4" and (FILES / "vc/beeps_cut.mp4").exists(), "Cut and join saves the joined file next to the clip in Media Drop")
    dur, video = vc.probe(FILES / "vc/beeps_cut.mp4")
    check(video and 10.5 < dur < 11.6, f"the joined file is the kept sections only ({dur:.2f} s of 11 s)")
    check(not list((Path(DATA) / ".voicecut-work").iterdir()), "no work files are left behind")
    names = [f["name"] for f in c.get("/p/files", params={"folder": "vc"}).json()["files"]]
    check(sorted(names) == ["beeps.mp4", "beeps_cut.mp4"], "the joined file shows in the folder's file list")
    mod._probs[key] = (np.zeros(int(30 / vc.STEP), dtype=np.float32), 30.0, True)
    j = wait(c.post("/p/voicecut/cut", json={"folder": "vc", "name": "beeps.mp4"}).json())
    check(j["phase"] == "error" and "no voice" in j["error"], "no voice found is a plain error, nothing saved")
    check(any(x["id"] == j["id"] for x in c.get("/p/voicecut/jobs").json()["jobs"]), "jobs are listed")
    check(c.delete(f"/p/voicecut/jobs/{j['id']}").json()["ok"] and c.get("/p/voicecut/jobs/nope").status_code == 404, "a job can be stopped; unknown jobs are 404")

    # a real clip: 60 s of music (a melody, a bass note and a beat) with real speech over it at 12 s and 40 s
    # (testdata/speech.opus: 6.5 s of the AmberX tour narration). No faked probabilities: the model listens to it.
    (FILES / "vc-music").mkdir(parents=True, exist_ok=True)
    clip = FILES / "vc-music" / "talk over music.mp4"
    speech = HERE / "testdata" / "speech.opus"
    music = ("0.12*sin(2*PI*t*220*pow(2\\,floor(mod(t*2\\,8))/12))+0.08*sin(2*PI*t*330*pow(2\\,floor(mod(t\\,4))/12))"
             "+0.06*sin(2*PI*t*110)+0.15*(random(0)*2-1)*exp(-mod(t\\,0.5)*40)")
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=60",
                    "-f", "lavfi", "-i", f"aevalsrc={music}:s=44100:d=60", "-i", str(speech), "-i", str(speech),
                    "-filter_complex", "[2:a]adelay=12000:all=1[s1];[3:a]adelay=40000:all=1[s2];[1:a][s1][s2]amix=inputs=3:duration=first:normalize=0[a]",
                    "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", "60", str(clip)], check=True)
    j = wait(c.post("/p/voicecut/scan", json={"folder": "vc-music", "name": clip.name}).json())
    check(j["phase"] == "done" and 59.5 < j["duration"] < 60.5, "a real 60 s clip with voice over music is scanned")
    opts = {"buffer": 1, "mergeGap": 2}
    plan = c.post("/p/voicecut/plan", json={"folder": "vc-music", "name": clip.name, **opts}).json()
    hits = plan["hits"]
    check(len(hits) == 2, f"the voice is found twice and the music alone never counts as voice (hits {hits})")
    check(11.5 < hits[0][0] < 13 and 17 < hits[0][1] < 19 and 39.5 < hits[1][0] < 41 and 45 < hits[1][1] < 47,
          f"the hits sit where the speech is: 12-18.5 s and 40-46.5 s (found {hits})")
    j = wait(c.post("/p/voicecut/cut", json={"folder": "vc-music", "name": clip.name, **opts}).json())
    out = FILES / "vc-music" / "talk over music_cut.mp4"
    check(j["phase"] == "done" and j["file"]["name"] == out.name and out.exists(), "Cut and join saves the speech parts of the real clip")
    dur, video = vc.probe(out)
    check(video and abs(dur - plan["kept"]) < 0.6 and 14 < dur < 19, f"the joined file is the two spoken sections with their buffer ({dur:.2f} s, planned {plan['kept']:.2f} s)")
    # listen to the result: it is the speech, so the model finds voice through most of it
    rescan = wait(c.post("/p/voicecut/scan", json={"folder": "vc-music", "name": out.name}).json())
    again = c.post("/p/voicecut/plan", json={"folder": "vc-music", "name": out.name, "buffer": 0, "mergeGap": 0}).json()
    voiced = sum(b - a for a, b in again["hits"])
    check(rescan["phase"] == "done" and voiced > 0.6 * dur, f"the joined file is mostly voice ({voiced:.1f} of {dur:.1f} s)")
    check(not list((Path(DATA) / ".voicecut-work").iterdir()), "no work files are left behind after the real clip")

print(f"Uploads: all ok ({ok} checks)")
