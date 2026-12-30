"""Bring the live X Gallery (repo MossesX/xGallery, container `xgallery-app`, SQLite) over to this server.

Run by hand, from apps/xgallery (or inside the image), one stage at a time. Every stage is safe to run again.

    python -m server.migrate_live copy    --live-data <live /data folder> --work <working folder>
    python -m server.migrate_live hash    --live-data ... --work ...
    python -m server.migrate_live import  --live-data ... --work ...
    python -m server.migrate_live verify  --work ...
    python -m server.migrate_live signin  --work ...
    python -m server.migrate_live all     --live-data ... --work ... [--dry-run]

    python -m server.migrate_live set-password --work ... --code <one time code>     (only when signin says so)

1. copy    The live database file (`gallery.db`, and its `-wal` when there is one) and every file under `media/` are
           copied whole into `<work>/copy`. The live folder is only ever opened for reading (`open(path, "rb")`,
           listing and stat): this script never opens the live database with SQLite, and never writes, moves,
           renames or deletes anything there. Mount it read only as well (`docker run -v <volume>:/live:ro`).
2. hash    SHA-256 of every file on the old side and of its copy. One difference (changed, missing, extra) stops
           the run and names the file; nothing is imported. The live app writing while the copy runs shows up here:
           stop the live container for the real run, or copy again.
3. import  Runs the hash check again first. Then reads only the copy (the database through a second scratch copy in
           `<work>/read`, so the hashed copy stays as it is) and writes albums, items, album places, favorites,
           share links and comments through the gallery's own store client (data-store@1: Postgres rows and the
           file store). Ids are made from the live ids and the file bytes, and a row that is already there is left
           as it is, so a second run adds nothing.
4. verify  Every file is read back from the file store and hashed against the copy (which matched the old side);
           counts of albums, items, favorites, share links and comments are compared, old against new.
5. signin  The live app keeps PBKDF2-SHA256 hashes, which this server's login checks as they are
           (`pbkdf2_sha256$...` in routes/auth.py), so the owner's sign-in is carried over without anyone typing
           a password. The value goes to a file only the owner of the process can read (`<work>/owner-password.env`),
           for the installer; it is never printed. When it cannot be carried (no single owner account, a forced
           password change, an unreadable hash) a one time code is shown on the screen only, good for 30 minutes,
           for `set-password`, which asks for the new password without echo.

`--dry-run` (with `all`): stages 1 and 2 and the report of what an import would do. Nothing is written to the store.

What is not carried, and said in the report: album PINs (another scheme; those albums come over private), item
links, comments on albums, likes, members, galleries, themes. Share links get new addresses (this server's tokens
are made from its own secret); each row keeps a fingerprint of the old token so old links can be redirected later.

Never logged: a password, a password hash, a token, a code. `Out.show_once` is the only way to the screen for those.
"""
from __future__ import annotations

import argparse
import base64
import getpass
import hashlib
import hmac
import os
import re
import secrets
import shutil
import sqlite3
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Callable, Iterable, Optional, TextIO

try:
    from . import store
    from .linknames import MAX_LEN, link_name, refusal
    from .routes import auth as auth_routes
    from .routes import library as library_routes
    from .routes import media as media_routes
    from .routes import share as share_routes
except ImportError:  # run with server/ itself on sys.path, as main.py does
    import store  # type: ignore[no-redef]
    from linknames import MAX_LEN, link_name, refusal  # type: ignore[no-redef]
    from routes import auth as auth_routes  # type: ignore[no-redef]
    from routes import library as library_routes  # type: ignore[no-redef]
    from routes import media as media_routes  # type: ignore[no-redef]
    from routes import share as share_routes  # type: ignore[no-redef]

DB_NAME = "gallery.db"
DB_FILES = (DB_NAME, DB_NAME + "-wal")  # `-shm` is an index SQLite rebuilds; it is not data and is not copied
MEDIA_DIR = "media"
LIVE_ROUNDS = 120_000  # the live app: pbkdf2Sync(password, salt, 120_000, 32, 'sha256'), salt used as text
CODE_TTL = 30 * 60
HASH_FILE = "owner-password.env"
USED_CODES = "used-codes.txt"
LOG_FILE = "migrate.log"
CHUNK = 1024 * 1024
STAGES = ("copy", "hash", "import", "verify", "signin")

ALBUMS, MEDIA, ITEMS = "xg_albums", "xg_media", "xg_album_items"
SHARES, COMMENTS = "xg_shares", "xg_comments"


class Stop(Exception):
    """A stage cannot go on; the message says why in plain words. Nothing after it runs."""


# --------------------------------------------------------------------------- what is said, and where


