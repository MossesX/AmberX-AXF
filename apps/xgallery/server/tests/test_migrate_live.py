"""The migration from the live X Gallery (`server/migrate_live.py`), on a small made up live folder: a SQLite database
shaped like the live one and a few files, in a temp folder. The store is the memory one from conftest."""
from __future__ import annotations

import hashlib
import io
import os
import sqlite3
import stat
from pathlib import Path

import pytest

from server import migrate_live as ml
from server.linknames import RESERVED
from server.routes import auth as auth_routes

PASSWORD = "brett's made up live password"
SALT = "00112233445566778899aabbccddeeff"
SECRET = "test-secret-test-secret-test-secret"
JPEG = b"\xff\xd8\xff\xe0" + b"made up photo "
MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + b"made up video "
TOKENS = ["live-token-AAAAAAAAAAAAAAAAAAAA", "live-token-BBBBBBBBBBBBBBBBBBBB", "live-token-CCCCCCCCCCCCCCCCCCCC"]

SCHEMA = """
CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT, role TEXT, password_hash TEXT, salt TEXT,
  disabled INTEGER DEFAULT 0, status TEXT DEFAULT 'active', must_change_password INTEGER DEFAULT 0, created_at INTEGER);
CREATE TABLE albums (id INTEGER PRIMARY KEY, slug TEXT, title TEXT, description TEXT DEFAULT '', cover_media_id INTEGER,
  visibility TEXT, sort_order INTEGER DEFAULT 0, share_token TEXT, pin_hash TEXT, created_at INTEGER, updated_at INTEGER);
CREATE TABLE media (id INTEGER PRIMARY KEY, album_id INTEGER, kind TEXT, title TEXT DEFAULT '', description TEXT DEFAULT '',
  mime TEXT, file_path TEXT, thumb_path TEXT, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0, size INTEGER DEFAULT 0,
  duration REAL, sort_order INTEGER DEFAULT 0, created_at INTEGER);
CREATE TABLE favorites (id INTEGER PRIMARY KEY, user_id INTEGER, album_id INTEGER, created_at INTEGER);
CREATE TABLE album_links (id INTEGER PRIMARY KEY, album_id INTEGER, media_id INTEGER, token TEXT, label TEXT DEFAULT '',
  created_at INTEGER, revoked_at INTEGER);
CREATE TABLE comments (id INTEGER PRIMARY KEY, user_id INTEGER, media_id INTEGER, album_id INTEGER, body TEXT,
  approved INTEGER DEFAULT 1, created_at INTEGER);
CREATE TABLE likes (id INTEGER PRIMARY KEY, user_id INTEGER, media_id INTEGER, created_at INTEGER);
"""
T0 = 1_760_000_000_000  # milliseconds


def live_hash(password: str, salt: str) -> str:
    """What the live app stores: pbkdf2Sync(password, salt, 120_000, 32, 'sha256').toString('hex')."""
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 120_000, 32).hex()


LIVE_HASH = live_hash(PASSWORD, SALT)


