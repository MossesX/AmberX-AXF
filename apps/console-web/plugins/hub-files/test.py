#!/usr/bin/env python3
"""Self-test for James's Files (resumable pieces, rename, sort, search, delete, quota), the data it takes over from\nbefore the split, and turning it off and on.

    python3 apps/console-web/plugins/hub-files/test.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
DATA = Path(tempfile.mkdtemp(prefix="axf-hub-files-"))
os.environ["AXF_PLUGINS_DATA_DIR"] = str(DATA / "plugins")
os.environ["AXF_MCP_FILES_DIR"] = str(DATA / "files")
os.environ.pop("AXF_MCP_PUBLIC_URL", None)
# the console's data layer (server/data_store.py) and plugin services, on the path as they are inside the console server
sys.path.insert(0, str(REPO / "apps" / "console-web" / "server"))
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
import data_store  # noqa: E402
import plugin_services  # noqa: E402


def load(folder: str):
    """A plugin's server package, loaded the way the console loads it (axf_console_plugins.<folder>)."""
    d = HERE.parent / folder / "server"
    s = importlib.util.spec_from_file_location("axf_console_plugins." + folder.replace("-", "_"), d / "__init__.py", submodule_search_locations=[str(d)])
    m = importlib.util.module_from_spec(s)
    sys.modules[s.name] = m
    s.loader.exec_module(m)
    return m


# Files is the capability (axf.hub-files@1) the other hub plugins read; the console loads it like any plugin.
files_pkg = load("hub-files")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(files_pkg.router, prefix="/p")
c = TestClient(app)
ok = 0
OFF: set[str] = set()
plugin_services.configure(lambda f: f not in OFF)


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


def seed_old(rel: str, doc) -> None:
    """A document where James's hub kept it before the split (the MCP client plugin's data folder)."""
    p = DATA / "plugins" / OLD / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(doc))


OLD = "mcp-client"  # the data folder name James's hub used before it was split into plugins
F = "/p/files"

# ── data from before the split: the quota document and the files folder move over on first use ─────────────────────
print("moved from the MCP client plugin's data folder")
del os.environ["AXF_MCP_FILES_DIR"]
seed_old("files-settings.json", {"$axf": "mcp-files-settings@1", "quotaBytes": 12345678, "warnPercent": 70})
(DATA / "plugins" / OLD / "files").mkdir(parents=True, exist_ok=True)
(DATA / "plugins" / OLD / "files" / "kept.txt").write_bytes(b"from before")
st = c.get(F + "/settings").json()
check(st["quotaBytes"] == 12345678 and st["warnPercent"] == 70, "the quota and warning point he set before the split are kept")
check([f["name"] for f in c.get(F).json()["files"]] == ["kept.txt"], "his files from before the split are listed")
check((DATA / "plugins" / "hub-files" / "files" / "kept.txt").read_bytes() == b"from before" and not (DATA / "plugins" / OLD / "files").exists(), "the files folder moved into this plugin's data folder, bytes intact")
check(json.loads((DATA / "plugins" / "hub-files" / "files-settings.json").read_text())["quotaBytes"] == 12345678, "the settings document is now this plugin's")
check(c.get(F + "/download?name=kept.txt").content == b"from before", "and downloads as before")
c.delete(F + "/one?name=kept.txt")
c.put(F + "/settings", json={"quotaBytes": 20 * 1024 ** 3, "warnPercent": 90})
os.environ["AXF_MCP_FILES_DIR"] = str(DATA / "files")

