"""End to end over the X Gallery API (xgallery@1): the whole app, the real routes and cookies, on the in-memory
store from conftest.py. No axf-data, no network, no files.

The journey is the product in one pass: the owner signs in, uploads a photo and a video, puts both in an album and
posts; the album goes private behind a link and a password; a visitor likes and comments; the owner hides a comment.
The smaller tests after it pin the rules a mistake would break quietly: only the owner writes, a private album
never leaks, and the limits hold.

Run: `cd apps/xgallery/server && python -m pytest tests/test_e2e.py -q`
"""
from __future__ import annotations

import struct
import zlib

import pytest

ALBUM_PASSWORD = "open sesame"


def png(red: int = 200) -> bytes:
    """A real 2x2 PNG (what the upload route sniffs, and Pillow can thumbnail when it is installed)."""
    def chunk(tag: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))

    rows = b"".join(b"\x00" + bytes([red, 120, 40]) * 2 for _ in range(2))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def mp4() -> bytes:
    """The start of an MP4 (an `ftyp isom` box) and some body: enough for the sniffer and for range requests."""
    return struct.pack(">I", 24) + b"ftypisom" + struct.pack(">I", 512) + b"isomiso2" + struct.pack(">I", 1008) + b"mdat" + bytes(range(256)) * 4


def upload(client, name: str, data: bytes, mime: str, caption: str = "") -> dict:
    r = client.post("/api/media", files={"file": (name, data, mime)}, data={"caption": caption})
    assert r.status_code == 201, r.text
    items = r.json()["items"]
    assert len(items) == 1
    return items[0]


def ids(response) -> list[str]:
    assert response.status_code == 200, response.text
    return [i["id"] for i in response.json()["items"]]


def error_code(response) -> str:
    """The error code of an answer, wherever the route put it (`detail.code`, `error.code`, `code`, `error`)."""
    body = response.json()
    for holder in (body.get("detail"), body.get("error"), body):
        if isinstance(holder, dict) and isinstance(holder.get("code"), str):
            return holder["code"]
    return body.get("error") if isinstance(body.get("error"), str) else ""


