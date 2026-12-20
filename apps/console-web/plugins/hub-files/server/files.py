"""File storage for James's hub: files of any size, uploaded in resumable pieces, listed, renamed, sorted, searched and
deleted, under a disk quota with a warning before it is full. Mounted with the plugin at /api/plugins/hub-files/files/.

  GET    files                    every file (q = words its name holds, sort = newest|oldest|name|largest|smallest)
                                  and the storage line (used, quota, level ok | warn | full)
  GET    files/storage            the storage line only
  POST   files/rename             rename a file                     { name, to }
  DELETE files/one                delete a file                     name (query)
  GET    files/download           the file itself                   name, inline (Range requests work)
  GET    files/uploads            uploads still arriving
  POST   files/uploads            start or pick up an upload        { name, size }
  GET    files/uploads/{uid}      where an upload stands (its offset)
  PUT    files/uploads/{uid}      add a piece                       offset (query), the bytes as the body
  DELETE files/uploads/{uid}      cancel an upload
  GET    files/settings           the quota and the warning point
  PUT    files/settings           change them                       { quotaBytes, warnPercent }

An upload: POST files/uploads with the name and size; then PUT the pieces in order (chunkSize from the answer), each
with the offset it starts at. The piece that completes the file answers done with the file. After a dropped connection,
a reload or a console restart, POST files/uploads again with the same name and size (or GET files/uploads/{uid}) says
where it stands and the upload goes on from there. A piece at the wrong offset is refused with the right one (409).

Storage is plain files on disk (no index, no state file): <root>/store/<name> is a finished file and
<root>/store/.parts/<id>.<size>/<name> an upload still arriving, whose length is how far it got. The quota counts the
finished files plus the full size of every upload under way, so an upload is refused at its start (507) rather than
halfway. The quota and warning point are one small document read and written through the data layer (data-store@1).

  AXF_MCP_FILES_DIR   the storage folder (default: the plugin's data folder, files/)
"""
from __future__ import annotations

import asyncio
import hashlib
import mimetypes
import os
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

import data_store

router = APIRouter()

FOLDER = "hub-files"
# Where James's hub kept its data before it was split into plugins (Dec 2026): read once, then moved here.
MOVED_FROM = "mcp-client"  # axf-not-plugin:mcp-client (an old data folder name, not a plugin reference)
SETTINGS_DOC = "files-settings.json"
PARTS = ".parts"
MAX_NAME_BYTES = 200
CHUNK_BYTES = 8 * 1024 * 1024
MAX_CHUNK_BYTES = 64 * 1024 * 1024
WRITE_BUFFER_BYTES = 1024 * 1024
STALE_PART_DAYS = 7
GB = 1024 ** 3
DEFAULTS = {"quotaBytes": 20 * GB, "warnPercent": 90}
SORTS = ("newest", "oldest", "name", "largest", "smallest")

_locks: dict[str, asyncio.Lock] = {}


