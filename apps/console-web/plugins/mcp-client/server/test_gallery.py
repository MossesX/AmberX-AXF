#!/usr/bin/env python3
"""Self-test for James's gallery and share links (server/gallery.py, server/share_links.py). Run by the plugin's test.py,
or on its own:

    python3 apps/console-web/plugins/mcp-client/server/test_gallery.py

Covers: albums (make, rename, reorder, delete, move files), private albums staying hidden (locked without the PIN,
never shareable, a link made before stops), an open link showing only its album or file, a password link refusing the
wrong password, a turned-off or expired link no longer working, and the viewer ticket.
"""
from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
REPO = PLUGIN.parents[3]
DATA = Path(tempfile.mkdtemp(prefix="axf-mcp-gallery-"))
os.environ["AXF_PLUGINS_DATA_DIR"] = str(DATA / "plugins")
os.environ["AXF_MCP_FILES_DIR"] = str(DATA / "files")
os.environ["AXF_MCP_SERVERS"] = str(DATA / "mcp-servers.json")
os.environ.pop("AXF_MCP_PUBLIC_URL", None)
sys.path.insert(0, str(REPO / "apps" / "console-web" / "server"))
sys.modules.setdefault("axf_console_plugins", types.ModuleType("axf_console_plugins")).__path__ = []
spec = importlib.util.spec_from_file_location("axf_console_plugins.mcp_client_gallery_test", HERE / "__init__.py", submodule_search_locations=[str(HERE)])
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)
G = sys.modules[f"{spec.name}.gallery"]
S = sys.modules[f"{spec.name}.share_links"]

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(mod.router, prefix="/p")
app.include_router(mod.device_router, prefix="/p/device")
c = TestClient(app)
ok = 0


def check(cond, msg):
    global ok
    if not cond:
        raise SystemExit(f"FAIL: {msg}")
    ok += 1
    print(f"  ✓ {msg}")


files = DATA / "files"
files.mkdir(parents=True, exist_ok=True)
PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 64
for n, body in {"beach.jpg": b"jpg-beach", "dog.png": PNG, "party.mp4": b"\0\0\0\x18ftypmp42" + b"v" * 4000, "secret.jpg": b"jpg-secret",
                "diary.mp4": b"\0\0\0\x18ftypmp42private", "notes.txt": b"not media", "logo.svg": b"<svg onload=alert(1)>"}.items():
    (files / n).write_bytes(body)

# ── the gallery ────────────────────────────────────────────────────────────────────────────────────────────────────
g = c.get("/p/gallery").json()
check(g["albums"] == [] and g["unsorted"]["count"] == 5 and g["unsorted"]["photos"] == 3 and g["unsorted"]["videos"] == 2, "photos and videos from Files land in Unsorted; text and svg never show")
check(c.get("/p/gallery", params={"kind": "video"}).json()["unsorted"]["count"] == 2, "the video gallery counts only videos")
check(c.get("/p/gallery", params={"kind": "nope"}).status_code == 400, "an unknown kind is refused")

hol = c.post("/p/gallery/albums", json={"name": "Holiday"}).json()["album"]
fam = c.post("/p/gallery/albums", json={"name": "Family"}).json()["album"]
check(c.post("/p/gallery/albums", json={"name": "holiday"}).status_code == 409 and c.post("/p/gallery/albums", json={"name": "  "}).status_code == 400, "album names are unique and never empty")
check(c.post("/p/gallery/albums", json={"name": "Open", "pin": "1234"}).status_code == 400, "only a private album has a PIN")
priv = c.post("/p/gallery/albums", json={"name": "Private", "private": True, "pin": "4321"}).json()["album"]
check(priv["private"] and priv["hasPin"], "a private album with a PIN")
check(c.post("/p/gallery/albums", json={"name": "Bad pin", "private": True, "pin": "12a"}).status_code == 400, "a PIN is digits")