# ── the journey ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_owner_posts_shares_privately_and_visitors_react(gallery):
    visitor = gallery.visitor()

    # 1. login: nobody is the owner until the password is given; the session is an HttpOnly cookie
    assert visitor.get("/api/auth/me").json() == {"owner": False}
    owner = gallery.visitor()
    r = owner.post("/api/auth/login", json={"password": "not the password"})
    assert r.status_code == 401 and error_code(r) == "bad_password"
    assert owner.get("/api/auth/me").json() == {"owner": False}
    r = owner.post("/api/auth/login", json={"password": gallery.password})
    assert r.status_code == 200 and r.json() == {"owner": True}
    cookie = r.headers["set-cookie"].lower()
    assert "xg_session=" in cookie and "httponly" in cookie and "samesite=lax" in cookie
    assert owner.get("/api/auth/me").json() == {"owner": True}

    # 2. upload a photo and a video (and one more photo that stays out of every album)
    photo = upload(owner, "beach.png", png(), "image/png", "Beach")
    video = upload(owner, "waves.mp4", mp4(), "video/mp4", "Waves")
    loose = upload(owner, "sky.png", png(90), "image/png", "Sky")
    assert (photo["kind"], photo["contentType"], photo["caption"]) == ("photo", "image/png", "Beach")
    assert (video["kind"], video["contentType"]) == ("video", "video/mp4")
    # the type comes from the bytes, never from the name or the declared type
    r = owner.post("/api/media", files={"file": ("photo.png", b"<script>alert(1)</script>", "image/png")})
    assert r.status_code == 415 and error_code(r) == "unsupported_type"
    # the bytes come back as they went in, and a video seeks by range
    r = visitor.get(photo["url"])
    assert r.status_code == 200 and r.content == png() and r.headers["content-type"] == "image/png"
    r = visitor.get(video["url"], headers={"range": "bytes=24-31"})
    assert r.status_code == 206 and r.content == mp4()[24:32] and r.headers["content-range"] == f"bytes 24-31/{len(mp4())}"
    assert set(ids(visitor.get("/api/media"))) == {photo["id"], video["id"], loose["id"]}
    assert ids(visitor.get("/api/media", params={"kind": "video"})) == [video["id"]]

    # 3. an album that holds both
    r = owner.post("/api/albums", json={"title": "Summer trip", "description": "Two weeks by the sea"})
    assert r.status_code == 201, r.text
    album = r.json()
    assert album["title"] == "Summer trip" and album["private"] is False
    r = owner.post(f"/api/albums/{album['id']}/items", json={"mediaIds": [photo["id"], video["id"], "nosuchmedia"]})
    assert r.status_code == 200, r.text
    assert (r.json()["added"], r.json()["missing"]) == ([photo["id"], video["id"]], ["nosuchmedia"])
    seen = visitor.get(f"/api/albums/{album['id']}").json()
    assert (seen["photoCount"], seen["videoCount"]) == (1, 1)
    assert "private" not in seen  # a visitor is never told which albums are private
    assert ids(visitor.get("/api/albums")) == [album["id"]]

    # 4. kind filters: photos only, videos only, all (album order)
    items = f"/api/albums/{album['id']}/items"
    assert ids(visitor.get(items)) == [photo["id"], video["id"]]
    assert ids(visitor.get(items, params={"kind": "all"})) == [photo["id"], video["id"]]
    assert ids(visitor.get(items, params={"kind": "photo"})) == [photo["id"]]
    assert ids(visitor.get(items, params={"kind": "video"})) == [video["id"]]
    assert visitor.get(items, params={"kind": "gif"}).status_code == 400

    # 5. two posts: one from the album, one with the loose photo
    r = owner.post("/api/posts", json={"mediaIds": [photo["id"], video["id"]]})
    assert r.status_code == 201, r.text
    album_post = r.json()
    r = owner.post("/api/posts", json={"text": "Back home.", "mediaIds": [loose["id"]]})
    assert r.status_code == 201, r.text
    post = r.json()
    feed = visitor.get("/api/feed").json()["items"]
    assert [p["id"] for p in feed] == [post["id"], album_post["id"]]  # newest first
    assert [m["id"] for m in feed[1]["media"]] == [photo["id"], video["id"]]
    assert feed[0]["text"] == "Back home." and feed[0]["likes"] == {"count": 0, "mine": False} and feed[0]["commentCount"] == 0

    # 6. make the album private: it gets a link at once; then a password
    r = owner.put(f"/api/albums/{album['id']}/privacy", json={"private": True})
    assert r.status_code == 200, r.text
    privacy = r.json()
    assert privacy["private"] is True and privacy["hasPassword"] is False and privacy["hiddenPosts"] == 1
    assert len(privacy["shares"]) == 1
    token = privacy["shares"][0]["token"]
    assert privacy["shares"][0]["url"].endswith(f"/s/{token}")
    # without a password the link alone opens it
    assert visitor.get(f"/api/shared/{token}").json()["state"] == "open"
    assert ids(visitor.get(items, params={"share": token})) == [photo["id"], video["id"]]
    r = owner.put(f"/api/albums/{album['id']}/privacy", json={"password": ALBUM_PASSWORD})
    assert r.status_code == 200 and r.json()["hasPassword"] is True
    assert ALBUM_PASSWORD not in r.text
    stored = gallery.store.table("xg_albums").get(album["id"])
    assert ALBUM_PASSWORD not in str(stored)  # only a hash is kept
    assert token not in str(gallery.store.table("xg_shares").list())  # and never the link token

    # 7. the private album is gone for visitors: lists, the album, its media, the bytes, the feed
    assert ids(visitor.get("/api/albums")) == []
    assert visitor.get(f"/api/albums/{album['id']}").status_code == 404
    assert visitor.get(items).status_code == 404
    assert ids(visitor.get("/api/media")) == [loose["id"]]
    for url in (f"/api/media/{photo['id']}", photo["url"], video["url"], f"/api/media/{video['id']}/thumb"):
        assert visitor.get(url).status_code == 404, url
    assert ids(visitor.get("/api/feed")) == [post["id"]]
    assert ids(owner.get("/api/feed")) == [post["id"]]  # the feed is the public view, for the owner too
    assert visitor.get(f"/api/posts/{album_post['id']}").status_code == 404
    assert visitor.get(f"/api/posts/{album_post['id']}/comments").status_code == 404
    assert visitor.put(f"/api/media/{photo['id']}/likes").status_code == 404
    # the owner still sees all of it, flagged
    mine = {p["id"]: p for p in owner.get("/api/posts").json()["items"]}
    assert mine[album_post["id"]]["hidden"] == "private_media" and not mine[post["id"]]["hidden"]
    assert {a["id"]: a["private"] for a in owner.get("/api/albums").json()["items"]} == {album["id"]: True}
    # private media cannot be posted
    r = owner.post("/api/posts", json={"text": "Sneak peek", "mediaIds": [photo["id"]]})
    assert r.status_code == 409 and error_code(r) == "private_media"

    # 8. the link: locked until the password is given, then open for that browser only
    r = visitor.get(f"/api/shared/{token}")
    assert r.status_code == 200 and r.headers["cache-control"] == "private, no-store"
    assert r.json() == {"$axf": "xg-shared@1", "state": "locked", "needsPassword": True, "album": {"title": "Summer trip"}}
    r = visitor.get(items, params={"share": token})
    assert r.status_code == 401 and error_code(r) == "locked"
    r = visitor.post(f"/api/shared/{token}/unlock", json={"password": "open says me"})
    assert r.status_code == 401 and error_code(r) == "bad_password"
    r = visitor.post(f"/api/shared/{token}/unlock", json={"password": ALBUM_PASSWORD})
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "open" and (r.json()["album"]["photoCount"], r.json()["album"]["videoCount"]) == (1, 1)
    unlock = r.headers["set-cookie"].lower()
    assert "xg_unlock_" in unlock and "httponly" in unlock and "path=/api" in unlock
    assert ids(visitor.get(items, params={"share": token})) == [photo["id"], video["id"]]
    assert ids(visitor.get(items, params={"share": token, "kind": "photo"})) == [photo["id"]]
    assert ids(visitor.get(items, params={"share": token, "kind": "video"})) == [video["id"]]
    r = visitor.get(photo["url"], params={"share": token})
    assert r.status_code == 200 and r.content == png() and r.headers["cache-control"] == "private, no-store"
    assert visitor.get(photo["url"]).status_code == 404  # the unlock cookie alone, without the link, opens nothing
    stranger = gallery.visitor()
    assert stranger.get(f"/api/shared/{token}").json()["state"] == "locked"
    # locked bytes: the media route answers 404 where the album route answers 401 `locked`; either way nothing is sent
    assert stranger.get(photo["url"], params={"share": token}).status_code in (401, 404)
    assert stranger.get(items, params={"share": token}).status_code == 401
    assert stranger.get("/api/shared/s_aaaaaaaaaaaa." + "A" * 43).status_code == 404
    # a new password voids every unlock
    assert owner.put(f"/api/albums/{album['id']}/privacy", json={"password": "second word"}).status_code == 200
    assert visitor.get(items, params={"share": token}).status_code == 401
    # a rotated link kills the old one
    r = owner.delete(f"/api/albums/{album['id']}/share")
    assert r.status_code == 200 and r.json()["token"] and r.json()["token"] != token
    assert visitor.get(f"/api/shared/{token}").status_code == 404

    # 9. a visitor likes: one like per browser, on the post and on the photo
    likes = f"/api/posts/{post['id']}/likes"
    r = visitor.put(likes)
    assert r.status_code == 200, r.text
    assert (r.json()["count"], r.json()["liked"]) == (1, True)
    assert "xg_visitor=" in r.headers["set-cookie"] and "httponly" in r.headers["set-cookie"].lower()
    assert visitor.put(likes).json()["count"] == 1  # idempotent
    assert stranger.put(likes).json()["count"] == 2
    assert (stranger.get(likes).json()["count"], gallery.visitor().get(likes).json()["liked"]) == (2, False)
    assert stranger.delete(likes).json()["count"] == 1
    r = visitor.put(f"/api/media/{loose['id']}/likes")
    assert r.status_code == 200 and r.json()["count"] == 1
    card = visitor.get("/api/feed").json()["items"][0]
    assert card["likes"] == {"count": 1, "mine": True}

    # 10. a visitor comments; markup is kept as text, never run through anything
    comments = f"/api/posts/{post['id']}/comments"
    text = "Lovely <b>light</b> & <script>alert(1)</script>"
    r = visitor.post(comments, json={"text": text, "name": "  Dana  "})
    assert r.status_code == 201, r.text
    comment = r.json()
    assert (comment["name"], comment["text"], comment["author"], comment["mine"]) == ("Dana", text, "visitor", True)
    assert "visitorId" not in comment and "ip_hash" not in comment
    r = stranger.post(comments, json={"text": "Second!"})
    assert r.status_code == 201 and r.json()["name"] == "Guest"
    second = r.json()
    assert visitor.post(comments, json={"text": "   "}).status_code == 400
    r = owner.post(comments, json={"text": "Thank you both."})
    assert r.status_code == 201 and r.json()["author"] == "owner"
    assert [c["text"] for c in stranger.get(comments).json()["items"]] == [text, "Second!", "Thank you both."]  # oldest first
    assert visitor.get("/api/feed").json()["items"][0]["commentCount"] == 3
    r = visitor.post(f"/api/media/{loose['id']}/comments", json={"text": "What a sky"})
    assert r.status_code == 201 and r.json()["targetKind"] == "media"
    # a visitor may delete their own comment, never someone else's
    assert stranger.delete(f"{comments}/{comment['id']}").status_code == 403
    assert visitor.patch(f"{comments}/{second['id']}", json={"hidden": True}).status_code == 401

    # 11. the owner hides a comment: gone for visitors, still there (flagged) for the owner, and it can come back
    r = owner.patch(f"{comments}/{second['id']}", json={"hidden": True})
    assert r.status_code == 200 and r.json()["hidden"] is True
    assert [c["text"] for c in visitor.get(comments).json()["items"]] == [text, "Thank you both."]
    assert [c["text"] for c in stranger.get(comments).json()["items"]] == [text, "Thank you both."]  # its writer too
    assert visitor.get("/api/feed").json()["items"][0]["commentCount"] == 2
    assert {c["id"]: c["hidden"] for c in owner.get(comments).json()["items"]}[second["id"]] is True
    queue = owner.get("/api/comments/recent").json()["items"]
    assert len(queue) == 4 and [c["id"] for c in queue if c["hidden"]] == [second["id"]]
    assert visitor.get("/api/comments/recent").status_code == 401
    assert owner.patch(f"{comments}/{second['id']}", json={"hidden": False}).json()["hidden"] is False
    assert len(visitor.get(comments).json()["items"]) == 3
    assert owner.delete(f"{comments}/{second['id']}").status_code == 204
    assert visitor.delete(f"{comments}/{comment['id']}").status_code == 204
    assert [c["text"] for c in visitor.get(comments).json()["items"]] == ["Thank you both."]

    # 12. sign out: the same browser is a visitor again
    assert owner.post("/api/auth/logout").json() == {"owner": False}
    assert owner.get("/api/auth/me").json() == {"owner": False}
    assert owner.post("/api/posts", json={"text": "Still me?"}).status_code == 401
    assert ids(owner.get("/api/albums")) == []


