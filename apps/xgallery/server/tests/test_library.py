"""Tests for the gallery's library management (routes/library.py) and the album, share and video routes it works with:
upload into a chosen album one file at a time (and the same file sent again after a failure), move / copy / remove /
delete of several items at once, create / rename / reorder / cover / public-private of albums, favorites, share links
and video range requests. Each is run signed in and as a signed-out visitor, who gets nothing private and can change
nothing. The real app and routes run on the in-memory store (conftest.py)."""
from __future__ import annotations

import struct
import zlib

import pytest

from server import store


def png(red: int = 200) -> bytes:
    def chunk(tag: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))

    rows = b"".join(b"\x00" + bytes([red, 120, 40]) * 2 for _ in range(2))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def mp4() -> bytes:
    return struct.pack(">I", 24) + b"ftypisom" + struct.pack(">I", 512) + b"isomiso2" + struct.pack(">I", 1008) + b"mdat" + bytes(range(256)) * 4


def code(r) -> str:
    body = r.json()
    for holder in (body.get("detail"), body.get("error"), body):
        if isinstance(holder, dict) and isinstance(holder.get("code"), str):
            return holder["code"]
    return body.get("error") if isinstance(body.get("error"), str) else ""


def own_blobs(gallery) -> tuple[list[str], list[str]]:
    """The files under media/ and the files the items left point to (the original, and its thumbnail when one was made)."""
    stored = sorted(b["path"] for b in gallery.store.blobs.list("media/"))
    named = sorted(p for row in gallery.store.table("xg_media").list() for p in (row.get("blob"), row.get("thumb")) if p)
    return stored, named


def send(client, data: bytes, name: str = "a.png", album: str | None = None, mime: str = "image/png", caption: str = ""):
    form = {"caption": caption}
    if album:
        form["albumId"] = album
    return client.post("/api/media/upload", files={"file": (name, data, mime)}, data=form)


def album(client, title: str, private: bool = False) -> dict:
    r = client.post("/api/albums", json={"title": title, "private": private})
    assert r.status_code == 201, r.text
    return r.json()


def item_ids(client, album_id: str, **params) -> list[str]:
    r = client.get(f"/api/albums/{album_id}/items", params=params)
    assert r.status_code == 200, r.text
    return [i["id"] for i in r.json()["items"]]


def snapshot(gallery) -> dict:
    return {name: dict(t._rows) for name, t in gallery.store.tables.items()} | {"_blobs": dict(gallery.store.blobs._blobs)}


# ── a signed-out visitor can change nothing ──────────────────────────────────────────────────────────────────────────