check(c.post("/p/gallery/move", json={"names": ["beach.jpg", "party.mp4"], "album": hol["id"]}).json()["moved"] == 2, "move files into an album")
check(c.post("/p/gallery/move", json={"names": ["dog.png"], "album": fam["id"]}).status_code == 200, "move a file into another album")
check(c.post("/p/gallery/move", json={"names": ["secret.jpg", "diary.mp4"], "album": priv["id"]}).status_code == 200, "move files into a locked album (no PIN needed to put things in)")
check(c.post("/p/gallery/move", json={"names": ["notes.txt"], "album": hol["id"]}).status_code == 404, "only photos and videos go in albums")
check(c.post("/p/gallery/move", json={"names": ["../x.jpg"], "album": hol["id"]}).status_code == 400, "a path is never a file name")

items = c.get(f"/p/gallery/albums/{hol['id']}/items").json()["items"]
check(sorted(r["name"] for r in items) == ["beach.jpg", "party.mp4"] and {r["kind"] for r in items} == {"photo", "video"}, "an album lists its photos and videos")
check([r["name"] for r in c.get(f"/p/gallery/albums/{hol['id']}/items", params={"kind": "photo"}).json()["items"]] == ["beach.jpg"], "the photo gallery shows the album's photos only")

check(c.patch(f"/p/gallery/albums/{fam['id']}", json={"name": "Family & friends"}).json()["album"]["name"] == "Family & friends", "rename an album")
order = [priv["id"], fam["id"], hol["id"]]
check(c.post("/p/gallery/albums/order", json={"order": order}).json()["order"] == order and [a["id"] for a in c.get("/p/gallery").json()["albums"]] == order, "reorder the albums")
check(c.post("/p/gallery/albums/order", json={"order": order[:2]}).status_code == 400, "an order lists every album")

# ── private albums stay hidden ─────────────────────────────────────────────────────────────────────────────────────
g = c.get("/p/gallery").json()
p = next(a for a in g["albums"] if a["id"] == priv["id"])
check(p["locked"] and p["count"] is None and p["cover"] is None, "a locked album shows its name and a lock, never its files, count or cover")
check(g["unsorted"]["count"] == 0, "nothing of the private album leaks into Unsorted")
check(c.get(f"/p/gallery/albums/{priv['id']}/items").status_code == 403, "a locked album's files are refused without the PIN")
check(c.post("/p/gallery/move", json={"names": ["secret.jpg"], "album": ""}).status_code == 403, "files can't be moved out of a locked album without the PIN")
check(c.delete(f"/p/gallery/albums/{priv['id']}").status_code == 403 and c.patch(f"/p/gallery/albums/{priv['id']}", json={"private": False}).status_code == 403, "a locked album can't be deleted or unlocked for good without the PIN")
check(c.post(f"/p/gallery/albums/{priv['id']}/unlock", json={"pin": "0000"}).status_code == 403, "a wrong PIN is refused")
key = c.post(f"/p/gallery/albums/{priv['id']}/unlock", json={"pin": "4321"}).json()["key"]
H = {"x-gallery-unlock": key}
check(sorted(r["name"] for r in c.get(f"/p/gallery/albums/{priv['id']}/items", headers=H).json()["items"]) == ["diary.mp4", "secret.jpg"], "the right PIN opens it")
check(c.get(f"/p/gallery/albums/{priv['id']}/items", headers={"x-gallery-unlock": key[:-2] + "xx"}).status_code == 403, "a forged unlock key opens nothing")
check(c.post("/p/gallery/links", json={"kind": "album", "target": priv["id"]}).status_code == 403, "a private album can't be shared")
check(c.post("/p/gallery/links", json={"kind": "file", "target": "secret.jpg"}).status_code == 403, "a file in a private album can't be shared")
G._tries.clear()
for _ in range(G.PIN_TRIES):
    c.post(f"/p/gallery/albums/{priv['id']}/unlock", json={"pin": "9999"})
check(c.post(f"/p/gallery/albums/{priv['id']}/unlock", json={"pin": "4321"}).status_code == 429, "wrong PINs are throttled")
G._tries.clear()