# ── only the owner writes ────────────────────────────────────────────────────────────────────────────────────────────

def test_only_the_owner_posts(gallery):
    owner = gallery.owner()
    media = upload(owner, "a.png", png(), "image/png")
    album = owner.post("/api/albums", json={"title": "A"}).json()
    post = owner.post("/api/posts", json={"text": "Hi"}).json()
    visitor = gallery.visitor()
    writes = [
        ("post", "/api/media", {"files": {"file": ("x.png", png(), "image/png")}}),
        ("patch", f"/api/media/{media['id']}", {"json": {"caption": "mine now"}}),
        ("delete", f"/api/media/{media['id']}", {}),
        ("post", "/api/albums", {"json": {"title": "Visitor album"}}),
        ("patch", f"/api/albums/{album['id']}", {"json": {"title": "Renamed"}}),
        ("delete", f"/api/albums/{album['id']}", {}),
        ("post", f"/api/albums/{album['id']}/items", {"json": {"mediaIds": [media["id"]]}}),
        ("delete", f"/api/albums/{album['id']}/items/{media['id']}", {}),
        ("put", f"/api/albums/{album['id']}/items/order", {"json": {"mediaIds": []}}),
        ("get", f"/api/albums/{album['id']}/privacy", {}),
        ("put", f"/api/albums/{album['id']}/privacy", {"json": {"private": True}}),
        ("post", f"/api/albums/{album['id']}/privacy/shares", {"json": {}}),
        ("get", f"/api/albums/{album['id']}/share", {}),
        ("post", f"/api/albums/{album['id']}/share", {"json": {}}),
        ("delete", f"/api/albums/{album['id']}/share", {}),
        ("post", "/api/posts", {"json": {"text": "Visitor post"}}),
        ("patch", f"/api/posts/{post['id']}", {"json": {"text": "Edited"}}),
        ("delete", f"/api/posts/{post['id']}", {}),
        ("get", "/api/comments/recent", {}),
    ]
    for method, url, kw in writes:
        r = getattr(visitor, method)(url, **kw)
        assert r.status_code == 401, f"{method.upper()} {url} -> {r.status_code}"
    # nothing moved
    assert gallery.store.count("xg_media") == 1 and gallery.store.count("xg_albums") == 1 and gallery.store.count("xg_posts") == 1
    assert owner.get(f"/api/albums/{album['id']}").json()["title"] == "A"
    assert owner.get(f"/api/posts/{post['id']}").json()["text"] == "Hi"