import asyncio, hashlib  # noqa: E401,E402
# ── file storage (server/files.py): resumable pieces, rename, sort, search, delete, quota ─────────────────────────────
print("file storage")
check(c.get(F).json()["files"] == [], "no files at start")
st = c.get(F + "/settings").json()
check(st["quotaBytes"] > 0 and st["warnPercent"] == 90, "default quota and warning point")
body = os.urandom(300_000)
up = c.post(F + "/uploads", json={"name": "clip.mp4", "size": len(body)}).json()
uid = up["id"]
check(up["offset"] == 0 and up["resumed"] is False and up["chunkSize"] > 0, "upload started")
r = c.put(f"{F}/uploads/{uid}?offset=0", content=body[:100_000]).json()
check(r["offset"] == 100_000 and r["done"] is False, "first piece taken")
again = c.post(F + "/uploads", json={"name": "clip.mp4", "size": len(body)}).json()
check(again["id"] == uid and again["resumed"] is True and again["offset"] == 100_000, "the same upload is picked up where it stopped")
bad = c.put(f"{F}/uploads/{uid}?offset=0", content=b"x")
check(bad.status_code == 409 and bad.json()["detail"]["offset"] == 100_000, "a piece at the wrong offset is refused with the right one")
check(c.get(F + "/storage").json()["pending"] == len(body), "an upload under way counts against the quota")
r = c.put(f"{F}/uploads/{uid}?offset=100000", content=body[100_000:]).json()
check(r["done"] is True and r["file"]["name"] == "clip.mp4" and r["file"]["size"] == len(body), "last piece finishes the file")
check((DATA / "files" / "clip.mp4").read_bytes() == body, "the bytes on disk are the file")
check(c.get(f"{F}/uploads/{uid}").status_code == 404, "a finished upload is gone")
u2 = c.post(F + "/uploads", json={"name": "clip.mp4", "size": 3}).json()
r = c.put(f"{F}/uploads/{u2['id']}?offset=0", content=b"abc").json()
check(r["file"]["name"] == "clip (2).mp4", "a taken name gets a number")
c.post(F + "/uploads", json={"name": "notes.txt", "size": 0})
names = [f["name"] for f in c.get(F + "?sort=name").json()["files"]]
check(names == ["clip (2).mp4", "clip.mp4", "notes.txt"], "sort by name")
check([f["name"] for f in c.get(F + "?sort=largest").json()["files"]][0] == "clip.mp4", "sort by size")
check([f["name"] for f in c.get(F + "?q=NOTES").json()["files"]] == ["notes.txt"], "search by name, any case")
check(c.get(F + "?sort=nope").status_code == 400, "unknown sort → 400")
check(c.post(F + "/rename", json={"name": "notes.txt", "to": "todo.txt"}).json()["file"]["name"] == "todo.txt", "rename")
check(c.post(F + "/rename", json={"name": "todo.txt", "to": "clip.mp4"}).status_code == 409, "rename over another file → 409")
check(c.post(F + "/rename", json={"name": "todo.txt", "to": "../x"}).status_code == 400, "a path is never a name")
check(c.get(F + "/download?name=clip%20(2).mp4").content == b"abc", "download")
check(c.delete(F + "/one?name=todo.txt").json()["deleted"] is True and c.delete(F + "/one?name=todo.txt").status_code == 404, "delete once")
used = c.get(F + "/storage").json()["used"]
check(c.put(F + "/settings", json={"quotaBytes": used + 10, "warnPercent": 50}).json()["quotaBytes"] == used + 10, "quota saved")
check(c.get(F + "/storage").json()["level"] == "warn", "warning before the quota is full")
full = c.post(F + "/uploads", json={"name": "big.bin", "size": 11})
check(full.status_code == 507 and full.json()["detail"]["left"] == 10, "an upload over the quota is refused at its start")
u3 = c.post(F + "/uploads", json={"name": "fits.bin", "size": 10}).json()
check(c.get(F + "/storage").json()["level"] == "full", "full once the quota is used (uploads under way count)")
check(c.delete(f"{F}/uploads/{u3['id']}").json()["cancelled"] is True and c.get(F + "/uploads").json()["uploads"] == [], "cancel an upload")
check(c.put(F + "/settings", json={"warnPercent": 0}).status_code == 400, "bad warning point → 400")
# ── a large upload that drops midway resumes where it stopped (phone loses signal, tab reloads, console restarts) ──
print("large upload, dropped and resumed")
c.put(F + "/settings", json={"quotaBytes": 0, "warnPercent": 90})  # no quota for the big one
import asyncio  # noqa: E402

files_mod = sys.modules["axf_console_plugins.hub_files.files"]


def put_dropped(uid, offset, data, declared):
    """PUT a piece whose connection drops after `data` arrived (the client said it would send `declared` bytes)."""
    sent: list[dict] = []
    events = [{"type": "http.request", "body": data[i:i + (1 << 20)], "more_body": True} for i in range(0, len(data), 1 << 20)]
    events.append({"type": "http.disconnect"})

    async def receive():
        return events.pop(0) if events else {"type": "http.disconnect"}

    async def send(m):
        sent.append(m)

    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "PUT", "scheme": "http",
             "path": f"/p/files/uploads/{uid}", "raw_path": f"/p/files/uploads/{uid}".encode(), "root_path": "",
             "query_string": f"offset={offset}".encode(), "headers": [(b"content-length", str(declared).encode()), (b"host", b"testserver")],
             "client": ("127.0.0.1", 5555), "server": ("testserver", 80)}
    asyncio.run(app(scope, receive, send))
    return sent