class Out:
    """Report lines go to stdout and to `<work>/migrate.log`. Secrets never come here: `show_once` writes them to
    the screen only. Anything registered with `hide` is also blanked should it ever reach a line."""

    def __init__(self, work: Optional[Path] = None, stream: Optional[TextIO] = None, screen: Optional[TextIO] = None):
        self.stream = stream or sys.stdout
        self.screen = screen
        self.log_path = work / LOG_FILE if work else None
        self._hidden: set[str] = set()

    def hide(self, value: Optional[str]) -> None:
        if value and len(value) >= 6:
            self._hidden.add(value)

    def line(self, text: str = "") -> None:
        for secret in self._hidden:
            text = text.replace(secret, "[hidden]")
        print(text, file=self.stream)
        if self.log_path:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.log_path, "a", encoding="utf-8") as fh:
                fh.write(f"{_now()} {text}\n")

    def show_once(self, text: str) -> None:
        """To the person at the keyboard only: the terminal itself when there is one, else stderr. Never the log."""
        if self.screen is not None:
            print(text, file=self.screen)
            return
        try:
            with open("/dev/tty", "w", encoding="utf-8") as tty:
                print(text, file=tty)
        except OSError:
            print(text, file=sys.stderr)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _iso(ms: Any) -> str:
    """The live app's integer milliseconds as this server's timestamps; a missing date becomes now."""
    try:
        if ms:
            return datetime.fromtimestamp(int(ms) / 1000, timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
    except (ValueError, OverflowError, OSError, TypeError):
        pass
    return _now()


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _short(seed: str, n: int = 12) -> str:
    return hashlib.sha256(seed.encode("utf-8")).hexdigest()[:n]


# --------------------------------------------------------------------------- stage 1 and 2: copy, hash


@dataclass
class Config:
    work: Path
    live: Optional[Path] = None
    fresh: bool = False
    dry_run: bool = False
    owner: str = ""
    check_password: bool = False
    code: str = ""
    out: Out = field(default_factory=Out)
    ask: Callable[[str], str] = getpass.getpass

    @property
    def copy_dir(self) -> Path:
        return self.work / "copy"

    def need_live(self) -> Path:
        if not self.live:
            raise Stop("This stage needs --live-data (the live app's data folder, the one holding gallery.db).")
        if not (self.live / DB_NAME).is_file():
            raise Stop(f"No {DB_NAME} in {self.live}. Point --live-data at the live app's data folder.")
        if self.entangled():
            raise Stop("The working folder and the live data folder must be apart: neither may be inside the other.")
        return self.live

    def entangled(self) -> bool:
        """The working folder is the live folder, inside it or around it: writing there could touch the old data."""
        if not self.live:
            return False
        live, work = self.live.resolve(), self.work.resolve()
        return work == live or live in work.parents or work in live.parents


def _files(root: Path) -> tuple[list[str], list[str]]:
    """(every data file under `root` as a relative posix path, the links that were left alone). Read only."""
    found = [name for name in DB_FILES if (root / name).is_file() and not (root / name).is_symlink()]
    skipped: list[str] = []
    media = root / MEDIA_DIR
    if media.is_dir():
        for folder, dirs, names in os.walk(media, followlinks=False):
            dirs.sort()
            for name in sorted(names):
                path = Path(folder) / name
                rel = path.relative_to(root).as_posix()
                if path.is_symlink() or not path.is_file():
                    skipped.append(rel)
                else:
                    found.append(rel)
    return found, skipped


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:  # read only: the one way this script opens a live file
        for chunk in iter(lambda: fh.read(CHUNK), b""):
            digest.update(chunk)
    return digest.hexdigest()


def stage_copy(cfg: Config) -> int:
    live, out = cfg.need_live(), cfg.out
    names, skipped = _files(live)
    cfg.copy_dir.mkdir(parents=True, exist_ok=True)
    copied = same = 0
    for rel in names:
        src, dst = live / rel, cfg.copy_dir / rel
        before = src.stat()
        if not cfg.fresh and dst.is_file():
            have = dst.stat()
            if have.st_size == before.st_size and have.st_mtime_ns == before.st_mtime_ns:
                same += 1
                continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        part = dst.with_name(dst.name + ".part")
        with open(src, "rb") as fin, open(part, "wb") as fout:
            shutil.copyfileobj(fin, fout, CHUNK)
        os.utime(part, ns=(before.st_atime_ns, before.st_mtime_ns))
        os.replace(part, dst)
        copied += 1
    # A file that is gone on the old side leaves the copy too (the copy is this script's own folder).
    extra = [rel for rel in _files(cfg.copy_dir)[0] if rel not in set(names)]
    for rel in extra:
        (cfg.copy_dir / rel).unlink()
    out.line(f"Copy: {len(names)} files on the old side; {copied} copied, {same} already copied and unchanged"
             + (f", {len(extra)} no longer there and taken out of the copy" if extra else "") + ".")
    for rel in skipped:
        out.line(f"Copy: left alone (a link or not a plain file): {rel}")
    return len(names)


def stage_hash(cfg: Config) -> dict[str, str]:
    """{relative path: sha256} once old and copy are the same, file for file. Stops on the first run with any
    difference, naming every file that differs."""
    live, out = cfg.need_live(), cfg.out
    old_names, _ = _files(live)
    new_names, _ = _files(cfg.copy_dir) if cfg.copy_dir.is_dir() else ([], [])
    problems = [f"not copied yet: {rel}" for rel in old_names if rel not in set(new_names)]
    problems += [f"in the copy but not on the old side: {rel}" for rel in new_names if rel not in set(old_names)]
    hashes: dict[str, str] = {}
    for rel in old_names:
        if rel not in set(new_names):
            continue
        old, new = sha256_file(live / rel), sha256_file(cfg.copy_dir / rel)
        if old != new:
            problems.append(f"differs from its copy: {rel}")
        hashes[rel] = new
    if problems:
        for p in problems:
            out.line(f"Hash: {p}")
        raise Stop(f"Hash check failed for {len(problems)} file(s), named above. Nothing was imported. "
                   "Run the copy stage again (with --fresh to copy everything anew); if the live app is in use, stop it first.")
    out.line(f"Hash: {len(hashes)} files, old side and copy are the same (SHA-256), the database included.")
    return hashes


# --------------------------------------------------------------------------- reading the copy


def read_copy(cfg: Config) -> dict[str, list[dict]]:
    """Every gallery table of the copied database as plain rows. SQLite opens a second scratch copy (`<work>/read`),
    so the hashed copy is never touched (opening a database in WAL mode rewrites it)."""
    scratch = cfg.work / "read"
    shutil.rmtree(scratch, ignore_errors=True)
    scratch.mkdir(parents=True)
    for name in DB_FILES:
        if (cfg.copy_dir / name).is_file():
            shutil.copyfile(cfg.copy_dir / name, scratch / name)
    if not (scratch / DB_NAME).is_file():
        raise Stop("There is no copied database yet. Run the copy stage first.")
    con = sqlite3.connect(scratch / DB_NAME)
    con.row_factory = sqlite3.Row
    try:
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        data = {}
        for name in ("albums", "media", "favorites", "album_links", "comments", "likes", "users"):
            data[name] = [dict(r) for r in con.execute(f"SELECT * FROM {name} ORDER BY id")] if name in tables else []
        return data
    except sqlite3.DatabaseError as e:
        raise Stop(f"The copied database cannot be read ({type(e).__name__}). Copy it again with the live app stopped.") from e
    finally:
        con.close()
        shutil.rmtree(scratch, ignore_errors=True)


# --------------------------------------------------------------------------- the plan: old rows -> new rows


@dataclass
class Plan:
    albums: dict[str, dict] = field(default_factory=dict)        # new album id -> row
    media: dict[str, dict] = field(default_factory=dict)         # new media id -> row (without thumb)
    sources: dict[str, str] = field(default_factory=dict)        # new media id -> relative path in the copy
    thumbs: dict[str, str] = field(default_factory=dict)         # new media id -> the live thumbnail's path
    items: dict[str, dict] = field(default_factory=dict)         # "<album>/<media>" -> row
    shares: dict[str, dict] = field(default_factory=dict)        # new share id -> row (without nonce and token)
    comments: dict[str, dict] = field(default_factory=dict)      # "media/<media>/<comment>" -> row
    favorites: set[str] = field(default_factory=set)             # new album ids
    old: dict[str, int] = field(default_factory=dict)            # counts on the old side
    notes: list[str] = field(default_factory=list)               # plain lines for the report
    problems: list[str] = field(default_factory=list)            # things that could not come over


def assign_link(title: str, slug: str, taken: Iterable[str]) -> tuple[str, Optional[str]]:
    """(link name, why it is not the album's plain name or None). The shared function makes the name; one that is
    taken or that the app uses itself gets a number added: `summer`, `summer-2`, `summer-3`."""
    taken = set(taken)
    base = link_name(title) or link_name(slug) or "album"
    why = "empty" if not link_name(title) else refusal(base, taken)
    if refusal(base, taken) is None:
        return base, why
    n = 2
    while True:
        suffix = f"-{n}"
        candidate = base[: MAX_LEN - len(suffix)].rstrip("-") + suffix
        if refusal(candidate, taken) is None:
            return candidate, why
        n += 1


def _rel_media(file_path: Any) -> Optional[str]:
    """`media.file_path` (relative to the live media folder) as a path inside the copy, or None when it is not one."""
    if not isinstance(file_path, str) or not file_path.strip():
        return None
    parts = PurePosixPath(file_path.replace("\\", "/")).parts
    if not parts or parts[0] == "/" or ".." in parts:
        return None
    return (PurePosixPath(MEDIA_DIR) / PurePosixPath(*parts)).as_posix()


def _head(path: Path) -> bytes:
    with open(path, "rb") as fh:
        return fh.read(512)


def build_plan(cfg: Config, data: dict[str, list[dict]], hashes: dict[str, str], existing_albums: dict[str, dict]) -> Plan:
    plan = Plan()
    cap = media_routes.max_upload_bytes()
    owners = {u["id"] for u in data["users"] if u.get("role") == "owner"}
    users = {u["id"]: u for u in data["users"]}

    # Albums: names and descriptions as they are; only `public` comes over public. Anything else, a visibility this
    # script does not know included, comes over private.
    album_ids: dict[Any, str] = {}
    taken = {str(a["link"]) for a in existing_albums.values() if a.get("link")}
    order = {a["id"]: n for n, a in enumerate(sorted(data["albums"], key=lambda a: (a.get("sort_order") or 0, a["id"])))}
    for a in data["albums"]:
        aid = f"a_live_{a['id']}"
        album_ids[a["id"]] = aid
        visibility = a.get("visibility")
        private = visibility != "public"
        title = str(a.get("title") or "").strip() or f"Album {a['id']}"
        row = {"id": aid, "title": title[:120], "description": str(a.get("description") or "")[:2000], "cover_media_id": None,
               "private": private, "link": None, "sort_order": order[a["id"]], "created_at": _iso(a.get("created_at")),
               "updated_at": _iso(a.get("updated_at") or a.get("created_at")), "live_id": a["id"]}
        kept = existing_albums.get(aid)
        if kept:
            row["link"] = kept.get("link")
        else:
            row["link"], why = assign_link(title, str(a.get("slug") or ""), taken)
            taken.add(row["link"])
            if why:
                reason = {"taken": "another album already has that link name", "reserved": "the app uses that name itself",
                          "empty": "its name has no letters or digits"}[why]
                plan.notes.append(f'Album "{title}": link name {row["link"]} ({reason}).')
        if visibility not in ("public", "draft", "published", "shared"):
            plan.notes.append(f'Album "{title}": its privacy is not known, so it comes over private.')
        if a.get("pin_hash"):
            plan.notes.append(f'Album "{title}": it had a PIN. The PIN is not carried; the album is private, set a password in Privacy and links.')
        plan.albums[aid] = row

    # Items: one media row per distinct file (the id comes from the bytes, as an upload's does), one album place each.
    media_ids: dict[Any, str] = {}
    positions: dict[str, int] = {}
    for m in sorted(data["media"], key=lambda m: (m.get("album_id") or 0, m.get("sort_order") or 0, m["id"])):
        rel = _rel_media(m.get("file_path"))
        name = f"item {m['id']} ({m.get('file_path')})"
        if not rel or rel not in hashes:
            plan.problems.append(f"{name}: its file is not on the old side, so it cannot come over.")
            continue
        path = cfg.copy_dir / rel
        size = path.stat().st_size
        if size == 0 or size > cap:
            plan.problems.append(f"{name}: " + ("the file is empty." if size == 0 else f"{size} bytes is more than the file store takes ({cap})."))
            continue
        digest = hashes[rel]
        mid = library_routes._media_id(digest)
        media_ids[m["id"]] = mid
        if mid in plan.media:
            plan.media[mid]["live_ids"].append(m["id"])
            plan.notes.append(f"{name}: the same file as item {plan.media[mid]['live_ids'][0]}; kept once, shown in each album it was in.")
        else:
            sniffed = media_routes.sniff(_head(path))
            kind, ctype = sniffed or ("video" if m.get("kind") == "video" else "photo", str(m.get("mime") or "application/octet-stream"))
            ext = media_routes._EXT.get(ctype) or re.sub(r"[^a-z0-9]", "", path.suffix.lower())[:8] or "bin"
            plan.media[mid] = {
                "id": mid, "kind": kind, "blob": f"media/{mid}/original.{ext}", "thumb": None, "content_type": ctype, "size": size,
                "width": m.get("width") or None, "height": m.get("height") or None, "duration": m.get("duration"),
                "caption": str(m.get("description") or m.get("title") or "").strip()[: media_routes.CAPTION_MAX],
                "filename": PurePosixPath(rel).name[:255], "sha256": digest, "created_at": _iso(m.get("created_at")), "live_ids": [m["id"]],
            }
            plan.sources[mid] = rel
            thumb = _rel_media(m.get("thumb_path"))
            if thumb and thumb in hashes:
                plan.thumbs[mid] = thumb
        aid = album_ids.get(m.get("album_id"))
        if not aid:
            plan.notes.append(f"{name}: its album is gone; it comes over into the library, in no album.")
            continue
        key = f"{aid}/{mid}"
        if key not in plan.items:
            positions[aid] = positions.get(aid, -1) + 1
            plan.items[key] = {"album_id": aid, "media_id": mid, "kind": plan.media[mid]["kind"], "position": positions[aid],
                               "added_at": _iso(m.get("created_at"))}
    for a in data["albums"]:
        cover = media_ids.get(a.get("cover_media_id"))
        if cover and f"{album_ids[a['id']]}/{cover}" in plan.items:
            plan.albums[album_ids[a["id"]]]["cover_media_id"] = cover

    # Favorites: the owner's (the new gallery has one owner). A favorite is `favorite_at` on the album row.
    mine = [f for f in data["favorites"] if not users or f.get("user_id") in owners]
    for f in mine:
        aid = album_ids.get(f.get("album_id"))
        if aid:
            plan.favorites.add(aid)
            plan.albums[aid].setdefault("favorite_at", _iso(f.get("created_at")))
    if len(mine) != len(data["favorites"]):
        plan.notes.append(f"{len(data['favorites']) - len(mine)} favorite(s) of other accounts are not carried (the new gallery has one owner).")

    # Share links: whole-album links. The new address is made from this server's secret at import.
    album_links = [l for l in data["album_links"] if l.get("media_id") is None]
    for l in album_links:
        aid = album_ids.get(l.get("album_id"))
        if not aid:
            plan.problems.append(f"share link {l['id']}: its album is gone.")
            continue
        sid = "s_" + _short(f"xgallery-live-link:{l['id']}")
        revoked = l.get("revoked_at") is not None
        plan.shares[sid] = {"id": sid, "album_id": aid, "label": str(l.get("label") or "")[: share_routes.LABEL_MAX], "revoked": revoked,
                            "created_at": _iso(l.get("created_at")), "revoked_at": _iso(l["revoked_at"]) if revoked else None,
                            "last_used_at": None, "live_id": l["id"],
                            "live_token": "sha256:" + hashlib.sha256(str(l.get("token") or "").encode("utf-8")).hexdigest()}
    item_links = len(data["album_links"]) - len(album_links)
    if item_links:
        plan.notes.append(f"{item_links} link(s) to a single photo or video are not carried (the new gallery shares albums).")
    if plan.shares:
        plan.notes.append(f"{len(plan.shares)} share link(s) get new addresses; copy them again from Privacy and links.")

    # Comments on photos and videos, with who wrote them and when. A comment held for approval comes over hidden.
    on_media = [c for c in data["comments"] if c.get("media_id") is not None]
    for c in on_media:
        mid = media_ids.get(c.get("media_id"))
        if not mid:
            plan.problems.append(f"comment {c['id']}: its photo or video did not come over.")
            continue
        user = users.get(c.get("user_id")) or {}
        by_owner = c.get("user_id") in owners
        cid = "c_" + _short(f"xgallery-live-comment:{c['id']}")
        name = str(user.get("display_name") or user.get("username") or "").strip()[:40] or "Guest"
        plan.comments[f"media/{mid}/{cid}"] = {
            "id": cid, "target_type": "media", "target_id": mid, "author": "owner" if by_owner else "visitor", "name": name,
            "text": str(c.get("body") or ""), "visitor_id": "owner" if by_owner else f"live_user_{c.get('user_id')}",
            "hidden": c.get("approved") == 0, "created_at": _iso(c.get("created_at")), "ip_hash": None, "live_id": c["id"]}
    if len(on_media) != len(data["comments"]):
        plan.notes.append(f"{len(data['comments']) - len(on_media)} comment(s) on albums are not carried (the new gallery has comments on photos and videos).")
    if data["likes"]:
        plan.notes.append(f"{len(data['likes'])} like(s) by members are not carried.")

    plan.old = {"albums": len(data["albums"]), "items": len(data["media"]), "favorites": len(mine),
                "share links": len(album_links), "comments": len(on_media)}
    return plan


def _report_plan(out: Out, plan: Plan) -> None:
    public = sum(1 for a in plan.albums.values() if not a["private"])
    out.line(f"Old side: {plan.old['albums']} albums ({public} public, {len(plan.albums) - public} private here), "
             f"{plan.old['items']} items, {plan.old['favorites']} favorites, {plan.old['share links']} share links, "
             f"{plan.old['comments']} comments.")
    for a in plan.albums.values():
        out.line(f'  Album "{a["title"]}": {"private" if a["private"] else "public"}, link name {a["link"]}')
    for note in plan.notes:
        out.line(f"  Note: {note}")
    for problem in plan.problems:
        out.line(f"  Cannot come over: {problem}")


def _existing_albums() -> dict[str, dict]:
    if not store.configured():
        return {}
    return {str(a.get("id")): a for a in store.table(ALBUMS).list() if isinstance(a, dict)}


def _plan(cfg: Config, hashes: dict[str, str]) -> Plan:
    return build_plan(cfg, read_copy(cfg), hashes, _existing_albums())


def _copy_hashes(cfg: Config) -> dict[str, str]:
    """Hashes of the copy alone (verify runs without the live folder; the copy matched the old side at import)."""
    names, _ = _files(cfg.copy_dir) if cfg.copy_dir.is_dir() else ([], [])
    if DB_NAME not in names:
        raise Stop("There is no copy yet. Run the copy stage first.")
    return {rel: sha256_file(cfg.copy_dir / rel) for rel in names}


# --------------------------------------------------------------------------- stage 3: import


def _thumbnail(cfg: Config, plan: Plan, mid: str, data: bytes) -> tuple[Optional[bytes], Optional[int], Optional[int]]:
    """A JPEG thumbnail the way an upload makes one: from the photo itself, or from the live app's own thumbnail
    (a video's poster). None when Pillow is not installed where this runs."""
    if plan.media[mid]["kind"] == "photo":
        thumb, width, height = media_routes.photo_thumbnail(data)
        if thumb:
            return thumb, width, height
    if mid in plan.thumbs:
        thumb, _, _ = media_routes.photo_thumbnail((cfg.copy_dir / plan.thumbs[mid]).read_bytes())
        return thumb, None, None
    return None, None, None


def stage_import(cfg: Config) -> Plan:
    out = cfg.out
    hashes = stage_hash(cfg)  # the gate: old and copy must be the same before anything is written
    if not store.configured():
        raise Stop("The data store is not set up here: AXF_DATA_URL and AXF_DATA_TOKEN must be set (the gallery's own).")
    plan = _plan(cfg, hashes)
    if plan.shares:
        try:
            share_routes._share_secret()
        except Exception:
            raise Stop("Share links need the server's secret to make their new addresses: set XGALLERY_SECRET "
                       "(the same value the gallery runs with), then run import again. Nothing was imported.") from None
    _report_plan(out, plan)
    added = {"albums": 0, "items": 0, "album places": 0, "share links": 0, "comments": 0}
    no_thumb = 0

    # Bytes first, then the item's row, then the things that point at it: a run that dies half-way is finished by the next.
    for mid, row in plan.media.items():
        have = store.table(MEDIA).get(mid)
        if library_routes._stored_whole(have, row["sha256"]):
            continue
        data = (cfg.copy_dir / plan.sources[mid]).read_bytes()
        if hashlib.sha256(data).hexdigest() != row["sha256"]:
            raise Stop(f"{plan.sources[mid]} changed in the copy while importing. Run copy and hash again.")
        thumb, width, height = _thumbnail(cfg, plan, mid, data)
        store.blobs.put(row["blob"], data, row["content_type"])
        if thumb:
            row["thumb"] = f"media/{mid}/thumb.jpg"
            store.blobs.put(row["thumb"], thumb, media_routes.THUMB_TYPE)
        else:
            no_thumb += 1
        row["width"], row["height"] = row["width"] or width, row["height"] or height
        store.table(MEDIA).put(mid, {**(have or {}), **row})
        added["items"] += len(row["live_ids"])
    for aid, row in plan.albums.items():
        if store.table(ALBUMS).get(aid) is None:
            store.table(ALBUMS).put(aid, row)
            added["albums"] += 1
    for key, row in plan.items.items():
        if store.table(ITEMS).get(key) is None:
            store.table(ITEMS).put(key, row)
            added["album places"] += 1
    for sid, row in plan.shares.items():
        if store.table(SHARES).get(sid) is None:
            share = {**row, "nonce": secrets.token_urlsafe(16)}
            share["token"] = share_routes._fingerprint(share_routes.make_token(share))
            store.table(SHARES).put(sid, share)
            added["share links"] += 1
    for key, row in plan.comments.items():
        if store.table(COMMENTS).get(key) is None:
            store.table(COMMENTS).put(key, row)
            added["comments"] += 1

    out.line("Import: added " + ", ".join(f"{n} {what}" for what, n in added.items()) + ". What was already there was left as it is.")
    if no_thumb:
        out.line(f"Import: {no_thumb} item(s) have no thumbnail (Pillow is not installed where this ran, or could not read them); "
                 "run it in the gallery's image.")
    return plan


# --------------------------------------------------------------------------- stage 4: verify


def stage_verify(cfg: Config, plan: Optional[Plan] = None) -> list[str]:
    """Every mismatch between the old side and the store, in plain lines ([] = all there). Prints the report."""
    out = cfg.out
    if not store.configured():
        raise Stop("The data store is not set up here: AXF_DATA_URL and AXF_DATA_TOKEN must be set.")
    plan = plan or _plan(cfg, _copy_hashes(cfg))
    wrong = list(plan.problems)
    new = {"albums": 0, "items": 0, "favorites": 0, "share links": 0, "comments": 0}
    files = 0
    for mid, row in plan.media.items():
        have = store.table(MEDIA).get(mid)
        blob = store.blobs.get(row["blob"]) if have else None
        if not have or blob is None:
            wrong.append(f"{plan.sources[mid]}: not in the file store.")
            continue
        if hashlib.sha256(blob[0]).hexdigest() != row["sha256"]:
            wrong.append(f"{plan.sources[mid]}: the file in the file store differs from the old one.")
            continue
        files += 1
        new["items"] += len(row["live_ids"])
    for aid, row in plan.albums.items():
        have = store.table(ALBUMS).get(aid)
        if not have:
            wrong.append(f'album "{row["title"]}": not there.')
            continue
        new["albums"] += 1
        if row["private"] and not have.get("private"):
            wrong.append(f'album "{row["title"]}": private on the old side, public here.')
        if aid in plan.favorites:
            if have.get("favorite_at"):
                new["favorites"] += 1
            else:
                wrong.append(f'album "{row["title"]}": was a favorite, is not marked here.')
    for key in plan.items:
        if store.table(ITEMS).get(key) is None:
            wrong.append(f"album place {key}: not there.")
    for name, table, rows in (("share links", SHARES, plan.shares), ("comments", COMMENTS, plan.comments)):
        for key in rows:
            if store.table(table).get(key) is None:
                wrong.append(f"{name[:-1]} {key}: not there.")
            else:
                new[name] += 1
    out.line("Verify: old against new")
    for what in ("albums", "items", "favorites", "share links", "comments"):
        mark = "same" if plan.old[what] == new[what] else "DIFFERENT"
        out.line(f"  {what}: old {plan.old[what]}, new {new[what]} ({mark})")
        if plan.old[what] != new[what] and not any(what[:-1] in w or what in w for w in wrong):
            wrong.append(f"{what}: old {plan.old[what]}, new {new[what]}.")
    out.line(f"  files: {files} of {len(plan.media)} read back from the file store with the old hash"
             + (f" ({plan.old['items'] - len(plan.media) - len([p for p in plan.problems if p.startswith('item ')])} more were the same file twice)"
                if plan.old["items"] > len(plan.media) + len([p for p in plan.problems if p.startswith("item ")]) else "") + ".")
    for w in wrong:
        out.line(f"  Mismatch: {w}")
    out.line("Verify: everything is there." if not wrong else f"Verify: {len(wrong)} mismatch(es), listed above.")
    return wrong


# --------------------------------------------------------------------------- stage 5: sign-in


def carried_hash(user: dict) -> Optional[str]:
    """The live account's password hash in the form this server's login checks as it is, or None when it cannot be.
    Live: PBKDF2-SHA256, 120,000 rounds, 32 bytes, hex, the salt used as the text it is stored as."""
    digest, salt = user.get("password_hash"), user.get("salt")
    if not isinstance(digest, str) or not isinstance(salt, str) or not salt or not re.fullmatch(r"[0-9a-f]{64}", digest):
        return None
    stored = f"pbkdf2_sha256${LIVE_ROUNDS}${_b64(salt.encode('utf-8'))}${_b64(bytes.fromhex(digest))}"
    try:
        auth_routes._derive("", stored)  # the framework reads it
    except (ValueError, TypeError):
        return None
    return stored


def _write_hash(cfg: Config, stored: str) -> Path:
    """The value for the installer, in a file only this user can read. Single quotes: the value holds `$`."""
    path = cfg.work / HASH_FILE
    cfg.work.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        os.fchmod(fh.fileno(), 0o600)
        fh.write(f"{auth_routes.HASH_ENV}='{stored}'\n")
    return path


def _installer_lines(out: Out, path: Path) -> None:
    out.line(f"Sign-in: saved for the installer in {path} (only this user can read it). To use it, once:")
    out.line(f"  set -a; . {path}; set +a; bash deploy/install-xgallery.sh; rm {path}")


def _code_secret() -> bytes:
    secret = os.environ.get("XGALLERY_SECRET", "")
    if len(secret) < 16:
        raise Stop("A one time code needs the server's secret: set XGALLERY_SECRET (the value the gallery runs with) and run this again.")
    return hmac.new(secret.encode("utf-8"), b"xgallery set password", hashlib.sha256).digest()


def make_code(now: Optional[float] = None) -> str:
    """`<expiry>.<nonce>.<mac>`: carries its own end time, signed with the server's secret; used once (`_use_code`)."""
    body = f"{int((now or time.time()) + CODE_TTL)}.{secrets.token_urlsafe(12)}"
    return f"{body}.{_b64(hmac.new(_code_secret(), body.encode('ascii'), hashlib.sha256).digest())}"


def _use_code(cfg: Config, code: str, now: Optional[float] = None) -> None:
    parts = (code or "").strip().split(".")
    bad = Stop("That code is not good: it is wrong, used already or past its 30 minutes. Run the signin stage for a new one.")
    if len(parts) != 3 or not parts[0].isdigit():
        raise bad
    body = f"{parts[0]}.{parts[1]}"
    want = _b64(hmac.new(_code_secret(), body.encode("ascii", "ignore"), hashlib.sha256).digest())
    if not hmac.compare_digest(want.encode(), parts[2].encode("ascii", "ignore")) or int(parts[0]) < (now or time.time()):
        raise bad
    mark = hashlib.sha256(body.encode("ascii")).hexdigest()
    used = cfg.work / USED_CODES
    if used.is_file() and mark in used.read_text(encoding="utf-8").split():
        raise bad
    cfg.work.mkdir(parents=True, exist_ok=True)
    with open(used, "a", encoding="utf-8") as fh:
        fh.write(mark + "\n")


def _owner_account(cfg: Config, users: list[dict]) -> tuple[Optional[dict], str]:
    """(the live account that is Brett's sign-in, or None; why not)."""
    if cfg.owner:
        found = [u for u in users if u.get("username") == cfg.owner]
        if not found:
            return None, f"there is no live account named {cfg.owner}"
    else:
        found = [u for u in users if u.get("role") == "owner" and not u.get("disabled") and u.get("status") in (None, "", "active")]
        if not found:
            return None, "the live app has no working owner account"
        if len(found) > 1:
            return None, f"the live app has {len(found)} owner accounts; say which one with --owner <username>"
    user = found[0]
    if user.get("disabled"):
        return None, "that account is switched off"
    if user.get("must_change_password"):
        return None, "that account was waiting for a forced password change"
    return user, ""


def stage_signin(cfg: Config) -> bool:
    """True when the live sign-in was carried over; False when a one time code for `set-password` was shown."""
    out = cfg.out
    _copy_hashes(cfg)  # there is a copy; the live data is not read here
    user, why = _owner_account(cfg, read_copy(cfg)["users"])
    stored = carried_hash(user) if user else None
    if user and not stored:
        why = "its stored password is not in a form this server can check"
    if stored:
        out.hide(stored)
        out.hide(str(user.get("password_hash")))
        if cfg.check_password:
            typed = cfg.ask("The password you sign in to the live gallery with (not shown, not kept): ")
            out.hide(typed)
            if not auth_routes.verify_password(typed, stored):
                stored, why = None, "the password typed does not open the carried sign-in"
    if stored:
        path = _write_hash(cfg, stored)
        out.line(f"Sign-in: carried over as it is (live account {user.get('username')}). The same password works; nothing was typed or printed.")
        _installer_lines(out, path)
        return True
    code = make_code()
    out.hide(code)
    out.line(f"Sign-in: cannot be carried over ({why}). A one time code to set a new password was shown on the screen only; "
             f"it works once, for {CODE_TTL // 60} minutes.")
    out.show_once(f"\nSet a new password (asked without echo), within {CODE_TTL // 60} minutes:\n"
                  f"  python -m server.migrate_live set-password --work {cfg.work} --code {code}\n")
    return False


def set_password(cfg: Config) -> None:
    out = cfg.out
    out.hide(cfg.code)
    _use_code(cfg, cfg.code)
    first = cfg.ask("New owner password (not shown): ")
    out.hide(first)
    if len(first) < 8 or len(first) > auth_routes.MAX_PASSWORD_CHARS:
        raise Stop("The password must be 8 characters or more. Nothing was set; run the signin stage for a new code.")
    if not hmac.compare_digest(first.encode(), cfg.ask("The same password again: ").encode()):
        raise Stop("The two did not match. Nothing was set; run the signin stage for a new code.")
    stored = auth_routes.hash_password(first)
    out.hide(stored)
    path = _write_hash(cfg, stored)
    out.line("Sign-in: a new password is set. It was not printed or kept; only its hash was written.")
    _installer_lines(out, path)


# --------------------------------------------------------------------------- command line


def run(cfg: Config, stage: str) -> int:
    """0 = done; 1 = stopped or mismatches (the reason is in the report)."""
    out = cfg.out
    if cfg.entangled():
        out.log_path = None  # not even the log is written next to the old data
        out.line("Stopped: the working folder and the live data folder must be apart: neither may be inside the other.")
        return 1
    try:
        if stage == "set-password":
            set_password(cfg)
        elif stage == "copy":
            stage_copy(cfg)
        elif stage == "hash":
            stage_hash(cfg)
        elif stage == "import":
            stage_import(cfg)
        elif stage == "verify":
            return 1 if stage_verify(cfg) else 0
        elif stage == "signin":
            stage_signin(cfg)
        elif stage == "all":
            stage_copy(cfg)
            if cfg.dry_run:
                plan = _plan(cfg, stage_hash(cfg))
                _report_plan(out, plan)
                out.line("Dry run: copied and hashed only. Nothing was imported and the sign-in was not touched.")
                return 0
            plan = stage_import(cfg)
            wrong = stage_verify(cfg, plan)
            if wrong:
                out.line("Stopped before the sign-in: put the mismatches right first.")
                return 1
            stage_signin(cfg)
        else:
            raise Stop(f"Unknown stage: {stage}")
    except Stop as stop:
        out.line(f"Stopped: {stop}")
        return 1
    except store.StoreError as e:
        out.line(f"Stopped: the data store answered {e.code} ({e.message}). Run the stage again; what is already there is kept.")
        return 1
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    p = argparse.ArgumentParser(prog="python -m server.migrate_live", description="Bring the live X Gallery over, in stages.")
    p.add_argument("stage", choices=STAGES + ("all", "set-password"))
    p.add_argument("--live-data", help="the live app's data folder (holds gallery.db and media/); only ever read")
    p.add_argument("--work", required=True, help="working folder for the copy, the log and the sign-in file")
    p.add_argument("--dry-run", action="store_true", help="with `all`: copy, hash and report; import nothing")
    p.add_argument("--fresh", action="store_true", help="copy every file again, also the ones that look unchanged")
    p.add_argument("--owner", default="", help="the live account that is the owner, when there is more than one")
    p.add_argument("--check-password", action="store_true", help="signin: ask for the live password and try it (no echo)")
    p.add_argument("--code", default="", help="set-password: the one time code the signin stage showed")
    a = p.parse_args(argv)
    if a.dry_run and a.stage != "all":
        p.error("--dry-run goes with the stage `all`")
    work = Path(a.work)
    cfg = Config(work=work, live=Path(a.live_data) if a.live_data else None, fresh=a.fresh, dry_run=a.dry_run,
                 owner=a.owner, check_password=a.check_password, code=a.code, out=Out(work))
    return run(cfg, a.stage)


if __name__ == "__main__":
    sys.exit(main())