def test_a_forged_or_borrowed_cookie_is_not_the_owner(gallery):
    liker = gallery.visitor()
    post = gallery.owner().post("/api/posts", json={"text": "Hi"}).json()
    assert liker.put(f"/api/posts/{post['id']}/likes").status_code == 200
    visitor_cookie = liker.cookies.get("xg_visitor")
    assert visitor_cookie
    for forged in (visitor_cookie, "e30.AAAA", "owner", ""):  # a signed visitor token must never pass as a session
        thief = gallery.visitor()
        thief.cookies.set("xg_session", forged)
        assert thief.get("/api/auth/me").json() == {"owner": False}
        assert thief.post("/api/posts", json={"text": "Forged"}).status_code == 401


def test_a_write_from_another_site_is_refused(gallery):
    owner = gallery.owner()
    album = owner.post("/api/albums", json={"title": "A"}).json()
    post = owner.post("/api/posts", json={"text": "Hi"}).json()
    evil = {"origin": "https://evil.example"}
    r = owner.put(f"/api/albums/{album['id']}/privacy", json={"private": True}, headers=evil)
    assert r.status_code == 403 and error_code(r) == "bad_origin"
    assert owner.get(f"/api/albums/{album['id']}").json()["private"] is False
    visitor = gallery.visitor()
    assert visitor.put(f"/api/posts/{post['id']}/likes", headers=evil).status_code == 403
    assert visitor.post(f"/api/posts/{post['id']}/comments", json={"text": "spam"}, headers=evil).status_code == 403
    assert gallery.store.count("xg_likes") == 0 and gallery.store.count("xg_comments") == 0


