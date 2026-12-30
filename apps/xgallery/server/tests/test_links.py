"""Public album links (routes/links.py, linknames.py): `xgallery.amberxai.com/<link name>` opens one public album to
a signed-out visitor and nothing else. Every visitor call here is made from a fresh browser with no cookies; the real
app and routes run on the in-memory store (conftest.py)."""
from __future__ import annotations

import struct
import zlib

import pytest

from server.linknames import RESERVED, free_link, link_name, refusal


def png(red: int = 200) -> bytes:
    def chunk(tag: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))

    rows = b"".join(b"\x00" + bytes([red, 120, 40]) * 2 for _ in range(2))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def mp4() -> bytes:
    return struct.pack(">I", 24) + b"ftypisom" + struct.pack(">I", 512) + b"isomiso2" + struct.pack(">I", 1008) + b"mdat" + bytes(range(256)) * 4


def album(owner, title: str, private: bool = False) -> dict:
    r = owner.post("/api/albums", json={"title": title, "private": private})
    assert r.status_code == 201, r.text
    return r.json()


def upload(owner, data: bytes, album_id: str, name: str = "a.png", mime: str = "image/png") -> dict:
    r = owner.post("/api/media/upload", files={"file": (name, data, mime)}, data={"albumId": album_id, "caption": ""})
    assert r.status_code in (200, 201), r.text
    return r.json()["item"]


def set_private(owner, album_id: str, private: bool) -> None:
    r = owner.put(f"/api/albums/{album_id}/privacy", json={"private": private})
    assert r.status_code == 200, r.text


def answer(r) -> tuple:
    """Everything a visitor can tell apart in a response."""
    headers = {k.lower(): v for k, v in r.headers.items() if k.lower() not in ("date",)}
    return r.status_code, r.content, headers


@pytest.fixture()
def world(gallery):
    """A public album with a photo and a video, a second public album, a private one with a photo of its own."""
    owner = gallery.owner()
    trip = album(owner, "Summer Trip")
    other = album(owner, "Other Things")
    secret = album(owner, "Secret Stuff", private=True)
    photo = upload(owner, png(1), trip["id"])
    video = upload(owner, mp4(), trip["id"], "v.mp4", "video/mp4")
    elsewhere = upload(owner, png(2), other["id"], "b.png")
    hidden = upload(owner, png(3), secret["id"], "c.png")
    return {"owner": owner, "trip": trip, "other": other, "secret": secret, "photo": photo, "video": video,
            "elsewhere": elsewhere, "hidden": hidden}


# ── the link name ────────────────────────────────────────────────────────────────────────────────────────────────

def test_link_name_is_lower_case_with_dashes_for_spaces():
    assert link_name("Summer Trip") == "summer-trip"
    assert link_name("  Beach   Day 2026 ") == "beach-day-2026"
    assert link_name("Mom's Café & Bar!") == "moms-cafe-bar"
    assert link_name("snake_case--name") == "snake-case-name"
    assert link_name("!!!") == ""
    assert link_name("x" * 200) == "x" * 64


def test_a_new_album_takes_its_name_as_its_link(world):
    assert world["trip"]["link"] == "summer-trip"
    r = world["owner"].get(f"/api/albums/{world['trip']['id']}/link")
    assert r.status_code == 200 and r.json()["link"] == "summer-trip" and r.json()["live"] is True
    assert r.json()["url"].endswith("/summer-trip")


# ── a visitor opens a public album and sees that album only ──────────────────────────────────────────────────────

def test_a_public_link_opens_that_album_only(gallery, world):
    visitor = gallery.visitor()
    r = visitor.get("/api/link/summer-trip")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["title"] == "Summer Trip" and body["photoCount"] == 1 and body["videoCount"] == 1
    assert "no-store" in r.headers["cache-control"]
    items = visitor.get("/api/link/summer-trip/items").json()["items"]
    assert {i["id"] for i in items} == {world["photo"]["id"], world["video"]["id"]}
    text = r.text + visitor.get("/api/link/summer-trip/items").text
    for foreign in ("Other Things", "Secret Stuff", world["other"]["id"], world["secret"]["id"],
                    world["elsewhere"]["id"], world["hidden"]["id"], "/api/media/", "/api/albums/"):
        assert foreign not in text
    for owner_field in ("private", "filename", "favorite", "size", "hasPassword", "sortOrder", "id"):
        assert owner_field not in body
    # every address it hands out stays under this album's link
    for item in items:
        assert item["url"].startswith("/api/link/summer-trip/media/")
        f = visitor.get(item["url"])
        assert f.status_code == 200 and f.content and "no-store" in f.headers["cache-control"]
    assert visitor.get(f"/api/link/summer-trip/media/{world['photo']['id']}/thumb").status_code in (200, 404)
    assert "xg_session" not in visitor.cookies


def test_a_video_seeks_through_the_link(gallery, world):
    r = gallery.visitor().get(f"/api/link/summer-trip/media/{world['video']['id']}/file", headers={"Range": "bytes=0-9"})
    assert r.status_code == 206 and len(r.content) == 10 and r.headers["content-type"] == "video/mp4"