# viewer tickets: the media route needs one, and a locked album's files need it unlocked
t = c.post("/p/gallery/ticket").json()["ticket"]
r = c.get("/p/device/g/media", params={"t": t, "name": "beach.jpg"})
check(r.status_code == 200 and r.content == b"jpg-beach" and r.headers["x-content-type-options"] == "nosniff", "a ticket shows a photo")
r = c.get("/p/device/g/media", params={"t": t, "name": "party.mp4"}, headers={"range": "bytes=0-9"})
check(r.status_code == 206 and len(r.content) == 10, "videos answer Range requests (they seek)")
check(c.get("/p/device/g/media", params={"t": t, "name": "secret.jpg"}).status_code == 404, "a ticket without the unlock shows nothing of a locked album")
check(c.get("/p/device/g/media", params={"t": c.post("/p/gallery/ticket", headers=H).json()["ticket"], "name": "secret.jpg"}).status_code == 200, "a ticket with the unlock shows it")
check(c.get("/p/device/g/media", params={"t": "x.y", "name": "beach.jpg"}).status_code == 404 and c.get("/p/device/g/media", params={"t": t, "name": "notes.txt"}).status_code == 404, "no ticket, no media; never a file that isn't a photo or video")
check(c.get("/p/device/g/media", params={"t": t, "name": "logo.svg"}).status_code == 404, "an svg is never served from the gallery")

# ── share links ────────────────────────────────────────────────────────────────────────────────────────────────────
album_link = c.post("/p/gallery/links", json={"kind": "album", "target": hol["id"], "label": "For Mum"}).json()["link"]
check(album_link["status"] == "on" and album_link["path"].startswith("/api/plugins/mcp-client/device/s/") and not album_link["hasPassword"], "an open link to an album")
tok = album_link["path"].rsplit("/", 1)[1]
r = c.get(f"/p/device/s/{tok}")
check(r.status_code == 200 and "Holiday" in r.text and "beach.jpg" in r.text and "party.mp4" in r.text, "an open link shows its album")
check("dog.png" not in r.text and "secret.jpg" not in r.text and "Family" not in r.text, "an open link shows nothing of other albums")
check(c.get(f"/p/device/s/{tok}/m", params={"name": "beach.jpg"}).content == b"jpg-beach", "an album link serves its photos")
check(all(c.get(f"/p/device/s/{tok}/m", params={"name": n}).status_code == 404 for n in ("dog.png", "secret.jpg", "notes.txt", "../files/dog.png")), "an album link serves nothing beyond its album")
check(c.get(f"/p/device/s/{tok}/m", params={"name": "party.mp4"}, headers={"range": "bytes=2-5"}).status_code == 206, "shared videos seek")
check(c.get("/p/device/s/not-a-token").status_code == 404, "an unknown link is a 404")

file_link = c.post("/p/gallery/links", json={"kind": "file", "target": "dog.png"}).json()["link"]
ftok = file_link["path"].rsplit("/", 1)[1]
r = c.get(f"/p/device/s/{ftok}")
check(r.status_code == 200 and "dog.png" in r.text and "beach.jpg" not in r.text, "a file link shows that one file")
check(c.get(f"/p/device/s/{ftok}/m", params={"name": "dog.png"}).status_code == 200 and c.get(f"/p/device/s/{ftok}/m", params={"name": "beach.jpg"}).status_code == 404, "a file link serves only its file")
check(c.post("/p/gallery/links", json={"kind": "file", "target": "notes.txt"}).status_code == 400, "only photos and videos are shared from the gallery")

pw_link = c.post("/p/gallery/links", json={"kind": "album", "target": fam["id"], "password": "hunter22"}).json()["link"]
ptok = pw_link["path"].rsplit("/", 1)[1]
check(pw_link["hasPassword"] and "hunter22" not in str(S._load()), "a password link keeps only a hash of the password")
pc = TestClient(app)
r = pc.get(f"/p/device/s/{ptok}")
check(r.status_code == 200 and 'type="password"' in r.text and "dog.png" not in r.text, "a password link asks for the password first, showing nothing")
check(pc.get(f"/p/device/s/{ptok}/m", params={"name": "dog.png"}).status_code == 404, "its media is refused before the password")
r = pc.post(f"/p/device/s/{ptok}", data={"password": "wrong-one"}, follow_redirects=False)
check(r.status_code == 403 and "That password isn" in r.text and "dog.png" not in r.text, "a wrong password is refused")
r = pc.post(f"/p/device/s/{ptok}", data={"password": "hunter22"}, follow_redirects=False)
check(r.status_code == 303 and "httponly" in r.headers["set-cookie"].lower(), "the right password sets a cookie for this link")
check("dog.png" in pc.get(f"/p/device/s/{ptok}").text and pc.get(f"/p/device/s/{ptok}/m", params={"name": "dog.png"}).status_code == 200, "then the album shows")
other = TestClient(app)
other.cookies.set(f"axf_share_{album_link['id']}", pc.cookies.get(f"axf_share_{pw_link['id']}"))
check(other.get(f"/p/device/s/{ptok}/m", params={"name": "dog.png"}).status_code == 404 and c.get(f"/p/device/s/{ptok}/m", params={"name": "dog.png"}).status_code == 404, "another browser (or another link's cookie) gets nothing")
G._tries.clear()
for _ in range(G.PIN_TRIES):
    TestClient(app).post(f"/p/device/s/{ptok}", data={"password": "nope-nope"})