class FilesError(Exception):
    def __init__(self, status: int, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.status, self.message, self.extra = status, message, extra


def _refuse(e: FilesError) -> HTTPException:
    return HTTPException(e.status, {"message": e.message, **e.extra} if e.extra else e.message)


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def clean_name(raw: Any, what: str = "file name") -> str:
    """One file name as given, or a refusal: never a path, nothing hidden, no control characters."""
    s = str(raw if raw is not None else "").strip()
    if not s:
        raise FilesError(400, f"The {what} is empty.")
    if "/" in s or "\\" in s:
        raise FilesError(400, f"The {what} can't contain a slash.")
    if any(ord(c) < 32 or ord(c) == 127 for c in s):
        raise FilesError(400, f"The {what} can't contain control characters.")
    if s.startswith("."):
        raise FilesError(400, f"The {what} can't start with a dot.")
    if len(s.encode("utf-8")) > MAX_NAME_BYTES:
        raise FilesError(400, f"The {what} is too long (at most {MAX_NAME_BYTES} bytes).")
    return s


# ── settings: the quota and when to warn ───────────────────────────────────────────────────────────────────────────

def read_settings() -> dict[str, int]:
    saved = data_store.plugin(FOLDER).read_json_moved(SETTINGS_DOC, {}, MOVED_FROM)
    out = dict(DEFAULTS)
    if isinstance(saved, dict):
        for k in DEFAULTS:
            v = saved.get(k)
            if isinstance(v, int) and not isinstance(v, bool):
                out[k] = v
    return out


def write_settings(quota: Any = None, warn: Any = None) -> dict[str, int]:
    cur = read_settings()
    if quota is not None:
        if isinstance(quota, bool) or not isinstance(quota, int) or quota < 0:
            raise FilesError(400, "quotaBytes is a whole number of bytes (0 = no quota).")
        cur["quotaBytes"] = quota
    if warn is not None:
        if isinstance(warn, bool) or not isinstance(warn, int) or not 1 <= warn <= 100:
            raise FilesError(400, "warnPercent is a whole number from 1 to 100.")
        cur["warnPercent"] = warn
    data_store.plugin(FOLDER).write_json(SETTINGS_DOC, {"$axf": "mcp-files-settings@1", **cur})
    return cur


# ── the store ──────────────────────────────────────────────────────────────────────────────────────────────────────

class Store:
    def __init__(self, root: Path) -> None:
        self.dir = Path(root)
        self.parts = self.dir / PARTS

    def _row(self, p: Path, st: os.stat_result) -> dict[str, Any]:
        return {"name": p.name, "size": st.st_size, "modified": _iso(st.st_mtime),
                "type": mimetypes.guess_type(p.name)[0] or "application/octet-stream"}

    def _entries(self) -> list[os.DirEntry[str]]:
        if not self.dir.is_dir():
            return []
        with os.scandir(self.dir) as it:
            return [e for e in it if not e.name.startswith(".") and not e.is_symlink() and e.is_file()]

    def list(self, q: str = "", sort: str = "newest") -> list[dict[str, Any]]:
        words = [w for w in str(q or "").lower().split() if w]
        rows = [self._row(Path(e.path), e.stat()) for e in self._entries()]
        rows = [r for r in rows if all(w in r["name"].lower() for w in words)]
        key = {"newest": lambda r: r["modified"], "oldest": lambda r: r["modified"], "name": lambda r: r["name"].lower(),
               "largest": lambda r: r["size"], "smallest": lambda r: r["size"]}.get(sort)
        if key is None:
            raise FilesError(400, f"sort is one of: {', '.join(SORTS)}.")
        return sorted(rows, key=key, reverse=sort in ("newest", "largest"))

    def get(self, name: Any) -> tuple[Path, dict[str, Any]]:
        n = clean_name(name)
        p = self.dir / n
        if p.is_symlink() or not p.is_file():
            raise FilesError(404, f"No file {n}.")
        return p, self._row(p, p.stat())

    def rename(self, name: Any, to: Any) -> dict[str, Any]:
        src, row = self.get(name)
        n = clean_name(to, "new name")
        dst = self.dir / n
        if dst == src:
            return {**row, "changed": False}
        if dst.exists():
            raise FilesError(409, f"There is already a file called {n}.")
        os.rename(src, dst)
        return {**self._row(dst, dst.stat()), "from": row["name"], "changed": True}

    def delete(self, name: Any) -> dict[str, Any]:
        p, row = self.get(name)
        p.unlink()
        return {"name": row["name"], "size": row["size"], "deleted": True}

    # uploads

    @staticmethod
    def upload_id(name: str, size: int) -> str:
        return hashlib.sha256(f"{name}\0{size}".encode("utf-8")).hexdigest()[:24]

    def _part_dir(self, uid: str) -> Path | None:
        if not (len(uid) == 24 and all(c in "0123456789abcdef" for c in uid)) or not self.parts.is_dir():
            return None
        return next((d for d in self.parts.glob(f"{uid}.*") if d.is_dir()), None)

    def _part(self, uid: str) -> tuple[Path, str, int]:
        d = self._part_dir(uid)
        found = [p for p in d.iterdir() if p.is_file()] if d else []
        if not d or len(found) != 1 or not d.name.rpartition(".")[2].isdigit():
            raise FilesError(404, "No such upload. It finished, was cancelled, or never started: start it again.")
        return found[0], found[0].name, int(d.name.rpartition(".")[2])

    def _upload_row(self, uid: str) -> dict[str, Any]:
        part, name, size = self._part(uid)
        st = part.stat()
        return {"id": uid, "name": name, "size": size, "offset": st.st_size, "done": False,
                "chunkSize": CHUNK_BYTES, "maxChunk": MAX_CHUNK_BYTES, "touched": _iso(st.st_mtime)}

    def uploads(self) -> list[dict[str, Any]]:
        out = []
        for d in (sorted(self.parts.iterdir()) if self.parts.is_dir() else []):
            try:
                out.append(self._upload_row(d.name.partition(".")[0]))
            except FilesError:
                continue
        return out

    def clear_stale(self, now: float | None = None) -> int:
        cut = (now or time.time()) - STALE_PART_DAYS * 86400
        n = 0
        for d in (list(self.parts.iterdir()) if self.parts.is_dir() else []):
            newest = max([p.stat().st_mtime for p in d.iterdir()] + [d.stat().st_mtime]) if d.is_dir() else 0
            if d.is_dir() and newest < cut:
                shutil.rmtree(d, ignore_errors=True)
                n += 1
        return n

    def storage(self, settings: dict[str, int] | None = None) -> dict[str, Any]:
        """used = finished files + the full size of every upload under way (what they will take)."""
        s = settings or read_settings()
        files = self._entries()
        stored = sum(e.stat().st_size for e in files)
        pending = sum(u["size"] for u in self.uploads())
        used = stored + pending
        quota, warn = s["quotaBytes"], s["warnPercent"]
        level = "ok"
        if quota:
            if used >= quota:
                level = "full"
            elif used * 100 >= quota * warn:
                level = "warn"
        base = self.dir if self.dir.is_dir() else self.dir.parent if self.dir.parent.is_dir() else Path("/")
        return {"files": len(files), "stored": stored, "pending": pending, "used": used, "quota": quota, "warnPercent": warn,
                "left": max(0, quota - used) if quota else None, "level": level, "free": shutil.disk_usage(base).free}

    def start(self, name: Any, size: Any) -> dict[str, Any]:
        n = clean_name(name)
        if isinstance(size, bool) or not isinstance(size, int) or size < 0:
            raise FilesError(400, "size is the file's length in bytes.")
        uid = self.upload_id(n, size)
        if self._part_dir(uid):
            return {**self._upload_row(uid), "resumed": True}
        self.clear_stale()
        st = self.storage()
        if st["quota"] and st["used"] + size > st["quota"]:
            raise FilesError(507, f"Over the storage quota: this file needs {size} bytes and {st['left']} are left.", left=st["left"], quota=st["quota"])
        self.dir.mkdir(parents=True, exist_ok=True)
        if size > st["free"]:
            raise FilesError(507, f"Not enough disk space: the file is {size} bytes and {st['free']} are free.", free=st["free"])
        d = self.parts / f"{uid}.{size}"
        d.mkdir(parents=True, exist_ok=True)
        (d / n).touch()
        if size == 0:
            return self.finish(uid)
        return {**self._upload_row(uid), "resumed": False}

    def status(self, uid: str) -> dict[str, Any]:
        return self._upload_row(uid)

    def open_part(self, uid: str, offset: Any, length: int | None) -> tuple[Any, int, int]:
        part, _, size = self._part(uid)
        have = part.stat().st_size
        if isinstance(offset, bool) or not isinstance(offset, int) or offset != have:
            raise FilesError(409, f"This upload stands at byte {have}. Send the piece that starts there.", offset=have, size=size)
        room = size - have
        if length is not None and length > min(room, MAX_CHUNK_BYTES):
            raise FilesError(413, f"The piece is too big: at most {min(room, MAX_CHUNK_BYTES)} bytes fit here.", offset=have, size=size)
        return open(part, "ab"), have, room

    def cut_part(self, uid: str, length: int) -> None:
        part, _, _ = self._part(uid)
        os.truncate(part, length)

    def finish(self, uid: str) -> dict[str, Any]:
        """Move a complete part into the store; a name already taken gets a number: report (2).pdf."""
        part, name, size = self._part(uid)
        have = part.stat().st_size
        if have != size:
            raise FilesError(409, f"This upload stands at byte {have} of {size}.", offset=have, size=size)
        d = self._part_dir(uid)
        assert d is not None
        dst = self.dir / name
        stem, dot, ext = name.rpartition(".")
        if not stem:
            stem, dot, ext = name, "", ""
        i = 2
        while dst.exists():
            dst = self.dir / f"{stem} ({i}){dot}{ext}"
            i += 1
        with open(part, "rb") as fh:
            os.fsync(fh.fileno())
        os.replace(part, dst)
        shutil.rmtree(d, ignore_errors=True)
        return {"id": uid, "done": True, "offset": size, "size": size, "file": self._row(dst, dst.stat())}

    def cancel(self, uid: str) -> dict[str, Any]:
        _, name, _ = self._part(uid)
        d = self._part_dir(uid)
        assert d is not None
        shutil.rmtree(d)
        return {"id": uid, "name": name, "cancelled": True}


def store() -> Store:
    env = os.environ.get("AXF_MCP_FILES_DIR")
    return Store(Path(env) if env else data_store.plugin(FOLDER).move_dir_from("files", MOVED_FROM))


async def _call(fn, *args: Any) -> Any:
    try:
        return await run_in_threadpool(fn, *args)
    except FilesError as e:
        raise _refuse(e) from None


# ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

@router.get("/files")
async def list_files(q: str = "", sort: str = "newest") -> dict[str, Any]:
    s = store()
    files = await _call(s.list, q, sort)
    return {"files": files, "storage": await _call(s.storage), "sorts": list(SORTS)}


@router.get("/files/storage")
async def storage() -> dict[str, Any]:
    return await _call(store().storage)


class RenameIn(BaseModel):
    name: str
    to: str


@router.post("/files/rename")
async def rename(body: RenameIn) -> dict[str, Any]:
    return {"file": await _call(store().rename, body.name, body.to)}


@router.delete("/files/one")
async def delete(name: str) -> dict[str, Any]:
    return await _call(store().delete, name)


@router.get("/files/download")
async def download(name: str, inline: bool = False) -> Any:
    p, row = await _call(store().get, name)
    return FileResponse(p, media_type=row["type"], filename=row["name"], content_disposition_type="inline" if inline else "attachment")


@router.get("/files/uploads")
async def uploads() -> dict[str, Any]:
    return {"uploads": await _call(store().uploads)}


class StartIn(BaseModel):
    name: str
    size: int


@router.post("/files/uploads")
async def start(body: StartIn) -> dict[str, Any]:
    return await _call(store().start, body.name, body.size)


@router.get("/files/uploads/{uid}")
async def upload_status(uid: str) -> dict[str, Any]:
    return await _call(store().status, uid)


@router.put("/files/uploads/{uid}")
async def upload_piece(uid: str, request: Request, offset: int) -> Any:
    """Add a piece: the bytes are the body, offset is where they start. The last piece finishes the file."""
    declared = request.headers.get("content-length", "")
    length = int(declared) if declared.isdigit() else None
    s = store()
    async with _locks.setdefault(uid, asyncio.Lock()):
        fh, have, room = await _call(s.open_part, uid, offset, length)
        limit = min(room, MAX_CHUNK_BYTES)
        got = 0
        buf = bytearray()
        dropped = False
        try:
            async for chunk in request.stream():
                got += len(chunk)
                if got > limit:
                    break
                buf.extend(chunk)
                if len(buf) >= WRITE_BUFFER_BYTES:
                    await run_in_threadpool(fh.write, bytes(buf))
                    buf.clear()
            if buf and got <= limit:
                await run_in_threadpool(fh.write, bytes(buf))
        except ClientDisconnect:
            # a connection that drops midway keeps what arrived: the next piece starts where it stopped
            if buf and got <= limit:
                await run_in_threadpool(fh.write, bytes(buf))
            dropped = True
        finally:
            await run_in_threadpool(fh.close)
        if got > limit:
            await _call(s.cut_part, uid, have)
            raise HTTPException(413, {"message": f"The piece is too big: at most {limit} bytes fit here.", "offset": have})
        if dropped:
            return None
        row = await _call(s.status, uid)
        if row["offset"] >= row["size"]:
            _locks.pop(uid, None)
            return await _call(s.finish, uid)
        return row


@router.delete("/files/uploads/{uid}")
async def cancel(uid: str) -> dict[str, Any]:
    _locks.pop(uid, None)
    return await _call(store().cancel, uid)


@router.get("/files/settings")
async def get_settings() -> dict[str, Any]:
    return await _call(read_settings)


class SettingsIn(BaseModel):
    quotaBytes: int | None = None
    warnPercent: int | None = None


@router.put("/files/settings")
async def put_settings(body: SettingsIn) -> dict[str, Any]:
    return await _call(write_settings, body.quotaBytes, body.warnPercent)