def test_no_other_album_no_feed_and_no_owner_screen_through_the_link(gallery, world):
    visitor = gallery.visitor()
    nothing = answer(visitor.get("/api/link/no-such-album"))
    # another album's photo, and a private album's photo, are not reachable through this album's link
    for mid in (world["elsewhere"]["id"], world["hidden"]["id"]):
        for part in ("file", "thumb"):
            assert answer(visitor.get(f"/api/link/summer-trip/media/{mid}/{part}"))[0] == 404
        assert answer(visitor.get(f"/api/link/summer-trip/media/{mid}/file"))[1] == nothing[1]
    # nothing past the album's own paths, and none of the app's own words, answer as an album
    for path in ("/api/link/summer-trip/albums", "/api/link/summer-trip/feed", "/api/link/summer-trip/../albums",
                 "/api/link/feed", "/api/link/albums", "/api/link/api", "/api/link/login", "/api/link/upload"):
        r = visitor.get(path)
        assert r.status_code == 404, path
    # owner screens refuse a signed-out visitor, even holding a link
    for call in (lambda: visitor.get(f"/api/albums/{world['trip']['id']}/link"),
                 lambda: visitor.put(f"/api/albums/{world['trip']['id']}/link", json={"link": "mine"}),
                 lambda: visitor.delete(f"/api/albums/{world['trip']['id']}/link"),
                 lambda: visitor.get("/api/links/check", params={"name": "x"}),
                 lambda: visitor.get(f"/api/albums/{world['trip']['id']}/privacy"),
                 lambda: visitor.get("/api/favorites")):
        assert call().status_code == 401
    assert world["owner"].get(f"/api/albums/{world['trip']['id']}/link").json()["link"] == "summer-trip"


# ── a private album answers exactly like a name nobody has ───────────────────────────────────────────────────────

def test_a_private_album_answers_exactly_like_a_name_that_does_not_exist(gallery, world):
    visitor = gallery.visitor()
    assert world["secret"]["link"] == "secret-stuff"
    pairs = [
        ("/api/link/secret-stuff", "/api/link/nobody-has-this"),
        ("/api/link/secret-stuff/items", "/api/link/nobody-has-this/items"),
        (f"/api/link/secret-stuff/media/{world['hidden']['id']}/file", f"/api/link/nobody-has-this/media/{world['hidden']['id']}/file"),
        (f"/api/link/secret-stuff/media/{world['hidden']['id']}/thumb", f"/api/link/nobody-has-this/media/{world['hidden']['id']}/thumb"),
        (f"/api/link/secret-stuff/media/{world['hidden']['id']}/file", "/api/link/nobody-has-this/media/m_nothing/file"),
    ]
    for private, missing in pairs:
        a, b = answer(visitor.get(private)), answer(visitor.get(missing))
        assert a[0] == 404 and a == b, (private, a, b)
    # with a bad cursor or kind too: the album is checked before anything else
    assert answer(visitor.get("/api/link/secret-stuff/items?cursor=zz&kind=bad")) == \
        answer(visitor.get("/api/link/nobody-has-this/items?cursor=zz&kind=bad"))
    # the web page itself is the same shell for both (main.py's catch-all), never a different status
    assert visitor.get("/secret-stuff").status_code == visitor.get("/nobody-has-this").status_code


# ── capitals, spaces, sharing a link, reserved words ─────────────────────────────────────────────────────────────

def test_capitals_do_not_matter_and_spaces_become_dashes(gallery, world):
    visitor = gallery.visitor()
    for typed in ("Summer-Trip", "SUMMER-TRIP", "Summer Trip", "summer%20trip", "SuMmEr TrIp"):
        r = visitor.get(f"/api/link/{typed}")
        assert r.status_code == 200 and r.json()["title"] == "Summer Trip", typed
    r = world["owner"].put(f"/api/albums/{world['other']['id']}/link", json={"link": "My  Other STUFF"})
    assert r.status_code == 200 and r.json()["link"] == "my-other-stuff"
    assert visitor.get("/api/link/MY-OTHER-STUFF").json()["title"] == "Other Things"
    assert visitor.get("/api/link/other-things").status_code == 404  # the old link stops when it is edited


def test_two_albums_cannot_share_one_link(gallery, world):
    owner = world["owner"]
    r = owner.put(f"/api/albums/{world['other']['id']}/link", json={"link": "Summer Trip"})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "link_taken"
    r = owner.put(f"/api/albums/{world['secret']['id']}/link", json={"link": "SUMMER-trip"})
    assert r.status_code == 409  # a private album cannot hold it either
    check = owner.get("/api/links/check", params={"name": "summer trip", "albumId": world["other"]["id"]}).json()
    assert check == {**check, "ok": False, "reason": "link_taken", "link": "summer-trip"}
    # the album that has it may save it again
    assert owner.put(f"/api/albums/{world['trip']['id']}/link", json={"link": "summer-trip"}).status_code == 200
    # a second album with the same name gets no link of its own until the owner picks one
    twin = album(owner, "Summer Trip")
    assert twin["link"] is None
    assert gallery.visitor().get("/api/link/summer-trip").json()["photoCount"] == 1
    assert refusal("summer-trip", ["summer-trip"]) == "taken" and free_link("Summer Trip", ["summer-trip"]) is None