check(TestClient(app).post(f"/p/device/s/{ptok}", data={"password": "hunter22"}).status_code == 429, "wrong passwords are throttled")
G._tries.clear()
check(c.post("/p/gallery/links", json={"kind": "album", "target": hol["id"], "password": "abc"}).status_code == 400, "a link password has at least 4 characters")

# turned off, expired, made private, gone
check(c.patch(f"/p/gallery/links/{album_link['id']}", json={"active": False}).json()["link"]["status"] == "off", "turn a link off")
check(c.get(f"/p/device/s/{tok}").status_code == 404 and c.get(f"/p/device/s/{tok}/m", params={"name": "beach.jpg"}).status_code == 404, "a turned-off link stops working, media included")
check(c.patch(f"/p/gallery/links/{album_link['id']}", json={"active": True}).json()["link"]["status"] == "on" and c.get(f"/p/device/s/{tok}").status_code == 200, "and works again when turned back on")
check(c.post("/p/gallery/links", json={"kind": "file", "target": "beach.jpg", "expires": "2020-01-01"}).status_code == 400, "an expiry in the past is refused")
soon = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600))
exp_link = c.post("/p/gallery/links", json={"kind": "file", "target": "beach.jpg", "expires": soon}).json()["link"]
etok = exp_link["path"].rsplit("/", 1)[1]
check(c.get(f"/p/device/s/{etok}").status_code == 200, "a link works until its expiry")
real = S._now
S._now = lambda: real() + 7200
try:
    check(c.get(f"/p/device/s/{etok}").status_code == 404 and c.get(f"/p/device/s/{etok}/m", params={"name": "beach.jpg"}).status_code == 404, "an expired link stops working")
    check(next(x for x in c.get("/p/gallery/links").json()["links"] if x["id"] == exp_link["id"])["status"] == "expired", "the link list says it expired")
finally:
    S._now = real
c.patch(f"/p/gallery/albums/{hol['id']}", json={"private": True})
check(c.get(f"/p/device/s/{tok}").status_code == 404 and c.get(f"/p/device/s/{etok}").status_code == 404, "an album turned private stops its links and its files' links")
check(next(x for x in c.get("/p/gallery/links").json()["links"] if x["id"] == album_link["id"])["status"] == "broken", "the link list says why")
c.patch(f"/p/gallery/albums/{hol['id']}", json={"private": False})
check(c.get(f"/p/device/s/{tok}").status_code == 200, "public again, the link works again")
links = c.get("/p/gallery/links").json()["links"]
check(len(links) == 4 and all(x["url"].endswith(x["path"]) for x in links), "every link he made is listed, with its address")
check(c.delete(f"/p/gallery/links/{file_link['id']}").json()["deleted"] == file_link["id"] and c.get(f"/p/device/s/{ftok}").status_code == 404, "delete a link")

# deleting an album keeps its files (back in Unsorted) and ends its links
d = c.delete(f"/p/gallery/albums/{hol['id']}").json()
check(d["unsorted"] == 2 and (files / "beach.jpg").exists() and c.get("/p/gallery").json()["unsorted"]["count"] == 2, "deleting an album keeps its files, back in Unsorted")
check(c.get(f"/p/device/s/{tok}").status_code == 404, "a deleted album's link stops working")
check("4321" not in str(G._load()), "the gallery document keeps no PIN in the clear")

print(f"ok: {ok} gallery checks")