# ── private albums ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_media_also_in_a_public_album_stays_public(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    shared_photo = upload(owner, "both.png", png(), "image/png")
    secret_photo = upload(owner, "secret.png", png(10), "image/png")
    private = owner.post("/api/albums", json={"title": "Private", "private": True}).json()
    public = owner.post("/api/albums", json={"title": "Public"}).json()
    owner.post(f"/api/albums/{private['id']}/items", json={"mediaIds": [shared_photo["id"], secret_photo["id"]]})
    owner.post(f"/api/albums/{public['id']}/items", json={"mediaIds": [shared_photo["id"]]})
    assert ids(visitor.get("/api/media")) == [shared_photo["id"]]
    assert visitor.get(shared_photo["url"]).status_code == 200
    assert visitor.get(secret_photo["url"]).status_code == 404
    assert ids(visitor.get("/api/albums")) == [public["id"]]
    # making the album public again brings its media back
    assert owner.put(f"/api/albums/{private['id']}/privacy", json={"private": False}).json()["private"] is False
    assert visitor.get(secret_photo["url"]).status_code == 200


def test_a_link_opens_its_own_album_and_nothing_else(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    one = upload(owner, "one.png", png(), "image/png")
    two = upload(owner, "two.png", png(20), "image/png")
    first = owner.post("/api/albums", json={"title": "First", "private": True}).json()
    second = owner.post("/api/albums", json={"title": "Second", "private": True}).json()
    owner.post(f"/api/albums/{first['id']}/items", json={"mediaIds": [one["id"]]})
    owner.post(f"/api/albums/{second['id']}/items", json={"mediaIds": [two["id"]]})
    r = owner.post(f"/api/albums/{first['id']}/share", json={})
    assert r.status_code == 201, r.text
    token = r.json()["token"]
    assert ids(visitor.get(f"/api/albums/{first['id']}/items", params={"share": token})) == [one["id"]]
    assert visitor.get(one["url"], params={"share": token}).status_code == 200
    assert visitor.get(f"/api/albums/{second['id']}/items", params={"share": token}).status_code == 404
    assert visitor.get(two["url"], params={"share": token}).status_code == 404
    assert visitor.get(f"/api/albums/{first['id']}/privacy", params={"share": token}).status_code == 401  # a link is not a login
    # a public album has no link and takes no password
    public = owner.post("/api/albums", json={"title": "Open"}).json()
    r = owner.post(f"/api/albums/{public['id']}/share", json={})
    assert r.status_code == 409 and error_code(r) == "not_private"
    r = owner.put(f"/api/albums/{public['id']}/privacy", json={"password": ALBUM_PASSWORD})
    assert r.status_code == 409 and error_code(r) == "not_private"
    # a revoked link is dead at once
    assert owner.delete(f"/api/albums/{first['id']}/share", params={"rotate": "0"}).json()["liveCount"] == 0
    assert visitor.get(f"/api/shared/{token}").status_code == 404
    assert visitor.get(one["url"], params={"share": token}).status_code == 404


# ── rate limits ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_login_is_rate_limited(gallery):
    client = gallery.visitor()
    for _ in range(5):
        assert client.post("/api/auth/login", json={"password": "guess"}).status_code == 401
    r = client.post("/api/auth/login", json={"password": gallery.password})  # the right one is not even looked at
    assert r.status_code == 429 and error_code(r) == "rate_limited" and int(r.headers["retry-after"]) >= 1
    assert client.get("/api/auth/me").json() == {"owner": False}


def test_album_password_tries_are_rate_limited(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    album = owner.post("/api/albums", json={"title": "Locked", "private": True}).json()
    token = owner.post(f"/api/albums/{album['id']}/share", json={"password": ALBUM_PASSWORD}).json()["token"]
    for _ in range(5):
        assert visitor.post(f"/api/shared/{token}/unlock", json={"password": "guess"}).status_code == 401
    r = visitor.post(f"/api/shared/{token}/unlock", json={"password": ALBUM_PASSWORD})
    assert r.status_code == 429 and error_code(r) == "rate_limited" and int(r.headers["retry-after"]) >= 1
    assert visitor.get(f"/api/shared/{token}").json()["state"] == "locked"


def test_comments_and_likes_are_rate_limited(gallery):
    owner, visitor = gallery.owner(), gallery.visitor()
    post = owner.post("/api/posts", json={"text": "Hi"}).json()
    comments = f"/api/posts/{post['id']}/comments"
    for n in range(5):
        assert visitor.post(comments, json={"text": f"comment {n}"}).status_code == 201
    r = visitor.post(comments, json={"text": "one too many"})
    assert r.status_code == 429 and error_code(r) == "rate_limited" and int(r.headers["retry-after"]) >= 1
    # a fresh browser on the same address does not get around it
    assert gallery.visitor().post(comments, json={"text": "new cookie jar"}).status_code == 429
    assert len(visitor.get(comments).json()["items"]) == 5
    # the owner is not limited on their own gallery
    assert owner.post(comments, json={"text": "Thanks all"}).status_code == 201
    likes = f"/api/posts/{post['id']}/likes"
    statuses = [(visitor.put if n % 2 == 0 else visitor.delete)(likes).status_code for n in range(61)]
    assert statuses[:60] == [200] * 60 and statuses[60] == 429


def test_a_filled_honeypot_stores_nothing(gallery):
    owner, bot = gallery.owner(), gallery.visitor()
    post = owner.post("/api/posts", json={"text": "Hi"}).json()
    r = bot.post(f"/api/posts/{post['id']}/comments", json={"text": "Buy pills", "website": "http://spam.example"})
    assert r.status_code == 201  # answered as if it landed
    assert gallery.store.count("xg_comments") == 0
    assert bot.get(f"/api/posts/{post['id']}/comments").json()["items"] == []


# ── the app around the routes ────────────────────────────────────────────────────────────────────────────────────────

def test_every_route_file_is_mounted_and_unknown_api_paths_are_404(gallery):
    client = gallery.visitor()
    health = client.get("/api/health").json()
    assert health["ok"] is True and health["data"] is True and health["secret"] is True
    assert {"albums", "auth", "feed", "media", "share", "social"} <= set(health["routes"])
    r = client.get("/api/nope")
    assert r.status_code == 404 and r.headers["content-type"].startswith("application/json")


def test_app_addresses_serve_the_web_app_on_a_cold_load(gallery, tmp_path, monkeypatch):
    """Every address the web app owns must answer with the app shell when it is opened cold (typed, or from a link
    someone was sent), and the private link above all: `/s/<token>` is the one address that is only ever opened that
    way. A share token is `<shareId>.<mac>`, so it has a dot in it and must not be mistaken for a missing file."""
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>X Gallery</title><div id=root></div>")
    (tmp_path / "assets" / "app-abc123.js").write_text("console.log(1)")
    monkeypatch.setenv("XGALLERY_DIST", str(tmp_path))
    owner, visitor = gallery.owner(), gallery.visitor()
    album = owner.post("/api/albums", json={"title": "Private", "private": True}).json()
    share = owner.post(f"/api/albums/{album['id']}/share", json={}).json()
    token = share["token"]
    assert "." in token and share["link"].endswith(f"/s/{token}")
    for path in ("/", "/albums", f"/albums/{album['id']}", "/m/0123456789abcdef", "/login", "/upload", f"/s/{token}"):
        r = visitor.get(path)
        shown = path.replace(token, "<token>")
        assert r.status_code == 200, f"GET {shown} -> {r.status_code}: the link the owner gives out does not open the app"
        assert r.headers["content-type"].startswith("text/html") and "<div id=root>" in r.text, shown
    # real files are served, and a missing file is still a 404, never the app shell
    assert visitor.get("/assets/app-abc123.js").status_code == 200
    assert visitor.get("/assets/missing-000000.js").status_code == 404
    assert visitor.get("/favicon.ico").status_code == 404


@pytest.mark.parametrize("path", ["/api/media/..%2F..%2Fetc%2Fpasswd/file", "/api/albums/%00", "/api/posts/" + "x" * 200])
def test_odd_ids_are_plain_not_found(gallery, path):
    assert gallery.visitor().get(path).status_code == 404