def test_a_visitor_is_refused_every_management_route_and_nothing_is_written(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    a = album(owner, "Mine")
    item = send(owner, png(), album=a["id"]).json()["item"]
    before = snapshot(gallery)
    calls = [
        lambda: send(visitor, png(9), album=a["id"]),
        lambda: visitor.post("/api/media/bulk", json={"action": "delete", "mediaIds": [item["id"]], "confirm": True}),
        lambda: visitor.post("/api/media/bulk", json={"action": "remove", "mediaIds": [item["id"]], "fromAlbumId": a["id"]}),
        lambda: visitor.put("/api/albums/order", json={"albumIds": [a["id"]]}),
        lambda: visitor.get("/api/favorites"),
        lambda: visitor.put(f"/api/favorites/media/{item['id']}"),
        lambda: visitor.delete(f"/api/favorites/album/{a['id']}"),
        lambda: visitor.post("/api/albums", json={"title": "Theirs"}),
        lambda: visitor.patch(f"/api/albums/{a['id']}", json={"title": "Renamed"}),
        lambda: visitor.patch(f"/api/albums/{a['id']}", json={"cover": item["id"]}),
        lambda: visitor.put(f"/api/albums/{a['id']}/privacy", json={"private": True}),
        lambda: visitor.post(f"/api/albums/{a['id']}/privacy/shares", json={}),
    ]
    for call in calls:
        r = call()
        assert r.status_code == 401, r.text
    assert snapshot(gallery) == before


# ── upload into a chosen album ───────────────────────────────────────────────────────────────────────────────────────

def test_upload_one_file_into_a_chosen_album(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    trip = album(owner, "Trip")
    other = album(owner, "Other")
    r = send(owner, png(), "beach.png", album=trip["id"], caption="Beach")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["$axf"] == "xg-upload@1" and body["duplicate"] is False and body["addedToAlbum"] is True
    item = body["item"]
    assert item["kind"] == "photo" and item["caption"] == "Beach" and item["private"] is False
    assert item_ids(owner, trip["id"]) == [item["id"]]
    assert item_ids(owner, other["id"]) == []
    # a second file lands after the first
    second = send(owner, png(10), "b.png", album=trip["id"]).json()["item"]
    assert item_ids(owner, trip["id"]) == [item["id"], second["id"]]
    # a public album's items are open to a visitor
    assert item_ids(visitor, trip["id"]) == [item["id"], second["id"]]
    assert visitor.get(item["url"]).status_code == 200


def test_upload_takes_one_file_per_request_and_a_real_album(gallery):
    owner = gallery.owner()
    a = album(owner, "A")
    r = owner.post("/api/media/upload", files=[("file", ("1.png", png(), "image/png")), ("file", ("2.png", png(1), "image/png"))],
                   data={"albumId": a["id"]})
    assert r.status_code == 400 and code(r) == "one_file"
    r = send(owner, png(), album="a_missing")
    assert r.status_code == 404
    r = send(owner, b"not a picture", "x.txt", mime="text/plain")
    assert r.status_code == 415
    assert gallery.store.count("xg_media") == 0 and gallery.store.blobs.list() == []


def test_the_same_file_sent_again_makes_no_second_copy(gallery):
    owner = gallery.owner()
    a = album(owner, "A")
    b = album(owner, "B")
    first = send(owner, png(), album=a["id"])
    assert first.status_code == 201
    again = send(owner, png(), "renamed-on-the-phone.png", album=a["id"])
    assert again.status_code == 200, again.text
    assert again.json()["duplicate"] is True and again.json()["addedToAlbum"] is False
    assert again.json()["item"]["id"] == first.json()["item"]["id"]
    assert gallery.store.count("xg_media") == 1 and gallery.store.count("xg_album_items") == 1
    # the same file into another album: the one item joins it, still one copy of the bytes
    into_b = send(owner, png(), album=b["id"])
    assert into_b.status_code == 200 and into_b.json()["addedToAlbum"] is True
    assert gallery.store.count("xg_media") == 1
    stored, named = own_blobs(gallery)
    assert stored == named and sum(p.endswith("/original.png") for p in stored) == 1, stored
    assert item_ids(owner, b["id"]) == [first.json()["item"]["id"]]


def test_a_failed_upload_is_sent_again_and_finishes_without_a_copy(gallery, monkeypatch):
    owner = gallery.owner()
    a = album(owner, "A")
    media = gallery.store.table("xg_media")
    real_put = media.put
    failures = {"left": 1}

    def flaky_put(row_id, data, etag=None):
        if failures["left"]:
            failures["left"] -= 1
            raise store.StoreError("unreachable", "data store unreachable: ConnectError", 503)
        return real_put(row_id, data, etag)

    monkeypatch.setattr(media, "put", flaky_put)
    r = send(owner, mp4(), "clip.mp4", album=a["id"], mime="video/mp4")
    assert r.status_code == 503  # the bytes went in, the row did not: no item yet
    assert gallery.store.count("xg_media") == 0 and item_ids(owner, a["id"]) == []
    r = send(owner, mp4(), "clip.mp4", album=a["id"], mime="video/mp4")
    assert r.status_code == 201, r.text  # sent again: finished, not a duplicate of a broken item
    assert gallery.store.count("xg_media") == 1 and len(gallery.store.blobs.list("media/")) == 1
    assert item_ids(owner, a["id"]) == [r.json()["item"]["id"]]
    # an item whose bytes went missing is repaired by sending the file again
    gallery.store.blobs.delete(gallery.store.table("xg_media").list()[0]["blob"])
    r = send(owner, mp4(), "clip.mp4", album=a["id"], mime="video/mp4")
    assert r.status_code == 201 and r.json()["duplicate"] is False
    assert owner.get(r.json()["item"]["url"]).content == mp4()
    assert gallery.store.count("xg_media") == 1 and gallery.store.count("xg_album_items") == 1


# ── several items at once ────────────────────────────────────────────────────────────────────────────────────────────

def _three(owner, into: str) -> list[str]:
    return [send(owner, png(n), f"{n}.png", album=into).json()["item"]["id"] for n in (1, 2, 3)]


def test_move_several_items_to_another_album(gallery):
    owner = gallery.owner()
    a, b = album(owner, "A"), album(owner, "B")
    ids = _three(owner, a["id"])
    owner.patch(f"/api/albums/{a['id']}", json={"cover": ids[0]})
    r = owner.post("/api/media/bulk", json={"action": "move", "mediaIds": ids[:2] + ["nope"], "fromAlbumId": a["id"], "toAlbumId": b["id"]})
    assert r.status_code == 200, r.text
    assert r.json()["done"] == ids[:2] and r.json()["skipped"] == [{"id": "nope", "reason": "missing"}]
    assert item_ids(owner, a["id"]) == [ids[2]]
    assert item_ids(owner, b["id"]) == ids[:2]
    assert owner.get(f"/api/albums/{a['id']}").json()["coverMediaId"] is None  # the cover left with the move
    r = owner.post("/api/media/bulk", json={"action": "move", "mediaIds": ids, "fromAlbumId": b["id"], "toAlbumId": b["id"]})
    assert r.status_code == 400 and code(r) == "same_album"
    r = owner.post("/api/media/bulk", json={"action": "move", "mediaIds": [ids[2]], "fromAlbumId": b["id"], "toAlbumId": a["id"]})
    assert r.json()["done"] == [] and r.json()["skipped"] == [{"id": ids[2], "reason": "not_in_album"}]


def test_copy_several_items_keeps_them_where_they_were(gallery):
    owner = gallery.owner()
    a, b = album(owner, "A"), album(owner, "B")
    ids = _three(owner, a["id"])
    r = owner.post("/api/media/bulk", json={"action": "copy", "mediaIds": ids, "toAlbumId": b["id"]})
    assert r.status_code == 200 and r.json()["done"] == ids
    assert item_ids(owner, a["id"]) == ids and item_ids(owner, b["id"]) == ids
    assert gallery.store.count("xg_media") == 3  # the same items in two albums, not copies of the bytes
    r = owner.post("/api/media/bulk", json={"action": "copy", "mediaIds": ids[:1], "toAlbumId": b["id"]})
    assert r.json()["skipped"] == [{"id": ids[0], "reason": "already_in_album"}]


def test_remove_several_items_from_an_album_keeps_them_in_the_library(gallery):
    owner = gallery.owner()
    a = album(owner, "A")
    ids = _three(owner, a["id"])
    r = owner.post("/api/media/bulk", json={"action": "remove", "mediaIds": ids[:2], "fromAlbumId": a["id"]})
    assert r.status_code == 200 and r.json()["done"] == ids[:2]
    assert item_ids(owner, a["id"]) == [ids[2]]
    assert gallery.store.count("xg_media") == 3
    assert owner.post("/api/media/bulk", json={"action": "remove", "mediaIds": ids}).status_code == 400  # which album?


def test_delete_several_items_needs_confirm_and_leaves_nothing(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    a, b = album(owner, "A"), album(owner, "B")
    ids = _three(owner, a["id"])
    owner.post("/api/media/bulk", json={"action": "copy", "mediaIds": ids[:1], "toAlbumId": b["id"]})
    owner.patch(f"/api/albums/{b['id']}", json={"cover": ids[0]})
    owner.put(f"/api/favorites/media/{ids[0]}")
    r = owner.post("/api/media/bulk", json={"action": "delete", "mediaIds": ids[:2]})
    assert r.status_code == 400 and code(r) == "confirm_required"
    assert gallery.store.count("xg_media") == 3
    r = owner.post("/api/media/bulk", json={"action": "delete", "mediaIds": ids[:2], "confirm": True})
    assert r.status_code == 200 and r.json()["done"] == ids[:2]
    assert gallery.store.count("xg_media") == 1
    stored, named = own_blobs(gallery)
    assert stored == named and sum(p.endswith("/original.png") for p in stored) == 1, stored
    assert item_ids(owner, a["id"]) == [ids[2]] and item_ids(owner, b["id"]) == []
    assert owner.get(f"/api/albums/{b['id']}").json()["coverMediaId"] is None
    assert owner.get("/api/favorites").json()["items"] == []
    for mid in ids[:2]:
        assert owner.get(f"/api/media/{mid}").status_code == 404
        assert visitor.get(f"/api/media/{mid}/file").status_code == 404


def test_bulk_checks_its_input(gallery):
    owner = gallery.owner()
    a = album(owner, "A")
    for body in ({"action": "burn", "mediaIds": ["x1"]}, {"action": "copy", "mediaIds": []},
                 {"action": "copy", "mediaIds": ["../x"], "toAlbumId": a["id"]}, {"action": "copy", "mediaIds": ["x1"]}, []):
        assert owner.post("/api/media/bulk", json=body).status_code == 400, body
    assert owner.post("/api/media/bulk", json={"action": "copy", "mediaIds": ["x1"], "toAlbumId": "a_gone"}).status_code == 404


# ── albums: create, rename, reorder, cover, public or private ────────────────────────────────────────────────────────

def test_create_rename_and_pick_a_cover(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    a = album(owner, "Summer")
    assert a["title"] == "Summer" and a["private"] is False
    r = owner.patch(f"/api/albums/{a['id']}", json={"title": "Summer 2026"})
    assert r.status_code == 200 and r.json()["title"] == "Summer 2026"
    assert owner.patch(f"/api/albums/{a['id']}", json={"title": "  "}).status_code == 400
    ids = _three(owner, a["id"])
    r = owner.patch(f"/api/albums/{a['id']}", json={"cover": ids[2]})
    assert r.status_code == 200 and r.json()["coverMediaId"] == ids[2] and r.json()["cover"]["id"] == ids[2]
    seen = visitor.get(f"/api/albums/{a['id']}").json()
    assert seen["title"] == "Summer 2026" and seen["cover"]["id"] == ids[2]
    assert "private" not in seen and "favorite" not in seen  # owner-only fields stay with the owner
    other = send(owner, png(77), "o.png").json()["item"]
    assert owner.patch(f"/api/albums/{a['id']}", json={"cover": other["id"]}).status_code == 409  # not in the album


def test_reorder_albums(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    first, second, third = album(owner, "1"), album(owner, "2"), album(owner, "3")
    newest = [a["id"] for a in owner.get("/api/albums").json()["items"]]
    assert newest == [third["id"], second["id"], first["id"]]
    want = [second["id"], first["id"], third["id"]]
    assert owner.put("/api/albums/order", json={"albumIds": want}).status_code == 204
    assert [a["id"] for a in owner.get("/api/albums", params={"sort": "manual"}).json()["items"]] == want
    assert [a["id"] for a in visitor.get("/api/albums", params={"sort": "manual"}).json()["items"]] == want
    # paged in the same order
    page = owner.get("/api/albums", params={"sort": "manual", "limit": 2}).json()
    assert [a["id"] for a in page["items"]] == want[:2] and page["next"]
    rest = owner.get("/api/albums", params={"sort": "manual", "limit": 2, "cursor": page["next"]}).json()
    assert [a["id"] for a in rest["items"]] == want[2:] and rest["next"] == ""
    # a new album shows first until the next reorder
    fourth = album(owner, "4")
    assert [a["id"] for a in owner.get("/api/albums", params={"sort": "manual"}).json()["items"]] == [fourth["id"]] + want
    # the order must name every album once
    r = owner.put("/api/albums/order", json={"albumIds": want})
    assert r.status_code == 409 and r.json()["detail"]["missing"] == [fourth["id"]]
    assert owner.put("/api/albums/order", json={"albumIds": want + [fourth["id"], want[0]]}).status_code == 409
    assert owner.get("/api/albums", params={"sort": "sideways"}).status_code == 400


def test_switch_an_album_between_public_and_private(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    a = album(owner, "Family")
    photo = send(owner, png(), album=a["id"]).json()["item"]
    assert a["id"] in [x["id"] for x in visitor.get("/api/albums").json()["items"]]
    r = owner.put(f"/api/albums/{a['id']}/privacy", json={"private": True})
    assert r.status_code == 200, r.text
    assert owner.get(f"/api/albums/{a['id']}").json()["private"] is True
    # private: a visitor sees no trace of it or its photo, in any list
    assert a["id"] not in [x["id"] for x in visitor.get("/api/albums").json()["items"]]
    assert a["id"] not in [x["id"] for x in visitor.get("/api/albums", params={"sort": "manual"}).json()["items"]]
    assert visitor.get(f"/api/albums/{a['id']}").status_code == 404
    assert visitor.get(f"/api/albums/{a['id']}/items").status_code == 404
    assert visitor.get(f"/api/media/{photo['id']}").status_code == 404
    assert visitor.get(photo["url"]).status_code == 404
    assert photo["id"] not in [m["id"] for m in visitor.get("/api/media").json()["items"]]
    assert owner.get(photo["url"]).status_code == 200
    # an upload into a private album is private from the first byte
    late = send(owner, png(5), album=a["id"]).json()["item"]
    assert late["private"] is True and visitor.get(late["url"]).status_code == 404
    # back to public
    assert owner.put(f"/api/albums/{a['id']}/privacy", json={"private": False}).status_code == 200
    assert visitor.get(f"/api/albums/{a['id']}").status_code == 200
    assert visitor.get(photo["url"]).status_code == 200
    assert owner.put(f"/api/albums/{a['id']}/privacy", json={"private": "yes"}).status_code == 400


# ── favorites ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_mark_unmark_and_list_favorites(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    a = album(owner, "A", private=True)
    p1 = send(owner, png(1), album=a["id"]).json()["item"]
    p2 = send(owner, png(2)).json()["item"]
    r = owner.put(f"/api/favorites/media/{p1['id']}")
    assert r.status_code == 200 and r.json()["favorite"] is True and r.json()["favoritedAt"]
    assert owner.put(f"/api/favorites/media/{p1['id']}").json()["favoritedAt"] == r.json()["favoritedAt"]  # marking twice is once
    assert owner.put(f"/api/favorites/album/{a['id']}").status_code == 200
    assert owner.put(f"/api/favorites/media/{p2['id']}").status_code == 200
    favs = owner.get("/api/favorites").json()["items"]
    assert {(f["kind"], f["id"]) for f in favs} == {("media", p1["id"]), ("media", p2["id"]), ("album", a["id"])}
    assert [f["id"] for f in owner.get("/api/favorites", params={"kind": "album"}).json()["items"]] == [a["id"]]
    assert owner.get(f"/api/media/{p1['id']}").json()["favorite"] is True
    assert owner.get(f"/api/albums/{a['id']}").json()["favorite"] is True
    assert item_ids(owner, a["id"]) == [p1["id"]]
    r = owner.delete(f"/api/favorites/media/{p1['id']}")
    assert r.status_code == 200 and r.json()["favorite"] is False
    assert {f["id"] for f in owner.get("/api/favorites").json()["items"]} == {p2["id"], a["id"]}
    assert owner.put("/api/favorites/media/nope").status_code == 404
    assert owner.put(f"/api/favorites/post/{p2['id']}").status_code == 404
    assert owner.get("/api/favorites", params={"kind": "post"}).status_code == 400
    # a visitor: no list, no flag on what they can see
    assert visitor.get("/api/favorites").status_code == 401
    assert "favorite" not in visitor.get(f"/api/media/{p2['id']}").json()


# ── share links ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_make_and_remove_share_links(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    a = album(owner, "Private", private=True)
    photo = send(owner, png(), album=a["id"]).json()["item"]
    r = owner.post(f"/api/albums/{a['id']}/privacy/shares", json={"label": "Grandma"})
    assert r.status_code == 201, r.text
    link = r.json()
    assert link["label"] == "Grandma" and link["token"] and link["url"].endswith(f"/s/{link['token']}")
    token = link["token"]
    # without the link: nothing; with it: this album and its photo
    assert visitor.get(f"/api/albums/{a['id']}/items").status_code == 404
    assert item_ids(visitor, a["id"], share=token) == [photo["id"]]
    assert visitor.get(photo["url"], params={"share": token}).status_code == 200
    assert visitor.get(f"/api/shared/{token}").status_code == 200
    # a visitor cannot make or remove links
    assert visitor.post(f"/api/albums/{a['id']}/privacy/shares", json={}).status_code == 401
    assert visitor.delete(f"/api/albums/{a['id']}/privacy/shares/{link['id']}").status_code == 401
    # removed: dead at once
    assert owner.delete(f"/api/albums/{a['id']}/privacy/shares/{link['id']}").status_code == 204
    assert visitor.get(f"/api/shared/{token}").status_code == 404
    assert visitor.get(f"/api/albums/{a['id']}/items", params={"share": token}).status_code == 404
    assert visitor.get(photo["url"], params={"share": token}).status_code == 404


# ── video playback: range requests ───────────────────────────────────────────────────────────────────────────────

def test_video_range_requests(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    public, private = album(owner, "Open"), album(owner, "Closed", private=True)
    data = mp4()
    clip = send(owner, data, "clip.mp4", album=public["id"], mime="video/mp4").json()["item"]
    assert clip["kind"] == "video"
    whole = visitor.get(clip["url"])
    assert whole.status_code == 200 and whole.content == data
    assert whole.headers["accept-ranges"] == "bytes" and whole.headers["content-type"] == "video/mp4"
    part = visitor.get(clip["url"], headers={"Range": "bytes=100-199"})
    assert part.status_code == 206 and part.content == data[100:200]
    assert part.headers["content-range"] == f"bytes 100-199/{len(data)}"
    assert part.headers["content-type"] == "video/mp4"
    tail = visitor.get(clip["url"], headers={"Range": "bytes=-24"})
    assert tail.status_code == 206 and tail.content == data[-24:]
    open_end = visitor.get(clip["url"], headers={"Range": f"bytes={len(data) - 10}-"})
    assert open_end.status_code == 206 and open_end.content == data[-10:]
    assert visitor.get(clip["url"], headers={"Range": f"bytes={len(data)}-"}).status_code == 416
    # a private video: the owner seeks, a visitor gets nothing, not even a range
    secret = send(owner, data[:-1] + b"\x01", "secret.mp4", album=private["id"], mime="video/mp4").json()["item"]
    r = owner.get(secret["url"], headers={"Range": "bytes=0-9"})
    assert r.status_code == 206 and r.headers["cache-control"] == "private, no-store"
    assert visitor.get(secret["url"], headers={"Range": "bytes=0-9"}).status_code == 404
    assert visitor.get(secret["url"]).status_code == 404


@pytest.mark.parametrize("path", ["/api/favorites/media/..%2Fx", "/api/favorites/album/%00"])
def test_odd_favorite_ids_are_not_found(gallery, path):
    assert gallery.owner().put(path).status_code == 404