@pytest.mark.parametrize("word", ["login", "upload", "albums", "api", "Login", "API", "assets", "logout", "m", "s",
                                  "media", "shared", "feed", "health", "settings", "admin", "favorites"])
def test_names_the_app_itself_uses_are_refused(gallery, world, word):
    owner = world["owner"]
    r = owner.put(f"/api/albums/{world['other']['id']}/link", json={"link": word})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "link_reserved", word
    assert owner.get("/api/links/check", params={"name": word}).json()["reason"] == "link_reserved"
    # an album named after one gets no link of its own
    assert album(owner, word.title())["link"] is None


def test_the_reserved_list_covers_every_first_path_word_of_the_web_app():
    from pathlib import Path

    views = Path(__file__).resolve().parents[2] / "src" / "views"
    for view in views.glob("*.view.tsx"):
        for line in view.read_text().splitlines():
            if line.startswith("export const path = '"):
                first = line.split("'")[1].strip("/").split("/")[0]
                if first:
                    assert first in RESERVED, (view.name, first)
    for word in ("api", "assets", "login", "upload", "albums"):
        assert word in RESERVED


def test_an_empty_link_is_refused(world):
    r = world["owner"].put(f"/api/albums/{world['other']['id']}/link", json={"link": "!!!"})
    assert r.status_code == 400 and r.json()["detail"]["code"] == "link_empty"


# ── making an album private stops its link at once, files too ────────────────────────────────────────────────────

def test_making_an_album_private_stops_its_link_at_once_for_its_files_too(gallery, world):
    visitor = gallery.visitor()
    photo_url = f"/api/link/summer-trip/media/{world['photo']['id']}/file"
    video_url = f"/api/link/summer-trip/media/{world['video']['id']}/file"
    nothing = answer(visitor.get("/api/link/nobody-has-this"))
    nothing_file = answer(visitor.get("/api/link/nobody-has-this/media/m_nothing/file"))
    assert visitor.get("/api/link/summer-trip").status_code == 200
    for url in (photo_url, video_url):
        r = visitor.get(url)
        assert r.status_code == 200 and "no-store" in r.headers["cache-control"]
    set_private(world["owner"], world["trip"]["id"], True)
    assert answer(visitor.get("/api/link/summer-trip")) == nothing
    assert answer(visitor.get("/api/link/summer-trip/items"))[0] == 404
    for url in (photo_url, video_url):
        assert answer(visitor.get(url)) == nothing_file
        assert answer(visitor.get(url, headers={"Range": "bytes=0-3"})) == nothing_file
    # and back again
    set_private(world["owner"], world["trip"]["id"], False)
    assert visitor.get(photo_url).status_code == 200


def test_deleting_or_clearing_a_link_stops_it(gallery, world):
    visitor = gallery.visitor()
    assert world["owner"].delete(f"/api/albums/{world['other']['id']}/link").json()["link"] is None
    assert visitor.get("/api/link/other-things").status_code == 404
    assert world["owner"].delete(f"/api/albums/{world['trip']['id']}").status_code == 204
    assert visitor.get("/api/link/summer-trip").status_code == 404


# ── the public album called AmberX ───────────────────────────────────────────────────────────────────────────────

def test_the_public_album_amberx_is_there_and_never_twice(gallery):
    from server.routes import links

    visitor = gallery.visitor()
    r = visitor.get("/api/link/AmberX")
    assert r.status_code == 200 and r.json()["title"] == "AmberX" and r.json()["link"] == "amberx"
    links.ensure_amberx()
    links.ensure_amberx()
    named = [a for a in gallery.store.table("xg_albums").list() if a.get("title") == "AmberX"]
    assert len(named) == 1 and named[0]["private"] is False and named[0]["link"] == "amberx"
    owner = gallery.owner()
    listed = owner.get("/api/albums").json()["items"]
    assert [a["title"] for a in listed].count("AmberX") == 1
    # the owner's own "AmberX" album is taken as that album, not doubled
    assert album(owner, "amberx")["link"] is None


def test_amberx_is_made_at_start(gallery):
    from fastapi.testclient import TestClient

    with TestClient(gallery.app):
        pass
    rows = gallery.store.table("xg_albums").list()
    assert [a["link"] for a in rows if a.get("link")] == ["amberx"]


def test_an_existing_amberx_album_is_kept_as_the_owner_set_it(gallery):
    from server.routes import links

    owner = gallery.owner()
    mine = album(owner, "AmberX", private=True)
    assert mine["link"] == "amberx"
    links.ensure_amberx()
    rows = gallery.store.table("xg_albums").list()
    assert len(rows) == 1 and rows[0]["private"] is True
    assert answer(gallery.visitor().get("/api/link/amberx")) == answer(gallery.visitor().get("/api/link/nobody-has-this"))