chunk = files_mod.CHUNK_BYTES
huge = os.urandom(2 * chunk + 4 * 1024 * 1024 + 12345)  # three pieces and a bit, ~20 MB
want = hashlib.sha256(huge).hexdigest()
up = c.post(F + "/uploads", json={"name": "holiday.mov", "size": len(huge)}).json()
hid = up["id"]
check(up["chunkSize"] == chunk and up["offset"] == 0, f"a {len(huge) // (1 << 20)} MB upload starts in {chunk >> 20} MB pieces")
check(c.put(f"{F}/uploads/{hid}?offset=0", content=huge[:chunk]).json()["offset"] == chunk, "first piece arrives whole")
put_dropped(hid, chunk, huge[chunk:chunk + 3_000_000], chunk)
st = c.get(f"{F}/uploads/{hid}").json()
check(st["offset"] == chunk + 3_000_000 and st["size"] == len(huge), "the connection drops in the second piece: what arrived is kept")
check(not (DATA / "files" / "holiday.mov").exists() and [u["id"] for u in c.get(F + "/uploads").json()["uploads"]] == [hid], "a dropped upload is still under way, not a file")
retry = c.put(f"{F}/uploads/{hid}?offset={chunk}", content=huge[chunk:2 * chunk])
check(retry.status_code == 409 and retry.json()["detail"]["offset"] == chunk + 3_000_000, "re-sending the whole dropped piece is refused with where it stands")
# a console restart: a fresh store and fresh locks see the same upload from disk alone
files_mod._locks.clear()
back = c.post(F + "/uploads", json={"name": "holiday.mov", "size": len(huge)}).json()
check(back["id"] == hid and back["resumed"] is True and back["offset"] == chunk + 3_000_000, "after a restart the same name and size pick it up at the same byte")
put_dropped(hid, back["offset"], b"", chunk)
check(c.get(f"{F}/uploads/{hid}").json()["offset"] == back["offset"], "a drop before any byte arrives changes nothing")
pos, last, pieces = back["offset"], None, 0
while pos < len(huge) and pieces < 10:
    last = c.put(f"{F}/uploads/{hid}?offset={pos}", content=huge[pos:pos + chunk]).json()
    pos, pieces = last["offset"], pieces + 1
check(last["done"] is True and last["file"]["size"] == len(huge), "the rest goes on from the reported offset and finishes the file")
check(hashlib.sha256((DATA / "files" / "holiday.mov").read_bytes()).hexdigest() == want, "the finished file is byte for byte the one sent")
check(c.get(F + "/uploads").json()["uploads"] == [] and not any((DATA / "files" / ".parts").iterdir()), "nothing of the upload is left behind")
over = c.post(F + "/uploads", json={"name": "x.bin", "size": 10}).json()
check(c.put(f"{F}/uploads/{over['id']}?offset=0", content=b"0123456789ABC").status_code == 413 and c.get(f"{F}/uploads/{over['id']}").json()["offset"] == 0, "a piece past the end is refused and leaves nothing")
c.delete(f"{F}/uploads/{over['id']}")


# ── turned off, Files is no longer a capability; on again, it is back ─────────────────────────────────────────────
print("off and on")
check(plugin_services.get("axf.hub-files@1") is files_pkg.HUB_FILES, "Files offers axf.hub-files@1 while it is on")
OFF.add("hub-files")
check(plugin_services.get("axf.hub-files@1") is None, "turned off, no other plugin can reach Files")
OFF.discard("hub-files")
check(plugin_services.get("axf.hub-files@1") is not None and (DATA / "files" / "holiday.mov").exists(), "on again, the same files are there")

# ── each hub page is one plugin's own: its view, nav entry and menu entry live only in that plugin's folder ─────────
print("each page belongs to one plugin")
import re  # noqa: E402

OWN = {"hub-files": ["mcp-files"], "hub-landing": ["mcp-landing"], "hub-gallery": ["mcp-gallery", "mcp-shares"], "hub-chatgpt": ["mcp-chatgpt"], OLD: ["mcp-account"]}
TAB = {OLD: "mcp"}  # mcp-client keeps its settings tab id `mcp`; its Change password page (James's account) stayed there
for folder, views in OWN.items():
    web = HERE.parent / folder / "web"
    idx, menu = (web / "index.tsx").read_text(), (web / "menu.ts").read_text()
    mine = set(re.findall(r"'(mcp-[a-z]+)': \{ title:", idx))
    check(mine == set(views), f"{folder} declares exactly its own pages ({', '.join(views) or 'MCP servers only'})")
    check(all(f"nav:{v}" in menu for v in views) and all(f"settings.open:{TAB.get(folder, folder)}" in menu for _ in views[:1]), f"{folder}'s menu opens its pages and its own settings tab")
    for other in OWN:
        if other != folder:
            check(not any(f"nav:{v}" in (HERE.parent / other / "web" / "menu.ts").read_text() for v in views), f"{other}'s menu has no entry for {folder}'s pages")
    m = json.loads((HERE.parent / folder / "plugin.json").read_text())
    check(all(f"view:{v}" in m["provides"] for v in views), f"{folder}'s manifest provides its pages")

# ── uninstalling it leaves nothing behind (plugin-lifecycle@1: a dry run of uninstall --all, nothing changed) ─────────
print("uninstall leaves nothing behind")
import json as _j, subprocess as _sp  # noqa: E401,E402

_u = _sp.run(["node", str(HERE / "uninstall.mjs"), "--all", "--dry-run", "--json"], capture_output=True, text=True, cwd=REPO, timeout=300)
_r = _j.loads(_u.stdout.strip().splitlines()[-1]) if _u.returncode == 0 and _u.stdout.strip() else {}
check(_r.get("ok") is True and _r.get("dry") is True and _r.get("stale") == [], "uninstalling hub-files would leave no stale reference anywhere")
check(any("would delete apps/console-web/plugins/hub-files/" in line for line in _r.get("log", [])), "and would take its whole folder (its page, nav and menu entries, commands, help and settings)")

print(f"ok: {ok} checks")