def make_live(root: Path, owner: dict | None = None) -> Path:
    live = root / "live"
    files = {
        "1/100-aaaaaaaa.jpg": JPEG + b"one",
        "1/101-bbbbbbbb.jpg": JPEG + b"two",
        "1/102-cccccccc.mp4": MP4 + b"three",
        "1/102-cccccccc.mp4.thumb.webp": b"RIFF\x00\x00\x00\x00WEBPthumb",
        "2/103-dddddddd.jpg": JPEG + b"four",
        "3/104-eeeeeeee.jpg": JPEG + b"one",  # the same bytes as the first photo
        "avatars/1-5.png": b"\x89PNG\r\n\x1a\navatar",
    }
    for rel, body in files.items():
        (live / "media" / rel).parent.mkdir(parents=True, exist_ok=True)
        (live / "media" / rel).write_bytes(body)
    con = sqlite3.connect(live / "gallery.db")
    con.executescript(SCHEMA)
    o = {"username": "brett", "role": "owner", "password_hash": LIVE_HASH, "salt": SALT, "disabled": 0, "must_change_password": 0, **(owner or {})}
    con.execute("INSERT INTO users (id, username, display_name, role, password_hash, salt, disabled, must_change_password, created_at) VALUES (1,?,?,?,?,?,?,?,?)",
                (o["username"], "Brett", o["role"], o["password_hash"], o["salt"], o["disabled"], o["must_change_password"], T0))
    con.execute("INSERT INTO users (id, username, display_name, role, password_hash, salt, created_at) VALUES (2,'pat','Pat','user',?,?,?)",
                (live_hash("another made up one", "ffeeddccbbaa99887766554433221100"), "ffeeddccbbaa99887766554433221100", T0))
    albums = [(1, "summer", "Summer", "At the lake", 2, "public", None), (2, "summer-2", "Summer", "", None, "draft", None),
              (3, "login", "Login", "", None, "published", None), (4, "odd", "Odd one", "", None, "something-new", None),
              (5, "pin", "Locked", "", None, "shared", "made-up-pin-hash-0123456789")]
    for n, (aid, slug, title, desc, cover, vis, pin) in enumerate(albums):
        con.execute("INSERT INTO albums (id, slug, title, description, cover_media_id, visibility, sort_order, pin_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (aid, slug, title, desc, cover, vis, n, pin, T0 + aid, T0 + aid + 5))
    media = [(1, 1, "image", "image/jpeg", "1/100-aaaaaaaa.jpg", None, 1), (2, 1, "image", "image/jpeg", "1/101-bbbbbbbb.jpg", None, 0),
             (3, 1, "video", "video/mp4", "1/102-cccccccc.mp4", "1/102-cccccccc.mp4.thumb.webp", 2),
             (4, 2, "image", "image/jpeg", "2/103-dddddddd.jpg", None, 0), (5, 3, "image", "image/jpeg", "3/104-eeeeeeee.jpg", None, 0)]
    for mid, aid, kind, mime, path, thumb, order in media:
        con.execute("INSERT INTO media (id, album_id, kind, title, description, mime, file_path, thumb_path, width, height, duration, sort_order, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (mid, aid, kind, f"title {mid}", f"caption {mid}" if mid != 4 else "", mime, path, thumb, 640, 480, 12.5 if kind == "video" else None, order, T0 + 100 + mid))
    con.execute("INSERT INTO favorites (user_id, album_id, created_at) VALUES (1, 2, ?)", (T0 + 200,))
    con.execute("INSERT INTO favorites (user_id, album_id, created_at) VALUES (2, 1, ?)", (T0 + 201,))
    con.execute("INSERT INTO album_links (id, album_id, media_id, token, label, created_at, revoked_at) VALUES (1, 2, NULL, ?, 'family', ?, NULL)", (TOKENS[0], T0 + 300))
    con.execute("INSERT INTO album_links (id, album_id, media_id, token, label, created_at, revoked_at) VALUES (2, 1, NULL, ?, '', ?, ?)", (TOKENS[1], T0 + 301, T0 + 400))
    con.execute("INSERT INTO album_links (id, album_id, media_id, token, label, created_at, revoked_at) VALUES (3, 1, 1, ?, 'one photo', ?, NULL)", (TOKENS[2], T0 + 302))
    con.execute("INSERT INTO comments (id, user_id, media_id, album_id, body, approved, created_at) VALUES (1, 1, 1, NULL, 'Good day <b>that</b> was', 1, ?)", (T0 + 500,))
    con.execute("INSERT INTO comments (id, user_id, media_id, album_id, body, approved, created_at) VALUES (2, 2, 3, NULL, 'Held one', 0, ?)", (T0 + 501,))
    con.execute("INSERT INTO comments (id, user_id, media_id, album_id, body, approved, created_at) VALUES (3, 2, NULL, 1, 'On the album', 1, ?)", (T0 + 502,))
    con.commit()
    con.close()
    return live


def snapshot(root: Path) -> dict[str, tuple]:
    """Every file under `root`: its bytes (hashed), size, mode and modification time."""
    out = {}
    for path in sorted(root.rglob("*")):
        st = path.stat()
        out[path.relative_to(root).as_posix()] = (
            hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else "dir", st.st_size if path.is_file() else 0,
            stat.S_IMODE(st.st_mode), st.st_mtime_ns)
    return out


def store_snapshot(memory) -> dict:
    rows = {f"{name}/{rid}": row["data"] for name, table in memory.tables.items() for rid, row in table._rows.items()}
    blobs = {path: hashlib.sha256(b["body"]).hexdigest() for path, b in memory.blobs._blobs.items()}
    return {"rows": rows, "blobs": blobs}


class Run:
    """One made up live folder, a working folder, and everything the script said."""

    def __init__(self, tmp_path: Path, owner: dict | None = None):
        self.live = make_live(tmp_path, owner)
        self.work = tmp_path / "work"
        self.said = io.StringIO()
        self.screen = io.StringIO()
        self.typed: list[str] = []

    def cfg(self, **more) -> ml.Config:
        return ml.Config(work=self.work, live=self.live, out=ml.Out(self.work, stream=self.said, screen=self.screen),
                         ask=lambda prompt: self.typed.pop(0), **more)

    def go(self, stage: str, **more) -> int:
        return ml.run(self.cfg(**more), stage)

    def logged(self) -> str:
        log = self.work / ml.LOG_FILE
        return self.said.getvalue() + (log.read_text(encoding="utf-8") if log.is_file() else "")


@pytest.fixture()
def run(tmp_path, memory_store, monkeypatch):
    monkeypatch.setenv("XGALLERY_SECRET", SECRET)
    monkeypatch.delenv("XGALLERY_SHARE_SECRET", raising=False)
    r = Run(tmp_path)
    r.memory = memory_store
    return r


def albums(run) -> dict[str, dict]:
    return {a["title"] + ("" if a["live_id"] != 2 else " (2)"): a for a in run.memory.table("xg_albums").list() if "live_id" in a}


# --------------------------------------------------------------------------- copy and hash


def test_copy_and_hashes_match(run):
    assert run.go("copy") == 0
    assert run.go("hash") == 0
    copied = snapshot(run.work / "copy")
    old = snapshot(run.live)
    assert {k: v[0] for k, v in copied.items()} == {k: v[0] for k, v in old.items()}
    assert "gallery.db" in copied and "media/1/102-cccccccc.mp4" in copied
    assert "8 files, old side and copy are the same" in run.said.getvalue()
    assert run.go("copy") == 0  # again: nothing to copy
    assert "0 copied, 8 already copied and unchanged" in run.said.getvalue()


def test_a_file_changed_after_the_copy_stops_before_anything_is_imported(run):
    assert run.go("copy") == 0
    target = run.work / "copy" / "media" / "1" / "101-bbbbbbbb.jpg"
    kept = target.stat()
    target.write_bytes(JPEG + b"twO")  # same size, different bytes
    os.utime(target, ns=(kept.st_atime_ns, kept.st_mtime_ns))
    assert run.go("hash") == 1
    assert run.go("import") == 1
    said = run.said.getvalue()
    assert "differs from its copy: media/1/101-bbbbbbbb.jpg" in said and "Nothing was imported" in said
    assert store_snapshot(run.memory) == {"rows": {}, "blobs": {}}
    # the same when the old side changed after the copy, and when a file was never copied
    assert run.go("copy", fresh=True) == 0 and run.go("hash") == 0
    (run.work / "copy" / "media" / "2" / "103-dddddddd.jpg").unlink()
    assert run.go("import") == 1
    assert "not copied yet: media/2/103-dddddddd.jpg" in run.said.getvalue()
    assert store_snapshot(run.memory) == {"rows": {}, "blobs": {}}


def test_import_without_a_copy_stops(run):
    assert run.go("import") == 1
    assert "not copied yet: gallery.db" in run.said.getvalue()
    assert store_snapshot(run.memory) == {"rows": {}, "blobs": {}}


# --------------------------------------------------------------------------- import and verify


def test_import_brings_every_album_item_favorite_share_link_and_comment(run):
    assert run.go("all") == 0
    m = run.memory
    got = albums(run)
    assert sorted(got) == ["Locked", "Login", "Odd one", "Summer", "Summer (2)"]
    assert got["Summer"]["description"] == "At the lake"
    assert got["Summer"]["created_at"].startswith("2025-10-09T08:53:20.001")
    # items: five on the old side, four different files; the double is one item in both albums
    media = {tuple(r["live_ids"]): r for r in m.table("xg_media").list()}
    assert sorted(media) == [(1, 5), (2,), (3,), (4,)]
    for row in media.values():
        body, ctype = m.blobs.get(row["blob"])
        assert hashlib.sha256(body).hexdigest() == row["sha256"] and ctype == row["content_type"] and len(body) == row["size"]
    video = media[(3,)]
    assert (video["kind"], video["content_type"], video["duration"], video["caption"]) == ("video", "video/mp4", 12.5, "caption 3")
    assert media[(4,)]["caption"] == "title 4" and media[(2,)]["kind"] == "photo" and media[(2,)]["width"] == 640
    # which album each item is in, in the old order (sort_order), and the cover
    summer = [r for r in m.table("xg_album_items").list() if r["album_id"] == "a_live_1"]
    assert [r["media_id"] for r in sorted(summer, key=lambda r: r["position"])] == [media[(2,)]["id"], media[(1, 5)]["id"], media[(3,)]["id"]]
    assert m.count("xg_album_items") == 5
    assert m.table("xg_album_items").get(f"a_live_3/{media[(1, 5)]['id']}")
    assert got["Summer"]["cover_media_id"] == media[(2,)]["id"]
    # favorites: the owner's
    assert got["Summer (2)"]["favorite_at"] and "favorite_at" not in got["Summer"]
    # share links: both album links, the revoked one still revoked, with new tokens
    shares = {s["live_id"]: s for s in m.table("xg_shares").list()}
    assert sorted(shares) == [1, 2]
    assert (shares[1]["album_id"], shares[1]["label"], shares[1]["revoked"]) == ("a_live_2", "family", False)
    assert shares[2]["revoked"] and shares[2]["revoked_at"]
    from server.routes import share as share_routes
    token = share_routes.make_token(shares[1])
    assert share_routes.TOKEN_RE.match(token) and share_routes.resolve(token)[1]["id"] == "a_live_2"
    assert share_routes.resolve(share_routes.make_token(shares[2])) is None
    # comments: on the photo and the video, with name, text as typed and date; the held one hidden
    comments = {c["live_id"]: c for c in m.table("xg_comments").list()}
    assert sorted(comments) == [1, 2]
    assert (comments[1]["author"], comments[1]["name"], comments[1]["text"], comments[1]["hidden"]) == ("owner", "Brett", "Good day <b>that</b> was", False)
    assert (comments[2]["author"], comments[2]["name"], comments[2]["hidden"], comments[2]["target_id"]) == ("visitor", "Pat", True, video["id"])
    said = run.said.getvalue()
    for line in ("albums: old 5, new 5 (same)", "items: old 5, new 5 (same)", "favorites: old 1, new 1 (same)",
                 "share links: old 2, new 2 (same)", "comments: old 2, new 2 (same)", "Verify: everything is there.",
                 "files: 4 of 4 read back from the file store with the old hash (1 more were the same file twice)",
                 "1 favorite(s) of other accounts are not carried", "1 link(s) to a single photo or video are not carried",
                 "1 comment(s) on albums are not carried", "the same file as item 1"):
        assert line in said, line


def test_the_app_serves_what_was_imported(run, gallery):
    assert run.go("all") == 0
    visitor, owner = gallery.visitor(), gallery.owner()
    public = visitor.get("/api/albums").json()["items"]
    assert [a["title"] for a in public] == ["Summer"]
    assert len(owner.get("/api/albums").json()["items"]) == 5
    items = visitor.get("/api/albums/a_live_1/items").json()["items"]
    assert len(items) == 3
    body = visitor.get(items[0]["url"]).content
    assert body == JPEG + b"two"
    assert visitor.get("/api/albums/a_live_2").status_code == 404
    assert visitor.get("/api/link/summer").status_code == 200
    assert visitor.get("/api/link/summer-2").status_code == 404  # private: its link opens nothing


def test_the_old_database_and_files_are_byte_for_byte_the_same_after_the_run(run):
    before = snapshot(run.live)
    assert run.go("all") == 0
    assert run.go("all") == 0
    assert run.go("signin") == 0 and run.go("verify") == 0
    after = snapshot(run.live)
    assert after == before
    assert sorted(p.name for p in run.live.iterdir()) == ["gallery.db", "media"]  # no -wal, -shm, journal or lock left


def test_a_live_database_in_wal_mode_is_copied_whole_and_left_alone(run):
    con = sqlite3.connect(run.live / "gallery.db")
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA wal_autocheckpoint=0")
    con.execute("UPDATE albums SET title = 'Summer in the wal' WHERE id = 1")
    con.commit()
    keep = sqlite3.connect(run.live / "gallery.db")  # a second connection, as the running app has: the -wal stays
    keep.execute("SELECT 1 FROM albums").fetchall()
    try:
        before = {n: hashlib.sha256((run.live / n).read_bytes()).hexdigest() for n in ("gallery.db", "gallery.db-wal")}
        assert run.go("all") == 0
        assert {n: hashlib.sha256((run.live / n).read_bytes()).hexdigest() for n in before} == before
        copy = run.work / "copy"
        assert {n: hashlib.sha256((copy / n).read_bytes()).hexdigest() for n in before} == before  # the hashed copy too
        assert not (copy / "gallery.db-shm").exists()
        assert "Summer in the wal" in [a["title"] for a in run.memory.table("xg_albums").list()]
    finally:
        keep.close()
        con.close()


def test_a_second_run_adds_nothing(run):
    assert run.go("all") == 0
    first = store_snapshot(run.memory)
    assert len(first["blobs"]) == 4
    assert run.go("all") == 0
    assert run.go("import") == 0
    assert store_snapshot(run.memory) == first
    assert "Import: added 0 albums, 0 items, 0 album places, 0 share links, 0 comments." in run.said.getvalue()


def test_what_the_owner_changed_after_the_import_is_kept_by_a_second_run(run):
    assert run.go("all") == 0
    t = run.memory.table("xg_albums")
    t.put("a_live_1", {**t.get("a_live_1"), "title": "Renamed", "link": "renamed"})
    assert run.go("all") == 0
    assert (t.get("a_live_1")["title"], t.get("a_live_1")["link"]) == ("Renamed", "renamed")


def test_a_run_that_died_half_way_is_finished_by_the_next(run):
    assert run.go("all") == 0
    whole = store_snapshot(run.memory)
    m = run.memory
    victim = m.table("xg_media").list()[0]
    m.blobs.delete(victim["blob"])
    m.table("xg_shares").delete(m.table("xg_shares").ids()[0])
    assert run.go("verify") == 1
    assert "not in the file store" in run.said.getvalue()
    assert run.go("import") == 0 and run.go("verify") == 0
    again = store_snapshot(run.memory)
    assert again["blobs"] == whole["blobs"] and set(again["rows"]) == set(whole["rows"])


def test_verify_names_a_file_that_differs_in_the_file_store(run):
    assert run.go("all") == 0
    row = run.memory.table("xg_media").list()[0]
    run.memory.blobs.put(row["blob"], b"not the photo", row["content_type"])
    assert run.go("verify") == 1
    assert "the file in the file store differs from the old one" in run.said.getvalue()


def test_private_albums_stay_private_and_unknown_privacy_comes_over_private(run):
    assert run.go("all") == 0
    got = albums(run)
    assert got["Summer"]["private"] is False  # public on the old side
    for name in ("Summer (2)", "Login", "Odd one", "Locked"):  # draft, published, a visibility nobody knows, shared with a PIN
        assert got[name]["private"] is True, name
    said = run.said.getvalue()
    assert 'Album "Odd one": its privacy is not known, so it comes over private.' in said
    assert 'Album "Locked": it had a PIN. The PIN is not carried' in said
    assert not any("pin" in k or "password" in k for a in got.values() for k in a)
    # a private album made public by hand in the store is a mismatch
    t = run.memory.table("xg_albums")
    t.put("a_live_2", {**t.get("a_live_2"), "private": False})
    assert run.go("verify") == 1
    assert "private on the old side, public here" in run.said.getvalue()


def test_clashing_link_names_are_handled(run):
    # an album made in the new gallery before the migration already has a link
    run.memory.table("xg_albums").put("a_made_here", {"id": "a_made_here", "title": "Odd one", "private": False, "link": "odd-one"})
    assert run.go("all") == 0
    got = albums(run)
    assert got["Summer"]["link"] == "summer"
    assert got["Summer (2)"]["link"] == "summer-2"   # the second of two with one name gets a number
    assert got["Login"]["link"] == "login-2"         # a name the app itself uses is never given out
    assert got["Odd one"]["link"] == "odd-one-2"     # taken by an album that was already here
    links = [a["link"] for a in run.memory.table("xg_albums").list()]
    assert len(links) == len(set(links)) and not set(links) & RESERVED
    said = run.said.getvalue()
    assert 'Album "Summer": link name summer-2 (another album already has that link name).' in said
    assert 'Album "Login": link name login-2 (the app uses that name itself).' in said


def test_assign_link():
    assert ml.assign_link("Summer at the Lake!", "", []) == ("summer-at-the-lake", None)
    assert ml.assign_link("Summer", "", ["summer", "summer-2"]) == ("summer-3", "taken")
    assert ml.assign_link("API", "", []) == ("api-2", "reserved")
    assert ml.assign_link("!!!", "trip-2024", []) == ("trip-2024", "empty")
    assert ml.assign_link("???", "", ["album"]) == ("album-2", "empty")
    long = ml.assign_link("x" * 80, "", ["x" * 64])[0]
    assert len(long) == 64 and long.endswith("-2")


def test_dry_run_copies_hashes_and_reports_without_importing(run):
    assert run.go("all", dry_run=True) == 0
    said = run.said.getvalue()
    assert "Old side: 5 albums (1 public, 4 private here), 5 items, 1 favorites, 2 share links, 2 comments." in said
    assert "link name summer-2" in said and "Dry run: copied and hashed only." in said
    assert store_snapshot(run.memory) == {"rows": {}, "blobs": {}}
    assert not (run.work / ml.HASH_FILE).exists()
    assert ml.main(["hash", "--work", str(run.work), "--live-data", str(run.live)]) == 0


def test_work_folder_inside_the_live_data_is_refused(run):
    run.work = run.live / "work"
    before = snapshot(run.live)
    assert run.go("copy") == 1
    assert snapshot(run.live) == before


def test_an_item_whose_file_is_missing_is_reported_not_guessed(run):
    (run.live / "media" / "2" / "103-dddddddd.jpg").unlink()
    assert run.go("all") == 1
    said = run.said.getvalue()
    assert "item 4 (2/103-dddddddd.jpg): its file is not on the old side" in said
    assert "items: old 5, new 4 (DIFFERENT)" in said and "Stopped before the sign-in" in said
    assert not (run.work / ml.HASH_FILE).exists()


# --------------------------------------------------------------------------- sign-in


def secrets_of(run) -> list[str]:
    hash_file = run.work / ml.HASH_FILE
    stored = hash_file.read_text().split("'")[1] if hash_file.is_file() else ""
    shares = run.memory.table("xg_shares").list()
    from server.routes import share as share_routes
    new_tokens = [share_routes.make_token(s) for s in shares] + [s["nonce"] for s in shares]
    return [s for s in [PASSWORD, LIVE_HASH, SALT, stored, *[part for part in stored.split("$") if len(part) >= 16], SECRET, "made-up-pin-hash-0123456789", *TOKENS, *new_tokens] if s]


def test_the_sign_in_is_carried_over_and_the_old_password_works(run):
    assert run.go("all") == 0
    hash_file = run.work / ml.HASH_FILE
    assert stat.S_IMODE(hash_file.stat().st_mode) == 0o600
    name, _, value = hash_file.read_text().strip().partition("=")
    assert name == auth_routes.HASH_ENV and value.startswith("'pbkdf2_sha256$120000$") and value.endswith("'")
    stored = value.strip("'")
    assert auth_routes.verify_password(PASSWORD, stored)        # the framework's own check, the hash as it is
    assert not auth_routes.verify_password(PASSWORD + "x", stored)
    assert "Sign-in: carried over as it is (live account brett)." in run.said.getvalue()
    assert run.screen.getvalue() == ""


def test_the_carried_sign_in_opens_the_real_login_route(run, gallery, monkeypatch):
    assert run.go("all") == 0
    monkeypatch.setenv(auth_routes.HASH_ENV, (run.work / ml.HASH_FILE).read_text().split("'")[1])
    client = gallery.visitor()
    assert client.post("/api/auth/login", json={"password": "wrong"}, headers={"Origin": gallery.origin}).status_code == 401
    assert client.post("/api/auth/login", json={"password": PASSWORD}, headers={"Origin": gallery.origin}).status_code == 200
    assert client.get("/api/auth/me").json() == {"owner": True}


def test_no_password_hash_or_token_appears_in_anything_logged(run, capsys):
    assert run.go("all") == 0
    run.typed = [PASSWORD]
    assert run.go("signin", check_password=True) == 0
    run.typed = ["not the password"]
    assert run.go("signin", check_password=True) == 0  # falls back to a one time code, on the screen only
    code = run.screen.getvalue().split("--code ")[1].split()[0]
    run.typed = ["a brand new made up password", "a brand new made up password"]
    assert run.go("set-password", code=code) == 0
    assert run.go("verify") == 0
    captured = capsys.readouterr()
    everything = run.logged() + captured.out + captured.err
    hidden = secrets_of(run) + [code, "not the password", "a brand new made up password"]
    assert len(hidden) > 14
    for secret in hidden:
        assert secret not in everything, f"a secret reached the log: {secret[:6]}…"
    assert "http" not in everything  # no link of any kind either
    assert auth_routes.verify_password("a brand new made up password", (run.work / ml.HASH_FILE).read_text().split("'")[1])
    # the working folder's other files hold none of them either (the sign-in file holds the hash, by design)
    for path in run.work.rglob("*"):
        if path.is_file() and path.name not in (ml.HASH_FILE, "gallery.db") and "copy" not in path.parts:
            text = path.read_text(encoding="utf-8", errors="replace")
            assert not any(s in text for s in hidden), path.name


@pytest.mark.parametrize("owner, why", [
    ({"must_change_password": 1}, "forced password change"),
    ({"password_hash": "not-a-pbkdf2-hash"}, "not in a form this server can check"),
    ({"role": "user"}, "no working owner account"),
    ({"disabled": 1}, "no working owner account"),
])
def test_a_sign_in_that_cannot_be_carried_gives_a_one_time_code_on_the_screen_only(tmp_path, memory_store, monkeypatch, owner, why):
    monkeypatch.setenv("XGALLERY_SECRET", SECRET)
    run = Run(tmp_path, owner)
    run.memory = memory_store
    assert run.go("copy") == 0
    assert run.go("signin") == 0
    assert why in run.said.getvalue() and "cannot be carried over" in run.said.getvalue()
    assert not (run.work / ml.HASH_FILE).exists()
    shown = run.screen.getvalue()
    code = shown.split("--code ")[1].split()[0]
    assert "set-password" in shown and code not in run.logged()

    run.typed = ["short", "short"]
    assert run.go("set-password", code=code) == 1          # too short: nothing set, and the code is spent
    assert not (run.work / ml.HASH_FILE).exists()
    run.typed = ["long enough password", "long enough password"]
    assert run.go("set-password", code=code) == 1          # one time
    assert "used already" in run.said.getvalue()

    assert run.go("signin") == 0
    code = run.screen.getvalue().split("--code ")[-1].split()[0]
    run.typed = ["long enough password", "a different one"]
    assert run.go("set-password", code=code) == 1          # the two did not match
    assert run.go("signin") == 0
    code = run.screen.getvalue().split("--code ")[-1].split()[0]
    run.typed = ["long enough password", "long enough password"]
    assert run.go("set-password", code=code) == 0
    stored = (run.work / ml.HASH_FILE).read_text().split("'")[1]
    assert stored.startswith("scrypt$") and auth_routes.verify_password("long enough password", stored)
    for secret in ("long enough password", stored, code):
        assert secret not in run.logged()


def test_a_one_time_code_expires_and_cannot_be_forged(run, monkeypatch):
    assert run.go("copy") == 0
    old = ml.make_code(now=1_000_000.0)                    # made long ago
    run.typed = ["long enough password", "long enough password"]
    assert run.go("set-password", code=old) == 1
    fresh = ml.make_code()
    exp, nonce, mac = fresh.split(".")
    assert run.go("set-password", code=f"{int(exp) + 9999}.{nonce}.{mac}") == 1   # a later end time: the signature fails
    assert run.go("set-password", code="") == 1 and run.go("set-password", code="1.2.3") == 1
    monkeypatch.setenv("XGALLERY_SECRET", "another-secret-another-secret")
    assert run.go("set-password", code=fresh) == 1          # made under another secret
    assert not (run.work / ml.HASH_FILE).exists()
    assert run.typed == ["long enough password", "long enough password"]  # never even asked


def test_two_owner_accounts_need_a_name(run):
    con = sqlite3.connect(run.live / "gallery.db")
    con.execute("UPDATE users SET role = 'owner' WHERE id = 2")
    con.commit()
    con.close()
    assert run.go("copy") == 0
    assert run.go("signin") == 0
    assert "2 owner accounts; say which one with --owner" in run.said.getvalue()
    assert run.go("signin", owner="brett") == 0
    assert auth_routes.verify_password(PASSWORD, (run.work / ml.HASH_FILE).read_text().split("'")[1])


def test_the_real_store_client_takes_every_key_the_import_writes(tmp_path, monkeypatch):
    """The same run through `store.Table` / `store.Blobs` themselves (key rules, create and replace), on the
    in-process data-store@1."""
    from server import store

    monkeypatch.setenv("XGALLERY_SECRET", SECRET)
    service = store.use_memory()
    try:
        run = Run(tmp_path)
        assert run.go("all") == 0, run.said.getvalue()
        keys = sorted(service.keys)
        assert run.go("all") == 0
        assert sorted(service.keys) == keys
        assert sum(1 for k in keys if k.startswith("albums/")) == 5
        assert sum(1 for k in keys if k.startswith("album-items/")) == 5
        assert sum(1 for k in keys if k.startswith("shares/")) == 2
        assert sum(1 for k in keys if k.startswith("comments/media/")) == 2
        assert sum(1 for k in keys if k.startswith("media/") and "/original." in k) == 4
        assert "Verify: everything is there." in run.said.getvalue()
    finally:
        store.use_client(None)


def test_thumbnails_are_made_the_way_an_upload_makes_them(run, monkeypatch):
    from server.routes import media as media_routes

    seen = []

    def fake_thumbnail(data: bytes):
        seen.append(data)
        return b"\xff\xd8\xff thumb of " + data[-5:], 1024, 768

    monkeypatch.setattr(media_routes, "photo_thumbnail", fake_thumbnail)
    assert run.go("all") == 0
    rows = {tuple(r["live_ids"]): r for r in run.memory.table("xg_media").list()}
    for row in rows.values():
        assert row["thumb"] == f"media/{row['id']}/thumb.jpg"
        assert run.memory.blobs.get(row["thumb"])[1] == "image/jpeg"
    assert b"RIFF\x00\x00\x00\x00WEBPthumb" in seen  # the video's poster comes from the live app's own thumbnail
    assert rows[(3,)]["width"] == 640                 # the live size is kept where the live app had one
    assert "have no thumbnail" not in run.said.getvalue()
    first = store_snapshot(run.memory)
    assert run.go("all") == 0 and store_snapshot(run.memory) == first
